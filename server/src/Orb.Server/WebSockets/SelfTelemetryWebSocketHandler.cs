using System.Net.WebSockets;
using System.Security.Claims;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using Orb.Server.Auth;
using Orb.Server.Configuration;
using Orb.Server.Data;
using Orb.Server.Data.Entities;
using Orb.Server.State;

namespace Orb.Server.WebSockets;

public static class SelfTelemetryWebSocketHandler
{
    private static readonly TimeSpan CloseTimeout = TimeSpan.FromSeconds(5);

    public static void MapSelfTelemetryWebSocket(this WebApplication app)
    {
        // Snapshot of the authenticated user's own live telemetry (never returns other pilots or fleet data).
        app.MapGet("/api/me/telemetry", (
            ClaimsPrincipal principal,
            FleetStateStore stateStore) =>
        {
            if (!AuthEndpoints.TryGetUserId(principal, out var userId))
            {
                return Results.Unauthorized();
            }

            var pilot = stateStore.GetPilotSnapshot(userId.ToString());
            return Results.Ok(new
            {
                ts = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                pilot
            });
        }).RequireAuthorization("VerifiedUser").RequireRateLimiting("api");

        // Live WebSocket stream carrying ONLY the authenticated user's own telemetry envelopes.
        app.Map("/ws/me/telemetry", async (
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

            if (!AdminWebSocketHandler.IsAllowedOrigin(context, serverOptions.Value)
                || GetVerifiedUserId(context, tokenService) is not { } userId)
            {
                context.Response.StatusCode = StatusCodes.Status403Forbidden;
                return;
            }

            var logger = loggerFactory.CreateLogger("Orb.Server.WebSockets.SelfTelemetry");
            using var socket = await context.WebSockets.AcceptWebSocketAsync();
            using var live = CancellationTokenSource.CreateLinkedTokenSource(context.RequestAborted, lifetime.ApplicationStopping);
            var ct = live.Token;

            void EndSoon()
            {
                try { live.CancelAfter(CloseTimeout); }
                catch (ObjectDisposedException) { }
            }

            var (subId, reader) = broadcaster.SubscribeSelfWebSocket(userId, EndSoon);
            try
            {
                // Checked only now that a revocation can find this subscription: a ticket may be older than one.
                var user = await db.Users.AsNoTracking().FirstOrDefaultAsync(u => u.Id == userId, ct);
                if (user is null || !user.IsVerified)
                {
                    return;
                }

                var profile = await db.PilotProfiles.AsNoTracking().FirstOrDefaultAsync(p => p.UserId == userId, ct)
                    ?? new PilotProfile { UserId = userId };

                // Send immediate snapshot containing ONLY this user's own pilot state (or null if offline).
                var pilot = stateStore.GetPilotSnapshot(userId.ToString());
                var snapshotJson = WsJson.Serialize(new WsEnvelope(
                    "snapshot",
                    DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                    userId.ToString(),
                    new SelfTelemetrySnapshotDto(pilot, FeedProfileDto.From(profile))));

                await AdminWebSocketHandler.SendTextAsync(socket, snapshotJson, ct);

                var receiveTask = DrainClientFramesAsync(socket, ct);

                var sendTask = Task.Run(async () =>
                {
                    await foreach (var json in reader.ReadAllAsync(ct))
                    {
                        if (socket.State != WebSocketState.Open)
                        {
                            break;
                        }
                        await AdminWebSocketHandler.SendTextAsync(socket, json, ct);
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
                logger.LogDebug(ex, "Self telemetry WebSocket closed");
            }
            finally
            {
                broadcaster.UnsubscribeSelfWebSocket(userId, subId);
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
    }

    private static Guid? GetVerifiedUserId(HttpContext context, ITokenService tokenService)
    {
        if (context.User.HasClaim("orb:verified", "true")
            && AuthEndpoints.TryGetUserId(context.User, out var userId))
        {
            return userId;
        }

        return tokenService.ConsumeSelfWsTicket(context.Request.Query["ticket"].ToString())?.UserId;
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
