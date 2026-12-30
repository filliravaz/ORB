namespace Orb.Server.Data.Entities;

public enum UserRole
{
    Member = 0,
    Admin = 1
}

public sealed class User
{
    public Guid Id { get; set; } = Guid.NewGuid();
    public string Callsign { get; set; } = string.Empty;
    public string? AvatarUrl { get; set; }
    public UserRole Role { get; set; } = UserRole.Member;
    public bool IsVerified { get; set; }
    public bool CanViewTelemetry { get; set; }
    public bool IsMuted { get; set; }
    public bool IsSsoAdmin { get; set; }
    public DateTimeOffset CreatedAt { get; set; } = DateTimeOffset.UtcNow;
    public DateTimeOffset UpdatedAt { get; set; } = DateTimeOffset.UtcNow;
    public DateTimeOffset? LastLoginAt { get; set; }

    public ICollection<ExternalIdentity> ExternalIdentities { get; set; } = [];
    public ICollection<RelayToken> RelayTokens { get; set; } = [];
}

public sealed class ExternalIdentity
{
    public Guid Id { get; set; } = Guid.NewGuid();
    public Guid UserId { get; set; }
    public User User { get; set; } = null!;

    /// <summary>e.g. "Discord", or future OAuth/OIDC provider name.</summary>
    public string Provider { get; set; } = string.Empty;
    public string ProviderSubjectId { get; set; } = string.Empty;
    public string? Username { get; set; }
    public DateTimeOffset LinkedAt { get; set; } = DateTimeOffset.UtcNow;
}

public sealed class RelayToken
{
    public Guid Id { get; set; } = Guid.NewGuid();
    public Guid UserId { get; set; }
    public User User { get; set; } = null!;

    public string Label { get; set; } = "Default";
    /// <summary>First 12 characters of the raw token for UI identification.</summary>
    public string TokenPrefix { get; set; } = string.Empty;
    /// <summary>Hex-encoded SHA-256 hash of the raw bearer token.</summary>
    public string TokenHash { get; set; } = string.Empty;

    public DateTimeOffset CreatedAt { get; set; } = DateTimeOffset.UtcNow;
    public DateTimeOffset? LastUsedAt { get; set; }
    public DateTimeOffset? ExpiresAt { get; set; }
    public DateTimeOffset? RevokedAt { get; set; }

    public bool IsActive(DateTimeOffset now) =>
        RevokedAt is null && (ExpiresAt is null || ExpiresAt > now);
}

public sealed class PilotProfile
{
    public Guid UserId { get; set; }
    public User User { get; set; } = null!;
    public long Revision { get; set; } = 1;
    public float PositionHz { get; set; } = 5f;
    public float StatusHz { get; set; } = 5f;
    public List<string> DisabledFields { get; set; } = [];
    public List<string> DisabledCategories { get; set; } = [];
}

public enum RecordingStatus
{
    Recording = 0,
    Finalizing = 1,
    Completed = 2,
    Failed = 3
}

public sealed class RecordingSession
{
    public Guid Id { get; set; } = Guid.NewGuid();
    public string Name { get; set; } = string.Empty;
    public Guid? StartedByUserId { get; set; }
    public RecordingStatus Status { get; set; } = RecordingStatus.Recording;

    public DateTimeOffset StartedAt { get; set; } = DateTimeOffset.UtcNow;
    public DateTimeOffset? EndedAt { get; set; }
    public long DurationMs { get; set; }
    public int PeakPilotCount { get; set; }
    public long FrameCount { get; set; }
    public long DroppedFrameCount { get; set; }
    public long FileSizeBytes { get; set; }
    public string StorageRelativePath { get; set; } = string.Empty;
    public string? ErrorMessage { get; set; }
}

public sealed class LegalSettings
{
    public int Id { get; set; } = 1;
    public string DataControllerName { get; set; } = string.Empty;
    public string DataControllerContact { get; set; } = string.Empty;
    public string DataLocation { get; set; } = string.Empty;
    public string SupervisoryAuthority { get; set; } = string.Empty;
    public string DeletionRequestUrl { get; set; } = string.Empty;
    public string RetentionSummary { get; set; } = string.Empty;
    public DateTimeOffset UpdatedAt { get; set; } = DateTimeOffset.UtcNow;
}
