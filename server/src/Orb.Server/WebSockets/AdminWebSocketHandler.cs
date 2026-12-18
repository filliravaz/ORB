using System.Net.WebSockets;
using System.Security.Claims;
using System.Text;
using Microsoft.Extensions.Options;
using Orb.Server.Auth;
using Orb.Server.Configuration;
using Orb.Server.Data.Entities;
using Orb.Server.Protos.Relay.V1;
using Orb.Server.State;

namespace Orb.Server.WebSockets;

public static class AdminWebSocketHandler
{
    public static void MapAdminWebSocket(this WebApplication app)
    {
        app.Map("/ws/fleet", async (
            HttpContext context,
            ITokenService tokenService,
            IOptions<ServerOptions> serverOptions,
            FleetStateStore stateStore,
            FleetBroadcaster broadcaster,
            ILoggerFactory loggerFactory) =>
        {
            if (!context.WebSockets.IsWebSocketRequest)
            {
                context.Response.StatusCode = StatusCodes.Status400BadRequest;
                return;
            }

            if (!IsAllowedOrigin(context, serverOptions.Value) || !IsAuthorizedTelemetryViewer(context, tokenService))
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
        }).RequireRateLimiting("ws");

        // Admin-initiated fleet alerts / HUD notices broadcast to all pilots and admin maps
        app.MapPost("/api/fleet/alerts", (
            AdminAlertRequest req,
            ClaimsPrincipal principal,
            FleetStateStore stateStore,
            FleetBroadcaster broadcaster) =>
        {
            if (string.IsNullOrWhiteSpace(req.Message))
            {
                return Results.BadRequest(new { error = "Message is required." });
            }

            var sender = principal.FindFirstValue(ClaimTypes.Name) ?? "Command";
            var ts = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();

            if (string.Equals(req.Mode, "notice", StringComparison.OrdinalIgnoreCase))
            {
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
        }).RequireAuthorization("AdminOnly");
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

    public static bool IsAuthorizedTelemetryViewer(HttpContext context, ITokenService tokenService)
    {
        if (context.User.Identity?.IsAuthenticated == true
            && (context.User.IsInRole(nameof(UserRole.Admin))
                || context.User.HasClaim("orb:telemetry", "true")))
        {
            return true;
        }

        var ticket = context.Request.Query["ticket"].ToString();
        if (!string.IsNullOrWhiteSpace(ticket))
        {
            var validated = tokenService.ConsumeWsTicket(ticket);
            if (validated is not null && (validated.Role == UserRole.Admin || validated.CanViewTelemetry))
            {
                return true;
            }
        }

        return false;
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
