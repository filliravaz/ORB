using System.Net;
using System.Net.Http.Json;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Text.Json;
using Google.Protobuf;
using Grpc.Core;
using Grpc.Net.Client;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Hosting;
using Orb.Server.Data;
using Orb.Server.Protos.Relay.V1;
using Orb.Server.State;
using Orb.Server.WebSockets;
using Xunit;

namespace Orb.Server.Tests;

/// <summary>Runs on real Kestrel: the in-memory test server neither waits for open connections nor fills up.</summary>
public sealed class LiveConnectionTests : IDisposable
{
    private static readonly Method<ClientPacket, ServerPacket> StreamRelay = new(
        MethodType.DuplexStreaming, "orb.relay.v1.RelayService", "StreamRelay",
        Marshallers.Create(p => p.ToByteArray(), ClientPacket.Parser.ParseFrom),
        Marshallers.Create(p => p.ToByteArray(), ServerPacket.Parser.ParseFrom));

    private readonly string _recordings = Path.Combine(Path.GetTempPath(), $"orb_live_{Guid.NewGuid():N}");
    private readonly int _port = FreePort();
    private readonly int _grpcPort = FreePort();
    private readonly TaskCompletionSource _fleetRequestEnded = new();
    private readonly WebApplicationFactory<Program> _factory;
    private readonly HttpClient _http;

    public LiveConnectionTests()
    {
        var dbName = $"orb_live_{Guid.NewGuid():N}";
        _factory = new WebApplicationFactory<Program>().WithWebHostBuilder(builder =>
        {
            builder.UseEnvironment("Development");
            builder.UseSetting("Server:HttpPort", _port.ToString());
            builder.UseSetting("Server:GrpcPort", _grpcPort.ToString());
            builder.UseSetting("Server:UseDevCertificateForGrpc", "false");
            builder.UseSetting("Recording:StoragePath", _recordings);
            builder.ConfigureServices(services =>
            {
                services.RemoveAll<DbContextOptions<OrbDbContext>>();
                services.RemoveAll<IDbContextOptionsConfiguration<OrbDbContext>>();
                services.AddDbContext<OrbDbContext>(o => o.UseInMemoryDatabase(dbName));
                services.AddSingleton<IStartupFilter>(new FleetRequestWatcher(_fleetRequestEnded));
            });
        });
        _factory.UseKestrel();
        _factory.StartServer();
        _http = new HttpClient { BaseAddress = new Uri($"http://localhost:{_port}") };
    }

    public void Dispose()
    {
        _http.Dispose();
        _factory.Dispose();
        if (Directory.Exists(_recordings)) Directory.Delete(_recordings, recursive: true);
    }

    [Fact]
    public async Task Shutdown_EndsLiveConnections_AndSavesTheRecording()
    {
        var token = await LoginAsync();
        var replayId = await StartRecordingAsync();
        (await _http.PostAsync("/api/recordings/stop", null)).EnsureSuccessStatusCode();
        var recordingId = await StartRecordingAsync();

        using var fleet = await ConnectAsync("/ws/fleet");
        using var replay = await ConnectAsync($"/ws/recordings/{replayId}/replay");
        using var channel = GrpcChannel.ForAddress($"http://localhost:{_grpcPort}");
        using var relay = channel.CreateCallInvoker().AsyncDuplexStreamingCall(
            StreamRelay, null, new CallOptions(new Metadata { { "authorization", $"Bearer {token}" } }));
        Assert.True(await relay.ResponseStream.MoveNext(CancellationToken.None));

        var lifetime = _factory.Services.GetRequiredService<IHostApplicationLifetime>();
        var stopped = new TaskCompletionSource();
        lifetime.ApplicationStopped.Register(() => stopped.TrySetResult());
        var relayEnd = ReadToEndAsync(relay.ResponseStream); // like the client: it keeps reading, then hangs up
        lifetime.StopApplication();

        await stopped.Task.WaitAsync(TimeSpan.FromSeconds(10));
        await relayEnd;
        var dir = Path.Combine(_recordings, recordingId.ToString("N"));
        Assert.True(File.Exists(Path.Combine(dir, "index.json")));
        Assert.True(new FileInfo(Path.Combine(dir, "chunk_000000.ndjson")).Length > 0);
    }

    [Fact]
    public async Task ViewerThatStopsReading_IsDisconnected()
    {
        await LoginAsync();
        using var fleet = await ConnectAsync("/ws/fleet");
        var broadcaster = _factory.Services.GetRequiredService<FleetBroadcaster>();
        var big = new WsEnvelope("event", 0, "p", new DiscreteEventDto("a", "k", new string('x', 100_000)));
        for (var i = 0; i < 600; i++) broadcaster.BroadcastToAdmins(big);

        await _fleetRequestEnded.Task.WaitAsync(TimeSpan.FromSeconds(15));

        // The browser gets what was already on its way and then sees the connection end.
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        var buffer = new byte[64 * 1024];
        await Assert.ThrowsAsync<WebSocketException>(async () =>
        {
            while (true) await fleet.ReceiveAsync(buffer, timeout.Token);
        });
    }

    [Fact]
    public async Task WebSocketRelay_RejectsMissingAndInvalidToken()
    {
        using var noAuth = new ClientWebSocket();
        await Assert.ThrowsAsync<WebSocketException>(() =>
            noAuth.ConnectAsync(new Uri($"ws://localhost:{_port}/ws/relay"), CancellationToken.None));

        using var badAuth = new ClientWebSocket();
        badAuth.Options.SetRequestHeader("Authorization", "Bearer orb_live_invalid");
        await Assert.ThrowsAsync<WebSocketException>(() =>
            badAuth.ConnectAsync(new Uri($"ws://localhost:{_port}/ws/relay"), CancellationToken.None));
    }

    [Fact]
    public async Task WebSocketRelay_StreamsTelemetryAndHandlesReplacement()
    {
        var token = await LoginAsync();
        var cfg = await _http.GetFromJsonAsync<JsonElement>("/api/config");
        Assert.False(string.IsNullOrWhiteSpace(cfg.GetProperty("version").GetString()));

        using var ws1 = await ConnectRelayWsAsync(token);

        // First server packet must be the pilot's TelemetryProfile
        var first = await ReceiveServerPacketAsync(ws1);
        Assert.Equal(ServerPacket.PayloadOneofCase.Profile, first.PayloadCase);
        Assert.Equal("Boss", first.Profile.Callsign);

        // Send a position update and a help alert
        var pos = new ClientPacket
        {
            TimestampMs = 1000,
            Position = new PositionUpdate { Callsign = "Ignored", Speed = 420, Altitude = 1234 }
        };
        await ws1.SendAsync(pos.ToByteArray(), WebSocketMessageType.Binary, true, CancellationToken.None);

        var help = new ClientPacket
        {
            TimestampMs = 1001,
            Comms = new FleetComms { Kind = AlertKind.Help, Message = "Need pickup", ShipName = "Gladius" }
        };
        await ws1.SendAsync(help.ToByteArray(), WebSocketMessageType.Binary, true, CancellationToken.None);

        // Read until we see the echoed FleetAlert (skipping any FleetSummary presence packet)
        ServerPacket? echoedAlert = null;
        for (var i = 0; i < 4; i++)
        {
            var pkt = await ReceiveServerPacketAsync(ws1);
            if (pkt.PayloadCase == ServerPacket.PayloadOneofCase.Alert)
            {
                echoedAlert = pkt;
                break;
            }
        }
        Assert.NotNull(echoedAlert);
        Assert.Equal("Boss", echoedAlert!.Alert.Sender);
        Assert.Equal("Need pickup", echoedAlert.Alert.Message);

        // 2nd Help with TargetAlertId recalls the SOS and broadcasts a stand-down Comms alert
        var recall = new ClientPacket
        {
            TimestampMs = 1002,
            Comms = new FleetComms { Kind = AlertKind.Help, TargetAlertId = echoedAlert.Alert.AlertId, Message = "SOS recalled" }
        };
        await ws1.SendAsync(recall.ToByteArray(), WebSocketMessageType.Binary, true, CancellationToken.None);
        var standDown = await ReceiveServerPacketAsync(ws1);
        Assert.Equal(ServerPacket.PayloadOneofCase.Alert, standDown.PayloadCase);
        Assert.Equal(AlertKind.Comms, standDown.Alert.Kind);
        var alertsAfterRecall = _factory.Services.GetRequiredService<FleetStateStore>().CreateSnapshot().Alerts;
        Assert.DoesNotContain(alertsAfterRecall, a => a.AlertId == echoedAlert.Alert.AlertId);

        var snapshot = _factory.Services.GetRequiredService<FleetStateStore>().CreateSnapshot();
        var pilot = Assert.Single(snapshot.Pilots);
        Assert.Equal(420f, pilot.Position?.Speed);

        // Second WS connection with same account replaces the first with custom close code 4009
        using var ws2 = await ConnectRelayWsAsync(token);
        var buf = new byte[4096];
        WebSocketReceiveResult? closeResult = null;
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        while (ws1.State == WebSocketState.Open)
        {
            var res = await ws1.ReceiveAsync(buf, timeout.Token);
            if (res.MessageType == WebSocketMessageType.Close)
            {
                closeResult = res;
                break;
            }
        }
        Assert.NotNull(closeResult);
        Assert.Equal((WebSocketCloseStatus)RelayWebSocketHandler.CloseCodeReplaced, closeResult!.CloseStatus);
        Assert.Equal(1, _factory.Services.GetRequiredService<FleetStateStore>().OnlinePilotCount);
    }

    [Fact]
    public async Task WebSocketRelay_RejectsOversizedMessage()
    {
        var token = await LoginAsync();
        using var ws = await ConnectRelayWsAsync(token);
        _ = await ReceiveServerPacketAsync(ws); // consume initial profile

        var huge = new byte[70 * 1024];
        await ws.SendAsync(huge, WebSocketMessageType.Binary, true, CancellationToken.None);

        var buf = new byte[4096];
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        WebSocketReceiveResult? closeResult = null;
        while (ws.State == WebSocketState.Open)
        {
            var res = await ws.ReceiveAsync(buf, timeout.Token);
            if (res.MessageType == WebSocketMessageType.Close)
            {
                closeResult = res;
                break;
            }
        }
        Assert.NotNull(closeResult);
        Assert.Equal(WebSocketCloseStatus.MessageTooBig, closeResult!.CloseStatus);
    }

    [Fact]
    public async Task SelfTelemetryWebSocket_StreamsOnlyOwnRelayData_EndToEnd()
    {
        using var httpA = new HttpClient { BaseAddress = new Uri($"http://localhost:{_port}") };
        using var httpB = new HttpClient { BaseAddress = new Uri($"http://localhost:{_port}") };

        var loginA = await (await httpA.PostAsJsonAsync("/api/dev/login",
            new { callsign = "MemberAlpha", asAdmin = false, createRelayToken = true })).Content.ReadFromJsonAsync<JsonElement>();
        var tokenA = loginA.GetProperty("relayToken").GetProperty("rawToken").GetString()!;

        var loginB = await (await httpB.PostAsJsonAsync("/api/dev/login",
            new { callsign = "MemberBravo", asAdmin = false, createRelayToken = true })).Content.ReadFromJsonAsync<JsonElement>();
        var tokenB = loginB.GetProperty("relayToken").GetProperty("rawToken").GetString()!;

        var ticketResp = await httpA.PostAsync("/api/me/ws-ticket", null);
        ticketResp.EnsureSuccessStatusCode();
        var selfTicket = (await ticketResp.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("ticket").GetString()!;

        using var selfWs = new ClientWebSocket();
        await selfWs.ConnectAsync(new Uri($"ws://localhost:{_port}/ws/me/telemetry?ticket={selfTicket}"), CancellationToken.None);

        static async Task<JsonElement> RecvJsonAsync(ClientWebSocket ws)
        {
            var buf = new byte[64 * 1024];
            var res = await ws.ReceiveAsync(buf, CancellationToken.None).WaitAsync(TimeSpan.FromSeconds(5));
            Assert.Equal(WebSocketMessageType.Text, res.MessageType);
            return JsonDocument.Parse(buf.AsMemory(0, res.Count)).RootElement.Clone();
        }

        // Initial snapshot: offline
        var snap = await RecvJsonAsync(selfWs);
        Assert.Equal("snapshot", snap.GetProperty("type").GetString());
        Assert.False(snap.GetProperty("data").TryGetProperty("pilot", out var pilotProp) && pilotProp.ValueKind != JsonValueKind.Null);

        // Both pilots connect to /ws/relay
        using var relayB = await ConnectRelayWsAsync(tokenB);
        _ = await ReceiveServerPacketAsync(relayB); // profile
        await relayB.SendAsync(new ClientPacket
        {
            TimestampMs = 1000,
            Position = new PositionUpdate { Speed = 999, Altitude = 8888 }
        }.ToByteArray(), WebSocketMessageType.Binary, true, CancellationToken.None);
        await relayB.SendAsync(new ClientPacket
        {
            TimestampMs = 1001,
            Comms = new FleetComms { Kind = AlertKind.Help, Message = "Bravo SOS", ShipName = "Arrow" }
        }.ToByteArray(), WebSocketMessageType.Binary, true, CancellationToken.None);

        using var relayA = await ConnectRelayWsAsync(tokenA);
        _ = await ReceiveServerPacketAsync(relayA); // profile
        await relayA.SendAsync(new ClientPacket
        {
            TimestampMs = 2000,
            Position = new PositionUpdate { Speed = 314, Altitude = 1500 }
        }.ToByteArray(), WebSocketMessageType.Binary, true, CancellationToken.None);

        // Read messages on MemberAlpha's self-telemetry socket until we see their position update
        JsonElement? alphaPos = null;
        for (var i = 0; i < 4; i++)
        {
            var msg = await RecvJsonAsync(selfWs);
            var raw = msg.GetRawText();
            Assert.DoesNotContain("MemberBravo", raw);
            Assert.DoesNotContain("Bravo SOS", raw);
            Assert.DoesNotContain("onlinePilots", raw);
            if (msg.GetProperty("type").GetString() == "position")
            {
                alphaPos = msg;
                break;
            }
        }

        Assert.NotNull(alphaPos);
        Assert.Equal(314f, alphaPos!.Value.GetProperty("data").GetProperty("speed").GetSingle());

        // Every status value the web shows must survive the server, and what the client leaves unset must stay absent
        await relayA.SendAsync(new ClientPacket
        {
            TimestampMs = 2001,
            Status = new StatusUpdate
            {
                ShipName = "Gladius",
                ActorHealth = new ActorHealthState { Health = 60, Oxygen = 90 },
                ShipHealth = new ShipHealthState { Hull = 95, ShieldLevel = 80, ShieldFaces = { 80, 0 } },
                Fuel = new FuelState { Hydrogen = 50 },
                Extra =
                {
                    ["hunger"] = "80%",
                    ["thirst"] = "70%",
                    ["intoxication"] = "Mild",
                    ["g_force"] = "1.2 G (peak 6.0 G)",
                    ["weapons_ready"] = "1 of 2"
                }
            }
        }.ToByteArray(), WebSocketMessageType.Binary, true, CancellationToken.None);
        var statusMsg = await RecvJsonAsync(selfWs);
        Assert.Equal("status", statusMsg.GetProperty("type").GetString());

        // The fleet snapshot carries the same status as the live message
        var fleetPilot = JsonDocument.Parse(WsJson.Serialize(
            _factory.Services.GetRequiredService<FleetStateStore>().GetPilotSnapshot(loginA.GetProperty("user").GetProperty("id").GetString()!)))
            .RootElement;
        foreach (var status in new[] { statusMsg.GetProperty("data"), fleetPilot.GetProperty("status") })
        {
            var ship = status.GetProperty("shipHealth");
            Assert.Equal([80f, 0f], ship.GetProperty("shieldFaces").EnumerateArray().Select(f => f.GetSingle()));
            Assert.False(ship.TryGetProperty("armor", out _));
            Assert.False(status.GetProperty("actorHealth").TryGetProperty("head", out _));
            Assert.False(status.GetProperty("fuel").TryGetProperty("quantum", out _));
            var extra = status.GetProperty("extra");
            Assert.Equal("80%", extra.GetProperty("hunger").GetString());
            Assert.Equal("70%", extra.GetProperty("thirst").GetString());
            Assert.Equal("Mild", extra.GetProperty("intoxication").GetString());
            Assert.Equal("1.2 G (peak 6.0 G)", extra.GetProperty("g_force").GetString());
            Assert.Equal("1 of 2", extra.GetProperty("weapons_ready").GetString());
        }
        Assert.Equal(5f, fleetPilot.GetProperty("profile").GetProperty("positionHz").GetSingle());
    }

    private async Task<ClientWebSocket> ConnectRelayWsAsync(string token)
    {
        var socket = new ClientWebSocket();
        socket.Options.SetRequestHeader("Authorization", $"Bearer {token}");
        await socket.ConnectAsync(new Uri($"ws://localhost:{_port}/ws/relay"), CancellationToken.None);
        return socket;
    }

    private static async Task<ServerPacket> ReceiveServerPacketAsync(ClientWebSocket socket)
    {
        var buf = new byte[64 * 1024];
        var res = await socket.ReceiveAsync(buf, CancellationToken.None).WaitAsync(TimeSpan.FromSeconds(5));
        Assert.Equal(WebSocketMessageType.Binary, res.MessageType);
        Assert.True(res.EndOfMessage);
        return ServerPacket.Parser.ParseFrom(buf.AsSpan(0, res.Count));
    }

    private async Task<string> LoginAsync()
    {
        var resp = await _http.PostAsJsonAsync("/api/dev/login", new { callsign = "Boss", asAdmin = true, createRelayToken = true });
        resp.EnsureSuccessStatusCode();
        return (await resp.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("relayToken").GetProperty("rawToken").GetString()!;
    }

    private async Task<Guid> StartRecordingAsync()
    {
        var resp = await _http.PostAsJsonAsync("/api/recordings/start", new { name = "Op" });
        resp.EnsureSuccessStatusCode();
        return (await resp.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetGuid();
    }

    /// <summary>Connects and waits for the first message, so the server is inside its live loop.</summary>
    private async Task<ClientWebSocket> ConnectAsync(string path)
    {
        var body = await (await _http.PostAsync("/api/ws-ticket", null)).Content.ReadFromJsonAsync<JsonElement>();
        var socket = new ClientWebSocket();
        await socket.ConnectAsync(
            new Uri($"ws://localhost:{_port}{path}?ticket={body.GetProperty("ticket").GetString()}"), CancellationToken.None);
        var first = await socket.ReceiveAsync(new byte[64 * 1024], CancellationToken.None).WaitAsync(TimeSpan.FromSeconds(5));
        Assert.Equal(WebSocketMessageType.Text, first.MessageType);
        return socket;
    }

    private static async Task ReadToEndAsync(IAsyncStreamReader<ServerPacket> stream)
    {
        while (await stream.MoveNext(CancellationToken.None)) { }
    }

    private static int FreePort()
    {
        using var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        return ((IPEndPoint)listener.LocalEndpoint).Port;
    }

    private sealed class FleetRequestWatcher(TaskCompletionSource ended) : IStartupFilter
    {
        public Action<IApplicationBuilder> Configure(Action<IApplicationBuilder> next) => app =>
        {
            app.Use(async (context, nextMiddleware) =>
            {
                try { await nextMiddleware(context); }
                finally { if (context.Request.Path == "/ws/fleet") ended.TrySetResult(); }
            });
            next(app);
        };
    }
}
