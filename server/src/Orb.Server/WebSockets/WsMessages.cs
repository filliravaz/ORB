using System.Text.Json;
using System.Text.Json.Serialization;
using Orb.Server.Data.Entities;

namespace Orb.Server.WebSockets;

public static class WsJson
{
    public static readonly JsonSerializerOptions Options = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
        Converters = { new JsonStringEnumConverter(JsonNamingPolicy.CamelCase) }
    };

    public static string Serialize<T>(T value) => JsonSerializer.Serialize(value, Options);
}

public sealed record WsEnvelope(
    string Type,
    long Ts,
    string? PilotId = null,
    object? Data = null);

public sealed record Vec3Dto(double X, double Y, double Z);

public sealed record Direction3Dto(
    float X,
    float Y,
    float Z,
    float HeadingDeg,
    float PitchDeg,
    float RollDeg);

public sealed record PositionDto(
    string Callsign,
    Vec3Dto? Coords,
    string ReferenceFrame,
    Direction3Dto? AimDirection,
    float Altitude,
    float RadarAltitude,
    float Speed,
    bool IsLanded);

public sealed record ActorHealthDto(
    float Health,
    float Oxygen,
    string? Head,
    string? Torso,
    string? LeftArm,
    string? RightArm,
    string? LeftLeg,
    string? RightLeg);

public sealed record ShipHealthDto(
    float Hull,
    float? Armor,
    float ShieldLevel,
    IReadOnlyList<float> ShieldFaces);

public sealed record AnnunciatorsDto(
    bool RadarLock,
    bool MissileLock,
    bool MissileIncoming,
    string Pwr,
    string Wpn,
    string Thr,
    string Shld,
    string Cool,
    string Qdrv,
    string Radr,
    string Prox,
    string Hit,
    string Misl);

public sealed record AmmoDto(
    string Overall,
    string Guns,
    string Missiles,
    string Torpedoes,
    string Bombs,
    uint DecoyCount,
    uint NoiseCount);

public sealed record FuelDto(
    float Hydrogen,
    float? Quantum,
    float BoostReserves);

public sealed record StatusDto(
    string Callsign,
    string ShipName,
    string ShipClass,
    string MasterMode,
    bool QdrvSpooled,
    string Locomotion,
    string CrewRole,
    uint CrimeStat,
    string Location,
    long UecBalance,
    ActorHealthDto? ActorHealth,
    ShipHealthDto? ShipHealth,
    AnnunciatorsDto? Annunciators,
    AmmoDto? Ammo,
    FuelDto? Fuel,
    IReadOnlyDictionary<string, string>? Extra,
    string? ShardId = null,
    string? ShardName = null);

public sealed record DiscreteEventDto(
    string Callsign,
    string Kind,
    string Detail);

public sealed record ProfileDecisionDto(
    string Callsign,
    long Revision,
    bool Approved);

public sealed record AlertDto(
    string AlertId,
    string Sender,
    string Kind,
    string Message,
    string ShipName,
    long TimestampMs,
    IReadOnlyList<string> AckedBy);

public sealed record AlertAckDto(
    string AlertId,
    string AckedBy,
    long TimestampMs);

public sealed record PilotSnapshotDto(
    string PilotId,
    string Callsign,
    long ConnectedAtMs,
    long LastSeenMs,
    PositionDto? Position,
    StatusDto? Status,
    FeedProfileDto? Profile = null);

public sealed record ShardDto(
    string Key,
    string Label,
    int ColorIndex,
    string? Region,
    string? ShardId,
    string? ShardName,
    IReadOnlyList<string> PilotIds,
    bool IsTarget = false);

public sealed record ExcludedPilotDto(
    string PilotId,
    string Callsign);

public sealed record FleetSnapshotDto(
    IReadOnlyList<PilotSnapshotDto> Pilots,
    IReadOnlyList<AlertDto> Alerts,
    IReadOnlyList<ShardDto>? Shards = null,
    IReadOnlyList<string>? ExcludedPilotIds = null,
    bool FreeTextViewersOnly = false);

public sealed record PilotPresenceDto(
    string Callsign,
    int OnlinePilots);

public sealed record SelfPresenceDto(
    string Callsign);

/// <summary>What the pilot's client is told to send, so a switched-off feed is not mistaken for a fault.</summary>
public sealed record FeedProfileDto(
    float PositionHz,
    float StatusHz,
    IReadOnlyList<string> DisabledFields,
    IReadOnlyList<string> DisabledCategories)
{
    public static FeedProfileDto From(PilotProfile profile) =>
        new(profile.PositionHz, profile.StatusHz, profile.DisabledFields, profile.DisabledCategories);
}

public sealed record SelfTelemetrySnapshotDto(
    PilotSnapshotDto? Pilot,
    FeedProfileDto Profile);

public sealed record ReplayTickDto(
    long OffsetMs,
    long DurationMs,
    double Speed,
    bool Playing);
