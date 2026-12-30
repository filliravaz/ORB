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
}

public sealed class FleetStateStore
{
    private const int MaxAlerts = 50;

    private readonly ConcurrentDictionary<string, PilotState> _pilots = new();
    private readonly Lock _alertLock = new();
    private readonly LinkedList<AlertRecord> _alerts = new();

    public int OnlinePilotCount => _pilots.Count;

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

    public void UpdateStatus(string pilotId, StatusDto status, long tsMs)
    {
        if (_pilots.TryGetValue(pilotId, out var pilot))
        {
            if (!string.IsNullOrWhiteSpace(status.Callsign))
            {
                pilot.Callsign = status.Callsign;
            }
            pilot.Status = status;
            pilot.LastSeenMs = tsMs;
        }
    }

    public bool RemovePilotIfConnection(string pilotId, Guid connectionId, out PilotState? removed)
    {
        if (_pilots.TryGetValue(pilotId, out var existing)
            && existing.ConnectionId == connectionId
            && _pilots.TryRemove(KeyValuePair.Create(pilotId, existing)))
        {
            removed = existing;
            return true;
        }

        removed = null;
        return false;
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

    public bool TryDismissAlert(string alertId)
    {
        lock (_alertLock)
        {
            var node = _alerts.First;
            while (node is not null)
            {
                if (node.Value.AlertId == alertId)
                {
                    _alerts.Remove(node);
                    return true;
                }
                node = node.Next;
            }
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

    public FleetSnapshotDto CreateSnapshot()
    {
        var pilots = _pilots.Values
            .Select(p => new PilotSnapshotDto(
                p.PilotId,
                p.Callsign,
                p.ConnectedAtMs,
                p.LastSeenMs,
                p.Position,
                p.Status))
            .ToArray();

        AlertDto[] alerts;
        lock (_alertLock)
        {
            alerts = _alerts.Select(a => a.ToDto()).ToArray();
        }

        return new FleetSnapshotDto(pilots, alerts);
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
