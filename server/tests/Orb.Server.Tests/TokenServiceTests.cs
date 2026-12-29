using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Orb.Server.Auth;
using Orb.Server.Configuration;
using Orb.Server.Data;
using Orb.Server.Data.Entities;
using Orb.Server.WebSockets;
using Xunit;

namespace Orb.Server.Tests;

public sealed class TokenServiceTests
{
    private static (ServiceProvider Provider, TokenService Service, User VerifiedUser) BuildHarness()
    {
        var dbName = $"orb_tok_{Guid.NewGuid():N}";
        var services = new ServiceCollection();
        services.AddDbContext<OrbDbContext>(opt => opt.UseInMemoryDatabase(dbName));
        services.AddMemoryCache();
        services.Configure<AuthOptions>(o => o.TokenCacheSeconds = 60);

        var sp = services.BuildServiceProvider();

        using var scope = sp.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<OrbDbContext>();
        var user = new User
        {
            Callsign = "Viper-1",
            Role = UserRole.Admin,
            IsVerified = true
        };
        db.Users.Add(user);
        db.SaveChanges();

        var tokenService = new TokenService(
            sp.GetRequiredService<IServiceScopeFactory>(),
            sp.GetRequiredService<IMemoryCache>(),
            sp.GetRequiredService<IOptions<AuthOptions>>());

        return (sp, tokenService, user);
    }

    [Fact]
    public async Task CreateValidateAndRevokeToken_WorksEndToEnd()
    {
        var (sp, service, user) = BuildHarness();
        using (sp)
        {
            var created = await service.CreateTokenAsync(user.Id, "Main Rig");
            Assert.StartsWith("orb_live_", created.RawToken);
            Assert.Equal("Main Rig", created.Label);

            var validated = await service.ValidateBearerTokenAsync(created.RawToken);
            Assert.NotNull(validated);
            Assert.Equal(user.Id, validated!.UserId);
            Assert.Equal("Viper-1", validated.Callsign);
            Assert.Equal(UserRole.Admin, validated.Role);

            // Second call hits cache and still validates
            var cached = await service.ValidateBearerTokenAsync(created.RawToken);
            Assert.NotNull(cached);

            // Revoke clears cache and rejects token immediately
            var revoked = await service.RevokeTokenAsync(user.Id, created.TokenId);
            Assert.True(revoked);

            var afterRevoke = await service.ValidateBearerTokenAsync(created.RawToken);
            Assert.Null(afterRevoke);
        }
    }

    [Fact]
    public async Task CachedValidation_DoesNotOutliveTheToken()
    {
        var (sp, service, user) = BuildHarness();
        using (sp)
        {
            var created = await service.CreateTokenAsync(user.Id, "Short", DateTimeOffset.UtcNow.AddSeconds(1));
            Assert.NotNull(await service.ValidateBearerTokenAsync(created.RawToken));
            await Task.Delay(1200);
            Assert.Null(await service.ValidateBearerTokenAsync(created.RawToken));
        }
    }

    [Theory]
    [InlineData(29, 30, true)]
    [InlineData(31, 30, false)]
    [InlineData(31, 0, true)] // 0 = off
    public async Task RelayToken_NeedsARecentWebLogin(int daysAgo, int maxDays, bool accepted)
    {
        var (sp, service, user) = BuildHarness();
        using (sp)
        {
            sp.GetRequiredService<IOptions<AuthOptions>>().Value.MaxDaysSinceLogin = maxDays;
            var created = await service.CreateTokenAsync(user.Id, "Main Rig");
            using (var scope = sp.CreateScope())
            {
                var db = scope.ServiceProvider.GetRequiredService<OrbDbContext>();
                (await db.Users.SingleAsync()).LastLoginAt = DateTimeOffset.UtcNow.AddDays(-daysAgo);
                await db.SaveChangesAsync();
            }

            Assert.Equal(accepted, await service.ValidateBearerTokenAsync(created.RawToken) is not null);
        }
    }

    [Fact]
    public void WsTicket_IsSingleUse()
    {
        var (sp, service, user) = BuildHarness();
        using (sp)
        {
            var ticket = service.IssueWsTicket(user.Id, user.Callsign, UserRole.Admin);
            var first = service.ConsumeWsTicket(ticket);
            Assert.NotNull(first);
            Assert.Equal(UserRole.Admin, first!.Role);

            var second = service.ConsumeWsTicket(ticket);
            Assert.Null(second);
        }
    }

    [Fact]
    public void IsAllowedOrigin_EnforcesConfiguredOrigins()
    {
        var opts = new ServerOptions { AllowedOrigins = ["https://fleet.orb.gg"] };

        var allowedCtx = new DefaultHttpContext();
        allowedCtx.Request.Headers.Origin = "https://fleet.orb.gg/";
        Assert.True(AdminWebSocketHandler.IsAllowedOrigin(allowedCtx, opts));

        var evilCtx = new DefaultHttpContext();
        evilCtx.Request.Headers.Origin = "https://evil.example";
        Assert.False(AdminWebSocketHandler.IsAllowedOrigin(evilCtx, opts));

        var nonBrowserCtx = new DefaultHttpContext();
        Assert.True(AdminWebSocketHandler.IsAllowedOrigin(nonBrowserCtx, opts));
    }

    [Theory]
    [InlineData(null, "")]
    [InlineData("", "")]
    [InlineData("   ", "")]
    [InlineData("https://orb.example.com:8443", "https://orb.example.com:8443")]
    [InlineData("https://orb.example.com:8443/", "https://orb.example.com:8443")]
    [InlineData("https://orb.example.com/grpc/", "https://orb.example.com/grpc")]
    [InlineData("http://localhost:5001", "http://localhost:5001")]
    [InlineData("wss://orb.example.com/ws/relay/", "wss://orb.example.com/ws/relay")]
    [InlineData("ws://localhost:8080/ws/relay", "ws://localhost:8080/ws/relay")]
    [InlineData("/ws/relay", "/ws/relay")]
    [InlineData("/grpc", "/grpc")]
    [InlineData("/orb/grpc/", "/orb/grpc")]
    [InlineData("/", "")]
    [InlineData("//evil.example/grpc", "")]
    [InlineData(":8443", ":8443")]
    [InlineData("8443", ":8443")]
    [InlineData("orb.example.com:8443/", "orb.example.com:8443")]
    [InlineData("orb.example.com/grpc/", "orb.example.com/grpc")]
    public void NormalizePublicGrpcAddress_HandlesPortsPathsAndFullUrls(string? input, string expected)
    {
        Assert.Equal(expected, ServerOptions.NormalizePublicGrpcAddress(input));
    }
}
