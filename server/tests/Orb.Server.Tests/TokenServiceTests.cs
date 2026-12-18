using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Orb.Server.Auth;
using Orb.Server.Configuration;
using Orb.Server.Data;
using Orb.Server.Data.Entities;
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
}
