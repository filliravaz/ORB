using System.Net;
using System.Net.Http.Json;
using System.Net.WebSockets;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Orb.Server.Auth;
using Orb.Server.Data;
using Orb.Server.Data.Entities;
using Orb.Server.State;
using Orb.Server.WebSockets;
using Xunit;

namespace Orb.Server.Tests;

public sealed class AccessControlTests : IDisposable
{
    private readonly WebApplicationFactory<Program> _factory;

    public AccessControlTests()
    {
        var dbName = $"orb_access_{Guid.NewGuid():N}";
        _factory = new WebApplicationFactory<Program>().WithWebHostBuilder(builder =>
        {
            builder.UseEnvironment("Development");
            builder.UseSetting("Auth:Discord:ClientId", "test-client");
            builder.ConfigureServices(services =>
            {
                services.RemoveAll<DbContextOptions<OrbDbContext>>();
                services.RemoveAll<IDbContextOptionsConfiguration<OrbDbContext>>();
                services.AddDbContext<OrbDbContext>(o => o.UseInMemoryDatabase(dbName));
            });
        });
    }

    public void Dispose() => _factory.Dispose();

    private HttpClient NewClient() => _factory.CreateClient(new WebApplicationFactoryClientOptions { AllowAutoRedirect = false });

    private async Task<(HttpClient Client, Guid UserId, string Token)> LoginAsync(string callsign, bool admin)
    {
        var client = NewClient();
        var resp = await client.PostAsJsonAsync("/api/dev/login", new { callsign, asAdmin = admin, createRelayToken = true });
        resp.EnsureSuccessStatusCode();
        var body = await resp.Content.ReadFromJsonAsync<JsonElement>();
        return (client, body.GetProperty("user").GetProperty("id").GetGuid(), body.GetProperty("relayToken").GetProperty("rawToken").GetString()!);
    }

    [Fact]
    public async Task RevokeAccess_EndsSessionTokenAndLiveView()
    {
        var (admin, adminId, _) = await LoginAsync("Boss", admin: true);
        var (member, memberId, token) = await LoginAsync("Kicked", admin: false);
        var tokens = _factory.Services.GetRequiredService<ITokenService>();
        Assert.NotNull(await tokens.ValidateBearerTokenAsync(token)); // now cached
        var (_, live) = _factory.Services.GetRequiredService<FleetBroadcaster>().SubscribeAdminWebSocket(memberId);

        Assert.Equal(HttpStatusCode.Forbidden, (await member.PostAsync($"/api/users/{adminId}/revoke-access", null)).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await admin.PostAsync($"/api/users/{adminId}/revoke-access", null)).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await admin.PostAsync($"/api/users/{memberId}/revoke-access", null)).StatusCode);

        Assert.Equal(HttpStatusCode.Unauthorized, (await member.GetAsync("/api/auth/me")).StatusCode);
        Assert.Null(await tokens.ValidateBearerTokenAsync(token));
        await live.Completion.WaitAsync(TimeSpan.FromSeconds(5));

        await LoginAsync("Kicked", admin: false);
        Assert.Null(await tokens.ValidateBearerTokenAsync(token)); // stays revoked after a new sign-in
    }

    [Fact]
    public async Task DeleteUser_EndsAccessAndRemovesTheAccount()
    {
        var (admin, adminId, _) = await LoginAsync("Boss", admin: true);
        var (member, memberId, token) = await LoginAsync("Leaver", admin: true);
        var tokens = _factory.Services.GetRequiredService<ITokenService>();
        Assert.NotNull(await tokens.ValidateBearerTokenAsync(token)); // now cached
        var broadcaster = _factory.Services.GetRequiredService<FleetBroadcaster>();
        var (_, live) = broadcaster.SubscribeAdminWebSocket(memberId);
        var stream = broadcaster.RegisterGrpcClient(Guid.NewGuid(), memberId, "Leaver", CancellationToken.None);
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<OrbDbContext>();
        db.RecordingSessions.Add(new RecordingSession { Name = "Theirs", StartedByUserId = memberId });
        db.RecordingSessions.Add(new RecordingSession { Name = "Mine", StartedByUserId = adminId });
        await db.SaveChangesAsync();

        Assert.Equal(HttpStatusCode.BadRequest, (await admin.DeleteAsync($"/api/users/{adminId}")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await admin.DeleteAsync($"/api/users/{Guid.NewGuid()}")).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, (await admin.DeleteAsync($"/api/users/{memberId}")).StatusCode);

        Assert.Equal(HttpStatusCode.Unauthorized, (await member.GetAsync("/api/auth/me")).StatusCode);
        Assert.Null(await tokens.ValidateBearerTokenAsync(token));
        await live.Completion.WaitAsync(TimeSpan.FromSeconds(5));
        Assert.True(stream.DisconnectCts.IsCancellationRequested);
        Assert.False(await db.Users.AnyAsync(u => u.Id == memberId));
        var starters = await db.RecordingSessions.AsNoTracking().ToDictionaryAsync(r => r.Name, r => r.StartedByUserId);
        Assert.Null(starters["Theirs"]);
        Assert.Equal(adminId, starters["Mine"]);
    }

    [Fact]
    public async Task SignedInEndpoints_AllowMoreThanTheLoginLimit()
    {
        var (admin, _, _) = await LoginAsync("Boss", admin: true);
        for (var i = 0; i < 40; i++)
        {
            Assert.Equal(HttpStatusCode.OK, (await admin.GetAsync("/api/users")).StatusCode);
        }
        Assert.Equal(HttpStatusCode.OK, (await admin.PostAsync("/api/ws-ticket", null)).StatusCode);
    }

    [Fact]
    public async Task Recordings_ListsAllOfThem()
    {
        var (admin, _, _) = await LoginAsync("Boss", admin: true);
        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<OrbDbContext>();
            db.RecordingSessions.AddRange(Enumerable.Range(0, 101).Select(i => new RecordingSession { Name = $"Op {i}" }));
            await db.SaveChangesAsync();
        }

        var list = await admin.GetFromJsonAsync<JsonElement>("/api/recordings");
        Assert.Equal(101, list.GetProperty("sessions").GetArrayLength());
    }

    [Fact]
    public async Task WsTicket_StopsWorkingWhenAccessIsRevoked()
    {
        var (admin, _, _) = await LoginAsync("Boss", admin: true);
        var (former, formerId, _) = await LoginAsync("FormerAdmin", admin: true);
        async Task<string> TicketAsync() =>
            (await (await former.PostAsync("/api/ws-ticket", null)).Content.ReadFromJsonAsync<JsonElement>()).GetProperty("ticket").GetString()!;
        Task<WebSocket> ConnectAsync(string path, string ticket) =>
            _factory.Server.CreateWebSocketClient().ConnectAsync(new Uri($"ws://localhost{path}?ticket={ticket}"), CancellationToken.None);
        async Task<WebSocketMessageType> FirstMessageAsync(WebSocket socket) =>
            (await socket.ReceiveAsync(new byte[64 * 1024], CancellationToken.None).WaitAsync(TimeSpan.FromSeconds(5))).MessageType;

        using (var allowed = await ConnectAsync("/ws/fleet", await TicketAsync()))
        {
            Assert.Equal(WebSocketMessageType.Text, await FirstMessageAsync(allowed));
        }

        var replay = $"/ws/recordings/{Guid.NewGuid()}/replay";
        var ok = await Assert.ThrowsAnyAsync<Exception>(async () => await ConnectAsync(replay, await TicketAsync()));
        Assert.Contains("404", ok.Message); // let in, but there is no such recording

        var (fleetTicket, replayTicket) = (await TicketAsync(), await TicketAsync());
        (await admin.PostAsync($"/api/users/{formerId}/revoke-access", null)).EnsureSuccessStatusCode();

        using var late = await ConnectAsync("/ws/fleet", fleetTicket);
        Assert.Equal(WebSocketMessageType.Close, await FirstMessageAsync(late));
        var refused = await Assert.ThrowsAnyAsync<Exception>(() => ConnectAsync(replay, replayTicket));
        Assert.Contains("403", refused.Message);
    }

    [Fact]
    public async Task RoleChange_AppliesToExistingSession()
    {
        var (admin, adminId, _) = await LoginAsync("Demoted", admin: true);
        Assert.Equal(HttpStatusCode.OK, (await admin.GetAsync("/api/users")).StatusCode);

        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<OrbDbContext>();
            (await db.Users.FirstAsync(u => u.Id == adminId)).Role = UserRole.Member;
            await db.SaveChangesAsync();
        }

        Assert.Equal(HttpStatusCode.Forbidden, (await admin.GetAsync("/api/users")).StatusCode);
    }

    [Fact]
    public async Task OAuthCallback_RejectsStateFromAnotherBrowser()
    {
        var attacker = NewClient();
        var login = await attacker.GetAsync("/api/auth/login/discord");
        var state = System.Web.HttpUtility.ParseQueryString(login.Headers.Location!.Query)["state"];

        var victim = await NewClient().GetAsync($"/api/auth/callback/discord?code=x&state={state}");
        Assert.Equal(HttpStatusCode.BadRequest, victim.StatusCode);

        // The browser that started it passes the state check (and then fails on the missing Discord secret)
        var own = await attacker.GetAsync($"/api/auth/callback/discord?code=x&state={state}");
        Assert.Equal(HttpStatusCode.Forbidden, own.StatusCode);
    }

    [Fact]
    public async Task AdminEditedCallsign_SurvivesNextLogin()
    {
        var (admin, adminId, _) = await LoginAsync("Boss", admin: true);
        (await admin.PatchAsJsonAsync($"/api/users/{adminId}/callsign", new { callsign = "Renamed" })).EnsureSuccessStatusCode();

        var (again, _, _) = await LoginAsync("Boss", admin: true);
        var me = await again.GetFromJsonAsync<JsonElement>("/api/auth/me");
        Assert.Equal("Renamed", me.GetProperty("callsign").GetString());
    }

    [Fact]
    public async Task PilotProfile_RejectsUnusableRates()
    {
        var (admin, adminId, _) = await LoginAsync("Boss", admin: true);
        Assert.Equal(HttpStatusCode.BadRequest, (await admin.PutAsJsonAsync($"/api/pilots/{adminId}/profile", new { positionHz = 0.000001 })).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await admin.PutAsJsonAsync($"/api/pilots/{adminId}/profile", new { positionHz = 2 })).StatusCode);
    }

    [Fact]
    public async Task PilotProfile_CanBeRead()
    {
        var (admin, adminId, _) = await LoginAsync("Boss", admin: true);
        var url = $"/api/pilots/{adminId}/profile";
        Assert.Equal(HttpStatusCode.NotFound, (await admin.GetAsync($"/api/pilots/{Guid.NewGuid()}/profile")).StatusCode);

        var defaults = await admin.GetFromJsonAsync<JsonElement>(url);
        Assert.Equal(5, defaults.GetProperty("positionHz").GetSingle());
        using (var scope = _factory.Services.CreateScope())
        {
            Assert.Empty(scope.ServiceProvider.GetRequiredService<OrbDbContext>().PilotProfiles); // reading stores nothing
        }

        var put = await admin.PutAsJsonAsync(url, new { positionHz = 2, disabledFields = new[] { "fuel" } });
        Assert.Equal(await put.Content.ReadAsStringAsync(), await admin.GetStringAsync(url));
    }

    [Fact]
    public void Production_RefusesExternalLoginOpenToEveryone_UnlessConfirmed()
    {
        WebApplicationFactory<Program> Create(string allowAnyAccount) => _factory.WithWebHostBuilder(b =>
        {
            b.UseEnvironment("Production");
            b.UseSetting("Auth:Discord:GuildId", "1");
            b.UseSetting("Auth:External:Enabled", "true");
            b.UseSetting("Auth:External:AllowAnyAccount", allowAnyAccount);
        });

        using var open = Create("false");
        var ex = Assert.ThrowsAny<Exception>(() => open.CreateClient()).ToString();
        Assert.Contains("Auth:External:VerifiedRoleValue", ex);
        Assert.Contains("Auth:External:AllowAnyAccount", ex);

        using var confirmed = Create("true");
        confirmed.CreateClient();
    }

    [Fact]
    public void Production_RefusesLoginOpenToEveryDiscordAccount()
    {
        using var factory = _factory.WithWebHostBuilder(b => b.UseEnvironment("Production"));
        var ex = Assert.ThrowsAny<Exception>(() => factory.CreateClient());
        Assert.Contains("GuildId", ex.ToString());
    }

    [Fact]
    public async Task LegalDeletionRequestUrl_RejectsUnsafeSchemes()
    {
        var (admin, _, _) = await LoginAsync("Boss", admin: true);
        var jsResp = await admin.PutAsJsonAsync("/api/legal", new
        {
            dataControllerName = "Org",
            dataControllerContact = "ops@example.com",
            deletionRequestUrl = "javascript:alert(1)",
            retentionSummary = "30 days"
        });
        Assert.Equal(HttpStatusCode.BadRequest, jsResp.StatusCode);

        var okResp = await admin.PutAsJsonAsync("/api/legal", new
        {
            dataControllerName = "Org",
            dataControllerContact = "ops@example.com",
            deletionRequestUrl = "https://example.com/delete",
            retentionSummary = "30 days",
            dataLocation = "EU",
            supervisoryAuthority = "EDPB"
        });
        Assert.Equal(HttpStatusCode.OK, okResp.StatusCode);

        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<OrbDbContext>();
            var saved = await db.LegalSettings.SingleAsync();
            Assert.Equal("Org", saved.DataControllerName);
            Assert.Equal("ops@example.com", saved.DataControllerContact);
            Assert.Equal("https://example.com/delete", saved.DeletionRequestUrl);
            Assert.Equal("30 days", saved.RetentionSummary);
            Assert.Equal("EU", saved.DataLocation);
            Assert.Equal("EDPB", saved.SupervisoryAuthority);
        }

        var fetched = await NewClient().GetFromJsonAsync<LegalInfoDto>("/api/legal");
        Assert.NotNull(fetched);
        Assert.Equal("Org", fetched.DataControllerName);
        Assert.Equal("EU", fetched.DataLocation);
        Assert.Equal("EDPB", fetched.SupervisoryAuthority);
    }

    [Fact]
    public async Task UnverifiedAdmin_IsRejectedFromWebSockets()
    {
        var (admin, adminId, _) = await LoginAsync("UnverifiedBoss", admin: true);
        var ticket = (await (await admin.PostAsync("/api/ws-ticket", null)).Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("ticket").GetString()!;

        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<OrbDbContext>();
            (await db.Users.FirstAsync(u => u.Id == adminId)).IsVerified = false;
            await db.SaveChangesAsync();
        }

        using var ws = await _factory.Server.CreateWebSocketClient()
            .ConnectAsync(new Uri($"ws://localhost/ws/fleet?ticket={ticket}"), CancellationToken.None);
        var first = await ws.ReceiveAsync(new byte[64 * 1024], CancellationToken.None).WaitAsync(TimeSpan.FromSeconds(5));
        Assert.Equal(WebSocketMessageType.Close, first.MessageType);
    }

    [Fact]
    public async Task TelemetryViewer_CanSendFleetAlerts_UntilMuted()
    {
        var (admin, _, _) = await LoginAsync("MuteAdmin", admin: true);
        var (viewer, viewerId, _) = await LoginAsync("ViewerPilot", admin: false);

        // Without view permission: 403
        var denied = await viewer.PostAsJsonAsync("/api/fleet/alerts", new { message = "Hi", kind = "Comms" });
        Assert.Equal(HttpStatusCode.Forbidden, denied.StatusCode);

        // Grant telemetry view access -> can send fleet alert, but still cannot send HUD notice
        (await admin.PatchAsJsonAsync($"/api/users/{viewerId}/telemetry-access", new { canViewTelemetry = true }))
            .EnsureSuccessStatusCode();
        var okAlert = await viewer.PostAsJsonAsync("/api/fleet/alerts", new { message = "Rally at CRU-L1", kind = "Comms" });
        Assert.Equal(HttpStatusCode.Created, okAlert.StatusCode);

        var noticeDenied = await viewer.PostAsJsonAsync("/api/fleet/alerts", new { mode = "notice", message = "Admin only" });
        Assert.Equal(HttpStatusCode.Forbidden, noticeDenied.StatusCode);

        // Mute viewer -> 403 on fleet alert
        (await admin.PatchAsJsonAsync($"/api/users/{viewerId}/mute", new { isMuted = true }))
            .EnsureSuccessStatusCode();
        var mutedResp = await viewer.PostAsJsonAsync("/api/fleet/alerts", new { message = "Spam", kind = "Comms" });
        Assert.Equal(HttpStatusCode.Forbidden, mutedResp.StatusCode);

        // Unmute viewer -> allowed again, and can dismiss an alert
        (await admin.PatchAsJsonAsync($"/api/users/{viewerId}/mute", new { isMuted = false }))
            .EnsureSuccessStatusCode();
        var unmutedResp = await viewer.PostAsJsonAsync("/api/fleet/alerts", new { message = "Back", kind = "Sos" });
        Assert.Equal(HttpStatusCode.Created, unmutedResp.StatusCode);
        var createdAlertId = (await unmutedResp.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("alertId").GetString()!;
        Assert.Equal(HttpStatusCode.NoContent, (await viewer.DeleteAsync($"/api/fleet/alerts/{createdAlertId}")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await viewer.DeleteAsync($"/api/fleet/alerts/{createdAlertId}")).StatusCode);
    }

    [Fact]
    public async Task SsoAdmin_CanPromoteMembers_AndCannotBeDemotedOrDeleted()
    {
        var (ssoAdmin, ssoAdminId, _) = await LoginAsync("SsoOwner", admin: true);
        var (member, memberId, _) = await LoginAsync("FleetCmd", admin: false);

        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<OrbDbContext>();
            (await db.Users.FirstAsync(u => u.Id == ssoAdminId)).IsSsoAdmin = true;
            await db.SaveChangesAsync();
        }

        // SSO admin promotes member to Admin
        (await ssoAdmin.PatchAsJsonAsync($"/api/users/{memberId}/role", new { role = "Admin" }))
            .EnsureSuccessStatusCode();

        // Promoted admin can list users, but CANNOT demote, revoke, or delete the SSO admin
        Assert.Equal(HttpStatusCode.OK, (await member.GetAsync("/api/users")).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await member.PatchAsJsonAsync($"/api/users/{ssoAdminId}/role", new { role = "Member" })).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await member.PostAsync($"/api/users/{ssoAdminId}/revoke-access", null)).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await member.DeleteAsync($"/api/users/{ssoAdminId}")).StatusCode);

        // SSO admin can demote the promoted member back to Member
        (await ssoAdmin.PatchAsJsonAsync($"/api/users/{memberId}/role", new { role = "Member" }))
            .EnsureSuccessStatusCode();
        Assert.Equal(HttpStatusCode.Forbidden, (await member.GetAsync("/api/users")).StatusCode);
    }

    [Fact]
    public async Task NonViewer_CanReadOnlyOwnTelemetry_AndNeverFleetOrOtherPilots()
    {
        var (admin, _, _) = await LoginAsync("AdminOps", admin: true);
        var (memberA, memberAId, _) = await LoginAsync("PilotAlpha", admin: false);
        var (_, memberBId, _) = await LoginAsync("PilotBravo", admin: false);

        var stateStore = _factory.Services.GetRequiredService<FleetStateStore>();
        var broadcaster = _factory.Services.GetRequiredService<FleetBroadcaster>();
        var nowMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();

        // Put both pilots online with position & status, plus a fleet alert and shard
        stateStore.UpsertPilotConnected(memberAId.ToString(), "PilotAlpha", Guid.NewGuid(), nowMs);
        stateStore.UpdatePosition(memberAId.ToString(), new PositionDto("PilotAlpha", new Vec3Dto(1, 2, 3), "Stanton", null, 100, 50, 210, false), nowMs);
        stateStore.UpdateStatus(memberAId.ToString(), new StatusDto("PilotAlpha", "Gladius", "Fighter", "SCM", false, "Seated", "Pilot", 0, "CRU-L1", 50000, null, null, null, null, null, null, "shard-1", "EU-1"), nowMs, out _);

        stateStore.UpsertPilotConnected(memberBId.ToString(), "PilotBravo", Guid.NewGuid(), nowMs);
        stateStore.UpdatePosition(memberBId.ToString(), new PositionDto("PilotBravo", new Vec3Dto(99, 99, 99), "Pyro", null, 999, 888, 777, false), nowMs);
        stateStore.UpdateStatus(memberBId.ToString(), new StatusDto("PilotBravo", "Idris", "Capital", "NAV", true, "Seated", "Pilot", 5, "Ruin Station", 999999, null, null, null, null, null, null, "shard-2", "US-1"), nowMs, out _);
        stateStore.AddAlert("PilotBravo", "Sos", "Secret fleet alert", "Idris", nowMs);

        // Non-viewer is denied full fleet ticket
        Assert.Equal(HttpStatusCode.Forbidden, (await memberA.PostAsync("/api/ws-ticket", null)).StatusCode);

        // Unauthenticated requests are rejected
        var anon = NewClient();
        Assert.Equal(HttpStatusCode.Unauthorized, (await anon.GetAsync("/api/me/telemetry")).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await anon.PostAsync("/api/me/ws-ticket", null)).StatusCode);

        // REST /api/me/telemetry returns ONLY PilotAlpha's data
        var restJson = await memberA.GetStringAsync("/api/me/telemetry");
        Assert.Contains("PilotAlpha", restJson);
        Assert.Contains("Gladius", restJson);
        Assert.DoesNotContain("PilotBravo", restJson);
        Assert.DoesNotContain("Idris", restJson);
        Assert.DoesNotContain("Secret fleet alert", restJson);

        // Self WS ticket cannot be used on /ws/fleet or /ws/recordings/*/replay
        async Task<string> SelfTicketAsync() =>
            (await (await memberA.PostAsync("/api/me/ws-ticket", null)).Content.ReadFromJsonAsync<JsonElement>())
                .GetProperty("ticket").GetString()!;

        var fleetRefused = await Assert.ThrowsAnyAsync<Exception>(() =>
            _factory.Server.CreateWebSocketClient()
                .ConnectAsync(new Uri($"ws://localhost/ws/fleet?ticket={SelfTicketAsync().GetAwaiter().GetResult()}"), CancellationToken.None));
        Assert.Contains("403", fleetRefused.Message);

        var replayRefused = await Assert.ThrowsAnyAsync<Exception>(() =>
            _factory.Server.CreateWebSocketClient()
                .ConnectAsync(new Uri($"ws://localhost/ws/recordings/{Guid.NewGuid()}/replay?ticket={SelfTicketAsync().GetAwaiter().GetResult()}"), CancellationToken.None));
        Assert.Contains("403", replayRefused.Message);

        // Connect to /ws/me/telemetry with self ticket
        using var ws = await _factory.Server.CreateWebSocketClient()
            .ConnectAsync(new Uri($"ws://localhost/ws/me/telemetry?ticket={await SelfTicketAsync()}"), CancellationToken.None);

        async Task<string> RecvTextAsync()
        {
            var buf = new byte[64 * 1024];
            var res = await ws.ReceiveAsync(buf, CancellationToken.None).WaitAsync(TimeSpan.FromSeconds(5));
            Assert.Equal(WebSocketMessageType.Text, res.MessageType);
            return System.Text.Encoding.UTF8.GetString(buf, 0, res.Count);
        }

        // First frame is snapshot with ONLY PilotAlpha
        var snapJson = await RecvTextAsync();
        Assert.Contains("\"type\":\"snapshot\"", snapJson);
        Assert.Contains("PilotAlpha", snapJson);
        Assert.DoesNotContain("PilotBravo", snapJson);
        Assert.DoesNotContain("Idris", snapJson);
        Assert.DoesNotContain("Secret fleet alert", snapJson);
        Assert.DoesNotContain("shards", snapJson);

        // The snapshot says what the pilot's client is told to send, and an admin's change follows live
        Assert.Contains("\"disabledCategories\":[]", snapJson);
        (await admin.PutAsJsonAsync($"/api/pilots/{memberBId}/profile", new { disabledCategories = new[] { "Status" } })).EnsureSuccessStatusCode();
        (await admin.PutAsJsonAsync($"/api/pilots/{memberAId}/profile", new { disabledCategories = new[] { "Position" } })).EnsureSuccessStatusCode();
        var profileJson = await RecvTextAsync();
        Assert.Contains("\"type\":\"profile\"", profileJson);
        Assert.Contains("\"disabledCategories\":[\"Position\"]", profileJson);
        Assert.Equal(["Position"], stateStore.GetPilotSnapshot(memberAId.ToString())!.Profile!.DisabledCategories);

        // Broadcast PilotBravo's telemetry and fleet-wide messages -> MUST NOT be delivered to memberA
        broadcaster.SendToSelfSubscribers(memberBId, new WsEnvelope("position", nowMs + 1, memberBId.ToString(),
            new PositionDto("PilotBravo", new Vec3Dto(500, 500, 500), "Pyro", null, 500, 500, 500, false)));
        broadcaster.BroadcastToAdmins(new WsEnvelope("alert", nowMs + 2, memberBId.ToString(),
            new AlertDto("a1", "PilotBravo", "Comms", "Other pilot alert", "Idris", nowMs + 2, [])));
        broadcaster.BroadcastToAdmins(new WsEnvelope("shards", nowMs + 3, Data: stateStore.GetShardsSnapshot()));

        // Now send PilotAlpha's own position -> this MUST be the very next message received
        broadcaster.SendToSelfSubscribers(memberAId, new WsEnvelope("position", nowMs + 4, memberAId.ToString(),
            new PositionDto("PilotAlpha", new Vec3Dto(10, 20, 30), "Stanton", null, 321, 100, 456, false)));

        var nextJson = await RecvTextAsync();
        Assert.Contains("\"type\":\"position\"", nextJson);
        Assert.Contains("PilotAlpha", nextJson);
        Assert.Contains("456", nextJson);
        Assert.DoesNotContain("PilotBravo", nextJson);
        Assert.DoesNotContain("Other pilot alert", nextJson);

        // A second tab gets the same data, and closing it leaves the first one streaming
        using (var secondTab = await _factory.Server.CreateWebSocketClient()
            .ConnectAsync(new Uri($"ws://localhost/ws/me/telemetry?ticket={await SelfTicketAsync()}"), CancellationToken.None))
        {
            await secondTab.ReceiveAsync(new byte[64 * 1024], CancellationToken.None).WaitAsync(TimeSpan.FromSeconds(5));
            await secondTab.CloseAsync(WebSocketCloseStatus.NormalClosure, null, CancellationToken.None).WaitAsync(TimeSpan.FromSeconds(5));
        }
        broadcaster.SendToSelfSubscribers(memberAId, new WsEnvelope("event", nowMs + 5, memberAId.ToString(),
            new DiscreteEventDto("PilotAlpha", "EnterSeat", "Gladius")));
        Assert.Contains("EnterSeat", await RecvTextAsync());

        // Revoking memberA's access closes their live self-telemetry WebSocket and invalidates pending self tickets
        var lateSelfTicket = await SelfTicketAsync();
        (await admin.PostAsync($"/api/users/{memberAId}/revoke-access", null)).EnsureSuccessStatusCode();

        var closeRes = await ws.ReceiveAsync(new byte[4096], CancellationToken.None).WaitAsync(TimeSpan.FromSeconds(5));
        Assert.Equal(WebSocketMessageType.Close, closeRes.MessageType);

        using var lateWs = await _factory.Server.CreateWebSocketClient()
            .ConnectAsync(new Uri($"ws://localhost/ws/me/telemetry?ticket={lateSelfTicket}"), CancellationToken.None);
        var lateFirst = await lateWs.ReceiveAsync(new byte[4096], CancellationToken.None).WaitAsync(TimeSpan.FromSeconds(5));
        Assert.Equal(WebSocketMessageType.Close, lateFirst.MessageType);
    }
}
