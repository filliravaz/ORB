using System.Net;
using System.Threading.RateLimiting;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.HttpOverrides;
using Microsoft.AspNetCore.Server.Kestrel.Core;
using Microsoft.EntityFrameworkCore;
using Orb.Server.Auth;
using Orb.Server.Configuration;
using Orb.Server.Data;
using Orb.Server.Data.Entities;
using Orb.Server.Grpc;
using Orb.Server.Recording;
using Orb.Server.State;
using Orb.Server.WebSockets;

var builder = WebApplication.CreateBuilder(args);

// Bind strongly-typed configuration
var serverOptions = builder.Configuration.GetSection(ServerOptions.SectionName).Get<ServerOptions>() ?? new ServerOptions();
builder.Services.Configure<ServerOptions>(builder.Configuration.GetSection(ServerOptions.SectionName));
builder.Services.Configure<AuthOptions>(builder.Configuration.GetSection(AuthOptions.SectionName));
builder.Services.Configure<RecordingOptions>(builder.Configuration.GetSection(RecordingOptions.SectionName));
builder.Services.Configure<LegalOptions>(builder.Configuration.GetSection(LegalOptions.SectionName));

var authOptions = builder.Configuration.GetSection(AuthOptions.SectionName).Get<AuthOptions>() ?? new AuthOptions();
if (builder.Environment.IsProduction() && authOptions.Discord.AcceptsAnyAccount)
{
    throw new InvalidOperationException(
        "Auth:Discord:GuildId must be set in Production, otherwise every Discord account can sign in.");
}
if (builder.Environment.IsProduction() && authOptions.External.AcceptsAnyAccount)
{
    throw new InvalidOperationException(
        "Auth:External:VerifiedRoleValue must be set in Production, otherwise every account of the provider can sign in "
        + "(or set Auth:External:AllowAnyAccount=true if that is intended).");
}

// Configure Kestrel: HTTP/1.1+2 for REST & WebSockets, dedicated HTTP/2 + TLS port for gRPC
builder.WebHost.ConfigureKestrel((context, kestrel) =>
{
    kestrel.ListenAnyIP(serverOptions.HttpPort, listen =>
    {
        listen.Protocols = HttpProtocols.Http1AndHttp2;
    });

    kestrel.ListenAnyIP(serverOptions.GrpcPort, listen =>
    {
        listen.Protocols = HttpProtocols.Http2;

        if (!string.IsNullOrWhiteSpace(serverOptions.TlsCertificatePath)
            && File.Exists(serverOptions.TlsCertificatePath))
        {
            listen.UseHttps(serverOptions.TlsCertificatePath, serverOptions.TlsCertificatePassword);
        }
        else if (serverOptions.UseDevCertificateForGrpc && context.HostingEnvironment.IsDevelopment())
        {
            listen.UseHttps();
        }
        else if (!context.HostingEnvironment.IsDevelopment() && !serverOptions.AllowPlaintextGrpcBehindProxy)
        {
            throw new InvalidOperationException(
                "Server:TlsCertificatePath must point to a valid TLS certificate in Production (or set Server:AllowPlaintextGrpcBehindProxy=true).");
        }
    });
});

// Database (PostgreSQL via EF Core)
var connectionString = builder.Configuration.GetConnectionString("DefaultConnection");
builder.Services.AddDbContext<OrbDbContext>(options =>
{
    options.UseNpgsql(connectionString);
});

// Caching, Auth & CORS
builder.Services.Configure<ForwardedHeadersOptions>(options =>
{
    options.ForwardedHeaders =
        ForwardedHeaders.XForwardedFor |
        ForwardedHeaders.XForwardedProto;
    // Bound proxy hops (e.g. TLS proxy -> nginx -> here) so untrusted headers cannot walk further.
    options.ForwardLimit = 2;

    foreach (var entry in (serverOptions.TrustedProxies ?? string.Empty)
        .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
    {
        if (System.Net.IPNetwork.TryParse(entry, out var network))
        {
            options.KnownIPNetworks.Add(network);
        }
        else if (IPAddress.TryParse(entry, out var ip))
        {
            options.KnownProxies.Add(ip);
        }
        else
        {
            throw new InvalidOperationException(
                $"Invalid IP or CIDR in Server:TrustedProxies: '{entry}'.");
        }
    }
});
builder.Services.AddMemoryCache();
builder.Services.AddHttpClient<DiscordAuthProvider>();
builder.Services.AddHttpClient<ExternalOAuthProvider>();
builder.Services.AddSingleton<ITokenService, TokenService>();
builder.Services.AddSingleton<LegalSettingsStore>();

builder.Services.AddAuthentication(CookieAuthenticationDefaults.AuthenticationScheme)
    .AddCookie(options =>
    {
        options.Cookie.Name = "orb.session";
        options.Cookie.HttpOnly = true;
        options.Cookie.SameSite = SameSiteMode.Lax;
        options.Cookie.SecurePolicy = builder.Environment.IsDevelopment()
            ? CookieSecurePolicy.SameAsRequest
            : CookieSecurePolicy.Always;
        options.SlidingExpiration = false;
        options.Events.OnValidatePrincipal = AuthEndpoints.ValidatePrincipalAsync;
        options.Events.OnRedirectToLogin = ctx =>
        {
            ctx.Response.StatusCode = StatusCodes.Status401Unauthorized;
            return Task.CompletedTask;
        };
        options.Events.OnRedirectToAccessDenied = ctx =>
        {
            ctx.Response.StatusCode = StatusCodes.Status403Forbidden;
            return Task.CompletedTask;
        };
    });

builder.Services.AddAuthorizationBuilder()
    .AddPolicy("VerifiedUser", policy => policy
        .RequireAuthenticatedUser()
        .RequireClaim("orb:verified", "true"))
    .AddPolicy("TelemetryViewer", policy => policy
        .RequireAuthenticatedUser()
        .RequireAssertion(ctx =>
            ctx.User.IsInRole(nameof(UserRole.Admin)) ||
            ctx.User.HasClaim("orb:telemetry", "true")))
    .AddPolicy("AdminOnly", policy => policy
        .RequireAuthenticatedUser()
        .RequireRole(nameof(UserRole.Admin)));

builder.Services.AddCors(options =>
{
    options.AddDefaultPolicy(policy =>
    {
        policy.WithOrigins(serverOptions.AllowedOrigins)
            .AllowAnyHeader()
            .AllowAnyMethod()
            .AllowCredentials();
    });
});

builder.Services.AddRateLimiter(options =>
{
    options.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
    options.AddPolicy("auth", context =>
        RateLimitPartition.GetFixedWindowLimiter(
            RateLimitKey(context),
            _ => new FixedWindowRateLimiterOptions
            {
                PermitLimit = 20,
                Window = TimeSpan.FromMinutes(1),
                QueueLimit = 0
            }));
    options.AddPolicy("api", context => // signed-in use; an admin may edit many pilots in a row
        RateLimitPartition.GetFixedWindowLimiter(
            RateLimitKey(context),
            _ => new FixedWindowRateLimiterOptions
            {
                PermitLimit = 120,
                Window = TimeSpan.FromMinutes(1),
                QueueLimit = 0
            }));
    options.AddPolicy("ws", context =>
        RateLimitPartition.GetFixedWindowLimiter(
            RateLimitKey(context),
            _ => new FixedWindowRateLimiterOptions
            {
                PermitLimit = 30,
                Window = TimeSpan.FromMinutes(1),
                QueueLimit = 0
            }));
});

// Fleet state, gRPC, and async telemetry recording
builder.Services.AddSingleton<FleetStateStore>();
builder.Services.AddSingleton<FleetBroadcaster>();
builder.Services.AddSingleton<RelayAuthInterceptor>();
builder.Services.AddScoped<RelayGrpcService>();
builder.Services.AddSingleton<RecordingStore>();
builder.Services.AddSingleton<TelemetryRecorderService>();
builder.Services.AddHostedService(sp => sp.GetRequiredService<TelemetryRecorderService>());

builder.Services.AddGrpc(options =>
{
    options.Interceptors.Add<RelayAuthInterceptor>();
    options.MaxReceiveMessageSize = 64 * 1024;
});

var app = builder.Build();

// Apply EF Core migrations on startup when using PostgreSQL
using (var scope = app.Services.CreateScope())
{
    var db = scope.ServiceProvider.GetRequiredService<OrbDbContext>();
    if (db.Database.IsRelational())
    {
        db.Database.Migrate();
    }

    var legalStore = scope.ServiceProvider.GetRequiredService<LegalSettingsStore>();
    await legalStore.ImportLegacyFileIfEmptyAsync(db);
}

app.UseForwardedHeaders();
app.UseCors();
app.UseAuthentication(); // before the rate limiter, which counts per signed-in user
app.UseRateLimiter();
app.UseWebSockets(new WebSocketOptions
{
    KeepAliveInterval = TimeSpan.FromSeconds(20)
});
app.UseAuthorization();

// Public runtime config (non-sensitive)
app.MapGet("/api/config", (Microsoft.Extensions.Options.IOptions<ServerOptions> options, IHostEnvironment env) =>
{
    var server = options.Value;
    var hasCert = !string.IsNullOrWhiteSpace(server.TlsCertificatePath)
        && File.Exists(server.TlsCertificatePath);
    var grpcTls = hasCert || (env.IsDevelopment() && server.UseDevCertificateForGrpc);
    return Results.Ok(new
    {
        publicGrpcAddress = ServerOptions.NormalizePublicGrpcAddress(server.PublicGrpcAddress),
        grpcPort = server.GrpcPort,
        grpcTls,
        version = ServerOptions.AppVersion
    });
});

// Health check
app.MapGet("/health", (FleetStateStore state, TelemetryRecorderService recorder) => Results.Ok(new
{
    status = "ok",
    onlinePilots = state.OnlinePilotCount,
    recordingActive = recorder.GetActiveRecording() is not null
}));

// Endpoints
app.MapGrpcService<RelayGrpcService>();
app.MapRelayWebSocket();
app.MapAuthEndpoints();
app.MapAdminWebSocket();
app.MapSelfTelemetryWebSocket();
app.MapRecordingEndpoints();
app.MapReplayWebSocket();

app.Run();

static string RateLimitKey(HttpContext context) =>
    AuthEndpoints.TryGetUserId(context.User, out var userId)
        ? userId.ToString()
        : context.Connection.RemoteIpAddress?.ToString() ?? "unknown";

public partial class Program;
