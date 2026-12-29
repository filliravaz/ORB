using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using System.Threading.Channels;
using Microsoft.Extensions.Options;
using Orb.Server.Auth;
using Orb.Server.Configuration;
using Orb.Server.Data;
using Orb.Server.WebSockets;

namespace Orb.Server.Recording;

public static class ReplayWebSocketHandler
{
    private static readonly JsonSerializerOptions CmdJsonOptions = new(JsonSerializerDefaults.Web);

    public static void MapReplayWebSocket(this WebApplication app)
    {
        app.Map("/ws/recordings/{id:guid}/replay", async (
            Guid id,
            HttpContext context,
            ITokenService tokenService,
            IOptions<ServerOptions> serverOptions,
            RecordingStore store,
            OrbDbContext db,
            IHostApplicationLifetime lifetime,
            ILoggerFactory loggerFactory) =>
        {
            if (!context.WebSockets.IsWebSocketRequest)
            {
                context.Response.StatusCode = StatusCodes.Status400BadRequest;
                return;
            }

            if (!AdminWebSocketHandler.IsAllowedOrigin(context, serverOptions.Value)
                || !await AdminWebSocketHandler.IsAuthorizedAdminAsync(context, tokenService, db))
            {
                context.Response.StatusCode = StatusCodes.Status403Forbidden;
                return;
            }

            var index = await store.ReadIndexAsync(id, context.RequestAborted);
            if (index is null || index.Chunks.Count == 0)
            {
                context.Response.StatusCode = StatusCodes.Status404NotFound;
                return;
            }

            var logger = loggerFactory.CreateLogger("Orb.Server.Recording.Replay");
            using var socket = await context.WebSockets.AcceptWebSocketAsync();
            using var closed = CancellationTokenSource.CreateLinkedTokenSource(context.RequestAborted, lifetime.ApplicationStopping);
            var ct = closed.Token;

            var cmdChannel = Channel.CreateUnbounded<ReplayCommand>();
            var receiveTask = ReadCommandsUntilClosedAsync();

            async Task ReadCommandsUntilClosedAsync()
            {
                try { await ReadCommandsAsync(socket, cmdChannel.Writer, ct); }
                finally { await closed.CancelAsync(); } // the viewer left: stop streaming the rest
            }

            try
            {
                await RunReplaySessionAsync(socket, store, index, cmdChannel.Reader, ct);
            }
            catch (OperationCanceledException)
            {
                // Normal disconnect
            }
            catch (WebSocketException ex)
            {
                logger.LogDebug(ex, "Replay WebSocket closed for {SessionId}", id);
            }
            finally
            {
                cmdChannel.Writer.TryComplete();
                try { await receiveTask; } catch { /* ignore */ }
                if (socket.State is WebSocketState.Open or WebSocketState.CloseReceived)
                {
                    try
                    {
                        await socket.CloseAsync(WebSocketCloseStatus.NormalClosure, "Replay ended", CancellationToken.None);
                    }
                    catch { /* ignore */ }
                }
            }
        }).RequireRateLimiting("ws");
    }

    private static async Task RunReplaySessionAsync(
        WebSocket socket,
        RecordingStore store,
        RecordingIndex index,
        ChannelReader<ReplayCommand> commands,
        CancellationToken ct)
    {
        bool playing = false;
        double speed = 1.0;
        long currentOffsetMs = 0;

        // Send initial keyframe at offset 0 and initial tick
        await SendSeekPositionAsync(socket, store, index, 0, ct);
        await SendTickAsync(socket, currentOffsetMs, index.DurationMs, speed, playing, ct);

        while (!ct.IsCancellationRequested && socket.State == WebSocketState.Open)
        {
            if (!playing)
            {
                if (!await commands.WaitToReadAsync(ct))
                {
                    break;
                }

                while (commands.TryRead(out var cmd))
                {
                    if (cmd.Cmd.Equals("play", StringComparison.OrdinalIgnoreCase))
                    {
                        if (cmd.Speed is > 0 and <= 32)
                        {
                            speed = cmd.Speed.Value;
                        }
                        playing = true;
                    }
                    else if (cmd.Cmd.Equals("seek", StringComparison.OrdinalIgnoreCase) && cmd.OffsetMs.HasValue)
                    {
                        currentOffsetMs = Math.Clamp(cmd.OffsetMs.Value, 0, index.DurationMs);
                        await SendSeekPositionAsync(socket, store, index, currentOffsetMs, ct);
                    }
                }

                await SendTickAsync(socket, currentOffsetMs, index.DurationMs, speed, playing, ct);
                continue;
            }

            // Playing: stream chunks starting from currentOffsetMs
            var startChunkIdx = FindChunkIndexForOffset(index, currentOffsetMs);
            bool interrupted = false;

            for (int i = startChunkIdx; i < index.Chunks.Count && playing && !interrupted; i++)
            {
                var chunk = index.Chunks[i];
                long lastSentTickMs = currentOffsetMs;

                await foreach (var line in store.ReadChunkLinesAsync(index.SessionId, chunk, ct))
                {
                    if (line.OffsetMs < currentOffsetMs)
                    {
                        continue;
                    }

                    // Pace playback according to delta and speed while staying responsive to pause/seek commands
                    var deltaMs = line.OffsetMs - currentOffsetMs;
                    if (deltaMs > 0)
                    {
                        var waitMs = (int)Math.Clamp(deltaMs / speed, 0, 5000);
                        if (waitMs > 0)
                        {
                            var cmdArrived = await WaitWithCommandCheckAsync(commands, waitMs, ct);
                            if (cmdArrived)
                            {
                                (playing, speed, currentOffsetMs, interrupted) =
                                    await ProcessPendingCommandsAsync(socket, store, index, commands, playing, speed, currentOffsetMs, ct);
                                if (!playing || interrupted)
                                {
                                    break;
                                }
                            }
                        }
                    }

                    // Drain any instant commands before emitting
                    if (commands.TryPeek(out _))
                    {
                        (playing, speed, currentOffsetMs, interrupted) =
                            await ProcessPendingCommandsAsync(socket, store, index, commands, playing, speed, currentOffsetMs, ct);
                        if (!playing || interrupted)
                        {
                            break;
                        }
                    }

                    await AdminWebSocketHandler.SendTextAsync(socket, line.Json, ct);
                    currentOffsetMs = line.OffsetMs;

                    if (currentOffsetMs - lastSentTickMs >= 500)
                    {
                        lastSentTickMs = currentOffsetMs;
                        await SendTickAsync(socket, currentOffsetMs, index.DurationMs, speed, playing, ct);
                    }
                }
            }

            if (!interrupted && playing)
            {
                // Reached end of recording
                playing = false;
                currentOffsetMs = index.DurationMs;
                await SendTickAsync(socket, currentOffsetMs, index.DurationMs, speed, playing, ct);
            }
        }
    }

    private static async Task<(bool Playing, double Speed, long OffsetMs, bool Seeked)> ProcessPendingCommandsAsync(
        WebSocket socket,
        RecordingStore store,
        RecordingIndex index,
        ChannelReader<ReplayCommand> commands,
        bool playing,
        double speed,
        long currentOffsetMs,
        CancellationToken ct)
    {
        bool seeked = false;
        while (commands.TryRead(out var cmd))
        {
            if (cmd.Cmd.Equals("pause", StringComparison.OrdinalIgnoreCase))
            {
                playing = false;
            }
            else if (cmd.Cmd.Equals("play", StringComparison.OrdinalIgnoreCase))
            {
                if (cmd.Speed is > 0 and <= 32)
                {
                    speed = cmd.Speed.Value;
                }
                playing = true;
            }
            else if (cmd.Cmd.Equals("seek", StringComparison.OrdinalIgnoreCase) && cmd.OffsetMs.HasValue)
            {
                currentOffsetMs = Math.Clamp(cmd.OffsetMs.Value, 0, index.DurationMs);
                await SendSeekPositionAsync(socket, store, index, currentOffsetMs, ct);
                seeked = true;
            }
        }

        await SendTickAsync(socket, currentOffsetMs, index.DurationMs, speed, playing, ct);
        return (playing, speed, currentOffsetMs, seeked);
    }

    private static async Task<bool> WaitWithCommandCheckAsync(
        ChannelReader<ReplayCommand> commands,
        int waitMs,
        CancellationToken ct)
    {
        using var delayCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        delayCts.CancelAfter(waitMs);
        try
        {
            return await commands.WaitToReadAsync(delayCts.Token);
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            return false;
        }
    }

    private static async Task SendSeekPositionAsync(
        WebSocket socket,
        RecordingStore store,
        RecordingIndex index,
        long targetOffsetMs,
        CancellationToken ct)
    {
        var chunkIdx = FindChunkIndexForOffset(index, targetOffsetMs);
        var chunk = index.Chunks[chunkIdx];

        // Emit the opening keyframe snapshot, then coalesce latest position/status per pilot up to targetOffsetMs
        // so scrubbing a 30-pilot recording does not burst ~1,400 redundant frames to the browser.
        string? snapshotJson = null;
        var latestPositions = new Dictionary<string, string>();
        var latestStatuses = new Dictionary<string, string>();
        var otherFrames = new List<string>();

        await foreach (var line in store.ReadChunkLinesAsync(index.SessionId, chunk, ct))
        {
            if (line.OffsetMs > targetOffsetMs)
            {
                break;
            }

            try
            {
                using var doc = JsonDocument.Parse(line.Json);
                var type = doc.RootElement.TryGetProperty("type", out var t) ? t.GetString() : null;
                var pilotId = doc.RootElement.TryGetProperty("pilotId", out var p) ? p.GetString() : null;

                if (type == "snapshot")
                {
                    snapshotJson = line.Json;
                }
                else if (type == "position" && !string.IsNullOrEmpty(pilotId))
                {
                    latestPositions[pilotId] = line.Json;
                }
                else if (type == "status" && !string.IsNullOrEmpty(pilotId))
                {
                    latestStatuses[pilotId] = line.Json;
                }
                else if (type == "pilotOffline" && !string.IsNullOrEmpty(pilotId))
                {
                    latestPositions.Remove(pilotId);
                    latestStatuses.Remove(pilotId);
                    otherFrames.Add(line.Json);
                }
                else
                {
                    otherFrames.Add(line.Json);
                }
            }
            catch (JsonException)
            {
                otherFrames.Add(line.Json);
            }
        }

        if (snapshotJson is not null)
        {
            await AdminWebSocketHandler.SendTextAsync(socket, snapshotJson, ct);
        }
        foreach (var frame in otherFrames)
        {
            await AdminWebSocketHandler.SendTextAsync(socket, frame, ct);
        }
        foreach (var frame in latestStatuses.Values)
        {
            await AdminWebSocketHandler.SendTextAsync(socket, frame, ct);
        }
        foreach (var frame in latestPositions.Values)
        {
            await AdminWebSocketHandler.SendTextAsync(socket, frame, ct);
        }
    }

    private static int FindChunkIndexForOffset(RecordingIndex index, long offsetMs)
    {
        var chosen = 0;
        for (int i = 0; i < index.Chunks.Count; i++)
        {
            if (index.Chunks[i].StartOffsetMs <= offsetMs)
            {
                chosen = i;
            }
            else
            {
                break;
            }
        }
        return chosen;
    }

    private static Task SendTickAsync(
        WebSocket socket,
        long offsetMs,
        long durationMs,
        double speed,
        bool playing,
        CancellationToken ct)
    {
        var json = WsJson.Serialize(new WsEnvelope(
            "replayTick",
            DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
            Data: new ReplayTickDto(offsetMs, durationMs, speed, playing)));
        return AdminWebSocketHandler.SendTextAsync(socket, json, ct);
    }

    private static async Task ReadCommandsAsync(
        WebSocket socket,
        ChannelWriter<ReplayCommand> writer,
        CancellationToken ct)
    {
        var buffer = new byte[4096];
        try
        {
            while (socket.State == WebSocketState.Open && !ct.IsCancellationRequested)
            {
                var result = await socket.ReceiveAsync(buffer, ct);
                if (result.MessageType == WebSocketMessageType.Close)
                {
                    break;
                }

                if (result.MessageType == WebSocketMessageType.Text && result.Count > 0)
                {
                    var text = Encoding.UTF8.GetString(buffer, 0, result.Count);
                    try
                    {
                        var cmd = JsonSerializer.Deserialize<ReplayCommand>(text, CmdJsonOptions);
                        if (cmd is not null && !string.IsNullOrWhiteSpace(cmd.Cmd))
                        {
                            writer.TryWrite(cmd);
                        }
                    }
                    catch (JsonException)
                    {
                        // Ignore malformed control command
                    }
                }
            }
        }
        catch (OperationCanceledException)
        {
            // Normal close
        }
        finally
        {
            writer.TryComplete();
        }
    }

    private sealed record ReplayCommand(string Cmd, double? Speed, long? OffsetMs);
}
