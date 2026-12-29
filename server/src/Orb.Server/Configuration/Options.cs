using System.Reflection;

namespace Orb.Server.Configuration;

public sealed class ServerOptions
{
    public const string SectionName = "Server";

    public static string AppVersion { get; } = ResolveAppVersion();

    private static string ResolveAppVersion()
    {
        var raw = typeof(ServerOptions).Assembly
            .GetCustomAttribute<AssemblyInformationalVersionAttribute>()
            ?.InformationalVersion;
        if (string.IsNullOrWhiteSpace(raw))
        {
            return "dev";
        }
        var plus = raw.IndexOf('+');
        var clean = (plus >= 0 ? raw[..plus] : raw).Trim();
        return string.IsNullOrEmpty(clean) || clean == "1.0.0" ? "dev" : clean;
    }

    public int HttpPort { get; set; } = 8080;
    public int GrpcPort { get; set; } = 5001;
    public string? PublicGrpcAddress { get; set; }
    public string? TlsCertificatePath { get; set; }
    public string? TlsCertificatePassword { get; set; }
    public bool UseDevCertificateForGrpc { get; set; } = false;
    public bool AllowPlaintextGrpcBehindProxy { get; set; } = false;
    public string TrustedProxies { get; set; } = string.Empty;
    public string[] AllowedOrigins { get; set; } = ["http://localhost:5173"];

    /// <summary>
    /// Normalizes <see cref="PublicGrpcAddress"/> for exposure to the frontend.
    /// Accepts a full URL (with port or path), a bare port (e.g. ":8443" or "8443"),
    /// or a bare path for Nginx-proxied setups (e.g. "/grpc").
    /// </summary>
    public static string NormalizePublicGrpcAddress(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw))
        {
            return string.Empty;
        }

        var trimmed = raw.Trim();

        if (trimmed.StartsWith("http://", StringComparison.OrdinalIgnoreCase)
            || trimmed.StartsWith("https://", StringComparison.OrdinalIgnoreCase)
            || trimmed.StartsWith("ws://", StringComparison.OrdinalIgnoreCase)
            || trimmed.StartsWith("wss://", StringComparison.OrdinalIgnoreCase))
        {
            return Uri.TryCreate(trimmed, UriKind.Absolute, out _)
                ? trimmed.TrimEnd('/')
                : string.Empty;
        }

        if (trimmed.StartsWith("//", StringComparison.Ordinal))
        {
            return string.Empty;
        }

        if (trimmed.StartsWith('/'))
        {
            return trimmed.TrimEnd('/');
        }

        var portCandidate = trimmed.StartsWith(':') ? trimmed[1..] : trimmed;
        if (int.TryParse(portCandidate, out var port) && port is >= 1 and <= 65535)
        {
            return $":{port}";
        }

        return trimmed.TrimEnd('/');
    }
}

public sealed class AuthOptions
{
    public const string SectionName = "Auth";

    public string FrontendBaseUrl { get; set; } = "http://localhost:5173";
    public int TokenCacheSeconds { get; set; } = 60;
    /// <summary>Relay tokens stop working this many days after the user's last web login; 0 turns this off.</summary>
    public int MaxDaysSinceLogin { get; set; } = 30;
    public DiscordAuthOptions Discord { get; set; } = new();
    public ExternalOAuthOptions External { get; set; } = new();
}

public sealed class DiscordAuthOptions
{
    public bool Enabled { get; set; } = true;
    public string ClientId { get; set; } = string.Empty;
    public string ClientSecret { get; set; } = string.Empty;
    public string RedirectUri { get; set; } = "http://localhost:8080/api/auth/callback/discord";
    public string GuildId { get; set; } = string.Empty;

    /// <summary>Login is configured but not limited to one Discord server.</summary>
    public bool AcceptsAnyAccount =>
        Enabled && !string.IsNullOrWhiteSpace(ClientId) && string.IsNullOrWhiteSpace(GuildId);
    public string VerifiedRoleId { get; set; } = string.Empty;
    public string AdminRoleId { get; set; } = string.Empty;
}

public sealed class ExternalOAuthOptions
{
    public bool Enabled { get; set; } = false;
    public string Name { get; set; } = "SSO";
    public string ProviderKey { get; set; } = "External";
    public string AuthorizeUrl { get; set; } = string.Empty;
    public string TokenUrl { get; set; } = string.Empty;
    public string UserInfoUrl { get; set; } = string.Empty;
    public string ClientId { get; set; } = string.Empty;
    public string ClientSecret { get; set; } = string.Empty;
    public string RedirectUri { get; set; } = "http://localhost:8080/api/auth/callback/external";
    public string Scopes { get; set; } = "openid profile email";

    // Configurable claim mappings for OIDC / generic OAuth2 providers
    public string SubjectClaim { get; set; } = "sub";
    public string CallsignClaim { get; set; } = "preferred_username";
    public string UsernameClaim { get; set; } = "preferred_username";
    public string AvatarClaim { get; set; } = "picture";
    public string RolesClaim { get; set; } = "roles";
    public string VerifiedRoleValue { get; set; } = string.Empty;
    public string AdminRoleValue { get; set; } = string.Empty;

    /// <summary>Confirms that everyone the provider signs in may use this server.</summary>
    public bool AllowAnyAccount { get; set; } = false;

    /// <summary>Login is not limited to one role, and nobody confirmed that this is intended.</summary>
    public bool AcceptsAnyAccount =>
        Enabled && string.IsNullOrWhiteSpace(VerifiedRoleValue) && !AllowAnyAccount;
}

public sealed class RecordingOptions
{
    public const string SectionName = "Recording";

    public string StoragePath { get; set; } = "./recordings";
    public int ChunkDurationSeconds { get; set; } = 10;
    public long LowDiskSpaceCompressThresholdBytes { get; set; } = 2L * 1024 * 1024 * 1024; // 2 GiB
    public long MinFreeDiskSpaceBytes { get; set; } = 512L * 1024 * 1024; // 512 MiB
    public int ChannelCapacity { get; set; } = 16384;
}

public sealed class LegalOptions
{
    public const string SectionName = "Legal";

    public string DataControllerName { get; set; } = string.Empty;
    public string DataControllerContact { get; set; } = string.Empty;
    public string DataLocation { get; set; } = string.Empty;
    public string SupervisoryAuthority { get; set; } = string.Empty;
    public string DeletionRequestUrl { get; set; } = string.Empty;
    public string RetentionSummary { get; set; } = string.Empty;
    /// <summary>Legacy JSON path imported once into the database if no row exists yet.</summary>
    public string SettingsFilePath { get; set; } = "legal-settings.json";
}
