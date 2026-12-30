using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Orb.Server.Configuration;
using Orb.Server.Data;
using Orb.Server.Recording;
using Orb.Server.State;
using Orb.Server.WebSockets;
using Xunit;

namespace Orb.Server.Tests;

public sealed class ShardAndExclusionTests
{
    [Fact]
    public void ShardTracker_AssignsLowestLetter_SharesShard_AndReleasesWhenEmpty()
    {
        var tracker = new ShardTracker();

        // Player 1 enters shard 01 -> Shard A
        Assert.True(tracker.UpdatePilotShard("p1", "pub_euw1b_001", "EU-001"));
        var snap = tracker.GetSnapshot();
        var shardA = Assert.Single(snap);
        Assert.Equal("A", shardA.Label);
        Assert.Equal(0, shardA.ColorIndex);
        Assert.Equal("EU", shardA.Region);
        Assert.Equal(["p1"], shardA.PilotIds);

        // Player 2 enters shard 02 -> Shard B
        Assert.True(tracker.UpdatePilotShard("p2", "pub_euw1b_002", "EU-002"));
        snap = tracker.GetSnapshot();
        Assert.Equal(2, snap.Count);
        Assert.Equal("A", snap[0].Label);
        Assert.Equal("B", snap[1].Label);
        Assert.Equal(1, snap[1].ColorIndex);

        // Player 3 enters shard 01 -> joins Shard A
        Assert.True(tracker.UpdatePilotShard("p3", "pub_euw1b_001", "EU-001"));
        snap = tracker.GetSnapshot();
        Assert.Equal(2, snap.Count);
        Assert.Equal(["p1", "p3"], snap[0].PilotIds);

        // Player 1 leaves -> Shard A stays assigned because p3 is still on it
        Assert.True(tracker.RemovePilot("p1"));
        snap = tracker.GetSnapshot();
        Assert.Equal(2, snap.Count);
        Assert.Equal("A", snap[0].Label);
        Assert.Equal(["p3"], snap[0].PilotIds);

        // Player 3 leaves -> Shard A is now empty and released; Shard B remains B
        Assert.True(tracker.RemovePilot("p3"));
        snap = tracker.GetSnapshot();
        var remaining = Assert.Single(snap);
        Assert.Equal("B", remaining.Label);
        Assert.Equal(1, remaining.ColorIndex);

        // Player 4 enters shard 03 -> gets released letter A (slot 0)
        Assert.True(tracker.UpdatePilotShard("p4", "pub_euw1b_003", "EU-003"));
        snap = tracker.GetSnapshot();
        Assert.Equal(2, snap.Count);
        Assert.Equal("A", snap[0].Label);
        Assert.Equal(0, snap[0].ColorIndex);
        Assert.Equal(["p4"], snap[0].PilotIds);
        Assert.Equal("B", snap[1].Label);
    }

    [Fact]
    public void ShardTracker_DistinguishesRegionsForSameShardNumber()
    {
        var tracker = new ShardTracker();

        // Same numeric shardId "01", different regions in shardName
        tracker.UpdatePilotShard("us-pilot", "01", "US-01");
        tracker.UpdatePilotShard("eu-pilot", "01", "EU-01");

        var snap = tracker.GetSnapshot();
        Assert.Equal(2, snap.Count);
        Assert.Equal("A", snap[0].Label);
        Assert.Equal("US", snap[0].Region);
        Assert.Equal(["us-pilot"], snap[0].PilotIds);

        Assert.Equal("B", snap[1].Label);
        Assert.Equal("EU", snap[1].Region);
        Assert.Equal(["eu-pilot"], snap[1].PilotIds);

        // AWS-style region detection
        Assert.Equal("US", ShardTracker.DetectRegion("pub_use1b_10492032_010"));
        Assert.Equal("EU", ShardTracker.DetectRegion("pub_euw1b_10492032_010"));
        Assert.Equal("ASIA", ShardTracker.DetectRegion("pub_aps1a_10492032_010"));
        Assert.Equal("AUS", ShardTracker.DetectRegion("pub_apse2a_10492032_010"));
    }

    [Fact]
    public void TargetShard_NotifiesWrongShardPilots_AndClearsWhenEmpty()
    {
        var store = new FleetStateStore();
        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var c1 = Guid.NewGuid();
        var c2 = Guid.NewGuid();
        store.UpsertPilotConnected("p1", "Lead-1", c1, now);
        store.UpsertPilotConnected("p2", "Wing-2", c2, now);

        var stA = new StatusDto("Lead-1", "", "", "", false, "", "", 0, "", 0, null, null, null, null, null, null, "pub_euw1b_001", "EU-001");
        var stB = new StatusDto("Wing-2", "", "", "", false, "", "", 0, "", 0, null, null, null, null, null, null, "pub_euw1b_002", "EU-002");
        store.UpdateStatus("p1", stA, now, out _);
        store.UpdateStatus("p2", stB, now, out _);

        // Mark Shard A as target
        Assert.True(store.SetTargetShard("pub_euw1b_001"));
        var snap = store.GetShardsSnapshot();
        Assert.True(snap[0].IsTarget);
        Assert.False(snap[1].IsTarget);

        // p1 is on target shard -> onTarget = true, no join list needed
        var s1 = store.BuildPilotShardStatus("p1");
        Assert.Equal("A", s1.CurrentShardLabel);
        Assert.Equal("A", s1.TargetShardLabel);
        Assert.True(s1.OnTargetShard);
        Assert.Empty(s1.JoinCallsigns);

        // p2 is on Shard B -> onTarget = false, told to join Lead-1 on Shard A
        var s2 = store.BuildPilotShardStatus("p2");
        Assert.Equal("B", s2.CurrentShardLabel);
        Assert.Equal("A", s2.TargetShardLabel);
        Assert.False(s2.OnTargetShard);
        Assert.Equal(["Lead-1"], s2.JoinCallsigns);

        // When p1 leaves Shard A, Shard A disappears AND target marking clears automatically
        Assert.True(store.RemovePilotIfConnection("p1", c1, out _, out var shardsChanged));
        Assert.True(shardsChanged);
        var after = store.GetShardsSnapshot();
        var onlyB = Assert.Single(after);
        Assert.Equal("B", onlyB.Label);
        Assert.False(onlyB.IsTarget);

        var s2After = store.BuildPilotShardStatus("p2");
        Assert.Equal(string.Empty, s2After.TargetShardLabel);
        Assert.True(s2After.OnTargetShard);
        Assert.Empty(s2After.JoinCallsigns);
    }

    [Fact]
    public async Task Recorder_HonorsStartExclusions_KeepsIncludedPilots_AndSupportsMidwayReinclusion()
    {
        var tempDir = Path.Combine(Path.GetTempPath(), $"orb_excl_test_{Guid.NewGuid():N}");
        Directory.CreateDirectory(tempDir);

        try
        {
            var services = new ServiceCollection();
            services.AddDbContext<OrbDbContext>(opt => opt.UseInMemoryDatabase($"orb_excl_{Guid.NewGuid():N}"));
            using var sp = services.BuildServiceProvider();

            var recOptions = Options.Create(new RecordingOptions
            {
                StoragePath = tempDir,
                ChunkDurationSeconds = 60,
                LowDiskSpaceCompressThresholdBytes = 1,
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

            var nowMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            stateStore.UpsertPilotConnected("pilot-in", "Alpha-1", Guid.NewGuid(), nowMs);
            stateStore.UpsertPilotConnected("pilot-out", "Solo-9", Guid.NewGuid(), nowMs);

            // Exclude Solo-9 BEFORE recording starts
            stateStore.ExcludePilot("pilot-out");

            var session = await recorder.StartRecordingAsync("Op With Exclusion", null);

            var active = recorder.GetActiveRecording();
            Assert.NotNull(active);
            var excl = Assert.Single(active!.ExcludedPilots!);
            Assert.Equal("pilot-out", excl.PilotId);
            Assert.Equal("Solo-9", excl.Callsign);

            // Emit positions for both pilots: Solo-9 must be ignored
            var posIn1 = new PositionDto("Alpha-1", new Vec3Dto(1, 2, 3), "Stanton", null, 100, 50, 200, false);
            var posOutIgnored = new PositionDto("Solo-9", new Vec3Dto(9, 9, 9), "Stanton", null, 999, 99, 500, false);
            stateStore.UpdatePosition("pilot-in", posIn1, nowMs + 100);
            broadcaster.BroadcastToAdmins(new WsEnvelope("position", nowMs + 100, "pilot-in", posIn1));
            stateStore.UpdatePosition("pilot-out", posOutIgnored, nowMs + 120);
            broadcaster.BroadcastToAdmins(new WsEnvelope("position", nowMs + 120, "pilot-out", posOutIgnored));

            // Excluding Alpha-1 in live view AFTER recording started must NOT drop them from this recording
            stateStore.ExcludePilot("pilot-in");
            var posIn2 = new PositionDto("Alpha-1", new Vec3Dto(4, 5, 6), "Stanton", null, 110, 55, 222, false);
            stateStore.UpdatePosition("pilot-in", posIn2, nowMs + 200);
            broadcaster.BroadcastToAdmins(new WsEnvelope("position", nowMs + 200, "pilot-in", posIn2));

            // Re-include Solo-9 midway through the recording
            stateStore.IncludePilot("pilot-out");
            Assert.True(recorder.IncludePilotInActiveRecording("pilot-out"));
            Assert.Empty(recorder.GetActiveRecording()!.ExcludedPilots!);

            var posOutIncluded = new PositionDto("Solo-9", new Vec3Dto(10, 20, 30), "Stanton", null, 300, 40, 333, false);
            stateStore.UpdatePosition("pilot-out", posOutIncluded, nowMs + 300);
            broadcaster.BroadcastToAdmins(new WsEnvelope("position", nowMs + 300, "pilot-out", posOutIncluded));

            await recorder.StopRecordingAsync(session.Id);

            var index = await store.ReadIndexAsync(session.Id);
            Assert.NotNull(index);
            var lines = new List<RecordedLine>();
            foreach (var chunk in index!.Chunks)
            {
                await foreach (var line in store.ReadChunkLinesAsync(session.Id, chunk))
                {
                    lines.Add(line);
                }
            }

            // Opening snapshot contains Alpha-1, not Solo-9
            var firstSnap = lines.First(l => l.Json.Contains("\"type\":\"snapshot\""));
            Assert.Contains("Alpha-1", firstSnap.Json);
            Assert.DoesNotContain("Solo-9", firstSnap.Json);

            // Alpha-1's post-live-exclude frame (speed 222) IS still recorded
            Assert.Contains(lines, l => l.Json.Contains("\"pilotId\":\"pilot-in\"") && l.Json.Contains("222"));

            // Solo-9's pre-reinclusion frame (speed 500) was NOT recorded, except via synthetic state or post-reinclusion (speed 333)
            Assert.Contains(lines, l => l.Json.Contains("\"pilotId\":\"pilot-out\"") && l.Json.Contains("333"));
            // Specifically verify no position frame for pilot-out occurred before pilotOnline injection
            var firstOutIdx = lines.FindIndex(l => l.Json.Contains("\"pilotId\":\"pilot-out\""));
            Assert.True(firstOutIdx > 0);
            Assert.Contains("\"type\":\"pilotOnline\"", lines[firstOutIdx].Json);
        }
        finally
        {
            if (Directory.Exists(tempDir))
            {
                Directory.Delete(tempDir, recursive: true);
            }
        }
    }
}
