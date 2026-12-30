using System.Collections.Concurrent;
using System.IO.Compression;
using System.Text;
using System.Threading.Channels;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using Orb.Server.Configuration;
using Orb.Server.Data;
using Orb.Server.Data.Entities;
using Orb.Server.State;
using Orb.Server.WebSockets;

namespace Orb.Server.Recording;

public sealed record ActiveRecordingInfo(
    Guid SessionId,
    string Name,
    DateTimeOffset StartedAt,
    long FrameCount,
    long DroppedFrameCount,
    int PeakPilotCount,
    IReadOnlyList<ExcludedPilotDto>? ExcludedPilots = null);

/// <summary>
/// Realtime-safe asynchronous telemetry recorder.
/// Live frames are pushed via non-blocking Channel.TryWrite and written as uncompressed 10s chunks
/// (switching to inline GZip only if disk space is low), then compressed asynchronously after stop.
/// </summary>
public sealed class TelemetryRecorderService(
    FleetStateStore stateStore,
    FleetBroadcaster broadcaster,
    RecordingStore recordingStore,
    IServiceScopeFactory scopeFactory,
    IOptions<RecordingOptions> options,
    ILogger<TelemetryRecorderService> logger) : BackgroundService
{
    private readonly Lock _stateLock = new();
    private readonly SemaphoreSlim _startStop = new(1, 1);
    private readonly Channel<Guid> _compressionQueue = Channel.CreateUnbounded<Guid>();

    private ActiveRecordingRun? _activeRun;

    public ActiveRecordingInfo? GetActiveRecording()
    {
        lock (_stateLock)
        {
            if (_activeRun is null)
            {
                return null;
            }

            var excludedPilots = _activeRun.ExcludedPilotIds.Keys
                .OrderBy(id => id, StringComparer.Ordinal)
                .Select(id => new ExcludedPilotDto(id, stateStore.GetPilotCallsign(id)))
                .ToArray();

            return new ActiveRecordingInfo(
                _activeRun.SessionId,
                _activeRun.Name,
                _activeRun.StartedAt,
                Interlocked.Read(ref _activeRun.FrameCount),
                Interlocked.Read(ref _activeRun.DroppedFrameCount),
                _activeRun.PeakPilotCount,
                excludedPilots);
        }
    }

    public async Task<RecordingSession> StartRecordingAsync(
        string? name,
        Guid? startedByUserId,
        CancellationToken ct = default)
    {
        await _startStop.WaitAsync(ct);
        try
        {
            return await StartRecordingCoreAsync(name, startedByUserId, ct);
        }
        finally
        {
            _startStop.Release();
        }
    }

    private async Task<RecordingSession> StartRecordingCoreAsync(
        string? name,
        Guid? startedByUserId,
        CancellationToken ct)
    {
        var (_, _, isCritical) = recordingStore.CheckDiskSpace();
        if (isCritical)
        {
            throw new InvalidOperationException("Insufficient free disk space to start telemetry recording.");
        }

        lock (_stateLock)
        {
            if (_activeRun is not null)
            {
                throw new InvalidOperationException("A telemetry recording session is already active.");
            }
        }

        var now = DateTimeOffset.UtcNow;
        var sessionId = Guid.NewGuid();
        var resolvedName = SanitizeRecordingName(name, now);

        var initialExcluded = stateStore.GetExcludedPilotIds();
        var initialExcludedSet = new HashSet<string>(initialExcluded, StringComparer.Ordinal);

        var session = new RecordingSession
        {
            Id = sessionId,
            Name = resolvedName,
            StartedByUserId = startedByUserId,
            Status = RecordingStatus.Recording,
            StartedAt = now,
            PeakPilotCount = stateStore.CountOnlinePilotsExcluding(initialExcludedSet),
            StorageRelativePath = sessionId.ToString("N")
        };

        recordingStore.EnsureSessionDirectory(sessionId);

        using (var scope = scopeFactory.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<OrbDbContext>();
            db.RecordingSessions.Add(session);
            await db.SaveChangesAsync(ct);
        }

        var capacity = Math.Max(1024, options.Value.ChannelCapacity);
        var channel = Channel.CreateBounded<RecordedLine>(new BoundedChannelOptions(capacity)
        {
            SingleReader = true,
            SingleWriter = false,
            FullMode = BoundedChannelFullMode.Wait // TryWrite returns false when full, so drops are counted
        });

        var run = new ActiveRecordingRun(sessionId, resolvedName, now, channel, initialExcluded);

        // Register non-blocking tap on broadcaster
        var tapId = broadcaster.RegisterRecordingTap((envelope, json) =>
        {
            // Live UI-only exclusion list broadcasts are not part of recorded telemetry.
            if (envelope.Type == "excludedPilots")
            {
                return;
            }

            if (envelope.PilotId is not null && run.ExcludedPilotIds.ContainsKey(envelope.PilotId))
            {
                return;
            }

            var offsetMs = Math.Max(0, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() - run.StartedAtMs);
            var pilots = stateStore.CountOnlinePilotsExcluding(run.GetExcludedSet());
            if (pilots > run.PeakPilotCount)
            {
                run.PeakPilotCount = pilots;
            }

            var lineJson = envelope.Type == "shards"
                ? WsJson.Serialize(new WsEnvelope("shards", envelope.Ts, Data: stateStore.CreateSnapshot(run.GetExcludedSet()).Shards))
                : json;

            if (run.Channel.Writer.TryWrite(new RecordedLine(offsetMs, lineJson)))
            {
                Interlocked.Increment(ref run.FrameCount);
            }
            else
            {
                Interlocked.Increment(ref run.DroppedFrameCount);
            }
        });
        run.TapId = tapId;

        // Capture the t=0 keyframe synchronously before returning so immediate mid-recording
        // mutations (e.g. re-including a pilot) cannot race with opening chunk 0.
        var initialSnapshotJson = WsJson.Serialize(
            new WsEnvelope("snapshot", run.StartedAtMs, Data: stateStore.CreateSnapshot(initialExcludedSet)));

        lock (_stateLock)
        {
            _activeRun = run;
        }

        run.WriterTask = Task.Run(() => RunChunkWriterLoopAsync(run, initialSnapshotJson), CancellationToken.None);
        logger.LogInformation(
            "Started telemetry recording {SessionId} ({Name})",
            sessionId,
            resolvedName.Replace("\r", string.Empty).Replace("\n", string.Empty));
        return session;
    }

    /// <summary>
    /// Re-includes a pilot who was excluded when the active recording started,
    /// so their telemetry is captured from this moment onward.
    /// </summary>
    public bool IncludePilotInActiveRecording(string pilotId)
    {
        ActiveRecordingRun? run;
        lock (_stateLock)
        {
            run = _activeRun;
        }

        if (run is null || !run.ExcludedPilotIds.TryRemove(pilotId, out _))
        {
            return false;
        }

        // Inject current state immediately so replay sees the pilot join cleanly at this offset.
        var nowMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var offsetMs = Math.Max(0, nowMs - run.StartedAtMs);
        var snap = stateStore.GetPilotSnapshot(pilotId);
        if (snap is not null)
        {
            var excludedSet = run.GetExcludedSet();
            var onlineCount = stateStore.CountOnlinePilotsExcluding(excludedSet);
            if (onlineCount > run.PeakPilotCount)
            {
                run.PeakPilotCount = onlineCount;
            }

            WriteSyntheticFrame(run, offsetMs, new WsEnvelope("pilotOnline", nowMs, pilotId, new PilotPresenceDto(snap.Callsign, onlineCount)));
            if (snap.Status is not null)
            {
                WriteSyntheticFrame(run, offsetMs, new WsEnvelope("status", nowMs, pilotId, snap.Status));
            }
            if (snap.Position is not null)
            {
                WriteSyntheticFrame(run, offsetMs, new WsEnvelope("position", nowMs, pilotId, snap.Position));
            }
            WriteSyntheticFrame(run, offsetMs, new WsEnvelope("shards", nowMs, Data: stateStore.CreateSnapshot(excludedSet).Shards));
        }

        logger.LogInformation(
            "Re-included pilot {PilotId} into active recording {SessionId}",
            pilotId.Replace("\r", string.Empty).Replace("\n", string.Empty),
            run.SessionId);
        return true;
    }

    private static void WriteSyntheticFrame(ActiveRecordingRun run, long offsetMs, WsEnvelope envelope)
    {
        var json = WsJson.Serialize(envelope);
        if (run.Channel.Writer.TryWrite(new RecordedLine(offsetMs, json)))
        {
            Interlocked.Increment(ref run.FrameCount);
        }
        else
        {
            Interlocked.Increment(ref run.DroppedFrameCount);
        }
    }

    public async Task<RecordingSession?> StopRecordingAsync(Guid? expectedSessionId = null, CancellationToken ct = default)
    {
        await _startStop.WaitAsync(ct);
        try
        {
            // Once started, a stop always finishes: a closed browser tab must not leave it half done.
            return await StopRecordingCoreAsync(expectedSessionId);
        }
        finally
        {
            _startStop.Release();
        }
    }

    private async Task<RecordingSession?> StopRecordingCoreAsync(Guid? expectedSessionId)
    {
        ActiveRecordingRun? run;
        lock (_stateLock)
        {
            if (_activeRun is null)
            {
                return null;
            }
            if (expectedSessionId.HasValue && _activeRun.SessionId != expectedSessionId.Value)
            {
                return null;
            }

            run = _activeRun;
            _activeRun = null;
        }

        broadcaster.UnregisterRecordingTap(run.TapId);
        run.Channel.Writer.TryComplete();

        if (run.WriterTask is not null)
        {
            await run.WriterTask;
        }

        var endedAt = DateTimeOffset.UtcNow;
        var durationMs = Math.Max(0, (long)(endedAt - run.StartedAt).TotalMilliseconds);
        var dir = recordingStore.GetSessionDirectory(run.SessionId);
        var rawSize = recordingStore.CalculateDirectorySize(dir);

        RecordingSession? entity;
        using (var scope = scopeFactory.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<OrbDbContext>();
            entity = await db.RecordingSessions.FirstOrDefaultAsync(r => r.Id == run.SessionId);
            if (run.Failed)
            {
                return entity; // the writer already stored the reason
            }
            if (entity is not null)
            {
                entity.EndedAt = endedAt;
                entity.DurationMs = durationMs;
                entity.PeakPilotCount = run.PeakPilotCount;
                entity.FrameCount = Interlocked.Read(ref run.FrameCount);
                entity.DroppedFrameCount = Interlocked.Read(ref run.DroppedFrameCount);
                entity.FileSizeBytes = rawSize;
                entity.Status = RecordingStatus.Finalizing;
                await db.SaveChangesAsync();
            }
        }

        // Queue async post-session compression so the live server stays completely responsive
        _compressionQueue.Writer.TryWrite(run.SessionId);
        logger.LogInformation(
            "Stopped telemetry recording {SessionId}: {Frames} frames, {Dropped} dropped, queued for compression",
            run.SessionId,
            Interlocked.Read(ref run.FrameCount),
            Interlocked.Read(ref run.DroppedFrameCount));

        return entity;
    }

    public async Task<int> RecoverInterruptedSessionsAsync(CancellationToken ct = default)
    {
        var queued = 0;
        try
        {
            using var scope = scopeFactory.CreateScope();
            var db = scope.ServiceProvider.GetRequiredService<OrbDbContext>();
            var pending = await db.RecordingSessions
                .Where(r => r.Status == RecordingStatus.Recording || r.Status == RecordingStatus.Finalizing)
                .ToListAsync(ct);

            foreach (var session in pending)
            {
                var index = await recordingStore.ReadIndexAsync(session.Id, ct);
                if (index is null || index.Chunks.Count == 0)
                {
                    session.EndedAt ??= DateTimeOffset.UtcNow;
                    session.Status = RecordingStatus.Failed;
                    session.ErrorMessage = "Interrupted before any chunks were written.";
                    continue;
                }

                if (session.Status == RecordingStatus.Recording)
                {
                    session.EndedAt ??= DateTimeOffset.UtcNow;
                    session.DurationMs = Math.Max(session.DurationMs, index.DurationMs);
                    session.FileSizeBytes = recordingStore.CalculateDirectorySize(recordingStore.GetSessionDirectory(session.Id));
                    session.Status = RecordingStatus.Finalizing;
                }

                _compressionQueue.Writer.TryWrite(session.Id);
                queued++;
            }

            if (pending.Count > 0)
            {
                await db.SaveChangesAsync(ct);
                logger.LogInformation("Recovered {Count} interrupted recording(s) on startup ({Queued} queued for compression)", pending.Count, queued);
            }
        }
        catch (Exception ex)
        {
            logger.LogWarning(ex, "Could not scan PostgreSQL for interrupted recordings on startup.");
        }

        return queued;
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        await RecoverInterruptedSessionsAsync(stoppingToken);

        // Background post-session compressor worker
        await foreach (var sessionId in _compressionQueue.Reader.ReadAllAsync(stoppingToken))
        {
            try
            {
                logger.LogInformation("Compressing recording {SessionId} in background...", sessionId);
                var compressedSize = await recordingStore.CompressSessionChunksAsync(sessionId, stoppingToken);

                using var scope = scopeFactory.CreateScope();
                var db = scope.ServiceProvider.GetRequiredService<OrbDbContext>();
                var entity = await db.RecordingSessions.FirstOrDefaultAsync(r => r.Id == sessionId, stoppingToken);
                if (entity is not null)
                {
                    entity.FileSizeBytes = compressedSize;
                    entity.Status = RecordingStatus.Completed;
                    await db.SaveChangesAsync(stoppingToken);
                }

                logger.LogInformation("Completed background compression for recording {SessionId} ({Bytes} bytes)", sessionId, compressedSize);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                break;
            }
            catch (Exception ex)
            {
                logger.LogError(ex, "Background compression failed for recording {SessionId}", sessionId);
                try
                {
                    using var scope = scopeFactory.CreateScope();
                    var db = scope.ServiceProvider.GetRequiredService<OrbDbContext>();
                    var entity = await db.RecordingSessions.FirstOrDefaultAsync(r => r.Id == sessionId, CancellationToken.None);
                    if (entity is not null)
                    {
                        entity.Status = RecordingStatus.Failed;
                        entity.ErrorMessage = ex.Message;
                        await db.SaveChangesAsync(CancellationToken.None);
                    }
                }
                catch { /* ignore secondary failure */ }
            }
        }
    }

    public override async Task StopAsync(CancellationToken cancellationToken)
    {
        // Flush any in-progress recording, even when a slow shutdown has already cancelled the token
        await StopRecordingAsync(null, CancellationToken.None);
        _compressionQueue.Writer.TryComplete();
        await base.StopAsync(cancellationToken);
    }

    private async Task RunChunkWriterLoopAsync(ActiveRecordingRun run, string initialSnapshotJson)
    {
        var chunkDurationMs = Math.Max(1, options.Value.ChunkDurationSeconds) * 1000L;
        var chunks = new List<RecordingChunkInfo>();
        var chunkIndex = 0;

        StreamWriter? currentWriter = null;
        string? currentFileName = null;
        bool currentCompressed = false;
        long currentChunkStartMs = 0;
        long lastOffsetMs = 0;
        int currentChunkFrames = 0;

        async Task CloseCurrentChunkAsync()
        {
            if (currentWriter is null || currentFileName is null)
            {
                return;
            }

            var writer = currentWriter;
            currentWriter = null;
            await writer.DisposeAsync(); // flushes

            chunks.Add(new RecordingChunkInfo(
                chunkIndex++,
                currentFileName,
                currentChunkStartMs,
                Math.Max(currentChunkStartMs, lastOffsetMs),
                currentChunkFrames,
                currentCompressed));

            var index = new RecordingIndex(
                run.SessionId,
                run.Name,
                run.StartedAtMs,
                Math.Max(0, lastOffsetMs),
                [.. chunks]);
            await recordingStore.WriteIndexAsync(run.SessionId, index);
        }

        async Task<bool> OpenChunkAsync(long startOffsetMs, string? prebuiltSnapshotJson = null)
        {
            var (_, isLowSpace, isCritical) = recordingStore.CheckDiskSpace();
            if (isCritical)
            {
                logger.LogWarning("Critically low disk space — stopping recording {SessionId}", run.SessionId);
                return false;
            }

            currentCompressed = isLowSpace;
            currentChunkStartMs = startOffsetMs;
            currentChunkFrames = 0;
            currentFileName = currentCompressed
                ? $"chunk_{chunkIndex:D6}.ndjson.gz"
                : $"chunk_{chunkIndex:D6}.ndjson";

            var fullPath = Path.Combine(recordingStore.GetSessionDirectory(run.SessionId), currentFileName);
            var fs = new FileStream(fullPath, FileMode.Create, FileAccess.Write, FileShare.Read, 65536, useAsync: true);
            Stream targetStream = currentCompressed
                ? new GZipStream(fs, CompressionLevel.Fastest, leaveOpen: false)
                : fs;

            currentWriter = new StreamWriter(targetStream, Encoding.UTF8, bufferSize: 65536, leaveOpen: false);

            // Write full-fleet keyframe snapshot at the start of every chunk for fast seeking
            var snapTs = run.StartedAtMs + startOffsetMs;
            var snapshotJson = prebuiltSnapshotJson
                ?? WsJson.Serialize(new WsEnvelope("snapshot", snapTs, Data: stateStore.CreateSnapshot(run.GetExcludedSet())));
            await currentWriter.WriteLineAsync($"{startOffsetMs}\t{snapshotJson}");
            currentChunkFrames++;
            return true;
        }

        const string diskFull = "Stopped: insufficient free disk space.";
        string? failure = null;
        try
        {
            // Always open chunk 0 immediately with an initial keyframe
            if (!await OpenChunkAsync(0, initialSnapshotJson))
            {
                failure = diskFull;
                return;
            }

            await foreach (var line in run.Channel.Reader.ReadAllAsync())
            {
                // Streams write in parallel, so lines can arrive a moment out of order; replay needs them sorted.
                lastOffsetMs = Math.Max(lastOffsetMs, line.OffsetMs);

                if (lastOffsetMs - currentChunkStartMs >= chunkDurationMs)
                {
                    await CloseCurrentChunkAsync();
                    if (!await OpenChunkAsync(lastOffsetMs))
                    {
                        failure = diskFull;
                        break;
                    }
                }

                if (currentWriter is not null)
                {
                    await currentWriter.WriteLineAsync($"{lastOffsetMs}\t{line.Json}");
                    currentChunkFrames++;
                }
            }
        }
        catch (Exception ex)
        {
            logger.LogError(ex, "Chunk writer failed for recording {SessionId}", run.SessionId);
            failure = $"Recording failed: {ex.Message}";
        }
        finally
        {
            try
            {
                await CloseCurrentChunkAsync();
            }
            catch (Exception ex)
            {
                logger.LogError(ex, "Could not close the last chunk of recording {SessionId}", run.SessionId);
                failure ??= $"Recording failed: {ex.Message}";
            }

            if (failure is not null)
            {
                run.Failed = true;
                broadcaster.UnregisterRecordingTap(run.TapId);
                run.Channel.Writer.TryComplete();
                lock (_stateLock)
                {
                    if (_activeRun?.SessionId == run.SessionId)
                    {
                        _activeRun = null;
                    }
                }

                try
                {
                    using var scope = scopeFactory.CreateScope();
                    var db = scope.ServiceProvider.GetRequiredService<OrbDbContext>();
                    var entity = await db.RecordingSessions.FirstOrDefaultAsync(r => r.Id == run.SessionId);
                    if (entity is not null)
                    {
                        entity.EndedAt = DateTimeOffset.UtcNow;
                        entity.DurationMs = Math.Max(0, lastOffsetMs);
                        entity.FrameCount = Interlocked.Read(ref run.FrameCount);
                        entity.DroppedFrameCount = Interlocked.Read(ref run.DroppedFrameCount);
                        entity.FileSizeBytes = recordingStore.CalculateDirectorySize(recordingStore.GetSessionDirectory(run.SessionId));
                        entity.Status = RecordingStatus.Failed;
                        entity.ErrorMessage = failure;
                        await db.SaveChangesAsync();
                    }
                }
                catch (Exception ex)
                {
                    logger.LogError(ex, "Failed to mark recording {SessionId} as Failed", run.SessionId);
                }
            }
        }
    }

    private const int MaxNameLength = 200; // column limit

    private static string SanitizeRecordingName(string? name, DateTimeOffset now)
    {
        if (string.IsNullOrWhiteSpace(name))
        {
            return $"Fleet Op {now:yyyy-MM-dd HH:mm} UTC";
        }

        var cleaned = new string(name
            .Replace("\r", string.Empty)
            .Replace("\n", string.Empty)
            .Where(c => !char.IsControl(c))
            .ToArray())
            .Trim();
        if (cleaned.Length > MaxNameLength)
        {
            // Never cut an emoji in half
            cleaned = cleaned[..(char.IsHighSurrogate(cleaned[MaxNameLength - 1]) ? MaxNameLength - 1 : MaxNameLength)];
        }

        return string.IsNullOrWhiteSpace(cleaned)
            ? $"Fleet Op {now:yyyy-MM-dd HH:mm} UTC"
            : cleaned;
    }

    private sealed class ActiveRecordingRun
    {
        public ActiveRecordingRun(
            Guid sessionId,
            string name,
            DateTimeOffset startedAt,
            Channel<RecordedLine> channel,
            IEnumerable<string> initialExcludedPilotIds)
        {
            SessionId = sessionId;
            Name = name;
            StartedAt = startedAt;
            StartedAtMs = startedAt.ToUnixTimeMilliseconds();
            Channel = channel;
            foreach (var id in initialExcludedPilotIds)
            {
                ExcludedPilotIds[id] = 0;
            }
        }

        public Guid SessionId { get; }
        public string Name { get; }
        public DateTimeOffset StartedAt { get; }
        public long StartedAtMs { get; }
        public Channel<RecordedLine> Channel { get; }
        public ConcurrentDictionary<string, byte> ExcludedPilotIds { get; } = new(StringComparer.Ordinal);
        public Guid TapId { get; set; }
        public Task? WriterTask { get; set; }
        public volatile bool Failed;
        public long FrameCount;
        public long DroppedFrameCount;
        public volatile int PeakPilotCount;

        public IReadOnlySet<string> GetExcludedSet() =>
            ExcludedPilotIds.IsEmpty
                ? new HashSet<string>(StringComparer.Ordinal)
                : new HashSet<string>(ExcludedPilotIds.Keys, StringComparer.Ordinal);
    }
}
