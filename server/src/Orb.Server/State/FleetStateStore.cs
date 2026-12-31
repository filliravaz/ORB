using System.Collections.Concurrent;
using Orb.Server.WebSockets;

namespace Orb.Server.State;

public sealed class PilotState
{
    public required string PilotId { get; init; }
    public required string Callsign { get; set; }
    public Guid ConnectionId { get; set; }
    public long ConnectedAtMs { get; init; }
    public long LastSeenMs { get; set; }
    public PositionDto? Position { get; set; }
    public StatusDto? Status { get; set; }
    public FeedProfileDto? Profile { get; set; }
}

public sealed class FleetStateStore
{
    private const int MaxAlerts = 50;

    private readonly ConcurrentDictionary<string, PilotState> _pilots = new();
    private readonly ConcurrentDictionary<string, string> _excludedPilots = new(StringComparer.Ordinal);
    private readonly ShardTracker _shards = new();
    private readonly Lock _alertLock = new();
    private readonly LinkedList<AlertRecord> _alerts = new();
    private volatile bool _freeTextViewersOnly;

    public bool FreeTextViewersOnly => _freeTextViewersOnly;

    public void SetFreeTextViewersOnly(bool restricted) => _freeTextViewersOnly = restricted;

    public int OnlinePilotCount => _pilots.Count;

    public int CountOnlinePilotsExcluding(IReadOnlySet<string> excludedPilotIds) =>
        _pilots.Keys.Count(id => !excludedPilotIds.Contains(id));

    public PilotState UpsertPilotConnected(string pilotId, string callsign, Guid connectionId, long nowMs)
    {
        return _pilots.AddOrUpdate(
            pilotId,
            _ => new PilotState
            {
                PilotId = pilotId,
                Callsign = callsign,
                ConnectionId = connectionId,
                ConnectedAtMs = nowMs,
                LastSeenMs = nowMs
            },
            (_, existing) =>
            {
                existing.Callsign = callsign;
                existing.ConnectionId = connectionId;
                existing.LastSeenMs = nowMs;
                return existing;
            });
    }

    public void SetPilotProfile(string pilotId, FeedProfileDto profile)
    {
        if (_pilots.TryGetValue(pilotId, out var pilot))
        {
            pilot.Profile = profile;
        }
    }

    public void UpdatePosition(string pilotId, PositionDto position, long tsMs)
    {
        if (_pilots.TryGetValue(pilotId, out var pilot))
        {
            if (!string.IsNullOrWhiteSpace(position.Callsign))
            {
                pilot.Callsign = position.Callsign;
            }
            pilot.Position = position;
            pilot.LastSeenMs = tsMs;
        }
    }

    public void UpdateStatus(string pilotId, StatusDto status, long tsMs) =>
        UpdateStatus(pilotId, status, tsMs, out _);

    public void UpdateStatus(string pilotId, StatusDto status, long tsMs, out bool shardsChanged)
    {
        shardsChanged = false;
        if (_pilots.TryGetValue(pilotId, out var pilot))
        {
            if (!string.IsNullOrWhiteSpace(status.Callsign))
            {
                pilot.Callsign = status.Callsign;
            }
            pilot.Status = status;
            pilot.LastSeenMs = tsMs;
            shardsChanged = _shards.UpdatePilotShard(pilotId, status.ShardId, status.ShardName);
        }
    }

    public bool RemovePilotIfConnection(string pilotId, Guid connectionId, out PilotState? removed) =>
        RemovePilotIfConnection(pilotId, connectionId, out removed, out _);

    public bool RemovePilotIfConnection(string pilotId, Guid connectionId, out PilotState? removed, out bool shardsChanged)
    {
        shardsChanged = false;
        if (_pilots.TryGetValue(pilotId, out var existing)
            && existing.ConnectionId == connectionId
            && _pilots.TryRemove(KeyValuePair.Create(pilotId, existing)))
        {
            shardsChanged = _shards.RemovePilot(pilotId);
            removed = existing;
            return true;
        }

        removed = null;
        return false;
    }

    public IReadOnlyList<ShardDto> GetShardsSnapshot() => _shards.GetSnapshot();

    public bool SetTargetShard(string? shardKey) => _shards.SetTargetShard(shardKey);

    public Orb.Server.Protos.Relay.V1.ShardStatus BuildPilotShardStatus(string pilotId)
    {
        var status = _shards.GetPilotShardStatus(pilotId);
        var pkt = new Orb.Server.Protos.Relay.V1.ShardStatus
        {
            CurrentShardLabel = status.CurrentLabel,
            CurrentShardRegion = status.CurrentRegion,
            TargetShardLabel = status.TargetLabel,
            TargetShardRegion = status.TargetRegion,
            OnTargetShard = status.OnTargetShard
        };
        foreach (var targetPilotId in status.TargetPilotIds)
        {
            if (IsPilotExcluded(targetPilotId)) continue;
            var callsign = GetPilotCallsign(targetPilotId);
            if (!string.IsNullOrWhiteSpace(callsign))
            {
                pkt.JoinCallsigns.Add(callsign);
                if (pkt.JoinCallsigns.Count >= 5) break;
            }
        }
        return pkt;
    }

    public bool ExcludePilot(string pilotId, string? callsign = null)
    {
        var resolved = !string.IsNullOrWhiteSpace(callsign)
            ? callsign
            : _pilots.TryGetValue(pilotId, out var p) ? p.Callsign : pilotId;
        var added = !_excludedPilots.ContainsKey(pilotId);
        _excludedPilots[pilotId] = resolved;
        return added;
    }

    public bool IncludePilot(string pilotId) => _excludedPilots.TryRemove(pilotId, out _);

    public bool IsPilotExcluded(string pilotId) => _excludedPilots.ContainsKey(pilotId);

    public IReadOnlyList<string> GetExcludedPilotIds() =>
        _excludedPilots.Keys.OrderBy(k => k, StringComparer.Ordinal).ToArray();

    public string GetPilotCallsign(string pilotId)
    {
        if (_pilots.TryGetValue(pilotId, out var pilot))
        {
            return pilot.Callsign;
        }
        if (_excludedPilots.TryGetValue(pilotId, out var stored))
        {
            return stored;
        }
        return pilotId;
    }

    public PilotSnapshotDto? GetPilotSnapshot(string pilotId)
    {
        if (!_pilots.TryGetValue(pilotId, out var p))
        {
            return null;
        }
        return new PilotSnapshotDto(
            p.PilotId,
            p.Callsign,
            p.ConnectedAtMs,
            p.LastSeenMs,
            p.Position,
            p.Status,
            p.Profile);
    }

    public AlertDto AddAlert(
        string sender,
        string kind,
        string message,
        string shipName,
        long timestampMs)
    {
        var record = new AlertRecord
        {
            AlertId = Guid.NewGuid().ToString("N")[..12],
            Sender = sender,
            Kind = kind,
            Message = message,
            ShipName = shipName,
            TimestampMs = timestampMs
        };

        lock (_alertLock)
        {
            _alerts.AddFirst(record);
            while (_alerts.Count > MaxAlerts)
            {
                _alerts.RemoveLast();
            }
            return record.ToDto();
        }
    }

    public bool TryDismissAlert(string alertId) =>
        TryDismissAlert(alertId, allowNonSos: true, out _);

    public bool TryDismissAlert(string alertId, bool allowNonSos, out bool forbidden)
    {
        lock (_alertLock)
        {
            var node = _alerts.First;
            while (node is not null)
            {
                if (node.Value.AlertId == alertId)
                {
                    var isSosOrHelp =
                        string.Equals(node.Value.Kind, "Sos", StringComparison.OrdinalIgnoreCase) ||
                        string.Equals(node.Value.Kind, "Help", StringComparison.OrdinalIgnoreCase);
                    if (!allowNonSos && !isSosOrHelp)
                    {
                        forbidden = true;
                        return false;
                    }

                    _alerts.Remove(node);
                    forbidden = false;
                    return true;
                }
                node = node.Next;
            }
            forbidden = false;
            return false;
        }
    }

    public bool TryRecallAlert(string alertId, string sender)
    {
        lock (_alertLock)
        {
            var node = _alerts.First;
            while (node is not null)
            {
                if (node.Value.AlertId == alertId
                    && string.Equals(node.Value.Sender, sender, StringComparison.OrdinalIgnoreCase))
                {
                    _alerts.Remove(node);
                    return true;
                }
                node = node.Next;
            }
            return false;
        }
    }

    public bool TryAckAlert(string alertId, string ackedBy)
    {
        lock (_alertLock)
        {
            var found = _alerts.FirstOrDefault(a => a.AlertId == alertId);
            if (found is null)
            {
                return false;
            }

            if (!found.AckedBy.Contains(ackedBy, StringComparer.OrdinalIgnoreCase))
            {
                found.AckedBy.Add(ackedBy);
            }
            return true;
        }
    }

    public FleetSnapshotDto CreateSnapshot(IReadOnlySet<string>? excludePilotIds = null)
    {
        var pilots = _pilots.Values
            .Where(p => excludePilotIds is null || !excludePilotIds.Contains(p.PilotId))
            .Select(p => new PilotSnapshotDto(
                p.PilotId,
                p.Callsign,
                p.ConnectedAtMs,
                p.LastSeenMs,
                p.Position,
                p.Status,
                p.Profile))
            .ToArray();

        AlertDto[] alerts;
        lock (_alertLock)
        {
            alerts = _alerts.Select(a => a.ToDto()).ToArray();
        }

        var shards = _shards.GetSnapshot(excludePilotIds);
        var excludedIds = excludePilotIds is null ? GetExcludedPilotIds() : null;

        return new FleetSnapshotDto(pilots, alerts, shards, excludedIds, _freeTextViewersOnly);
    }

    private sealed class AlertRecord
    {
        public required string AlertId { get; init; }
        public required string Sender { get; init; }
        public required string Kind { get; init; }
        public required string Message { get; init; }
        public required string ShipName { get; init; }
        public long TimestampMs { get; init; }
        public List<string> AckedBy { get; } = [];

        public AlertDto ToDto() =>
            new(AlertId, Sender, Kind, Message, ShipName, TimestampMs, AckedBy.ToArray());
    }
}
