using System.Text.RegularExpressions;
using Orb.Server.WebSockets;

namespace Orb.Server.State;

/// <summary>
/// Tracks live Star Citizen game shards and assigns the lowest available letter (A, B, C, ..., Z, AA, ...)
/// and deterministic color index to each distinct region-qualified shard.
/// An assigned letter stays stable until all connected pilots on that shard leave, at which point it is released.
/// </summary>
public sealed partial class ShardTracker
{
    private readonly Lock _lock = new();
    private readonly Dictionary<string, ActiveShard> _byKey = new(StringComparer.Ordinal);
    private readonly Dictionary<string, string> _pilotToKey = new(StringComparer.Ordinal);
    private string? _targetShardKey;

    public bool UpdatePilotShard(string pilotId, string? rawShardId, string? rawShardName)
    {
        var canonical = Canonicalize(rawShardId, rawShardName);

        lock (_lock)
        {
            _pilotToKey.TryGetValue(pilotId, out var currentKey);

            if (canonical is null)
            {
                if (currentKey is null)
                {
                    return false;
                }

                RemovePilotLocked(pilotId, currentKey);
                return true;
            }

            if (string.Equals(currentKey, canonical.Value.Key, StringComparison.Ordinal))
            {
                var existing = _byKey[canonical.Value.Key];
                var metaChanged = false;
                if (string.IsNullOrEmpty(existing.ShardName) && !string.IsNullOrEmpty(canonical.Value.ShardName))
                {
                    existing.ShardName = canonical.Value.ShardName;
                    metaChanged = true;
                }
                if (string.IsNullOrEmpty(existing.Region) && !string.IsNullOrEmpty(canonical.Value.Region))
                {
                    existing.Region = canonical.Value.Region;
                    metaChanged = true;
                }
                return metaChanged;
            }

            if (currentKey is not null)
            {
                RemovePilotLocked(pilotId, currentKey);
            }

            if (!_byKey.TryGetValue(canonical.Value.Key, out var shard))
            {
                var slot = AllocateLowestSlotLocked();
                shard = new ActiveShard
                {
                    Key = canonical.Value.Key,
                    Slot = slot,
                    Label = IndexToLabel(slot),
                    Region = canonical.Value.Region,
                    ShardId = canonical.Value.ShardId,
                    ShardName = canonical.Value.ShardName
                };
                _byKey[canonical.Value.Key] = shard;
            }
            else
            {
                if (string.IsNullOrEmpty(shard.ShardName) && !string.IsNullOrEmpty(canonical.Value.ShardName))
                {
                    shard.ShardName = canonical.Value.ShardName;
                }
                if (string.IsNullOrEmpty(shard.Region) && !string.IsNullOrEmpty(canonical.Value.Region))
                {
                    shard.Region = canonical.Value.Region;
                }
            }

            shard.PilotIds.Add(pilotId);
            _pilotToKey[pilotId] = canonical.Value.Key;
            return true;
        }
    }

    public bool RemovePilot(string pilotId)
    {
        lock (_lock)
        {
            if (!_pilotToKey.TryGetValue(pilotId, out var currentKey))
            {
                return false;
            }

            RemovePilotLocked(pilotId, currentKey);
            return true;
        }
    }

    public bool SetTargetShard(string? shardKey)
    {
        lock (_lock)
        {
            if (string.IsNullOrWhiteSpace(shardKey))
            {
                if (_targetShardKey is null) return false;
                _targetShardKey = null;
                return true;
            }

            if (!_byKey.ContainsKey(shardKey))
            {
                return false;
            }

            if (string.Equals(_targetShardKey, shardKey, StringComparison.Ordinal))
            {
                return false;
            }

            _targetShardKey = shardKey;
            return true;
        }
    }

    public readonly record struct PilotShardStatus(
        string CurrentLabel,
        string CurrentRegion,
        string TargetLabel,
        string TargetRegion,
        bool OnTargetShard,
        IReadOnlyList<string> TargetPilotIds);

    public PilotShardStatus GetPilotShardStatus(string pilotId)
    {
        lock (_lock)
        {
            ActiveShard? current = null;
            if (_pilotToKey.TryGetValue(pilotId, out var curKey))
            {
                _byKey.TryGetValue(curKey, out current);
            }

            ActiveShard? target = null;
            if (_targetShardKey is not null)
            {
                _byKey.TryGetValue(_targetShardKey, out target);
            }

            var onTarget = target is null
                || (current is not null && string.Equals(current.Key, target.Key, StringComparison.Ordinal));

            IReadOnlyList<string> targetPilots = target is null || onTarget
                ? []
                : target.PilotIds
                    .Where(id => !string.Equals(id, pilotId, StringComparison.Ordinal))
                    .OrderBy(id => id, StringComparer.Ordinal)
                    .ToArray();

            return new PilotShardStatus(
                CurrentLabel: current?.Label ?? string.Empty,
                CurrentRegion: current?.Region ?? string.Empty,
                TargetLabel: target?.Label ?? string.Empty,
                TargetRegion: target?.Region ?? string.Empty,
                OnTargetShard: onTarget,
                TargetPilotIds: targetPilots);
        }
    }

    public IReadOnlyList<ShardDto> GetSnapshot(IReadOnlySet<string>? excludePilotIds = null)
    {
        lock (_lock)
        {
            if (_byKey.Count == 0)
            {
                return [];
            }

            var result = new List<ShardDto>(_byKey.Count);
            foreach (var shard in _byKey.Values.OrderBy(s => s.Slot))
            {
                var pilots = excludePilotIds is null
                    ? shard.PilotIds.OrderBy(p => p, StringComparer.Ordinal).ToArray()
                    : shard.PilotIds.Where(p => !excludePilotIds.Contains(p)).OrderBy(p => p, StringComparer.Ordinal).ToArray();

                if (excludePilotIds is not null && pilots.Length == 0)
                {
                    continue;
                }

                result.Add(new ShardDto(
                    shard.Key,
                    shard.Label,
                    shard.Slot,
                    shard.Region,
                    shard.ShardId,
                    shard.ShardName,
                    pilots,
                    IsTarget: string.Equals(_targetShardKey, shard.Key, StringComparison.Ordinal)));
            }

            return result;
        }
    }

    private void RemovePilotLocked(string pilotId, string key)
    {
        _pilotToKey.Remove(pilotId);
        if (_byKey.TryGetValue(key, out var shard))
        {
            shard.PilotIds.Remove(pilotId);
            if (shard.PilotIds.Count == 0)
            {
                _byKey.Remove(key);
                if (string.Equals(_targetShardKey, key, StringComparison.Ordinal))
                {
                    _targetShardKey = null;
                }
            }
        }
    }

    private int AllocateLowestSlotLocked()
    {
        var used = new HashSet<int>(_byKey.Values.Select(s => s.Slot));
        var slot = 0;
        while (used.Contains(slot))
        {
            slot++;
        }
        return slot;
    }

    /// <summary>Converts 0 -> "A", 1 -> "B", ..., 25 -> "Z", 26 -> "AA", etc.</summary>
    public static string IndexToLabel(int index)
    {
        ArgumentOutOfRangeException.ThrowIfNegative(index);
        var chars = new Stack<char>();
        var n = index;
        while (true)
        {
            chars.Push((char)('A' + (n % 26)));
            n = (n / 26) - 1;
            if (n < 0)
            {
                break;
            }
        }
        return new string(chars.ToArray());
    }

    public readonly record struct CanonicalShard(string Key, string? Region, string? ShardId, string? ShardName);

    /// <summary>
    /// Normalizes raw Star Citizen shard_id and shard_name into a region-qualified canonical key.
    /// Ensures e.g. US shard 01 and EU shard 01 never collide.
    /// </summary>
    public static CanonicalShard? Canonicalize(string? rawShardId, string? rawShardName)
    {
        var shardId = string.IsNullOrWhiteSpace(rawShardId) ? null : rawShardId.Trim();
        var shardName = string.IsNullOrWhiteSpace(rawShardName) ? null : rawShardName.Trim();

        if (shardId is null && shardName is null)
        {
            return null;
        }

        var idRegion = shardId is not null ? DetectRegion(shardId) : null;
        var nameRegion = shardName is not null ? DetectRegion(shardName) : null;
        var region = idRegion ?? nameRegion;

        string key;
        if (shardId is not null)
        {
            var normId = shardId.ToLowerInvariant();
            // If shard_id itself does not embed a region token, qualify it with the region from shard_name.
            key = idRegion is null && region is not null
                ? $"{region.ToLowerInvariant()}:{normId}"
                : normId;
        }
        else
        {
            key = shardName!.ToLowerInvariant();
        }

        return new CanonicalShard(key, region, shardId, shardName);
    }

    /// <summary>
    /// Detects Star Citizen / AWS region tags from shard IDs or names
    /// (e.g. pub_use1b_..., pub_euw1b_..., pub_aps1a_..., pub_apse2_..., US-01, EU-01, AUS-01, ASIA-01).
    /// </summary>
    public static string? DetectRegion(string value)
    {
        var lower = value.ToLowerInvariant();

        // Check specific AWS / CIG datacenter codes first
        if (UsAwsRegex().IsMatch(lower))
        {
            return "US";
        }
        if (EuAwsRegex().IsMatch(lower))
        {
            return "EU";
        }
        if (AusAwsRegex().IsMatch(lower))
        {
            return "AUS";
        }
        if (AsiaAwsRegex().IsMatch(lower))
        {
            return "ASIA";
        }

        // Fallback: token-bounded region names (US-01, EU_01, AUS 01, ASIA-02)
        if (UsTokenRegex().IsMatch(lower))
        {
            return "US";
        }
        if (EuTokenRegex().IsMatch(lower))
        {
            return "EU";
        }
        if (AusTokenRegex().IsMatch(lower))
        {
            return "AUS";
        }
        if (AsiaTokenRegex().IsMatch(lower))
        {
            return "ASIA";
        }

        return null;
    }

    [GeneratedRegex(@"(?:^|[_\-\s])(?:use[12][a-z]?|usw[12][a-z]?|us-east-\d+|us-west-\d+)(?:$|[_\-\s\d])")]
    private static partial Regex UsAwsRegex();

    [GeneratedRegex(@"(?:^|[_\-\s])(?:euw[123][a-z]?|euc[12][a-z]?|eun[12][a-z]?|eu-west-\d+|eu-central-\d+)(?:$|[_\-\s\d])")]
    private static partial Regex EuAwsRegex();

    [GeneratedRegex(@"(?:^|[_\-\s])(?:apse2[a-z]?|aps2[a-z]?|ap-southeast-2)(?:$|[_\-\s\d])")]
    private static partial Regex AusAwsRegex();

    [GeneratedRegex(@"(?:^|[_\-\s])(?:apse1[a-z]?|aps1[a-z]?|apne[123][a-z]?|ap-southeast-1|ap-northeast-\d+)(?:$|[_\-\s\d])")]
    private static partial Regex AsiaAwsRegex();

    [GeneratedRegex(@"(?:^|[_\-\s])(?:us|usa|na)(?:$|[_\-\s\d])")]
    private static partial Regex UsTokenRegex();

    [GeneratedRegex(@"(?:^|[_\-\s])(?:eu|eur|europe)(?:$|[_\-\s\d])")]
    private static partial Regex EuTokenRegex();

    [GeneratedRegex(@"(?:^|[_\-\s])(?:aus|oce|anz)(?:$|[_\-\s\d])")]
    private static partial Regex AusTokenRegex();

    [GeneratedRegex(@"(?:^|[_\-\s])(?:asia|ap|apac)(?:$|[_\-\s\d])")]
    private static partial Regex AsiaTokenRegex();

    private sealed class ActiveShard
    {
        public required string Key { get; init; }
        public required int Slot { get; init; }
        public required string Label { get; init; }
        public string? Region { get; set; }
        public string? ShardId { get; init; }
        public string? ShardName { get; set; }
        public HashSet<string> PilotIds { get; } = new(StringComparer.Ordinal);
    }
}
