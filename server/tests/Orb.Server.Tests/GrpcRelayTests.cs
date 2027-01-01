using System.Threading.Channels;
using Grpc.Core;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Hosting.Internal;
using Microsoft.Extensions.Logging.Abstractions;
using Orb.Server.Auth;
using Orb.Server.Data;
using Orb.Server.Data.Entities;
using Orb.Server.Grpc;
using Orb.Server.Protos.Relay.V1;
using Orb.Server.State;
using Xunit;

namespace Orb.Server.Tests;

public sealed class GrpcRelayTests
{
    [Fact]
    public async Task RelayAuthInterceptor_RejectsMissingAndInvalidBearerToken()
    {
        var interceptor = new RelayAuthInterceptor(new FakeTokenService(null), NullLogger<RelayAuthInterceptor>.Instance);
        var reqStream = new TestAsyncStreamReader<ClientPacket>(Channel.CreateUnbounded<ClientPacket>().Reader);
        var respStream = new TestServerStreamWriter<ServerPacket>();

        // Missing header
        var missingCtx = new TestServerCallContext(new Metadata());
        var ex1 = await Assert.ThrowsAsync<RpcException>(() =>
            interceptor.DuplexStreamingServerHandler(reqStream, respStream, missingCtx, (_, _, _) => Task.CompletedTask));
        Assert.Equal(StatusCode.Unauthenticated, ex1.StatusCode);

        // Invalid token
        var invalidCtx = new TestServerCallContext(new Metadata { { "authorization", "Bearer orb_live_bad" } });
        var ex2 = await Assert.ThrowsAsync<RpcException>(() =>
            interceptor.DuplexStreamingServerHandler(reqStream, respStream, invalidCtx, (_, _, _) => Task.CompletedTask));
        Assert.Equal(StatusCode.Unauthenticated, ex2.StatusCode);
    }

    [Fact]
    public async Task StreamRelay_IngestsPositionAndStatus_AndOldStreamDoesNotEvictReconnect()
    {
        var stateStore = new FleetStateStore();
        var broadcaster = new FleetBroadcaster();
        await using var db = NewDb();
        var service = new RelayGrpcService(stateStore, broadcaster, db, NewLifetime(), NullLogger<RelayGrpcService>.Instance);

        var (subId, adminReader) = broadcaster.SubscribeAdminWebSocket();
        var userId = Guid.NewGuid();
        var auth = await AddTokenAsync(db, userId);

        // First stream connects
        var ch1 = Channel.CreateUnbounded<ClientPacket>();
        var ctx1 = new TestServerCallContext(new Metadata());
        ctx1.UserState[RelayAuthInterceptor.ValidatedTokenKey] = auth;
        var stream1Task = service.StreamRelay(
            new TestAsyncStreamReader<ClientPacket>(ch1.Reader),
            new TestServerStreamWriter<ServerPacket>(),
            ctx1);

        // Wait until stream 1 registers
        await ch1.Writer.WriteAsync(new ClientPacket
        {
            TimestampMs = 1000,
            Position = new PositionUpdate
            {
                Callsign = "Maverick",
                Coords = new Vec3 { X = 10, Y = 20, Z = 30 },
                Altitude = 1500,
                Speed = 240
            }
        });

        // Second stream for the SAME user reconnects (this cancels stream 1)
        var ch2 = Channel.CreateUnbounded<ClientPacket>();
        var ctx2 = new TestServerCallContext(new Metadata());
        ctx2.UserState[RelayAuthInterceptor.ValidatedTokenKey] = auth;
        var stream2Task = service.StreamRelay(
            new TestAsyncStreamReader<ClientPacket>(ch2.Reader),
            new TestServerStreamWriter<ServerPacket>(),
            ctx2);

        // Stream 1 finishes its finally block and tells the client why
        await stream1Task;
        Assert.Equal(StatusCode.Aborted, ctx1.Status.StatusCode);

        // Pilot must STILL be online in FleetStateStore and accept updates on stream 2
        Assert.Equal(1, stateStore.OnlinePilotCount);

        await ch2.Writer.WriteAsync(new ClientPacket
        {
            TimestampMs = 2000,
            Position = new PositionUpdate
            {
                Callsign = "Impostor", // the account's callsign must win
                Coords = new Vec3 { X = 100, Y = 200, Z = 300 },
                Altitude = 2000,
                Speed = 300
            }
        });
        await ch2.Writer.WriteAsync(new ClientPacket
        {
            TimestampMs = 2001,
            Status = new StatusUpdate
            {
                Callsign = "Maverick",
                ShipName = "Gladius",
                ShipClass = "AEGS_Gladius",
                ActorHealth = new ActorHealthState { Health = 60, Oxygen = 90, Torso = InjurySeverity.None },
                ShipHealth = new ShipHealthState { Hull = 95, ShieldLevel = 100 },
                Ammo = new AmmoState { Overall = AmmoLevel.Medium, DecoyCount = 10, NoiseCount = 3 },
                Fuel = new FuelState { Hydrogen = 0.9f, Quantum = 0.7f }
            }
        });

        // Verify snapshot reflects stream 2 updates while stream 2 is still open
        var deadline = DateTime.UtcNow.AddSeconds(5);
        var snapshot = stateStore.CreateSnapshot();
        while ((snapshot.Pilots.Count == 0 || snapshot.Pilots[0].Status is null || snapshot.Pilots[0].Position?.Speed != 300f)
               && DateTime.UtcNow < deadline)
        {
            await Task.Delay(10);
            snapshot = stateStore.CreateSnapshot();
        }
        var pilot = Assert.Single(snapshot.Pilots);
        Assert.Equal("Maverick", pilot.Callsign);
        // What the client leaves unset stays unknown instead of reading as 0% armor or a healthy limb
        Assert.Null(pilot.Status!.ShipHealth!.Armor);
        Assert.Null(pilot.Status.ActorHealth!.Head);
        Assert.Equal("None", pilot.Status.ActorHealth.Torso);
        Assert.NotNull(pilot.Profile);
        Assert.Equal("Maverick", pilot.Position?.Callsign);
        Assert.NotNull(pilot.Position);
        Assert.Equal(300f, pilot.Position!.Speed);
        // The packets say 1970, but a wrong PC clock must not reach the dashboard
        Assert.InRange(pilot.LastSeenMs, pilot.ConnectedAtMs, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
        Assert.NotNull(pilot.Status);
        Assert.Equal("Gladius", pilot.Status!.ShipName);
        Assert.Equal("Medium", pilot.Status.Ammo?.Overall);

        // Close stream 2 cleanly and verify pilot goes offline
        ch2.Writer.Complete();
        await stream2Task;
        Assert.Equal(0, stateStore.OnlinePilotCount);

        // Admin subscriber received position & status JSON frames
        var received = new List<string>();
        while (adminReader.TryRead(out var msg))
        {
            received.Add(msg);
        }
        Assert.Contains(received, m => m.Contains("\"type\":\"position\""));
        Assert.Contains(received, m => m.Contains("\"type\":\"status\""));

        broadcaster.UnsubscribeAdminWebSocket(subId);
    }

    [Fact]
    public async Task StreamRelay_PushesDefaultTelemetryProfileAsFirstPacket()
    {
        var stateStore = new FleetStateStore();
        var broadcaster = new FleetBroadcaster();
        await using var db = NewDb();
        var service = new RelayGrpcService(stateStore, broadcaster, db, NewLifetime(), NullLogger<RelayGrpcService>.Instance);

        var userId = Guid.NewGuid();
        var auth = await AddTokenAsync(db, userId);

        var ch = Channel.CreateUnbounded<ClientPacket>();
        var ctx = new TestServerCallContext(new Metadata());
        ctx.UserState[RelayAuthInterceptor.ValidatedTokenKey] = auth;
        var writer = new TestServerStreamWriter<ServerPacket>();
        var streamTask = service.StreamRelay(
            new TestAsyncStreamReader<ClientPacket>(ch.Reader),
            writer,
            ctx);

        // Wait for the outbound writer task to pump the profile packet
        var deadline = DateTime.UtcNow.AddSeconds(5);
        while (writer.Writes.Count == 0 && DateTime.UtcNow < deadline)
        {
            await Task.Delay(10);
        }

        Assert.NotEmpty(writer.Writes);
        var first = writer.Writes[0];
        Assert.Equal(ServerPacket.PayloadOneofCase.Profile, first.PayloadCase);
        Assert.Equal(1ul, first.Profile.Revision);
        Assert.Equal(5f, first.Profile.PositionHz);
        Assert.Equal(5f, first.Profile.StatusHz);
        Assert.Equal("Maverick", first.Profile.Callsign);
        Assert.Empty(first.Profile.DisabledFields);
        Assert.Empty(first.Profile.DisabledCategories);

        ch.Writer.Complete();
        await streamTask;
    }

    [Fact]
    public async Task StreamRelay_DecisionPacket_BroadcastsToAdmins_AndStreamKeepsIngesting()
    {
        var stateStore = new FleetStateStore();
        var broadcaster = new FleetBroadcaster();
        await using var db = NewDb();
        var service = new RelayGrpcService(stateStore, broadcaster, db, NewLifetime(), NullLogger<RelayGrpcService>.Instance);

        var (subId, adminReader) = broadcaster.SubscribeAdminWebSocket();
        var userId = Guid.NewGuid();
        var auth = await AddTokenAsync(db, userId);

        var ch = Channel.CreateUnbounded<ClientPacket>();
        var ctx = new TestServerCallContext(new Metadata());
        ctx.UserState[RelayAuthInterceptor.ValidatedTokenKey] = auth;
        var streamTask = service.StreamRelay(
            new TestAsyncStreamReader<ClientPacket>(ch.Reader),
            new TestServerStreamWriter<ServerPacket>(),
            ctx);

        // The pilot answers a pushed profile: Decision rev 5, approved.
        await ch.Writer.WriteAsync(new ClientPacket
        {
            TimestampMs = 3000,
            Decision = new ProfileDecision { Revision = 5, Approved = true }
        });

        // The stream must keep ingesting after the decision (fire-and-forget).
        await ch.Writer.WriteAsync(new ClientPacket
        {
            TimestampMs = 3001,
            Position = new PositionUpdate
            {
                Callsign = "Maverick",
                Coords = new Vec3 { X = 1, Y = 2, Z = 3 },
                Speed = 10
            }
        });

        var deadline = DateTime.UtcNow.AddSeconds(5);
        var snapshot = stateStore.CreateSnapshot();
        while ((snapshot.Pilots.Count == 0 || snapshot.Pilots[0].Position is null)
               && DateTime.UtcNow < deadline)
        {
            await Task.Delay(10);
            snapshot = stateStore.CreateSnapshot();
        }

        // Position ingested => the stream is still alive after the Decision.
        var pilot = Assert.Single(snapshot.Pilots);
        Assert.Equal(10f, pilot.Position!.Speed);

        // Admin subscriber received the profileDecision frame.
        var received = new List<string>();
        while (adminReader.TryRead(out var msg))
        {
            received.Add(msg);
        }
        Assert.Contains(received, m => m.Contains("\"type\":\"profileDecision\""));

        ch.Writer.Complete();
        await streamTask;
        broadcaster.UnsubscribeAdminWebSocket(subId);
    }

    [Fact]
    public async Task StreamRelay_EndsWhenTheTokenExpires()
    {
        async Task<(Task Stream, TestServerCallContext Context)> OpenAsync(TimeSpan tokenLifetime)
        {
            var db = NewDb();
            var service = new RelayGrpcService(
                new FleetStateStore(), new FleetBroadcaster(), db, NewLifetime(), NullLogger<RelayGrpcService>.Instance);
            var ctx = new TestServerCallContext(new Metadata());
            ctx.UserState[RelayAuthInterceptor.ValidatedTokenKey] =
                await AddTokenAsync(db, Guid.NewGuid(), DateTimeOffset.UtcNow + tokenLifetime);
            var writer = new TestServerStreamWriter<ServerPacket>();
            var stream = service.StreamRelay(
                new TestAsyncStreamReader<ClientPacket>(Channel.CreateUnbounded<ClientPacket>().Reader), writer, ctx);
            await Task.Yield();
            return (stream, ctx);
        }

        var (longStream, _) = await OpenAsync(TimeSpan.FromDays(3650)); // beyond the longest timer
        var (shortStream, shortCtx) = await OpenAsync(TimeSpan.FromMilliseconds(300));

        await shortStream.WaitAsync(TimeSpan.FromSeconds(5));
        Assert.Equal(StatusCode.Unauthenticated, shortCtx.Status.StatusCode);
        Assert.False(longStream.IsCompleted);
    }

    [Fact]
    public async Task StreamRelay_RefusesATokenRevokedOrDeletedAfterItWasValidated()
    {
        async Task AssertRefusedAsync(Action<OrbDbContext> change)
        {
            var stateStore = new FleetStateStore();
            await using var db = NewDb();
            var service = new RelayGrpcService(
                stateStore, new FleetBroadcaster(), db, NewLifetime(), NullLogger<RelayGrpcService>.Instance);
            var ctx = new TestServerCallContext(new Metadata());
            ctx.UserState[RelayAuthInterceptor.ValidatedTokenKey] = await AddTokenAsync(db, Guid.NewGuid());
            change(db);
            await db.SaveChangesAsync();

            var ex = await Assert.ThrowsAsync<RpcException>(() => service.StreamRelay(
                new TestAsyncStreamReader<ClientPacket>(Channel.CreateUnbounded<ClientPacket>().Reader),
                new TestServerStreamWriter<ServerPacket>(),
                ctx).WaitAsync(TimeSpan.FromSeconds(5)));
            Assert.Equal(StatusCode.Unauthenticated, ex.StatusCode);
            Assert.Empty(stateStore.CreateSnapshot().Pilots);
        }

        await AssertRefusedAsync(db => db.RelayTokens.Single().RevokedAt = DateTimeOffset.UtcNow);
        await AssertRefusedAsync(db => db.Users.Single().IsVerified = false);
        await AssertRefusedAsync(db => db.Users.Remove(db.Users.Single()));
    }

    private static async Task<ValidatedRelayToken> AddTokenAsync(
        OrbDbContext db,
        Guid userId,
        DateTimeOffset? expiresAt = null,
        string callsign = "Maverick",
        UserRole role = UserRole.Member,
        bool canViewTelemetry = false)
    {
        var token = new RelayToken
        {
            User = new User
            {
                Id = userId,
                Callsign = callsign,
                Role = role,
                CanViewTelemetry = canViewTelemetry,
                IsVerified = true
            },
            ExpiresAt = expiresAt
        };
        db.RelayTokens.Add(token);
        await db.SaveChangesAsync();
        return new ValidatedRelayToken(token.Id, userId, callsign, role, ExpiresAt: expiresAt);
    }

    [Fact]
    public async Task StreamRelay_FreeTextViewersOnly_EnforcesPolicyAndAllowsHelpAndRecall()
    {
        var stateStore = new FleetStateStore();
        stateStore.SetFreeTextViewersOnly(true);
        Assert.True(stateStore.CreateSnapshot().FreeTextViewersOnly);

        var broadcaster = new FleetBroadcaster();
        await using var db = NewDb();
        var service = new RelayGrpcService(stateStore, broadcaster, db, NewLifetime(), NullLogger<RelayGrpcService>.Instance);

        var nonViewerId = Guid.NewGuid();
        var viewerId = Guid.NewGuid();
        var nonViewerAuth = await AddTokenAsync(db, nonViewerId, callsign: "Rookie", canViewTelemetry: false);
        var viewerAuth = await AddTokenAsync(db, viewerId, callsign: "Lead", canViewTelemetry: true);

        var nonViewerCh = Channel.CreateUnbounded<ClientPacket>();
        var nonViewerCtx = new TestServerCallContext(new Metadata());
        nonViewerCtx.UserState[RelayAuthInterceptor.ValidatedTokenKey] = nonViewerAuth;
        var nonViewerWriter = new TestServerStreamWriter<ServerPacket>();
        var nonViewerStream = service.StreamRelay(
            new TestAsyncStreamReader<ClientPacket>(nonViewerCh.Reader),
            nonViewerWriter,
            nonViewerCtx);

        var viewerCh = Channel.CreateUnbounded<ClientPacket>();
        var viewerCtx = new TestServerCallContext(new Metadata());
        viewerCtx.UserState[RelayAuthInterceptor.ValidatedTokenKey] = viewerAuth;
        var viewerWriter = new TestServerStreamWriter<ServerPacket>();
        var viewerStream = service.StreamRelay(
            new TestAsyncStreamReader<ClientPacket>(viewerCh.Reader),
            viewerWriter,
            viewerCtx);

        // Wait for both clients to receive their initial CommsPolicy packet
        var deadline = DateTime.UtcNow.AddSeconds(5);
        while ((!nonViewerWriter.Writes.Any(p => p.PayloadCase == ServerPacket.PayloadOneofCase.CommsPolicy)
                || !viewerWriter.Writes.Any(p => p.PayloadCase == ServerPacket.PayloadOneofCase.CommsPolicy))
               && DateTime.UtcNow < deadline)
        {
            await Task.Delay(10);
        }

        var nonViewerPolicy = Assert.Single(nonViewerWriter.Writes, p => p.PayloadCase == ServerPacket.PayloadOneofCase.CommsPolicy);
        var viewerPolicy = Assert.Single(viewerWriter.Writes, p => p.PayloadCase == ServerPacket.PayloadOneofCase.CommsPolicy);
        Assert.True(nonViewerPolicy.CommsPolicy.FreeTextRestricted);
        Assert.False(viewerPolicy.CommsPolicy.FreeTextRestricted);

        // Non-viewer sends free-text Comms -> must be blocked
        await nonViewerCh.Writer.WriteAsync(new ClientPacket
        {
            TimestampMs = 1000,
            Comms = new FleetComms { Kind = AlertKind.Comms, Message = "blocked chat" }
        });

        // Non-viewer sends Help -> must be allowed
        await nonViewerCh.Writer.WriteAsync(new ClientPacket
        {
            TimestampMs = 1001,
            Comms = new FleetComms { Kind = AlertKind.Help, Message = "need backup", ShipName = "Gladius" }
        });

        // Viewer sends free-text Comms -> must be allowed
        await viewerCh.Writer.WriteAsync(new ClientPacket
        {
            TimestampMs = 1002,
            Comms = new FleetComms { Kind = AlertKind.Comms, Message = "on my way", ShipName = "Hornet" }
        });

        deadline = DateTime.UtcNow.AddSeconds(5);
        var alerts = stateStore.CreateSnapshot().Alerts;
        while (alerts.Count < 2 && DateTime.UtcNow < deadline)
        {
            await Task.Delay(10);
            alerts = stateStore.CreateSnapshot().Alerts;
        }

        Assert.DoesNotContain(alerts, a => a.Message == "blocked chat");
        var helpAlert = Assert.Single(alerts, a => a.Kind == "Help" && a.Sender == "Rookie");
        Assert.Contains(alerts, a => a.Kind == "Comms" && a.Sender == "Lead" && a.Message == "on my way");

        // Non-viewer recalls their Help alert -> must be allowed
        await nonViewerCh.Writer.WriteAsync(new ClientPacket
        {
            TimestampMs = 1003,
            Comms = new FleetComms { Kind = AlertKind.Help, TargetAlertId = helpAlert.AlertId }
        });

        deadline = DateTime.UtcNow.AddSeconds(5);
        while (stateStore.CreateSnapshot().Alerts.Any(a => a.AlertId == helpAlert.AlertId) && DateTime.UtcNow < deadline)
        {
            await Task.Delay(10);
        }

        Assert.DoesNotContain(stateStore.CreateSnapshot().Alerts, a => a.AlertId == helpAlert.AlertId);

        nonViewerCh.Writer.Complete();
        viewerCh.Writer.Complete();
        await Task.WhenAll(nonViewerStream, viewerStream);
    }

    [Fact]
    public void Broadcaster_CommsPolicy_RespectsViewerPermission()
    {
        var broadcaster = new FleetBroadcaster();
        var viewerId = Guid.NewGuid();
        var memberId = Guid.NewGuid();

        broadcaster.SetUserCanView(viewerId, true);
        broadcaster.SetUserCanView(memberId, false);

        var viewerClient = broadcaster.RegisterGrpcClient(Guid.NewGuid(), viewerId, "Lead", CancellationToken.None);
        var memberClient = broadcaster.RegisterGrpcClient(Guid.NewGuid(), memberId, "Rookie", CancellationToken.None);

        broadcaster.BroadcastCommsPolicyToGrpcClients(true, 100);

        Assert.True(viewerClient.OutboundChannel.Reader.TryRead(out var viewerPkt));
        Assert.False(viewerPkt!.CommsPolicy.FreeTextRestricted);

        Assert.True(memberClient.OutboundChannel.Reader.TryRead(out var memberPkt));
        Assert.True(memberPkt!.CommsPolicy.FreeTextRestricted);

        // Promoting member to viewer lifts the restriction live
        broadcaster.SetUserCanView(memberId, true);
        broadcaster.SendCommsPolicyToUser(memberId, true, 200);

        Assert.True(memberClient.OutboundChannel.Reader.TryRead(out var updatedPkt));
        Assert.False(updatedPkt!.CommsPolicy.FreeTextRestricted);
    }

    [Fact]
    public void TryDismissAlert_NonAdminOnlyDismissesSosAndHelp_AdminDismissesAny()
    {
        var store = new FleetStateStore();
        var comms = store.AddAlert("Pilot", "Comms", "hello", "Gladius", 100);
        var sos = store.AddAlert("Pilot", "Sos", "mayday", "Gladius", 101);

        // Non-admin cannot dismiss regular Comms alerts
        Assert.False(store.TryDismissAlert(comms.AlertId, allowNonSos: false, out var forbidden));
        Assert.True(forbidden);

        // Non-admin can still dismiss SOS alerts
        Assert.True(store.TryDismissAlert(sos.AlertId, allowNonSos: false, out forbidden));
        Assert.False(forbidden);

        // Admin can dismiss regular Comms alerts
        Assert.True(store.TryDismissAlert(comms.AlertId, allowNonSos: true, out forbidden));
        Assert.False(forbidden);
        Assert.Empty(store.CreateSnapshot().Alerts);
    }

    [Fact]
    public void PushToUser_DeliversPacketOnlyToMatchingUser()
    {
        var broadcaster = new FleetBroadcaster();
        var userId = Guid.NewGuid();
        var otherUserId = Guid.NewGuid();

        var client = broadcaster.RegisterGrpcClient(Guid.NewGuid(), userId, "Maverick", CancellationToken.None);
        var other = broadcaster.RegisterGrpcClient(Guid.NewGuid(), otherUserId, "Goose", CancellationToken.None);

        var packet = new ServerPacket
        {
            TimestampMs = 123,
            Profile = new TelemetryProfile { Revision = 2, Callsign = "Maverick" }
        };

        broadcaster.PushToUser(userId, packet);

        Assert.True(client.OutboundChannel.Reader.TryRead(out var received));
        Assert.Same(packet, received);
        Assert.False(other.OutboundChannel.Reader.TryRead(out _));
    }

    private sealed class FakeTokenService(ValidatedRelayToken? result) : ITokenService
    {
        public Task<CreatedRelayToken> CreateTokenAsync(Guid userId, string label, DateTimeOffset? expiresAt = null, CancellationToken ct = default) =>
            throw new NotImplementedException();
        public Task<IReadOnlyList<RelayTokenSummary>> ListUserTokensAsync(Guid userId, CancellationToken ct = default) =>
            throw new NotImplementedException();
        public Task<bool> RevokeTokenAsync(Guid userId, Guid tokenId, CancellationToken ct = default) =>
            throw new NotImplementedException();
        public Task<ValidatedRelayToken?> ValidateBearerTokenAsync(string rawToken, CancellationToken ct = default) =>
            Task.FromResult(result);
        public Task ForgetUserAsync(Guid userId, CancellationToken ct = default) => Task.CompletedTask;
        public string IssueWsTicket(Guid userId, string callsign, UserRole role, bool canViewTelemetry = false) => string.Empty;
        public ValidatedRelayToken? ConsumeWsTicket(string ticket) => null;
        public string IssueSelfWsTicket(Guid userId, string callsign) => string.Empty;
        public ValidatedRelayToken? ConsumeSelfWsTicket(string ticket) => null;
    }

    private sealed class TestAsyncStreamReader<T>(ChannelReader<T> reader) : IAsyncStreamReader<T>
    {
        public T Current { get; private set; } = default!;

        public async Task<bool> MoveNext(CancellationToken cancellationToken)
        {
            if (await reader.WaitToReadAsync(cancellationToken) && reader.TryRead(out var item))
            {
                Current = item;
                return true;
            }
            return false;
        }
    }

    private static ApplicationLifetime NewLifetime() => new(NullLogger<ApplicationLifetime>.Instance);

    private static OrbDbContext NewDb()
    {
        var options = new DbContextOptionsBuilder<OrbDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString())
            .Options;
        return new OrbDbContext(options);
    }

    private sealed class TestServerStreamWriter<T> : IServerStreamWriter<T>
    {
        public List<T> Writes { get; } = [];
        public WriteOptions? WriteOptions { get; set; }
        public Task WriteAsync(T message) => WriteAsync(message, CancellationToken.None);
        public Task WriteAsync(T message, CancellationToken cancellationToken)
        {
            Writes.Add(message);
            return Task.CompletedTask;
        }
    }

    private sealed class TestServerCallContext(Metadata requestHeaders) : ServerCallContext
    {
        private readonly Dictionary<object, object> _userState = new();

        protected override string MethodCore => "/orb.relay.v1.RelayService/StreamRelay";
        protected override string HostCore => "localhost";
        protected override string PeerCore => "127.0.0.1";
        protected override DateTime DeadlineCore => DateTime.UtcNow.AddMinutes(5);
        protected override Metadata RequestHeadersCore => requestHeaders;
        protected override CancellationToken CancellationTokenCore => CancellationToken.None;
        protected override Metadata ResponseTrailersCore { get; } = new();
        protected override Status StatusCore { get; set; }
        protected override WriteOptions? WriteOptionsCore { get; set; }
        protected override AuthContext AuthContextCore => new("test", new Dictionary<string, List<AuthProperty>>());
        protected override IDictionary<object, object> UserStateCore => _userState;

        protected override ContextPropagationToken CreatePropagationTokenCore(ContextPropagationOptions? options) =>
            throw new NotImplementedException();
        protected override Task WriteResponseHeadersAsyncCore(Metadata responseHeaders) => Task.CompletedTask;
    }
}
