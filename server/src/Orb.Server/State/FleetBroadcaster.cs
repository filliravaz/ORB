using System.Collections.Concurrent;
using System.Threading.Channels;
using Orb.Server.Protos.Relay.V1;
using Orb.Server.WebSockets;

namespace Orb.Server.State;

public sealed record ActiveGrpcClient(
    Guid ConnectionId,
    Guid TokenId,
    Guid UserId,
    string Callsign,
    Channel<ServerPacket> OutboundChannel,
    CancellationTokenSource DisconnectCts);

public sealed class FleetBroadcaster
{
    private readonly ConcurrentDictionary<Guid, ActiveGrpcClient> _grpcClients = new();
    private readonly ConcurrentDictionary<Guid, Channel<string>> _adminSockets = new();
    private readonly ConcurrentDictionary<Guid, Action<WsEnvelope, string>> _recordingTaps = new();

    public ActiveGrpcClient RegisterGrpcClient(
        Guid tokenId,
        Guid userId,
        string callsign,
        CancellationToken callCt)
    {
        var connectionId = Guid.NewGuid();
        var channel = Channel.CreateBounded<ServerPacket>(new BoundedChannelOptions(128)
        {
            SingleReader = true,
            SingleWriter = false,
            FullMode = BoundedChannelFullMode.DropOldest
        });
        var linkedCts = CancellationTokenSource.CreateLinkedTokenSource(callCt);
        var client = new ActiveGrpcClient(connectionId, tokenId, userId, callsign, channel, linkedCts);
        _grpcClients[connectionId] = client;
        return client;
    }

    public void UnregisterGrpcClient(Guid connectionId)
    {
        if (_grpcClients.TryRemove(connectionId, out var client))
        {
            client.OutboundChannel.Writer.TryComplete();
            client.DisconnectCts.Dispose();
        }
    }

    public void DisconnectToken(Guid tokenId)
    {
        foreach (var client in _grpcClients.Values)
        {
            if (client.TokenId == tokenId)
            {
                try { client.DisconnectCts.Cancel(); }
                catch (ObjectDisposedException) { }
            }
        }
    }

    public void DisconnectUser(Guid userId, Guid exceptConnectionId)
    {
        foreach (var client in _grpcClients.Values)
        {
            if (client.UserId == userId && client.ConnectionId != exceptConnectionId)
            {
                try { client.DisconnectCts.Cancel(); }
                catch (ObjectDisposedException) { }
            }
        }
    }

    public (Guid SubscriptionId, ChannelReader<string> Reader) SubscribeAdminWebSocket()
    {
        var id = Guid.NewGuid();
        var channel = Channel.CreateBounded<string>(new BoundedChannelOptions(256)
        {
            SingleReader = true,
            SingleWriter = false,
            FullMode = BoundedChannelFullMode.DropOldest
        });
        _adminSockets[id] = channel;
        return (id, channel.Reader);
    }

    public void UnsubscribeAdminWebSocket(Guid subscriptionId)
    {
        if (_adminSockets.TryRemove(subscriptionId, out var channel))
        {
            channel.Writer.TryComplete();
        }
    }

    /// <summary>
    /// Registers a non-blocking tap invoked with every serialized live envelope (used by async telemetry recording).
    /// </summary>
    public Guid RegisterRecordingTap(Action<WsEnvelope, string> tap)
    {
        var id = Guid.NewGuid();
        _recordingTaps[id] = tap;
        return id;
    }

    public void UnregisterRecordingTap(Guid tapId)
    {
        _recordingTaps.TryRemove(tapId, out _);
    }

    public void BroadcastToAdmins(WsEnvelope envelope)
    {
        if (_adminSockets.IsEmpty && _recordingTaps.IsEmpty)
        {
            return;
        }

        var json = WsJson.Serialize(envelope);

        foreach (var channel in _adminSockets.Values)
        {
            channel.Writer.TryWrite(json);
        }

        foreach (var tap in _recordingTaps.Values)
        {
            tap(envelope, json);
        }
    }

    public void BroadcastToGrpcClients(ServerPacket packet)
    {
        foreach (var client in _grpcClients.Values)
        {
            client.OutboundChannel.Writer.TryWrite(packet);
        }
    }

    public void PushToUser(Guid userId, ServerPacket packet)
    {
        foreach (var client in _grpcClients.Values)
        {
            if (client.UserId == userId)
            {
                client.OutboundChannel.Writer.TryWrite(packet);
            }
        }
    }
}
