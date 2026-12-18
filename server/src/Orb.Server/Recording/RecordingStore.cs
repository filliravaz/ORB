using System.IO.Compression;
using System.Runtime.CompilerServices;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Options;
using Orb.Server.Configuration;

namespace Orb.Server.Recording;

public sealed record RecordingChunkInfo(
    int Index,
    string FileName,
    long StartOffsetMs,
    long EndOffsetMs,
    int FrameCount,
    bool Compressed);

public sealed record RecordingIndex(
    Guid SessionId,
    string Name,
    long StartedAtMs,
    long DurationMs,
    List<RecordingChunkInfo> Chunks);

public sealed record RecordedLine(long OffsetMs, string Json);

/// <summary>
/// Manages reading, writing, seeking, and post-session GZip compression of chunked recording directories.
/// Transparently reads both raw (.ndjson) and compressed (.ndjson.gz) chunks.
/// </summary>
public sealed class RecordingStore(
    IOptions<RecordingOptions> options,
    ILogger<RecordingStore> logger)
{
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web)
    {
        WriteIndented = true
    };

    public string RootDirectory => Path.GetFullPath(options.Value.StoragePath);

    public string GetSessionDirectory(Guid sessionId) => Path.Combine(RootDirectory, sessionId.ToString("N"));

    public string EnsureSessionDirectory(Guid sessionId)
    {
        var dir = GetSessionDirectory(sessionId);
        Directory.CreateDirectory(dir);
        return dir;
    }

    public (long AvailableBytes, bool IsLowSpace, bool IsCriticalSpace) CheckDiskSpace()
    {
        try
        {
            Directory.CreateDirectory(RootDirectory);
            var root = Path.GetPathRoot(RootDirectory);
            if (!string.IsNullOrEmpty(root))
            {
                var drive = new DriveInfo(root);
                var avail = drive.AvailableFreeSpace;
                var opts = options.Value;
                return (
                    avail,
                    avail < opts.LowDiskSpaceCompressThresholdBytes,
                    avail < opts.MinFreeDiskSpaceBytes);
            }
        }
        catch (Exception ex)
        {
            logger.LogDebug(ex, "Could not query DriveInfo for {Path}", RootDirectory);
        }

        return (long.MaxValue, false, false);
    }

    public async Task WriteIndexAsync(Guid sessionId, RecordingIndex index, CancellationToken ct = default)
    {
        var dir = EnsureSessionDirectory(sessionId);
        var path = Path.Combine(dir, "index.json");
        var tempPath = path + ".tmp";
        var json = JsonSerializer.Serialize(index, JsonOptions);
        await File.WriteAllTextAsync(tempPath, json, Encoding.UTF8, ct);
        File.Move(tempPath, path, overwrite: true);
    }

    public async Task<RecordingIndex?> ReadIndexAsync(Guid sessionId, CancellationToken ct = default)
    {
        var path = Path.Combine(GetSessionDirectory(sessionId), "index.json");
        if (!File.Exists(path))
        {
            return null;
        }

        var json = await File.ReadAllTextAsync(path, Encoding.UTF8, ct);
        return JsonSerializer.Deserialize<RecordingIndex>(json, JsonOptions);
    }

    public async IAsyncEnumerable<RecordedLine> ReadChunkLinesAsync(
        Guid sessionId,
        RecordingChunkInfo chunk,
        [EnumeratorCancellation] CancellationToken ct = default)
    {
        var dir = GetSessionDirectory(sessionId);
        var primaryPath = Path.Combine(dir, chunk.FileName);

        // Handle race if post-session compression just converted .ndjson -> .ndjson.gz
        string actualPath;
        bool isGzip;
        if (File.Exists(primaryPath))
        {
            actualPath = primaryPath;
            isGzip = chunk.Compressed || primaryPath.EndsWith(".gz", StringComparison.OrdinalIgnoreCase);
        }
        else if (!primaryPath.EndsWith(".gz", StringComparison.OrdinalIgnoreCase) && File.Exists(primaryPath + ".gz"))
        {
            actualPath = primaryPath + ".gz";
            isGzip = true;
        }
        else
        {
            yield break;
        }

        await using var fileStream = new FileStream(
            actualPath,
            FileMode.Open,
            FileAccess.Read,
            FileShare.ReadWrite | FileShare.Delete,
            bufferSize: 65536,
            useAsync: true);

        Stream readStream = isGzip
            ? new GZipStream(fileStream, CompressionMode.Decompress, leaveOpen: false)
            : fileStream;

        using var reader = new StreamReader(readStream, Encoding.UTF8, detectEncodingFromByteOrderMarks: false, bufferSize: 65536);

        while (!ct.IsCancellationRequested)
        {
            var line = await reader.ReadLineAsync(ct);
            if (line is null)
            {
                break;
            }

            if (string.IsNullOrWhiteSpace(line))
            {
                continue;
            }

            // Format: "<offsetMs>\t<json>"
            var tabIdx = line.IndexOf('\t');
            if (tabIdx <= 0 || !long.TryParse(line.AsSpan(0, tabIdx), out var offsetMs))
            {
                continue;
            }

            yield return new RecordedLine(offsetMs, line[(tabIdx + 1)..]);
        }
    }

    public async Task<long> CompressSessionChunksAsync(Guid sessionId, CancellationToken ct = default)
    {
        var index = await ReadIndexAsync(sessionId, ct);
        if (index is null)
        {
            return 0;
        }

        var dir = GetSessionDirectory(sessionId);
        var updatedChunks = new List<RecordingChunkInfo>(index.Chunks.Count);

        foreach (var chunk in index.Chunks)
        {
            ct.ThrowIfCancellationRequested();

            if (chunk.Compressed || chunk.FileName.EndsWith(".gz", StringComparison.OrdinalIgnoreCase))
            {
                updatedChunks.Add(chunk);
                continue;
            }

            var rawPath = Path.Combine(dir, chunk.FileName);
            if (!File.Exists(rawPath))
            {
                updatedChunks.Add(chunk);
                continue;
            }

            var gzName = chunk.FileName + ".gz";
            var gzPath = Path.Combine(dir, gzName);
            var tmpGzPath = gzPath + ".tmp";

            await using (var input = new FileStream(rawPath, FileMode.Open, FileAccess.Read, FileShare.Read, 65536, useAsync: true))
            await using (var output = new FileStream(tmpGzPath, FileMode.Create, FileAccess.Write, FileShare.None, 65536, useAsync: true))
            await using (var gzip = new GZipStream(output, CompressionLevel.Optimal, leaveOpen: false))
            {
                await input.CopyToAsync(gzip, ct);
            }

            File.Move(tmpGzPath, gzPath, overwrite: true);
            File.Delete(rawPath);

            updatedChunks.Add(chunk with { FileName = gzName, Compressed = true });
        }

        var updatedIndex = index with { Chunks = updatedChunks };
        await WriteIndexAsync(sessionId, updatedIndex, ct);
        return CalculateDirectorySize(dir);
    }

    public long CalculateDirectorySize(string dir)
    {
        if (!Directory.Exists(dir))
        {
            return 0;
        }

        long total = 0;
        foreach (var file in Directory.EnumerateFiles(dir))
        {
            try
            {
                total += new FileInfo(file).Length;
            }
            catch { /* ignore concurrent delete */ }
        }
        return total;
    }

    public void DeleteSessionFiles(Guid sessionId)
    {
        var dir = GetSessionDirectory(sessionId);
        if (Directory.Exists(dir))
        {
            Directory.Delete(dir, recursive: true);
        }
    }
}
