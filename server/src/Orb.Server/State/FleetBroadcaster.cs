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
    CancellationTokenSource DisconnectCts)
{
    /// <summary>Set when a newer stream of the same pilot took over.</summary>
    public volatile bool Replaced;
}

public sealed class FleetBroadcaster
{
    private sealed record SelfSocket(Guid Id, Channel<string> Channel, Action? OnEnded);

    private readonly ConcurrentDictionary<Guid, ActiveGrpcClient> _grpcClients = new();
    private readonly ConcurrentDictionary<Guid, (Guid UserId, Channel<string> Channel, Action? OnEnded)> _adminSockets = new();
    // By user, so a packet only visits its own pilot's sockets. Arrays are replaced, never changed; writes take the lock.
    private readonly ConcurrentDictionary<Guid, SelfSocket[]> _selfSockets = new();
    private readonly Lock _selfSocketsLock = new();
    private readonly ConcurrentDictionary<Guid, Action<WsEnvelope, string>> _recordingTaps = new();
    private readonly ConcurrentDictionary<Guid, byte> _mutedUsers = new();
    private readonly ConcurrentDictionary<Guid, byte> _viewerUsers = new();

    public void SetUserMuted(Guid userId, bool muted)
    {
        if (muted) _mutedUsers[userId] = 0;
        else _mutedUsers.TryRemove(userId, out _);
    }

    public bool IsUserMuted(Guid userId) => _mutedUsers.ContainsKey(userId);

    public void SetUserCanView(Guid userId, bool canView)
    {
        if (canView) _viewerUsers[userId] = 0;
        else _viewerUsers.TryRemove(userId, out _);
    }

    public bool IsUserViewer(Guid userId) => _viewerUsers.ContainsKey(userId);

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

    /// <param name="replacedBy">The pilot's new connection, which stays; null ends every stream.</param>
    public void DisconnectUser(Guid userId, Guid? replacedBy = null)
    {
        foreach (var client in _grpcClients.Values)
        {
            if (client.UserId == userId && client.ConnectionId != replacedBy)
            {
                client.Replaced = replacedBy is not null;
                try { client.DisconnectCts.Cancel(); }
                catch (ObjectDisposedException) { }
            }
        }
    }

    /// <param name="onEnded">Called when the server ends the subscription: the viewer fell behind or lost access.</param>
    public (Guid SubscriptionId, ChannelReader<string> Reader) SubscribeAdminWebSocket(Guid userId = default, Action? onEnded = null)
    {
        var id = Guid.NewGuid();
        var channel = Channel.CreateBounded<string>(new BoundedChannelOptions(256)
        {
            SingleReader = true,
            SingleWriter = false,
            FullMode = BoundedChannelFullMode.Wait // TryWrite returns false when full
        });
        _adminSockets[id] = (userId, channel, onEnded);
        return (id, channel.Reader);
    }

    public void UnsubscribeAdminWebSocket(Guid subscriptionId)
    {
        if (_adminSockets.TryRemove(subscriptionId, out var socket))
        {
            socket.Channel.Writer.TryComplete();
        }
    }

    /// <summary>Ends the live dashboards of a user who may no longer watch the fleet.</summary>
    public void CloseUserWebSockets(Guid userId)
    {
        foreach (var socket in _adminSockets.Values)
        {
            if (socket.UserId == userId)
            {
                EndAdminSocket(socket.Channel, socket.OnEnded);
            }
        }
    }

    /// <summary>Subscribes a verified user to receive ONLY their own live telemetry envelopes.</summary>
    public (Guid SubscriptionId, ChannelReader<string> Reader) SubscribeSelfWebSocket(Guid userId, Action? onEnded = null)
    {
        var id = Guid.NewGuid();
        var channel = Channel.CreateBounded<string>(new BoundedChannelOptions(256)
        {
            SingleReader = true,
            SingleWriter = false,
            FullMode = BoundedChannelFullMode.Wait // TryWrite returns false when full
        });
        lock (_selfSocketsLock)
        {
            _selfSockets[userId] = [.. _selfSockets.GetValueOrDefault(userId, []), new SelfSocket(id, channel, onEnded)];
        }
        return (id, channel.Reader);
    }

    public void UnsubscribeSelfWebSocket(Guid userId, Guid subscriptionId)
    {
        lock (_selfSocketsLock)
        {
            if (!_selfSockets.TryGetValue(userId, out var sockets))
            {
                return;
            }

            var remaining = sockets.Where(s => s.Id != subscriptionId).ToArray();
            if (remaining.Length == 0)
            {
                _selfSockets.TryRemove(userId, out _);
            }
            else
            {
                _selfSockets[userId] = remaining;
            }
            sockets.FirstOrDefault(s => s.Id == subscriptionId)?.Channel.Writer.TryComplete();
        }
    }

    /// <summary>Ends the self-telemetry streams of a user whose access was revoked or deleted.</summary>
    public void CloseUserSelfWebSockets(Guid userId)
    {
        foreach (var socket in _selfSockets.GetValueOrDefault(userId, []))
        {
            EndAdminSocket(socket.Channel, socket.OnEnded);
        }
    }

    /// <summary>Sends an envelope exclusively to self-telemetry sockets owned by <paramref name="userId"/>.</summary>
    public void SendToSelfSubscribers(Guid userId, WsEnvelope envelope)
    {
        if (!_selfSockets.TryGetValue(userId, out var sockets))
        {
            return;
        }

        var json = WsJson.Serialize(envelope);
        foreach (var socket in sockets)
        {
            if (!socket.Channel.Writer.TryWrite(json))
            {
                EndAdminSocket(socket.Channel, socket.OnEnded);
            }
        }
    }

    private static void EndAdminSocket(Channel<string> channel, Action? onEnded)
    {
        if (channel.Writer.TryComplete())
        {
            onEnded?.Invoke();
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

        foreach (var (_, channel, onEnded) in _adminSockets.Values)
        {
            if (!channel.Writer.TryWrite(json))
            {
                // Too slow: a reconnect brings a fresh snapshot, a silently dropped alert would be lost.
                EndAdminSocket(channel, onEnded);
            }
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

    public void BroadcastShardStatusToGrpcClients(FleetStateStore stateStore, long timestampMs)
    {
        foreach (var client in _grpcClients.Values)
        {
            var status = stateStore.BuildPilotShardStatus(client.UserId.ToString());
            client.OutboundChannel.Writer.TryWrite(new ServerPacket
            {
                TimestampMs = (ulong)timestampMs,
                ShardStatus = status
            });
        }
    }

    public void BroadcastCommsPolicyToGrpcClients(bool freeTextViewersOnly, long timestampMs)
    {
        foreach (var client in _grpcClients.Values)
        {
            client.OutboundChannel.Writer.TryWrite(BuildCommsPolicyPacket(client.UserId, freeTextViewersOnly, timestampMs));
        }
    }

    public void SendCommsPolicyToUser(Guid userId, bool freeTextViewersOnly, long timestampMs)
    {
        PushToUser(userId, BuildCommsPolicyPacket(userId, freeTextViewersOnly, timestampMs));
    }

    public ServerPacket BuildCommsPolicyPacket(Guid userId, bool freeTextViewersOnly, long timestampMs) =>
        new()
        {
            TimestampMs = (ulong)timestampMs,
            CommsPolicy = new CommsPolicy
            {
                FreeTextRestricted = freeTextViewersOnly && !IsUserViewer(userId)
            }
        };
}
