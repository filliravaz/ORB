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
