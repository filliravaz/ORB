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
using Orb.Server.WebSockets;

namespace Orb.Server.Auth;

public static class AuthEndpoints
{
    private const string OAuthStateCookie = "orb.oauth_state";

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
            HttpContext httpContext,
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

            return StartLogin(httpContext, cache, providerId, provider);
        });

        authGroup.MapGet("/login/{providerId}", (
            string providerId,
            HttpContext httpContext,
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

            return StartLogin(httpContext, cache, normalizedId, provider);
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
            ITokenService tokens,
            FleetBroadcaster broadcaster,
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

            // The cookie proves this browser started the login; the state alone could be someone else's link.
            if (httpContext.Request.Cookies[OAuthStateCookie] != state
                || !cache.TryGetValue($"oauth_state:{state}", out object? expectedObj)
                || expectedObj is not string expectedProvider
                || !string.Equals(expectedProvider, normalizedId, StringComparison.OrdinalIgnoreCase))
            {
                return Results.BadRequest(new { error = "Invalid or expired OAuth state." });
            }
            cache.Remove($"oauth_state:{state}");
            httpContext.Response.Cookies.Delete(OAuthStateCookie, OAuthStateCookieOptions(httpContext));

            var result = await provider.ExchangeAndVerifyAsync(code, ct);
            if (!result.IsAllowed)
            {
                var lostAccess = result.ProviderSubjectId.Length == 0
                    ? null
                    : await db.Users.FirstOrDefaultAsync(u => u.ExternalIdentities.Any(e =>
                        e.Provider == result.Provider && e.ProviderSubjectId == result.ProviderSubjectId), ct);
                if (lostAccess is not null)
                {
                    await RevokeAccessAsync(lostAccess, db, tokens, broadcaster);
                }

                return Results.Json(
                    new { error = result.RejectionReason ?? "Verification failed." },
                    statusCode: StatusCodes.Status403Forbidden);
            }

            var isSsoProvider = authOptions.Value.External.Enabled
                && string.Equals(result.Provider, authOptions.Value.External.ProviderKey, StringComparison.OrdinalIgnoreCase);
            var user = await UpsertUserAsync(db, result, ct, isSsoProvider);
            if (!CanWatchFleet(user))
            {
                broadcaster.CloseUserWebSockets(user.Id); // e.g. the admin role was removed since the last login
            }
            await SignInUserAsync(httpContext, user);

            var redirectTarget = authOptions.Value.FrontendBaseUrl;
            return string.IsNullOrWhiteSpace(redirectTarget)
                ? Results.Ok(ToUserDto(user, authOptions.Value.External.Enabled))
                : Results.Redirect(redirectTarget);
        });

        authGroup.MapGet("/me", async (
            ClaimsPrincipal principal,
            OrbDbContext db,
            IOptions<AuthOptions> authOptions,
            CancellationToken ct) =>
        {
            if (!TryGetUserId(principal, out var userId))
            {
                return Results.Unauthorized();
            }

            var user = await db.Users.AsNoTracking().FirstOrDefaultAsync(u => u.Id == userId, ct);
            return user is null
                ? Results.Unauthorized()
                : Results.Ok(ToUserDto(user, authOptions.Value.External.Enabled));
        }).RequireAuthorization();

        authGroup.MapPost("/logout", async (HttpContext httpContext) =>
        {
            await httpContext.SignOutAsync(CookieAuthenticationDefaults.AuthenticationScheme);
            return Results.NoContent();
        }).RequireAuthorization();

        // Relay token management (for verified users)
        var tokenGroup = app.MapGroup("/api/tokens").RequireAuthorization("VerifiedUser").RequireRateLimiting("api");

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
            // New token first: if that fails, the pilot still has a working one.
            var created = await tokens.CreateTokenAsync(
                userId,
                request?.Label ?? "Desktop Client",
                request?.ExpiresAt,
                ct);
            var now = DateTimeOffset.UtcNow;
            foreach (var tok in existing.Where(t => t.RevokedAt is null && (t.ExpiresAt is null || t.ExpiresAt > now)))
            {
                if (await tokens.RevokeTokenAsync(userId, tok.Id, CancellationToken.None))
                {
                    broadcaster.DisconnectToken(tok.Id);
                }
            }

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
        var usersGroup = app.MapGroup("/api/users").RequireAuthorization("AdminOnly").RequireRateLimiting("api");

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
                    isMuted = u.IsMuted,
                    isSsoAdmin = u.IsSsoAdmin,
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
            FleetBroadcaster broadcaster,
            FleetStateStore stateStore,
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

            var canWatch = CanWatchFleet(user);
            broadcaster.SetUserCanView(user.Id, canWatch);
            broadcaster.SendCommsPolicyToUser(
                user.Id,
                stateStore.FreeTextViewersOnly,
                DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
            if (!canWatch)
            {
                broadcaster.CloseUserWebSockets(user.Id);
            }

            return Results.Ok(ToAdminUserDto(user));
        });

        usersGroup.MapPatch("/{userId:guid}/mute", async (
            Guid userId,
            UpdateMuteRequest req,
            OrbDbContext db,
            FleetBroadcaster broadcaster,
            CancellationToken ct) =>
        {
            var user = await db.Users
                .Include(u => u.RelayTokens)
                .FirstOrDefaultAsync(u => u.Id == userId, ct);

            if (user is null)
            {
                return Results.NotFound();
            }

            user.IsMuted = req.IsMuted;
            user.UpdatedAt = DateTimeOffset.UtcNow;
            await db.SaveChangesAsync(ct);
            broadcaster.SetUserMuted(user.Id, user.IsMuted);

            return Results.Ok(ToAdminUserDto(user));
        });

        usersGroup.MapPatch("/{userId:guid}/role", async (
            Guid userId,
            UpdateRoleRequest req,
            ClaimsPrincipal principal,
            OrbDbContext db,
            IOptions<AuthOptions> authOptions,
            FleetBroadcaster broadcaster,
            FleetStateStore stateStore,
            CancellationToken ct) =>
        {
            if (!Enum.TryParse<UserRole>(req.Role, ignoreCase: true, out var newRole)
                || !Enum.IsDefined(newRole))
            {
                return Results.BadRequest(new { error = "Role must be Admin or Member." });
            }

            if (!TryGetUserId(principal, out var actorId) || actorId == userId)
            {
                return Results.BadRequest(new { error = "You cannot change your own role." });
            }

            if (authOptions.Value.External.Enabled)
            {
                var actorIsSsoAdmin = await db.Users
                    .Where(u => u.Id == actorId)
                    .Select(u => u.IsSsoAdmin)
                    .FirstOrDefaultAsync(ct);
                if (!actorIsSsoAdmin)
                {
                    return Results.Json(
                        new { error = "Only SSO administrators can manage admin roles." },
                        statusCode: StatusCodes.Status403Forbidden);
                }
            }

            var user = await db.Users
                .Include(u => u.RelayTokens)
                .FirstOrDefaultAsync(u => u.Id == userId, ct);
            if (user is null)
            {
                return Results.NotFound();
            }

            if (user.IsSsoAdmin)
            {
                return Results.Json(
                    new { error = "Cannot change role of an SSO-managed admin." },
                    statusCode: StatusCodes.Status403Forbidden);
            }

            user.Role = newRole;
            user.UpdatedAt = DateTimeOffset.UtcNow;
            await db.SaveChangesAsync(ct);

            var canWatch = CanWatchFleet(user);
            broadcaster.SetUserCanView(user.Id, canWatch);
            broadcaster.SendCommsPolicyToUser(
                user.Id,
                stateStore.FreeTextViewersOnly,
                DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
            if (!canWatch)
            {
                broadcaster.CloseUserWebSockets(user.Id);
            }

            return Results.Ok(ToAdminUserDto(user));
        });

        usersGroup.MapPatch("/{userId:guid}/callsign", async (
            Guid userId,
            UpdateCallsignRequest req,
            OrbDbContext db,
            ITokenService tokens,
            FleetBroadcaster broadcaster,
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

            // Live streams carry the name they connected with; reconnecting picks up the new one.
            await tokens.ForgetUserAsync(user.Id, CancellationToken.None);
            broadcaster.DisconnectUser(user.Id);

            return Results.Ok(ToAdminUserDto(user));
        });

        // Cuts off a former member at once: sessions, client tokens and open connections.
        // Signing in again restores access, but only if the login provider still accepts them.
        usersGroup.MapPost("/{userId:guid}/revoke-access", async (
            Guid userId,
            ClaimsPrincipal principal,
            OrbDbContext db,
            ITokenService tokens,
            FleetBroadcaster broadcaster,
            CancellationToken ct) =>
        {
            if (TryGetUserId(principal, out var selfId) && selfId == userId)
            {
                return Results.BadRequest(new { error = "You cannot revoke your own access." });
            }

            var user = await db.Users
                .Include(u => u.RelayTokens)
                .FirstOrDefaultAsync(u => u.Id == userId, ct);
            if (user is null)
            {
                return Results.NotFound();
            }
            if (user.IsSsoAdmin)
            {
                return Results.Json(
                    new { error = "Cannot revoke access of an SSO-managed admin." },
                    statusCode: StatusCodes.Status403Forbidden);
            }

            // For good: a new sign-in brings the account back, but not a token that may have leaked.
            foreach (var token in user.RelayTokens)
            {
                token.RevokedAt ??= DateTimeOffset.UtcNow;
            }

            await RevokeAccessAsync(user, db, tokens, broadcaster);
            return Results.Ok(ToAdminUserDto(user));
        });

        usersGroup.MapDelete("/{userId:guid}", async (
            Guid userId,
            ClaimsPrincipal principal,
            OrbDbContext db,
            ITokenService tokens,
            FleetBroadcaster broadcaster,
            CancellationToken ct) =>
        {
            if (TryGetUserId(principal, out var selfId) && selfId == userId)
            {
                return Results.BadRequest(new { error = "You cannot delete your own account." });
            }

            var user = await db.Users.FirstOrDefaultAsync(u => u.Id == userId, ct);
            if (user is null)
            {
                return Results.NotFound();
            }
            if (user.IsSsoAdmin)
            {
                return Results.Json(
                    new { error = "Cannot delete an SSO-managed admin." },
                    statusCode: StatusCodes.Status403Forbidden);
            }

            // First, while the token rows still exist: it needs them to clear the token cache.
            await RevokeAccessAsync(user, db, tokens, broadcaster);

            foreach (var session in await db.RecordingSessions.Where(r => r.StartedByUserId == userId).ToListAsync(CancellationToken.None))
            {
                session.StartedByUserId = null;
            }
            db.Users.Remove(user); // the database cascades to identities, tokens and profile
            await db.SaveChangesAsync(CancellationToken.None);
            return Results.NoContent();
        });

        // Public legal / data-controller disclosure (used by Privacy Policy & Terms pages)
        app.MapGet("/api/legal", async (LegalSettingsStore legal, CancellationToken ct) =>
            Results.Ok(await legal.GetAsync(ct)));

        // Admin update for who holds data and how users request deletion
        app.MapPut("/api/legal", async (LegalInfoDto req, LegalSettingsStore legal, CancellationToken ct) =>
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
                && (!Uri.TryCreate(req.DeletionRequestUrl.Trim(), UriKind.Absolute, out var uri)
                    || (uri.Scheme != Uri.UriSchemeHttps
                        && uri.Scheme != Uri.UriSchemeHttp
                        && uri.Scheme != Uri.UriSchemeMailto)))
            {
                return Results.BadRequest(new { error = "Deletion request URL must be a valid https://, http://, or mailto: URL." });
            }

            return Results.Ok(await legal.UpdateAsync(req, ct));
        }).RequireAuthorization("AdminOnly").RequireRateLimiting("api");

        // Admin pilot telemetry profile management
        var pilotsGroup = app.MapGroup("/api/pilots").RequireAuthorization("AdminOnly").RequireRateLimiting("api");

        pilotsGroup.MapGet("/{userId:guid}/profile", async (Guid userId, OrbDbContext db, CancellationToken ct) =>
        {
            if (!await db.Users.AnyAsync(u => u.Id == userId, ct))
            {
                return Results.NotFound();
            }

            var profile = await db.PilotProfiles.AsNoTracking().FirstOrDefaultAsync(p => p.UserId == userId, ct);
            return Results.Ok(ToProfileDto(profile ?? new PilotProfile { UserId = userId }));
        });

        pilotsGroup.MapPut("/{userId:guid}/profile", async (
            Guid userId,
            UpdatePilotProfileRequest req,
            OrbDbContext db,
            FleetBroadcaster broadcaster,
            FleetStateStore stateStore,
            CancellationToken ct) =>
        {
            if (req.PositionHz is not (null or (>= 0.1f and <= 30f))
                || req.StatusHz is not (null or (>= 0.1f and <= 30f)))
            {
                return Results.BadRequest(new { error = "Rates must be between 0.1 and 30 Hz." });
            }
            if (req.DisabledFields?.Contains(null!) == true || req.DisabledCategories?.Contains(null!) == true)
            {
                return Results.BadRequest(new { error = "Disabled fields and categories cannot contain null." });
            }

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
            var ts = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            broadcaster.PushToUser(userId, RelayGrpcService.BuildProfilePacket(profile, user.Callsign, ts));
            var feedProfile = FeedProfileDto.From(profile);
            stateStore.SetPilotProfile(userId.ToString(), feedProfile);
            var envelope = new WsEnvelope("profile", ts, userId.ToString(), feedProfile);
            broadcaster.BroadcastToAdmins(envelope);
            broadcaster.SendToSelfSubscribers(userId, envelope);

            return Results.Ok(ToProfileDto(profile));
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
            if (user is null || !CanWatchFleet(user))
            {
                return Results.Forbid();
            }

            var ticket = tokens.IssueWsTicket(user.Id, user.Callsign, user.Role, user.CanViewTelemetry);
            return Results.Ok(new { ticket, expiresInSeconds = 30 });
        }).RequireAuthorization("VerifiedUser").RequireRateLimiting("api");

        // Short-lived WS ticket scoped strictly to the signed-in user's own telemetry stream.
        app.MapPost("/api/me/ws-ticket", async (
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
            if (user is null || !user.IsVerified)
            {
                return Results.Forbid();
            }

            var ticket = tokens.IssueSelfWsTicket(user.Id, user.Callsign);
            return Results.Ok(new { ticket, expiresInSeconds = 30 });
        }).RequireAuthorization("VerifiedUser").RequireRateLimiting("api");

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
        CancellationToken ct,
        bool isSsoProvider = false)
    {
        var now = DateTimeOffset.UtcNow;
        var identity = await db.ExternalIdentities
            .Include(e => e.User)
            .FirstOrDefaultAsync(
                e => e.Provider == result.Provider && e.ProviderSubjectId == result.ProviderSubjectId,
                ct);

        if (identity is not null)
        {
            // The callsign is taken from the provider only once; after that admins edit it here.
            identity.Username = result.Username;
            identity.User.AvatarUrl = result.AvatarUrl;
            if (isSsoProvider)
            {
                var wasSsoAdmin = identity.User.IsSsoAdmin;
                identity.User.IsSsoAdmin = result.Role == UserRole.Admin;
                if (result.Role == UserRole.Admin)
                {
                    identity.User.Role = UserRole.Admin;
                }
                else if (wasSsoAdmin)
                {
                    identity.User.Role = UserRole.Member;
                }
            }
            else if (result.Role == UserRole.Admin)
            {
                identity.User.Role = UserRole.Admin;
            }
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
            IsSsoAdmin = isSsoProvider && result.Role == UserRole.Admin,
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

    /// <summary>Re-reads the user on every request, so role and access changes apply to existing sessions.</summary>
    public static async Task ValidatePrincipalAsync(CookieValidatePrincipalContext context)
    {
        var db = context.HttpContext.RequestServices.GetRequiredService<OrbDbContext>();
        var user = TryGetUserId(context.Principal!, out var userId)
            ? await db.Users.AsNoTracking().FirstOrDefaultAsync(u => u.Id == userId, context.HttpContext.RequestAborted)
            : null;

        if (user is null || !user.IsVerified)
        {
            context.RejectPrincipal();
            await context.HttpContext.SignOutAsync(CookieAuthenticationDefaults.AuthenticationScheme);
            return;
        }

        context.ReplacePrincipal(BuildPrincipal(user));
    }

    private static async Task RevokeAccessAsync(
        User user,
        OrbDbContext db,
        ITokenService tokens,
        FleetBroadcaster broadcaster)
    {
        user.IsVerified = false;
        user.Role = UserRole.Member;
        user.CanViewTelemetry = false;
        user.UpdatedAt = DateTimeOffset.UtcNow;
        await db.SaveChangesAsync(CancellationToken.None);
        await tokens.ForgetUserAsync(user.Id, CancellationToken.None);
        broadcaster.DisconnectUser(user.Id);
        broadcaster.CloseUserWebSockets(user.Id);
        broadcaster.CloseUserSelfWebSockets(user.Id);
    }

    internal static bool CanWatchFleet(User user) =>
        user.IsVerified && (user.Role == UserRole.Admin || user.CanViewTelemetry);

    private static CookieOptions OAuthStateCookieOptions(HttpContext httpContext, TimeSpan? maxAge = null)
    {
        var isDevelopment = httpContext.RequestServices.GetRequiredService<IHostEnvironment>().IsDevelopment();
        return new CookieOptions
        {
            HttpOnly = true,
            SameSite = SameSiteMode.Lax,
            Secure = !isDevelopment || httpContext.Request.IsHttps,
            MaxAge = maxAge
        };
    }

    private static IResult StartLogin(
        HttpContext httpContext,
        IMemoryCache cache,
        string providerId,
        IExternalAuthProvider provider)
    {
        var state = Convert.ToHexString(RandomNumberGenerator.GetBytes(16));
        var lifetime = TimeSpan.FromMinutes(10);
        cache.Set($"oauth_state:{state}", providerId, lifetime);
        httpContext.Response.Cookies.Append(OAuthStateCookie, state, OAuthStateCookieOptions(httpContext, lifetime));
        return Results.Redirect(provider.BuildAuthorizationUrl(state));
    }

    private static ClaimsPrincipal BuildPrincipal(User user) =>
        new(new ClaimsIdentity(
            [
                new(ClaimTypes.NameIdentifier, user.Id.ToString()),
                new(ClaimTypes.Name, user.Callsign),
                new(ClaimTypes.Role, user.Role.ToString()),
                new("orb:verified", user.IsVerified ? "true" : "false"),
                new("orb:telemetry", user.CanViewTelemetry ? "true" : "false")
            ],
            CookieAuthenticationDefaults.AuthenticationScheme));

    private static Task SignInUserAsync(HttpContext httpContext, User user) =>
        httpContext.SignInAsync(
            CookieAuthenticationDefaults.AuthenticationScheme,
            BuildPrincipal(user),
            new AuthenticationProperties
            {
                IsPersistent = true,
                ExpiresUtc = DateTimeOffset.UtcNow.AddDays(7)
            });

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

    private static object ToUserDto(User user, bool externalAuthEnabled = false) => new
    {
        id = user.Id,
        callsign = user.Callsign,
        avatarUrl = user.AvatarUrl,
        role = user.Role.ToString(),
        isVerified = user.IsVerified,
        canViewTelemetry = user.CanViewTelemetry,
        isMuted = user.IsMuted,
        isSsoAdmin = user.IsSsoAdmin,
        canManageAdmins = user.Role == UserRole.Admin && (!externalAuthEnabled || user.IsSsoAdmin)
    };

    private static object ToProfileDto(PilotProfile profile) => new
    {
        userId = profile.UserId,
        revision = profile.Revision,
        positionHz = profile.PositionHz,
        statusHz = profile.StatusHz,
        disabledFields = profile.DisabledFields,
        disabledCategories = profile.DisabledCategories
    };

    private static object ToAdminUserDto(User user)
    {
        var now = DateTimeOffset.UtcNow;
        return new
        {
            id = user.Id,
            callsign = user.Callsign,
            avatarUrl = user.AvatarUrl,
            role = user.Role.ToString(),
            isVerified = user.IsVerified,
            canViewTelemetry = user.CanViewTelemetry,
            isMuted = user.IsMuted,
            isSsoAdmin = user.IsSsoAdmin,
            createdAt = user.CreatedAt,
            lastLoginAt = user.LastLoginAt,
            activeTokenCount = user.RelayTokens.Count(t => t.IsActive(now))
        };
    }

    public sealed record CreateTokenRequest(string? Label, DateTimeOffset? ExpiresAt);
    public sealed record UpdateTelemetryAccessRequest(bool CanViewTelemetry);
    public sealed record UpdateMuteRequest(bool IsMuted);
    public sealed record UpdateRoleRequest(string Role);
    public sealed record UpdateCallsignRequest(string? Callsign);
    public sealed record UpdatePilotProfileRequest(float? PositionHz, float? StatusHz, List<string>? DisabledFields, List<string>? DisabledCategories);
    public sealed record DevLoginRequest(string? Callsign, bool? AsAdmin, bool? CreateRelayToken);
}
