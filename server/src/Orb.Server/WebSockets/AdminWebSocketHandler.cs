using System.Net.WebSockets;
using System.Text;
using Orb.Server.Auth;
using Orb.Server.Data.Entities;
using Orb.Server.State;

namespace Orb.Server.WebSockets;

public static class AdminWebSocketHandler
{
    public static void MapAdminWebSocket(this WebApplication app)
    {
        app.Map("/ws/fleet", async (
            HttpContext context,
            ITokenService tokenService,
            FleetStateStore stateStore,
            FleetBroadcaster broadcaster,
            ILoggerFactory loggerFactory) =>
        {
            if (!context.WebSockets.IsWebSocketRequest)
            {
                context.Response.StatusCode = StatusCodes.Status400BadRequest;
                return;
            }

            if (!IsAuthorizedAdmin(context, tokenService))
            {
                context.Response.StatusCode = StatusCodes.Status403Forbidden;
                return;
            }

            var logger = loggerFactory.CreateLogger("Orb.Server.WebSockets.LiveFleet");
            using var socket = await context.WebSockets.AcceptWebSocketAsync();
            var ct = context.RequestAborted;

            var (subId, reader) = broadcaster.SubscribeAdminWebSocket();
            try
            {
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
                if (socket.State is WebSocketState.Open or WebSocketState.CloseReceived)
                {
                    try
                    {
                        await socket.CloseAsync(WebSocketCloseStatus.NormalClosure, "Closing", CancellationToken.None);
                    }
                    catch { /* ignore */ }
                }
            }
        });
    }

    public static bool IsAuthorizedAdmin(HttpContext context, ITokenService tokenService)
    {
        if (context.User.Identity?.IsAuthenticated == true
            && context.User.IsInRole(nameof(UserRole.Admin)))
        {
            return true;
        }

        var ticket = context.Request.Query["ticket"].ToString();
        if (!string.IsNullOrWhiteSpace(ticket))
        {
            var validated = tokenService.ConsumeWsTicket(ticket);
            if (validated is not null && validated.Role == UserRole.Admin)
            {
                return true;
            }
        }

        return false;
    }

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
