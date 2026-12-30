using System.Net.WebSockets;
using System.Security.Claims;
using System.Text;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using Orb.Server.Auth;
using Orb.Server.Configuration;
using Orb.Server.Data;
using Orb.Server.Data.Entities;
using Orb.Server.Protos.Relay.V1;
using Orb.Server.Recording;
using Orb.Server.State;

namespace Orb.Server.WebSockets;

public static class AdminWebSocketHandler
{
    private static readonly TimeSpan CloseTimeout = TimeSpan.FromSeconds(5);

    public static void MapAdminWebSocket(this WebApplication app)
    {
        app.Map("/ws/fleet", async (
            HttpContext context,
            ITokenService tokenService,
            IOptions<ServerOptions> serverOptions,
            FleetStateStore stateStore,
            FleetBroadcaster broadcaster,
            OrbDbContext db,
            IHostApplicationLifetime lifetime,
            ILoggerFactory loggerFactory) =>
        {
            if (!context.WebSockets.IsWebSocketRequest)
            {
                context.Response.StatusCode = StatusCodes.Status400BadRequest;
                return;
            }

            if (!IsAllowedOrigin(context, serverOptions.Value) || GetTelemetryViewerId(context, tokenService) is not { } viewerId)
            {
                context.Response.StatusCode = StatusCodes.Status403Forbidden;
                return;
            }

            var logger = loggerFactory.CreateLogger("Orb.Server.WebSockets.LiveFleet");
            using var socket = await context.WebSockets.AcceptWebSocketAsync();
            using var live = CancellationTokenSource.CreateLinkedTokenSource(context.RequestAborted, lifetime.ApplicationStopping);
            var ct = live.Token;

            // A viewer that stopped reading blocks the send, so an ended subscription also needs a deadline.
            void EndSoon()
            {
                try { live.CancelAfter(CloseTimeout); }
                catch (ObjectDisposedException) { }
            }

            var (subId, reader) = broadcaster.SubscribeAdminWebSocket(viewerId, EndSoon);
            try
            {
                // Checked only now that a revocation can find this subscription: a ticket may be older than one.
                var viewer = await db.Users.AsNoTracking().FirstOrDefaultAsync(u => u.Id == viewerId, ct);
                if (viewer is null || !AuthEndpoints.CanWatchFleet(viewer))
                {
                    return;
                }

                // Send immediate full fleet snapshot on connect
                var snapshot = stateStore.CreateSnapshot();
                var snapshotJson = WsJson.Serialize(new WsEnvelope(
                    "snapshot",
                    DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                    Data: snapshot));

                await SendTextAsync(socket, snapshotJson, ct);

                // Read loop (handles ping/pong and client close cleanly)
                var receiveTask = DrainClientFramesAsync(socket, ct);

                var sendTask = Task.Run(async () =>
                {
                    await foreach (var json in reader.ReadAllAsync(ct))
                    {
                        if (socket.State != WebSocketState.Open)
                        {
                            break;
                        }
                        await SendTextAsync(socket, json, ct);
                    }
                }, ct);

                await Task.WhenAny(receiveTask, sendTask);
            }
            catch (OperationCanceledException)
            {
                // Normal shutdown
            }
            catch (WebSocketException ex)
            {
                logger.LogDebug(ex, "Admin live WebSocket closed");
            }
            finally
            {
                broadcaster.UnsubscribeAdminWebSocket(subId);
                EndSoon();
                if (socket.State is WebSocketState.Open or WebSocketState.CloseReceived)
                {
                    try
                    {
                        await socket.CloseAsync(WebSocketCloseStatus.NormalClosure, "Closing", ct);
                    }
                    catch { /* ignore */ }
                }
            }
        }).RequireRateLimiting("ws");

        // Fleet alerts (any non-muted TelemetryViewer) & HUD notices (AdminOnly)
        app.MapPost("/api/fleet/alerts", async (
            AdminAlertRequest req,
            ClaimsPrincipal principal,
            OrbDbContext db,
            FleetStateStore stateStore,
            FleetBroadcaster broadcaster,
            CancellationToken ct) =>
        {
            if (string.IsNullOrWhiteSpace(req.Message))
            {
                return Results.BadRequest(new { error = "Message is required." });
            }

            if (!AuthEndpoints.TryGetUserId(principal, out var userId))
            {
                return Results.Forbid();
            }

            var isMuted = await db.Users
                .Where(u => u.Id == userId)
                .Select(u => u.IsMuted)
                .FirstOrDefaultAsync(ct);
            if (isMuted)
            {
                return Results.Json(
                    new { error = "You are muted and cannot send messages." },
                    statusCode: StatusCodes.Status403Forbidden);
            }

            var sender = principal.FindFirstValue(ClaimTypes.Name) ?? "Command";
            var ts = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();

            if (string.Equals(req.Mode, "notice", StringComparison.OrdinalIgnoreCase))
            {
                if (!principal.IsInRole(nameof(UserRole.Admin)))
                {
                    return Results.Forbid();
                }

                var level = string.IsNullOrWhiteSpace(req.Level) ? "info" : req.Level.Trim().ToLowerInvariant();
                broadcaster.BroadcastToGrpcClients(new ServerPacket
                {
                    TimestampMs = (ulong)ts,
                    Notice = new ServerNotice { Level = level, Message = req.Message.Trim() }
                });
                return Results.Ok(new { sent = "notice", level, message = req.Message.Trim(), ts });
            }

            var kind = Enum.TryParse<AlertKind>(req.Kind, ignoreCase: true, out var parsed)
                && parsed != AlertKind.Unspecified
                ? parsed
                : AlertKind.Comms;

            var alert = stateStore.AddAlert(sender, kind.ToString(), req.Message.Trim(), req.ShipName ?? "COMMAND", ts);
            broadcaster.BroadcastToAdmins(new WsEnvelope("alert", ts, Data: alert));
            broadcaster.BroadcastToGrpcClients(new ServerPacket
            {
                TimestampMs = (ulong)ts,
                Alert = new FleetAlert
                {
                    AlertId = alert.AlertId,
                    Sender = alert.Sender,
                    Kind = kind,
                    Message = alert.Message,
                    ShipName = alert.ShipName,
                    TimestampMs = (ulong)alert.TimestampMs
                }
            });

            return Results.Created($"/api/fleet/alerts/{alert.AlertId}", alert);
        }).RequireAuthorization("TelemetryViewer");

        // Dismiss a stale alert (e.g. SOS) across all connected dashboards
        app.MapDelete("/api/fleet/alerts/{alertId}", async (
            string alertId,
            ClaimsPrincipal principal,
            OrbDbContext db,
            FleetStateStore stateStore,
            FleetBroadcaster broadcaster,
            CancellationToken ct) =>
        {
            if (!AuthEndpoints.TryGetUserId(principal, out var userId))
            {
                return Results.Forbid();
            }

            var userInfo = await db.Users
                .Where(u => u.Id == userId)
                .Select(u => new { u.IsMuted, u.Role })
                .FirstOrDefaultAsync(ct);
            if (userInfo is null || userInfo.IsMuted)
            {
                return Results.Json(
                    new { error = "You are muted and cannot dismiss alerts." },
                    statusCode: StatusCodes.Status403Forbidden);
            }

            var isAdmin = userInfo.Role == UserRole.Admin;
            if (!stateStore.TryDismissAlert(alertId, allowNonSos: isAdmin, out var forbidden))
            {
                if (forbidden)
                {
                    return Results.Json(
                        new { error = "Only admins can dismiss non-SOS comms alerts." },
                        statusCode: StatusCodes.Status403Forbidden);
                }
                return Results.NotFound();
            }

            var ts = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            broadcaster.BroadcastToAdmins(new WsEnvelope("alertRecall", ts, Data: new { alertId }));
            return Results.NoContent();
        }).RequireAuthorization("TelemetryViewer");

        // Exclude a pilot from live visualization and future recordings (does not remove from an already-running recording).
        app.MapPost("/api/fleet/pilots/{pilotId}/exclude", (
            string pilotId,
            FleetStateStore stateStore,
            FleetBroadcaster broadcaster) =>
        {
            if (string.IsNullOrWhiteSpace(pilotId))
            {
                return Results.BadRequest(new { error = "Pilot ID is required." });
            }

            stateStore.ExcludePilot(pilotId);
            var excluded = stateStore.GetExcludedPilotIds();
            var ts = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            broadcaster.BroadcastToAdmins(new WsEnvelope("excludedPilots", ts, Data: excluded));
            return Results.Ok(new { excludedPilotIds = excluded });
        }).RequireAuthorization("AdminOnly").RequireRateLimiting("api");

        // Re-include a previously excluded pilot in live visualization and any active recording.
        app.MapDelete("/api/fleet/pilots/{pilotId}/exclude", (
            string pilotId,
            FleetStateStore stateStore,
            FleetBroadcaster broadcaster,
            TelemetryRecorderService recorder) =>
        {
            if (string.IsNullOrWhiteSpace(pilotId))
            {
                return Results.BadRequest(new { error = "Pilot ID is required." });
            }

            stateStore.IncludePilot(pilotId);
            recorder.IncludePilotInActiveRecording(pilotId);
            var excluded = stateStore.GetExcludedPilotIds();
            var ts = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            broadcaster.BroadcastToAdmins(new WsEnvelope("excludedPilots", ts, Data: excluded));
            return Results.Ok(new { excludedPilotIds = excluded, activeRecording = recorder.GetActiveRecording() });
        }).RequireAuthorization("AdminOnly").RequireRateLimiting("api");

        // Mark an active shard as the target ("correct") operation shard; pilots on other shards are notified in their overlay.
        app.MapPost("/api/fleet/shards/{shardKey}/target", (
            string shardKey,
            FleetStateStore stateStore,
            FleetBroadcaster broadcaster) =>
        {
            if (string.IsNullOrWhiteSpace(shardKey))
            {
                return Results.BadRequest(new { error = "Shard key is required." });
            }

            stateStore.SetTargetShard(shardKey);
            var shards = stateStore.GetShardsSnapshot();
            var ts = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            broadcaster.BroadcastToAdmins(new WsEnvelope("shards", ts, Data: shards));
            broadcaster.BroadcastShardStatusToGrpcClients(stateStore, ts);
            return Results.Ok(new { shards });
        }).RequireAuthorization("AdminOnly").RequireRateLimiting("api");

        // Clear the target operation shard marking.
        app.MapDelete("/api/fleet/shards/target", (
            FleetStateStore stateStore,
            FleetBroadcaster broadcaster) =>
        {
            stateStore.SetTargetShard(null);
            var shards = stateStore.GetShardsSnapshot();
            var ts = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            broadcaster.BroadcastToAdmins(new WsEnvelope("shards", ts, Data: shards));
            broadcaster.BroadcastShardStatusToGrpcClients(stateStore, ts);
            return Results.Ok(new { shards });
        }).RequireAuthorization("AdminOnly").RequireRateLimiting("api");

        // Toggle whether free-text fleet messages are restricted to telemetry viewers & admins.
        app.MapPut("/api/fleet/comms/policy", (
            CommsPolicyRequest req,
            FleetStateStore stateStore,
            FleetBroadcaster broadcaster) =>
        {
            stateStore.SetFreeTextViewersOnly(req.FreeTextViewersOnly);
            var ts = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            var payload = new { freeTextViewersOnly = req.FreeTextViewersOnly };
            broadcaster.BroadcastToAdmins(new WsEnvelope("commsPolicy", ts, Data: payload));
            broadcaster.BroadcastCommsPolicyToGrpcClients(req.FreeTextViewersOnly, ts);
            return Results.Ok(payload);
        }).RequireAuthorization("AdminOnly").RequireRateLimiting("api");
    }

    public static bool IsAllowedOrigin(HttpContext context, ServerOptions options)
    {
        var origin = context.Request.Headers.Origin.ToString().TrimEnd('/');
        if (string.IsNullOrEmpty(origin))
        {
            return true; // Non-browser clients do not send Origin
        }

        return options.AllowedOrigins.Any(allowed =>
            string.Equals(allowed.TrimEnd('/'), origin, StringComparison.OrdinalIgnoreCase));
    }

    public sealed record AdminAlertRequest(string Message, string? Kind = null, string? ShipName = null, string? Mode = null, string? Level = null);
    public sealed record CommsPolicyRequest(bool FreeTextViewersOnly);

    // The cookie principal is re-read from the database on every request (AuthEndpoints.ValidatePrincipalAsync).
    private static Guid? GetTelemetryViewerId(HttpContext context, ITokenService tokenService)
    {
        if ((context.User.IsInRole(nameof(UserRole.Admin)) || context.User.HasClaim("orb:telemetry", "true"))
            && AuthEndpoints.TryGetUserId(context.User, out var userId))
        {
            return userId;
        }

        return tokenService.ConsumeWsTicket(context.Request.Query["ticket"].ToString())?.UserId;
    }

    /// <summary>A ticket only says who it was issued to; the role is read again, as it may have been revoked since.</summary>
    public static async Task<bool> IsAuthorizedAdminAsync(HttpContext context, ITokenService tokenService, OrbDbContext db) =>
        context.User.IsInRole(nameof(UserRole.Admin))
        || (tokenService.ConsumeWsTicket(context.Request.Query["ticket"].ToString()) is { } ticket
            && await db.Users.AnyAsync(u => u.Id == ticket.UserId && u.IsVerified && u.Role == UserRole.Admin, context.RequestAborted));

    public static Task SendTextAsync(WebSocket socket, string text, CancellationToken ct)
    {
        var bytes = Encoding.UTF8.GetBytes(text);
        return socket.SendAsync(bytes, WebSocketMessageType.Text, endOfMessage: true, ct);
    }

    private static async Task DrainClientFramesAsync(WebSocket socket, CancellationToken ct)
    {
        var buffer = new byte[1024];
        while (socket.State == WebSocketState.Open && !ct.IsCancellationRequested)
        {
            var result = await socket.ReceiveAsync(buffer, ct);
            if (result.MessageType == WebSocketMessageType.Close)
            {
                break;
            }
        }
    }
}
