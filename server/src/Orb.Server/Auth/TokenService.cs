using System.Security.Cryptography;
using System.Text;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Options;
using Orb.Server.Configuration;
using Orb.Server.Data;
using Orb.Server.Data.Entities;

namespace Orb.Server.Auth;

public sealed record ValidatedRelayToken(
    Guid TokenId,
    Guid UserId,
    string Callsign,
    UserRole Role,
    bool CanViewTelemetry = false,
    DateTimeOffset? ExpiresAt = null);

public sealed record CreatedRelayToken(
    Guid TokenId,
    string Label,
    string TokenPrefix,
    string RawToken,
    DateTimeOffset CreatedAt,
    DateTimeOffset? ExpiresAt);

public sealed record RelayTokenSummary(
    Guid Id,
    string Label,
    string TokenPrefix,
    DateTimeOffset CreatedAt,
    DateTimeOffset? LastUsedAt,
    DateTimeOffset? ExpiresAt,
    DateTimeOffset? RevokedAt);

public interface ITokenService
{
    Task<CreatedRelayToken> CreateTokenAsync(
        Guid userId,
        string label,
        DateTimeOffset? expiresAt = null,
        CancellationToken ct = default);

    Task<IReadOnlyList<RelayTokenSummary>> ListUserTokensAsync(Guid userId, CancellationToken ct = default);

    Task<bool> RevokeTokenAsync(Guid userId, Guid tokenId, CancellationToken ct = default);

    Task<ValidatedRelayToken?> ValidateBearerTokenAsync(string rawToken, CancellationToken ct = default);

    /// <summary>Drops cached validations, so a changed or revoked user is re-read from the database.</summary>
    Task ForgetUserAsync(Guid userId, CancellationToken ct = default);

    string IssueWsTicket(Guid userId, string callsign, UserRole role, bool canViewTelemetry = false);

    ValidatedRelayToken? ConsumeWsTicket(string ticket);

    string IssueSelfWsTicket(Guid userId, string callsign);

    ValidatedRelayToken? ConsumeSelfWsTicket(string ticket);
}

public sealed class TokenService(
    IServiceScopeFactory scopeFactory,
    IMemoryCache cache,
    IOptions<AuthOptions> authOptions) : ITokenService
{
    private const string TokenPrefixMarker = "orb_live_";
    private const string CacheKeyPrefix = "relay_tok:";
    private const string WsTicketPrefix = "ws_ticket:";
    private const string SelfWsTicketPrefix = "self_ws_ticket:";

    public async Task<CreatedRelayToken> CreateTokenAsync(
        Guid userId,
        string label,
        DateTimeOffset? expiresAt = null,
        CancellationToken ct = default)
    {
        var randomBytes = RandomNumberGenerator.GetBytes(32);
        var encoded = Base64UrlEncode(randomBytes);
        var rawToken = $"{TokenPrefixMarker}{encoded}";
        var hash = ComputeSha256Hex(rawToken);
        var prefix = rawToken[..Math.Min(16, rawToken.Length)];

        var normalizedLabel = string.IsNullOrWhiteSpace(label) ? "Default" : label.Trim();
        if (normalizedLabel.Length > 128)
        {
            normalizedLabel = normalizedLabel[..128];
        }

        using var scope = scopeFactory.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<OrbDbContext>();

        var entity = new RelayToken
        {
            UserId = userId,
            Label = normalizedLabel,
            TokenPrefix = prefix,
            TokenHash = hash,
            CreatedAt = DateTimeOffset.UtcNow,
            ExpiresAt = expiresAt?.ToUniversalTime() // PostgreSQL only accepts UTC
        };

        db.RelayTokens.Add(entity);
        await db.SaveChangesAsync(ct);

        return new CreatedRelayToken(
            entity.Id,
            entity.Label,
            entity.TokenPrefix,
            rawToken,
            entity.CreatedAt,
            entity.ExpiresAt);
    }

    public async Task<IReadOnlyList<RelayTokenSummary>> ListUserTokensAsync(Guid userId, CancellationToken ct = default)
    {
        using var scope = scopeFactory.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<OrbDbContext>();

        return await db.RelayTokens
            .AsNoTracking()
            .Where(t => t.UserId == userId)
            .OrderByDescending(t => t.CreatedAt)
            .Select(t => new RelayTokenSummary(
                t.Id,
                t.Label,
                t.TokenPrefix,
                t.CreatedAt,
                t.LastUsedAt,
                t.ExpiresAt,
                t.RevokedAt))
            .ToListAsync(ct);
    }

    public async Task<bool> RevokeTokenAsync(Guid userId, Guid tokenId, CancellationToken ct = default)
    {
        using var scope = scopeFactory.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<OrbDbContext>();

        var token = await db.RelayTokens
            .FirstOrDefaultAsync(t => t.Id == tokenId && t.UserId == userId, ct);

        if (token is null)
        {
            return false;
        }

        token.RevokedAt = DateTimeOffset.UtcNow;
        await db.SaveChangesAsync(ct);

        cache.Remove($"{CacheKeyPrefix}{token.TokenHash}");
        return true;
    }

    public async Task<ValidatedRelayToken?> ValidateBearerTokenAsync(string rawToken, CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(rawToken))
        {
            return null;
        }

        var hash = ComputeSha256Hex(rawToken.Trim());
        var cacheKey = $"{CacheKeyPrefix}{hash}";

        if (cache.TryGetValue(cacheKey, out ValidatedRelayToken? cached))
        {
            return cached;
        }

        using var scope = scopeFactory.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<OrbDbContext>();
        var now = DateTimeOffset.UtcNow;

        var entity = await db.RelayTokens
            .Include(t => t.User)
            .FirstOrDefaultAsync(t => t.TokenHash == hash, ct);

        if (entity is null || !entity.IsActive(now) || !entity.User.IsVerified)
        {
            return null;
        }

        // Membership is only checked at web login, so someone who left keeps a working token until this runs out.
        var maxDays = authOptions.Value.MaxDaysSinceLogin;
        if (maxDays > 0 && (now - (entity.User.LastLoginAt ?? entity.User.CreatedAt)).TotalDays > maxDays)
        {
            return null;
        }

        entity.LastUsedAt = now;
        await db.SaveChangesAsync(ct);

        var validated = new ValidatedRelayToken(
            entity.Id,
            entity.UserId,
            entity.User.Callsign,
            entity.User.Role,
            ExpiresAt: entity.ExpiresAt);

        var cacheUntil = now.AddSeconds(Math.Max(5, authOptions.Value.TokenCacheSeconds));
        cache.Set(cacheKey, validated, entity.ExpiresAt < cacheUntil ? entity.ExpiresAt.Value : cacheUntil);

        return validated;
    }

    public async Task ForgetUserAsync(Guid userId, CancellationToken ct = default)
    {
        using var scope = scopeFactory.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<OrbDbContext>();
        var hashes = await db.RelayTokens.Where(t => t.UserId == userId).Select(t => t.TokenHash).ToListAsync(ct);
        foreach (var hash in hashes)
        {
            cache.Remove($"{CacheKeyPrefix}{hash}");
        }
    }

    public string IssueWsTicket(Guid userId, string callsign, UserRole role, bool canViewTelemetry = false)
    {
        var ticket = Base64UrlEncode(RandomNumberGenerator.GetBytes(24));
        var value = new ValidatedRelayToken(Guid.Empty, userId, callsign, role, canViewTelemetry || role == UserRole.Admin);
        cache.Set($"{WsTicketPrefix}{ticket}", value, TimeSpan.FromSeconds(30));
        return ticket;
    }

    public ValidatedRelayToken? ConsumeWsTicket(string ticket)
    {
        if (string.IsNullOrWhiteSpace(ticket))
        {
            return null;
        }

        var key = $"{WsTicketPrefix}{ticket}";
        if (cache.TryGetValue(key, out ValidatedRelayToken? value))
        {
            cache.Remove(key);
            return value;
        }

        return null;
    }

    public string IssueSelfWsTicket(Guid userId, string callsign)
    {
        var ticket = Base64UrlEncode(RandomNumberGenerator.GetBytes(24));
        var value = new ValidatedRelayToken(Guid.Empty, userId, callsign, UserRole.Member, CanViewTelemetry: false);
        cache.Set($"{SelfWsTicketPrefix}{ticket}", value, TimeSpan.FromSeconds(30));
        return ticket;
    }

    public ValidatedRelayToken? ConsumeSelfWsTicket(string ticket)
    {
        if (string.IsNullOrWhiteSpace(ticket))
        {
            return null;
        }

        var key = $"{SelfWsTicketPrefix}{ticket}";
        if (cache.TryGetValue(key, out ValidatedRelayToken? value))
        {
            cache.Remove(key);
            return value;
        }

        return null;
    }

    public static string ComputeSha256Hex(string input)
    {
        var bytes = SHA256.HashData(Encoding.UTF8.GetBytes(input));
        return Convert.ToHexString(bytes).ToLowerInvariant();
    }

    private static string Base64UrlEncode(byte[] bytes) =>
        Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');
}
