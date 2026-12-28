using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using Orb.Server.Configuration;
using Orb.Server.Data;
using Orb.Server.Data.Entities;

namespace Orb.Server.Auth;

public sealed record LegalInfoDto(
    string DataControllerName,
    string DataControllerContact,
    string DeletionRequestUrl,
    string RetentionSummary,
    string DataLocation = "",
    string SupervisoryAuthority = "");

public sealed class LegalSettingsStore
{
    private const int SingletonId = 1;

    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web)
    {
        WriteIndented = true
    };

    private readonly IServiceScopeFactory _scopeFactory;
    private readonly ILogger<LegalSettingsStore> _logger;
    private readonly string _legacyFilePath;
    private readonly LegalInfoDto _defaults;
    private LegalInfoDto? _cached;

    public LegalSettingsStore(
        IServiceScopeFactory scopeFactory,
        IOptions<LegalOptions> options,
        ILogger<LegalSettingsStore> logger)
    {
        _scopeFactory = scopeFactory;
        _logger = logger;

        var opts = options.Value;
        _legacyFilePath = Path.IsPathRooted(opts.SettingsFilePath)
            ? opts.SettingsFilePath
            : Path.Combine(AppContext.BaseDirectory, opts.SettingsFilePath);

        _defaults = new LegalInfoDto(
            opts.DataControllerName?.Trim() ?? string.Empty,
            opts.DataControllerContact?.Trim() ?? string.Empty,
            opts.DeletionRequestUrl?.Trim() ?? string.Empty,
            opts.RetentionSummary?.Trim() ?? string.Empty,
            opts.DataLocation?.Trim() ?? string.Empty,
            opts.SupervisoryAuthority?.Trim() ?? string.Empty);
    }

    /// <summary>
    /// One-time migration from the legacy JSON file into the database if no row exists yet.
    /// </summary>
    public async Task ImportLegacyFileIfEmptyAsync(OrbDbContext db, CancellationToken ct = default)
    {
        if (await db.LegalSettings.AnyAsync(x => x.Id == SingletonId, ct))
        {
            return;
        }

        if (!File.Exists(_legacyFilePath))
        {
            return;
        }

        try
        {
            var json = await File.ReadAllTextAsync(_legacyFilePath, ct);
            var loaded = JsonSerializer.Deserialize<LegalInfoDto>(json, JsonOptions);
            if (loaded is null)
            {
                return;
            }

            var normalized = Normalize(loaded);
            db.LegalSettings.Add(new LegalSettings
            {
                Id = SingletonId,
                DataControllerName = normalized.DataControllerName,
                DataControllerContact = normalized.DataControllerContact,
                DataLocation = normalized.DataLocation,
                SupervisoryAuthority = normalized.SupervisoryAuthority,
                DeletionRequestUrl = normalized.DeletionRequestUrl,
                RetentionSummary = normalized.RetentionSummary,
                UpdatedAt = DateTimeOffset.UtcNow
            });
            await db.SaveChangesAsync(ct);
            Volatile.Write(ref _cached, normalized);
            _logger.LogInformation("Imported legacy legal settings from {Path} into the database.", _legacyFilePath);
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Could not import legacy legal settings from {Path}; falling back to defaults.", _legacyFilePath);
        }
    }

    public async Task<LegalInfoDto> GetAsync(CancellationToken ct = default)
    {
        var cached = Volatile.Read(ref _cached);
        if (cached is not null)
        {
            return cached;
        }

        using var scope = _scopeFactory.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<OrbDbContext>();
        var row = await db.LegalSettings.AsNoTracking().FirstOrDefaultAsync(x => x.Id == SingletonId, ct);
        var dto = row is null ? _defaults : ToDto(row);
        Volatile.Write(ref _cached, dto);
        return dto;
    }

    public async Task<LegalInfoDto> UpdateAsync(LegalInfoDto updated, CancellationToken ct = default)
    {
        var normalized = Normalize(updated);

        using var scope = _scopeFactory.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<OrbDbContext>();
        var row = await db.LegalSettings.FirstOrDefaultAsync(x => x.Id == SingletonId, ct);
        if (row is null)
        {
            row = new LegalSettings { Id = SingletonId };
            db.LegalSettings.Add(row);
        }

        row.DataControllerName = normalized.DataControllerName;
        row.DataControllerContact = normalized.DataControllerContact;
        row.DataLocation = normalized.DataLocation;
        row.SupervisoryAuthority = normalized.SupervisoryAuthority;
        row.DeletionRequestUrl = normalized.DeletionRequestUrl;
        row.RetentionSummary = normalized.RetentionSummary;
        row.UpdatedAt = DateTimeOffset.UtcNow;

        await db.SaveChangesAsync(ct);
        Volatile.Write(ref _cached, normalized);
        return normalized;
    }

    private static LegalInfoDto ToDto(LegalSettings row) => new(
        row.DataControllerName,
        row.DataControllerContact,
        row.DeletionRequestUrl,
        row.RetentionSummary,
        row.DataLocation,
        row.SupervisoryAuthority);

    private static LegalInfoDto Normalize(LegalInfoDto dto) => new(
        (dto.DataControllerName ?? string.Empty).Trim(),
        (dto.DataControllerContact ?? string.Empty).Trim(),
        (dto.DeletionRequestUrl ?? string.Empty).Trim(),
        (dto.RetentionSummary ?? string.Empty).Trim(),
        (dto.DataLocation ?? string.Empty).Trim(),
        (dto.SupervisoryAuthority ?? string.Empty).Trim());
}
