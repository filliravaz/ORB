using System.Net.WebSockets;
using Google.Protobuf;
using Orb.Server.Auth;
using Orb.Server.Configuration;
using Orb.Server.Grpc;
using Orb.Server.Protos.Relay.V1;

namespace Orb.Server.WebSockets;

public static class RelayWebSocketHandler
{
    public const int CloseCodeUnauthenticated = 4001;
    public const int CloseCodeReplaced = 4009;
    private const int MaxMessageBytes = 64 * 1024;
    private static readonly TimeSpan CloseTimeout = TimeSpan.FromSeconds(5);

    public static void MapRelayWebSocket(this WebApplication app)
    {
        app.Map("/ws/relay", async (
            HttpContext context,
            ITokenService tokenService,
            RelayGrpcService relay,
            ILoggerFactory loggerFactory) =>
        {
            if (!context.WebSockets.IsWebSocketRequest)
            {
                context.Response.StatusCode = StatusCodes.Status400BadRequest;
                return;
            }

            var authHeader = context.Request.Headers.Authorization.ToString();
            if (string.IsNullOrWhiteSpace(authHeader)
                || !authHeader.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase))
            {
                context.Response.StatusCode = StatusCodes.Status401Unauthorized;
                return;
            }

            var rawToken = authHeader["Bearer ".Length..].Trim();
            var validated = await tokenService.ValidateBearerTokenAsync(rawToken, context.RequestAborted);
            if (validated is null)
            {
                context.Response.StatusCode = StatusCodes.Status401Unauthorized;
                return;
            }

            var logger = loggerFactory.CreateLogger("Orb.Server.WebSockets.Relay");
            context.Response.Headers["X-Orb-Version"] = ServerOptions.AppVersion;
            using var socket = await context.WebSockets.AcceptWebSocketAsync();
            var receiveBuffer = new byte[4096];
            var messageBuffer = new MemoryStream();
            WebSocketCloseStatus? readCloseStatus = null;
            string? readCloseReason = null;

            async Task<ClientPacket?> ReadNextAsync(CancellationToken ct)
            {
                while (socket.State == WebSocketState.Open)
                {
                    messageBuffer.SetLength(0);
                    ValueWebSocketReceiveResult result;
                    do
                    {
                        // Do not pass ct directly to ReceiveAsync: canceling ReceiveAsync aborts ManagedWebSocket
                        // immediately, preventing us from sending a 4001/4009 close frame.
                        result = await socket.ReceiveAsync(receiveBuffer.AsMemory(), context.RequestAborted)
                            .AsTask()
                            .WaitAsync(ct);
                        if (result.MessageType == WebSocketMessageType.Close)
                        {
                            return null;
                        }

                        if (result.MessageType != WebSocketMessageType.Binary)
                        {
                            continue;
                        }

                        if (messageBuffer.Length + result.Count > MaxMessageBytes)
                        {
                            readCloseStatus = WebSocketCloseStatus.MessageTooBig;
                            readCloseReason = "Message exceeds 64 KiB limit.";
                            return null;
                        }

                        messageBuffer.Write(receiveBuffer, 0, result.Count);
                    }
                    while (!result.EndOfMessage);

                    if (result.MessageType != WebSocketMessageType.Binary)
                    {
                        continue;
                    }

                    try
                    {
                        return ClientPacket.Parser.ParseFrom(messageBuffer.GetBuffer().AsSpan(0, (int)messageBuffer.Length));
                    }
                    catch (InvalidProtocolBufferException ex)
                    {
                        logger.LogDebug(ex, "Invalid protobuf frame on WebSocket relay from {Callsign}", validated.Callsign);
                        readCloseStatus = WebSocketCloseStatus.InvalidPayloadData;
                        readCloseReason = "Invalid protobuf payload.";
                        return null;
                    }
                }

                return null;
            }

            static Task WritePacketAsync(WebSocket ws, ServerPacket pkt, CancellationToken ct) =>
                ws.SendAsync(pkt.ToByteArray(), WebSocketMessageType.Binary, endOfMessage: true, ct);

            var reason = await relay.RunSessionAsync(
                validated,
                ReadNextAsync,
                (pkt, ct) => WritePacketAsync(socket, pkt, ct),
                "WebSocket",
                context.RequestAborted);

            if (socket.State is WebSocketState.Open or WebSocketState.CloseReceived)
            {
                var (closeStatus, closeDesc) = reason switch
                {
                    RelayEndReason.Replaced => ((WebSocketCloseStatus)CloseCodeReplaced, "Replaced by a newer connection of the same account."),
                    RelayEndReason.Revoked => ((WebSocketCloseStatus)CloseCodeUnauthenticated, "Relay token was revoked."),
                    RelayEndReason.Expired => ((WebSocketCloseStatus)CloseCodeUnauthenticated, "The relay token has expired."),
                    _ when readCloseStatus is { } status => (status, readCloseReason ?? "Closing"),
                    _ => (WebSocketCloseStatus.NormalClosure, "Closing")
                };

                using var closeCts = new CancellationTokenSource(CloseTimeout);
                try
                {
                    await socket.CloseOutputAsync(closeStatus, closeDesc, closeCts.Token);
                }
                catch
                {
                    // Peer already gone
                }
            }
        }).RequireRateLimiting("ws");
    }
}
