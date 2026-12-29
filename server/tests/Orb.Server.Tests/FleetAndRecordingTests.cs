using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Orb.Server.Configuration;
using Orb.Server.Data;
using Orb.Server.Data.Entities;
using Orb.Server.Recording;
using Orb.Server.State;
using Orb.Server.WebSockets;
using Xunit;

namespace Orb.Server.Tests;

public sealed class FleetAndRecordingTests
{
    [Fact]
    public async Task AsyncRecorder_WritesRawChunks_AndCompressesAfterStop()
    {
        var tempDir = Path.Combine(Path.GetTempPath(), $"orb_rec_test_{Guid.NewGuid():N}");
        Directory.CreateDirectory(tempDir);

        try
        {
            var dbName = $"orb_rec_{Guid.NewGuid():N}";
            var services = new ServiceCollection();
            services.AddDbContext<OrbDbContext>(opt => opt.UseInMemoryDatabase(dbName));
            using var sp = services.BuildServiceProvider();

            var recOptions = Options.Create(new RecordingOptions
            {
                StoragePath = tempDir,
                ChunkDurationSeconds = 1,
                LowDiskSpaceCompressThresholdBytes = 1, // ensure raw writes in normal test
                MinFreeDiskSpaceBytes = 1
            });

            var stateStore = new FleetStateStore();
            var broadcaster = new FleetBroadcaster();
            var store = new RecordingStore(recOptions, NullLogger<RecordingStore>.Instance);
            var recorder = new TelemetryRecorderService(
                stateStore,
                broadcaster,
                store,
                sp.GetRequiredService<IServiceScopeFactory>(),
                recOptions,
                NullLogger<TelemetryRecorderService>.Instance);

            var pilotId = Guid.NewGuid().ToString();
            var startMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            stateStore.UpsertPilotConnected(pilotId, "Ghost-2", Guid.NewGuid(), startMs);

            var session = await recorder.StartRecordingAsync("Test Op", null);
            Assert.Equal(RecordingStatus.Recording, session.Status);

            // Emit 5 Hz position + 1 Hz status frames spanning > 1s so multiple chunks are written
            for (int i = 0; i < 8; i++)
            {
                var ts = startMs + (i * 200);
                var pos = new PositionDto("Ghost-2", new Vec3Dto(i * 10, 0, 500), "Stanton", new Direction3Dto(1, 0, 0, 90, 0, 0), 500, 120, 210, false);
                stateStore.UpdatePosition(pilotId, pos, ts);
                broadcaster.BroadcastToAdmins(new WsEnvelope("position", ts, pilotId, pos));
            }

            var status = new StatusDto(
                "Ghost-2", "F7A Hornet", "ANVL_Hornet_F7A", "SCM", false, "SEATED", "PILOT", 0, "Stanton > Crusader", 50000,
                new ActorHealthDto(100, 100, "None", "None", "None", "None", "None", "None"),
                new ShipHealthDto(92, 85, 78, [80, 76]),
                new AnnunciatorsDto(true, false, true, "Nominal", "Nominal", "Nominal", "MinorOn", "Nominal", "Off", "MajorFlashing", "Nominal", "Nominal", "MajorFlashing"),
                new AmmoDto("Medium", "Medium", "Low", "Unspecified", "Unspecified", 12, 4),
                new FuelDto(0.84f, 0.65f, 1.0f),
                null);
            stateStore.UpdateStatus(pilotId, status, startMs + 1000);
            broadcaster.BroadcastToAdmins(new WsEnvelope("status", startMs + 1000, pilotId, status));

            var stopped = await recorder.StopRecordingAsync(session.Id);
            Assert.NotNull(stopped);
            Assert.Equal(RecordingStatus.Finalizing, stopped!.Status);
            Assert.True(stopped.FrameCount >= 9);

            // Read raw chunks before compression
            var rawIndex = await store.ReadIndexAsync(session.Id);
            Assert.NotNull(rawIndex);
            Assert.True(rawIndex!.Chunks.Count >= 1);
            Assert.All(rawIndex.Chunks, c => Assert.False(c.Compressed));

            // Run post-session compression
            var compressedSize = await store.CompressSessionChunksAsync(session.Id);
            Assert.True(compressedSize > 0);

            var gzIndex = await store.ReadIndexAsync(session.Id);
            Assert.NotNull(gzIndex);
            Assert.All(gzIndex!.Chunks, c => Assert.True(c.Compressed));

            // Verify lines can be read back transparently from compressed chunks (including opening snapshot)
            var readLines = new List<RecordedLine>();
            foreach (var chunk in gzIndex.Chunks)
            {
                await foreach (var line in store.ReadChunkLinesAsync(session.Id, chunk))
                {
                    readLines.Add(line);
                }
            }

            Assert.Contains(readLines, l => l.Json.Contains("\"type\":\"snapshot\""));
            Assert.Contains(readLines, l => l.Json.Contains("\"type\":\"position\""));
            Assert.Contains(readLines, l => l.Json.Contains("\"type\":\"status\""));
        }
        finally
        {
            if (Directory.Exists(tempDir))
            {
                Directory.Delete(tempDir, recursive: true);
            }
        }
    }

    [Fact]
    public async Task Recorder_UsesServerClock_AllowsOneStart_AndReportsWriteFailure()
    {
        var tempDir = Path.Combine(Path.GetTempPath(), $"orb_rec_clock_{Guid.NewGuid():N}");
        try
        {
            var dbName = $"orb_rec_clock_{Guid.NewGuid():N}";
            var services = new ServiceCollection();
            services.AddDbContext<OrbDbContext>(opt => opt.UseInMemoryDatabase(dbName));
            using var sp = services.BuildServiceProvider();
            var recOptions = Options.Create(new RecordingOptions { StoragePath = tempDir, MinFreeDiskSpaceBytes = 1, LowDiskSpaceCompressThresholdBytes = 1 });
            var broadcaster = new FleetBroadcaster();
            var store = new RecordingStore(recOptions, NullLogger<RecordingStore>.Instance);
            var recorder = new TelemetryRecorderService(
                new FleetStateStore(), broadcaster, store, sp.GetRequiredService<IServiceScopeFactory>(),
                recOptions, NullLogger<TelemetryRecorderService>.Instance);

            // A double click starts one recording, not two
            var starts = Enumerable.Range(0, 2).Select(_ => Task.Run(() => recorder.StartRecordingAsync("Op", null))).ToArray();
            await Assert.ThrowsAsync<InvalidOperationException>(() => Task.WhenAll(starts));
            var session = await Assert.Single(starts, t => t.IsCompletedSuccessfully);

            // A pilot whose PC clock is 5 minutes fast must not stretch the recording
            var fast = DateTimeOffset.UtcNow.AddMinutes(5).ToUnixTimeMilliseconds();
            broadcaster.BroadcastToAdmins(new WsEnvelope("position", fast, "p1"));
            await recorder.StopRecordingAsync();
            var index = await store.ReadIndexAsync(session.Id);
            Assert.InRange(index!.DurationMs, 0, 60_000);

            // A recording that cannot be written ends as Failed, not Completed
            var broken = await recorder.StartRecordingAsync("Broken", null);
            await recorder.StopRecordingAsync(); // baseline: a normal stop finalizes
            await File.WriteAllTextAsync(Path.Combine(tempDir, "blocker"), "x");
            recOptions.Value.StoragePath = Path.Combine(tempDir, "ok");
            var failing = await recorder.StartRecordingAsync("Failing", null);
            recOptions.Value.StoragePath = Path.Combine(tempDir, "blocker"); // a file, so index writes fail
            var stopped = await recorder.StopRecordingAsync(failing.Id);
            Assert.Equal(RecordingStatus.Failed, stopped!.Status);
            Assert.NotEqual(broken.Id, failing.Id);
        }
        finally
        {
            if (Directory.Exists(tempDir)) Directory.Delete(tempDir, recursive: true);
        }
    }

    [Fact]
    public async Task RecoverInterruptedSessions_QueuesRawChunksAndFailsEmptyOnes()
    {
        var tempDir = Path.Combine(Path.GetTempPath(), $"orb_rec_recover_{Guid.NewGuid():N}");
        Directory.CreateDirectory(tempDir);

        try
        {
            var dbName = $"orb_rec_recover_{Guid.NewGuid():N}";
            var services = new ServiceCollection();
            services.AddDbContext<OrbDbContext>(opt => opt.UseInMemoryDatabase(dbName));
            using var sp = services.BuildServiceProvider();

            var recOptions = Options.Create(new RecordingOptions { StoragePath = tempDir });
            var store = new RecordingStore(recOptions, NullLogger<RecordingStore>.Instance);
            var recorder = new TelemetryRecorderService(
                new FleetStateStore(),
                new FleetBroadcaster(),
                store,
                sp.GetRequiredService<IServiceScopeFactory>(),
                recOptions,
                NullLogger<TelemetryRecorderService>.Instance);

            var withChunksId = Guid.NewGuid();
            var emptyId = Guid.NewGuid();

            // Write an index + raw chunk for withChunksId to simulate a crash mid-recording
            var dir = store.EnsureSessionDirectory(withChunksId);
            await File.WriteAllTextAsync(Path.Combine(dir, "chunk_000000.ndjson"), "0\t{\"type\":\"snapshot\"}\n");
            await store.WriteIndexAsync(withChunksId, new RecordingIndex(
                withChunksId, "Crashed Op", 1000, 5000,
                [new RecordingChunkInfo(0, "chunk_000000.ndjson", 0, 5000, 1, false)]));

            using (var scope = sp.CreateScope())
            {
                var db = scope.ServiceProvider.GetRequiredService<OrbDbContext>();
                db.RecordingSessions.Add(new RecordingSession { Id = withChunksId, Name = "Crashed Op", Status = RecordingStatus.Recording, StorageRelativePath = withChunksId.ToString("N") });
                db.RecordingSessions.Add(new RecordingSession { Id = emptyId, Name = "Empty Op", Status = RecordingStatus.Recording, StorageRelativePath = emptyId.ToString("N") });
                await db.SaveChangesAsync();
            }

            var queued = await recorder.RecoverInterruptedSessionsAsync();
            Assert.Equal(1, queued);

            using (var scope = sp.CreateScope())
            {
                var db = scope.ServiceProvider.GetRequiredService<OrbDbContext>();
                var recovered = await db.RecordingSessions.FindAsync(withChunksId);
                var failed = await db.RecordingSessions.FindAsync(emptyId);
                Assert.Equal(RecordingStatus.Finalizing, recovered!.Status);
                Assert.Equal(5000, recovered.DurationMs);
                Assert.Equal(RecordingStatus.Failed, failed!.Status);
            }
        }
        finally
        {
            if (Directory.Exists(tempDir))
            {
                Directory.Delete(tempDir, recursive: true);
            }
        }
    }

    [Fact]
    public async Task StartRecordingAsync_SanitizesControlCharactersInNameAndLogs()
    {
        var tempDir = Path.Combine(Path.GetTempPath(), $"orb_rec_sanitize_{Guid.NewGuid():N}");
        Directory.CreateDirectory(tempDir);

        try
        {
            var dbName = $"orb_rec_sanitize_{Guid.NewGuid():N}";
            var services = new ServiceCollection();
            services.AddDbContext<OrbDbContext>(opt => opt.UseInMemoryDatabase(dbName));
            using var sp = services.BuildServiceProvider();

            var recOptions = Options.Create(new RecordingOptions
            {
                StoragePath = tempDir,
                MinFreeDiskSpaceBytes = 1,
                LowDiskSpaceCompressThresholdBytes = 1
            });

            var logger = new CapturingLogger<TelemetryRecorderService>();
            var recorder = new TelemetryRecorderService(
                new FleetStateStore(),
                new FleetBroadcaster(),
                new RecordingStore(recOptions, NullLogger<RecordingStore>.Instance),
                sp.GetRequiredService<IServiceScopeFactory>(),
                recOptions,
                logger);

            var session = await recorder.StartRecordingAsync("  Op\r\nForged\tEntry\0Name  ", null);
            Assert.Equal("OpForgedEntryName", session.Name);

            var startLog = Assert.Single(logger.Messages, m => m.Contains("Started telemetry recording"));
            Assert.DoesNotContain("\r", startLog);
            Assert.DoesNotContain("\n", startLog);
            Assert.Contains("OpForgedEntryName", startLog);

            await recorder.StopRecordingAsync(session.Id);

            // A name containing only control characters falls back to the default timestamped name.
            var fallback = await recorder.StartRecordingAsync("\r\n\t\0", null);
            Assert.StartsWith("Fleet Op ", fallback.Name);
            Assert.EndsWith(" UTC", fallback.Name);

            await recorder.StopRecordingAsync(fallback.Id);

            // The column holds 200 characters; the emoji across that limit is dropped whole.
            var tooLong = await recorder.StartRecordingAsync(new string('a', 199) + "\U0001F680 op", null);
            Assert.Equal(new string('a', 199), tooLong.Name);

            // Host shutdown with its time already used up still saves the recording.
            await recorder.StopAsync(new CancellationToken(canceled: true));
            Assert.True(File.Exists(Path.Combine(tempDir, tooLong.Id.ToString("N"), "index.json")));
        }
        finally
        {
            if (Directory.Exists(tempDir))
            {
                Directory.Delete(tempDir, recursive: true);
            }
        }
    }

    private sealed class CapturingLogger<T> : ILogger<T>
    {
        public List<string> Messages { get; } = [];

        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel) => true;

        public void Log<TState>(
            LogLevel logLevel,
            EventId eventId,
            TState state,
            Exception? exception,
            Func<TState, Exception?, string> formatter)
        {
            Messages.Add(formatter(state, exception));
        }
    }

    [Fact]
    public async Task PilotProfile_TracksInPlaceJsonListMutations_AndHandlesNullItems()
    {
        var dbName = $"orb_profile_{Guid.NewGuid():N}";
        var services = new ServiceCollection();
        services.AddDbContext<OrbDbContext>(opt => opt.UseInMemoryDatabase(dbName));
        using var sp = services.BuildServiceProvider();

        var userId = Guid.NewGuid();
        using (var scope = sp.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<OrbDbContext>();
            db.Users.Add(new User { Id = userId, Callsign = "Apex-1", Role = UserRole.Member, IsVerified = true });
            db.PilotProfiles.Add(new PilotProfile { UserId = userId });
            await db.SaveChangesAsync();
        }

        using (var scope = sp.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<OrbDbContext>();
            var profile = await db.PilotProfiles.FirstAsync(p => p.UserId == userId);
            profile.DisabledFields.Add("fuel");
            profile.DisabledFields.Add(null!);
            profile.DisabledCategories.Add("ammo");
            await db.SaveChangesAsync();
        }

        using (var scope = sp.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<OrbDbContext>();
            var reloaded = await db.PilotProfiles.AsNoTracking().FirstAsync(p => p.UserId == userId);
            Assert.Equal(new string?[] { "fuel", null }, reloaded.DisabledFields);
            Assert.Equal(["ammo"], reloaded.DisabledCategories);
        }
    }
}
