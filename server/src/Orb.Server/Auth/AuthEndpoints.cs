using System.Security.Claims;
using System.Security.Cryptography;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Options;
using Orb.Server.Configuration;
using Orb.Server.Data;
using Orb.Server.Data.Entities;
using Orb.Server.Grpc;
using Orb.Server.State;

namespace Orb.Server.Auth;

public static class AuthEndpoints
{
    public static void MapAuthEndpoints(this WebApplication app)
    {
        var authGroup = app.MapGroup("/api/auth").RequireRateLimiting("auth");

        authGroup.MapGet("/providers", (IOptions<AuthOptions> authOptions) =>
        {
            var opts = authOptions.Value;
            var providers = new List<object>();

            if (opts.Discord.Enabled)
            {
                providers.Add(new
                {
                    id = "discord",
                    name = "Discord",
                    loginUrl = "/api/auth/login/discord"
                });
            }

            if (opts.External.Enabled)
            {
                providers.Add(new
                {
                    id = "external",
                    name = string.IsNullOrWhiteSpace(opts.External.Name) ? "SSO" : opts.External.Name.Trim(),
                    loginUrl = "/api/auth/login/external"
                });
            }

            return Results.Ok(providers);
        });

        authGroup.MapGet("/login", (
            IOptions<AuthOptions> authOptions,
            DiscordAuthProvider discordProvider,
            ExternalOAuthProvider externalProvider,
            IMemoryCache cache) =>
        {
            var opts = authOptions.Value;
            var (providerId, provider) = opts.Discord.Enabled
                ? ("discord", (IExternalAuthProvider)discordProvider)
                : opts.External.Enabled
                    ? ("external", (IExternalAuthProvider)externalProvider)
                    : (string.Empty, null);

            if (provider is null)
            {
                return Results.Json(
                    new { error = "No OAuth login providers are currently enabled." },
                    statusCode: StatusCodes.Status503ServiceUnavailable);
            }

            var state = Convert.ToHexString(RandomNumberGenerator.GetBytes(16));
            cache.Set($"oauth_state:{state}", providerId, TimeSpan.FromMinutes(10));
            return Results.Redirect(provider.BuildAuthorizationUrl(state));
        });

        authGroup.MapGet("/login/{providerId}", (
            string providerId,
            IOptions<AuthOptions> authOptions,
            DiscordAuthProvider discordProvider,
            ExternalOAuthProvider externalProvider,
            IMemoryCache cache) =>
        {
            var normalizedId = providerId.Trim().ToLowerInvariant();
            var provider = ResolveProvider(normalizedId, authOptions.Value, discordProvider, externalProvider);
            if (provider is null)
            {
                return Results.NotFound(new { error = $"Auth provider '{providerId}' is not enabled." });
            }

            var state = Convert.ToHexString(RandomNumberGenerator.GetBytes(16));
            cache.Set($"oauth_state:{state}", normalizedId, TimeSpan.FromMinutes(10));
            return Results.Redirect(provider.BuildAuthorizationUrl(state));
        });

        authGroup.MapGet("/callback/{providerId}", async (
            string providerId,
            string? code,
            string? state,
            HttpContext httpContext,
            DiscordAuthProvider discordProvider,
            ExternalOAuthProvider externalProvider,
            IMemoryCache cache,
            OrbDbContext db,
            IOptions<AuthOptions> authOptions,
            CancellationToken ct) =>
        {
            var normalizedId = providerId.Trim().ToLowerInvariant();
            var provider = ResolveProvider(normalizedId, authOptions.Value, discordProvider, externalProvider);
            if (provider is null)
            {
                return Results.NotFound(new { error = $"Auth provider '{providerId}' is not enabled." });
            }

            if (string.IsNullOrWhiteSpace(code) || string.IsNullOrWhiteSpace(state))
            {
                return Results.BadRequest(new { error = "Missing code or state parameter." });
            }

            if (!cache.TryGetValue($"oauth_state:{state}", out object? expectedObj)
                || expectedObj is not string expectedProvider
                || !string.Equals(expectedProvider, normalizedId, StringComparison.OrdinalIgnoreCase))
            {
                return Results.BadRequest(new { error = "Invalid or expired OAuth state." });
            }
            cache.Remove($"oauth_state:{state}");

            var result = await provider.ExchangeAndVerifyAsync(code, ct);
            if (!result.IsAllowed)
            {
                return Results.Json(
                    new { error = result.RejectionReason ?? "Verification failed." },
                    statusCode: StatusCodes.Status403Forbidden);
            }

            var user = await UpsertUserAsync(db, result, ct);
            await SignInUserAsync(httpContext, user);

            var redirectTarget = authOptions.Value.FrontendBaseUrl;
            return string.IsNullOrWhiteSpace(redirectTarget)
                ? Results.Ok(ToUserDto(user))
                : Results.Redirect(redirectTarget);
        });

        authGroup.MapGet("/me", async (ClaimsPrincipal principal, OrbDbContext db, CancellationToken ct) =>
        {
            if (!TryGetUserId(principal, out var userId))
            {
                return Results.Unauthorized();
            }

            var user = await db.Users.AsNoTracking().FirstOrDefaultAsync(u => u.Id == userId, ct);
            return user is null ? Results.Unauthorized() : Results.Ok(ToUserDto(user));
        }).RequireAuthorization();

        authGroup.MapPost("/logout", async (HttpContext httpContext) =>
        {
            await httpContext.SignOutAsync(CookieAuthenticationDefaults.AuthenticationScheme);
            return Results.NoContent();
        }).RequireAuthorization();

        // Relay token management (for verified users)
        var tokenGroup = app.MapGroup("/api/tokens").RequireAuthorization("VerifiedUser").RequireRateLimiting("auth");

        tokenGroup.MapGet("/", async (ClaimsPrincipal principal, ITokenService tokens, CancellationToken ct) =>
        {
            if (!TryGetUserId(principal, out var userId))
            {
                return Results.Unauthorized();
            }
            var list = await tokens.ListUserTokensAsync(userId, ct);
            return Results.Ok(list);
        });

        tokenGroup.MapPost("/", async (
            CreateTokenRequest? request,
            ClaimsPrincipal principal,
            ITokenService tokens,
            CancellationToken ct) =>
        {
            if (!TryGetUserId(principal, out var userId))
            {
                return Results.Unauthorized();
            }
            var created = await tokens.CreateTokenAsync(
                userId,
                request?.Label ?? "Desktop Client",
                request?.ExpiresAt,
                ct);
            return Results.Created($"/api/tokens/{created.TokenId}", created);
        });

        tokenGroup.MapPost("/rotate", async (
            CreateTokenRequest? request,
            ClaimsPrincipal principal,
            ITokenService tokens,
            FleetBroadcaster broadcaster,
            CancellationToken ct) =>
        {
            if (!TryGetUserId(principal, out var userId))
            {
                return Results.Unauthorized();
            }

            var existing = await tokens.ListUserTokensAsync(userId, ct);
            var now = DateTimeOffset.UtcNow;
            foreach (var tok in existing.Where(t => t.RevokedAt is null && (t.ExpiresAt is null || t.ExpiresAt > now)))
            {
                if (await tokens.RevokeTokenAsync(userId, tok.Id, ct))
                {
                    broadcaster.DisconnectToken(tok.Id);
                }
            }

            var created = await tokens.CreateTokenAsync(
                userId,
                request?.Label ?? "Desktop Client",
                request?.ExpiresAt,
                ct);
            return Results.Created($"/api/tokens/{created.TokenId}", created);
        });

        tokenGroup.MapDelete("/{tokenId:guid}", async (
            Guid tokenId,
            ClaimsPrincipal principal,
            ITokenService tokens,
            FleetBroadcaster broadcaster,
            CancellationToken ct) =>
        {
            if (!TryGetUserId(principal, out var userId))
            {
                return Results.Unauthorized();
            }
            var revoked = await tokens.RevokeTokenAsync(userId, tokenId, ct);
            if (!revoked)
            {
                return Results.NotFound();
            }

            // Immediately disconnect any live gRPC stream using this revoked token
            broadcaster.DisconnectToken(tokenId);
            return Results.NoContent();
        });

        // Admin user management: list DB users and toggle telemetry view access
        var usersGroup = app.MapGroup("/api/users").RequireAuthorization("AdminOnly").RequireRateLimiting("auth");

        usersGroup.MapGet("/", async (OrbDbContext db, CancellationToken ct) =>
        {
            var now = DateTimeOffset.UtcNow;
            var users = await db.Users
                .AsNoTracking()
                .OrderBy(u => u.Callsign)
                .Select(u => new
                {
                    id = u.Id,
                    callsign = u.Callsign,
                    avatarUrl = u.AvatarUrl,
                    role = u.Role.ToString(),
                    isVerified = u.IsVerified,
                    canViewTelemetry = u.CanViewTelemetry,
                    createdAt = u.CreatedAt,
                    lastLoginAt = u.LastLoginAt,
                    activeTokenCount = u.RelayTokens.Count(t =>
                        t.RevokedAt == null && (t.ExpiresAt == null || t.ExpiresAt > now))
                })
                .ToListAsync(ct);

            return Results.Ok(users);
        });

        usersGroup.MapPatch("/{userId:guid}/telemetry-access", async (
            Guid userId,
            UpdateTelemetryAccessRequest req,
            OrbDbContext db,
            CancellationToken ct) =>
        {
            var user = await db.Users
                .Include(u => u.RelayTokens)
                .FirstOrDefaultAsync(u => u.Id == userId, ct);

            if (user is null)
            {
                return Results.NotFound();
            }

            user.CanViewTelemetry = req.CanViewTelemetry;
            user.UpdatedAt = DateTimeOffset.UtcNow;
            await db.SaveChangesAsync(ct);

            var now = DateTimeOffset.UtcNow;
            return Results.Ok(new
            {
                id = user.Id,
                callsign = user.Callsign,
                avatarUrl = user.AvatarUrl,
                role = user.Role.ToString(),
                isVerified = user.IsVerified,
                canViewTelemetry = user.CanViewTelemetry,
                createdAt = user.CreatedAt,
                lastLoginAt = user.LastLoginAt,
                activeTokenCount = user.RelayTokens.Count(t =>
                    t.RevokedAt == null && (t.ExpiresAt == null || t.ExpiresAt > now))
            });
        });

        usersGroup.MapPatch("/{userId:guid}/callsign", async (
            Guid userId,
            UpdateCallsignRequest req,
            OrbDbContext db,
            CancellationToken ct) =>
        {
            var callsign = req.Callsign?.Trim() ?? string.Empty;
            if (string.IsNullOrWhiteSpace(callsign))
            {
                return Results.BadRequest(new { error = "Callsign cannot be empty." });
            }
            if (callsign.Length > 64)
            {
                return Results.BadRequest(new { error = "Callsign must be 64 characters or fewer." });
            }

            var user = await db.Users
                .Include(u => u.RelayTokens)
                .FirstOrDefaultAsync(u => u.Id == userId, ct);

            if (user is null)
            {
                return Results.NotFound();
            }

            user.Callsign = callsign;
            user.UpdatedAt = DateTimeOffset.UtcNow;
            await db.SaveChangesAsync(ct);

            var now = DateTimeOffset.UtcNow;
            return Results.Ok(new
            {
                id = user.Id,
                callsign = user.Callsign,
                avatarUrl = user.AvatarUrl,
                role = user.Role.ToString(),
                isVerified = user.IsVerified,
                canViewTelemetry = user.CanViewTelemetry,
                createdAt = user.CreatedAt,
                lastLoginAt = user.LastLoginAt,
                activeTokenCount = user.RelayTokens.Count(t =>
                    t.RevokedAt == null && (t.ExpiresAt == null || t.ExpiresAt > now))
            });
        });

        // Public legal / data-controller disclosure (used by Privacy Policy & Terms pages)
        app.MapGet("/api/legal", (LegalSettingsStore legal) => Results.Ok(legal.Get()));

        // Admin update for who holds data and how users request deletion
        app.MapPut("/api/legal", (LegalInfoDto req, LegalSettingsStore legal) =>
        {
            if (req.DataControllerName?.Length > 120
                || req.DataControllerContact?.Length > 200
                || req.DataLocation?.Length > 200
                || req.SupervisoryAuthority?.Length > 200
                || req.DeletionRequestUrl?.Length > 300
                || req.RetentionSummary?.Length > 500)
            {
                return Results.BadRequest(new { error = "One or more legal contact fields exceed the maximum length." });
            }

            if (!string.IsNullOrWhiteSpace(req.DeletionRequestUrl)
                && !Uri.TryCreate(req.DeletionRequestUrl.Trim(), UriKind.Absolute, out var uri))
            {
                return Results.BadRequest(new { error = "Deletion request URL must be a valid absolute URL (e.g. https://... or mailto:...)." });
            }

            return Results.Ok(legal.Update(req));
        }).RequireAuthorization("AdminOnly").RequireRateLimiting("auth");

        // Admin pilot telemetry profile management
        var pilotsGroup = app.MapGroup("/api/pilots").RequireAuthorization("AdminOnly").RequireRateLimiting("auth");

        pilotsGroup.MapPut("/{userId:guid}/profile", async (
            Guid userId,
            UpdatePilotProfileRequest req,
            OrbDbContext db,
            FleetBroadcaster broadcaster,
            CancellationToken ct) =>
        {
            var user = await db.Users.AsNoTracking().FirstOrDefaultAsync(u => u.Id == userId, ct);
            if (user is null)
            {
                return Results.NotFound();
            }

            var profile = await db.PilotProfiles.FirstOrDefaultAsync(p => p.UserId == userId, ct);
            if (profile is null)
            {
                profile = new PilotProfile { UserId = userId };
                db.PilotProfiles.Add(profile);
            }

            if (req.PositionHz is { } positionHz) profile.PositionHz = positionHz;
            if (req.StatusHz is { } statusHz) profile.StatusHz = statusHz;
            if (req.DisabledFields is not null) profile.DisabledFields = req.DisabledFields;
            if (req.DisabledCategories is not null) profile.DisabledCategories = req.DisabledCategories;
            profile.Revision++;

            await db.SaveChangesAsync(ct);

            // Live re-push to any connected stream for this pilot (revision bump)
            broadcaster.PushToUser(
                userId,
                RelayGrpcService.BuildProfilePacket(
                    profile,
                    user.Callsign,
                    DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()));

            return Results.Ok(new
            {
                userId = profile.UserId,
                revision = profile.Revision,
                positionHz = profile.PositionHz,
                statusHz = profile.StatusHz,
                disabledFields = profile.DisabledFields,
                disabledCategories = profile.DisabledCategories
            });
        });

        // Short-lived WS ticket for telemetry viewers (Admins or explicitly granted users).
        // Re-checks the DB so revoking access takes effect immediately.
        app.MapPost("/api/ws-ticket", async (
            ClaimsPrincipal principal,
            OrbDbContext db,
            ITokenService tokens,
            CancellationToken ct) =>
        {
            if (!TryGetUserId(principal, out var userId))
            {
                return Results.Unauthorized();
            }

            var user = await db.Users.AsNoTracking().FirstOrDefaultAsync(u => u.Id == userId, ct);
            if (user is null || (user.Role != UserRole.Admin && !user.CanViewTelemetry))
            {
                return Results.Forbid();
            }

            var ticket = tokens.IssueWsTicket(user.Id, user.Callsign, user.Role, user.CanViewTelemetry);
            return Results.Ok(new { ticket, expiresInSeconds = 30 });
        }).RequireAuthorization("VerifiedUser").RequireRateLimiting("auth");

        // Development-only helper to sign in as a seeded Admin and optionally mint a relay token
        // without needing live Discord OAuth credentials.
        if (app.Environment.IsDevelopment())
        {
            app.MapPost("/api/dev/login", async (
                DevLoginRequest? req,
                HttpContext httpContext,
                OrbDbContext db,
                ITokenService tokens,
                CancellationToken ct) =>
            {
                var callsign = string.IsNullOrWhiteSpace(req?.Callsign) ? "DevAdmin" : req!.Callsign.Trim();
                var role = req?.AsAdmin == false ? UserRole.Member : UserRole.Admin;
                var subjectId = $"dev-{callsign.ToLowerInvariant()}";

                var user = await UpsertUserAsync(db, new ExternalUserVerificationResult(
                    IsAllowed: true,
                    Provider: "Dev",
                    ProviderSubjectId: subjectId,
                    Callsign: callsign,
                    Username: callsign,
                    AvatarUrl: null,
                    Role: role), ct);

                await SignInUserAsync(httpContext, user);

                CreatedRelayToken? createdToken = null;
                if (req?.CreateRelayToken == true)
                {
                    createdToken = await tokens.CreateTokenAsync(user.Id, "Dev Relay Token", null, ct);
                }

                return Results.Ok(new
                {
                    user = ToUserDto(user),
                    relayToken = createdToken
                });
            });
        }
    }

    public static async Task<User> UpsertUserAsync(
        OrbDbContext db,
        ExternalUserVerificationResult result,
        CancellationToken ct)
    {
        var now = DateTimeOffset.UtcNow;
        var identity = await db.ExternalIdentities
            .Include(e => e.User)
            .FirstOrDefaultAsync(
                e => e.Provider == result.Provider && e.ProviderSubjectId == result.ProviderSubjectId,
                ct);

        if (identity is not null)
        {
            identity.Username = result.Username;
            identity.User.Callsign = result.Callsign;
            identity.User.AvatarUrl = result.AvatarUrl;
            identity.User.Role = result.Role;
            identity.User.IsVerified = true;
            identity.User.UpdatedAt = now;
            identity.User.LastLoginAt = now;
            await db.SaveChangesAsync(ct);
            return identity.User;
        }

        var user = new User
        {
            Callsign = result.Callsign,
            AvatarUrl = result.AvatarUrl,
            Role = result.Role,
            IsVerified = true,
            CreatedAt = now,
            UpdatedAt = now,
            LastLoginAt = now
        };
        user.ExternalIdentities.Add(new ExternalIdentity
        {
            Provider = result.Provider,
            ProviderSubjectId = result.ProviderSubjectId,
            Username = result.Username,
            LinkedAt = now
        });

        db.Users.Add(user);
        await db.SaveChangesAsync(ct);
        return user;
    }

    private static async Task SignInUserAsync(HttpContext httpContext, User user)
    {
        var claims = new List<Claim>
        {
            new(ClaimTypes.NameIdentifier, user.Id.ToString()),
            new(ClaimTypes.Name, user.Callsign),
            new(ClaimTypes.Role, user.Role.ToString()),
            new("orb:verified", user.IsVerified ? "true" : "false"),
            new("orb:telemetry", user.CanViewTelemetry ? "true" : "false")
        };

        var principal = new ClaimsPrincipal(
            new ClaimsIdentity(claims, CookieAuthenticationDefaults.AuthenticationScheme));

        await httpContext.SignInAsync(
            CookieAuthenticationDefaults.AuthenticationScheme,
            principal,
            new AuthenticationProperties
            {
                IsPersistent = true,
                ExpiresUtc = DateTimeOffset.UtcNow.AddDays(7)
            });
    }

    public static bool TryGetUserId(ClaimsPrincipal principal, out Guid userId) =>
        Guid.TryParse(principal.FindFirstValue(ClaimTypes.NameIdentifier), out userId);

    private static IExternalAuthProvider? ResolveProvider(
        string providerId,
        AuthOptions opts,
        DiscordAuthProvider discordProvider,
        ExternalOAuthProvider externalProvider) =>
        providerId switch
        {
            "discord" when opts.Discord.Enabled => discordProvider,
            "external" when opts.External.Enabled => externalProvider,
            _ => null
        };

    private static object ToUserDto(User user) => new
    {
        id = user.Id,
        callsign = user.Callsign,
        avatarUrl = user.AvatarUrl,
        role = user.Role.ToString(),
        isVerified = user.IsVerified,
        canViewTelemetry = user.CanViewTelemetry
    };

    public sealed record CreateTokenRequest(string? Label, DateTimeOffset? ExpiresAt);
    public sealed record UpdateTelemetryAccessRequest(bool CanViewTelemetry);
    public sealed record UpdateCallsignRequest(string? Callsign);
    public sealed record UpdatePilotProfileRequest(float? PositionHz, float? StatusHz, List<string>? DisabledFields, List<string>? DisabledCategories);
    public sealed record DevLoginRequest(string? Callsign, bool? AsAdmin, bool? CreateRelayToken);
}
