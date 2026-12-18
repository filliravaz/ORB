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
using Orb.Server.State;

namespace Orb.Server.Auth;

public static class AuthEndpoints
{
    public static void MapAuthEndpoints(this WebApplication app)
    {
        var authGroup = app.MapGroup("/api/auth").RequireRateLimiting("auth");

        authGroup.MapGet("/login", (
            IExternalAuthProvider provider,
            IMemoryCache cache) =>
        {
            var state = Convert.ToHexString(RandomNumberGenerator.GetBytes(16));
            cache.Set($"oauth_state:{state}", true, TimeSpan.FromMinutes(10));
            return Results.Redirect(provider.BuildAuthorizationUrl(state));
        });

        authGroup.MapGet("/callback/discord", async (
            string? code,
            string? state,
            HttpContext httpContext,
            IExternalAuthProvider provider,
            IMemoryCache cache,
            OrbDbContext db,
            IOptions<AuthOptions> authOptions,
            CancellationToken ct) =>
        {
            if (string.IsNullOrWhiteSpace(code) || string.IsNullOrWhiteSpace(state))
            {
                return Results.BadRequest(new { error = "Missing code or state parameter." });
            }

            if (!cache.TryGetValue($"oauth_state:{state}", out _))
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

        // Short-lived WS ticket for Admin 3D map clients (helpful when frontend is cross-origin)
        app.MapPost("/api/ws-ticket", (ClaimsPrincipal principal, ITokenService tokens) =>
        {
            if (!TryGetUserId(principal, out var userId))
            {
                return Results.Unauthorized();
            }

            var callsign = principal.FindFirstValue(ClaimTypes.Name) ?? "Admin";
            var role = principal.IsInRole(nameof(UserRole.Admin)) ? UserRole.Admin : UserRole.Member;
            var ticket = tokens.IssueWsTicket(userId, callsign, role);
            return Results.Ok(new { ticket, expiresInSeconds = 30 });
        }).RequireAuthorization("AdminOnly").RequireRateLimiting("auth");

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
            new("orb:verified", user.IsVerified ? "true" : "false")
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

    private static object ToUserDto(User user) => new
    {
        id = user.Id,
        callsign = user.Callsign,
        avatarUrl = user.AvatarUrl,
        role = user.Role.ToString(),
        isVerified = user.IsVerified
    };

    public sealed record CreateTokenRequest(string? Label, DateTimeOffset? ExpiresAt);
    public sealed record DevLoginRequest(string? Callsign, bool? AsAdmin, bool? CreateRelayToken);
}
