using System.Text.Json;
using Microsoft.Extensions.Options;
using Orb.Server.Configuration;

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
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web)
    {
        WriteIndented = true
    };

    private readonly string _filePath;
    private readonly Lock _lock = new();
    private LegalInfoDto _current;

    public LegalSettingsStore(IOptions<LegalOptions> options, ILogger<LegalSettingsStore> logger)
    {
        var opts = options.Value;
        _filePath = Path.IsPathRooted(opts.SettingsFilePath)
            ? opts.SettingsFilePath
            : Path.Combine(AppContext.BaseDirectory, opts.SettingsFilePath);

        _current = new LegalInfoDto(
            opts.DataControllerName?.Trim() ?? string.Empty,
            opts.DataControllerContact?.Trim() ?? string.Empty,
            opts.DeletionRequestUrl?.Trim() ?? string.Empty,
            opts.RetentionSummary?.Trim() ?? string.Empty,
            opts.DataLocation?.Trim() ?? string.Empty,
            opts.SupervisoryAuthority?.Trim() ?? string.Empty);

        try
        {
            if (File.Exists(_filePath))
            {
                var json = File.ReadAllText(_filePath);
                var loaded = JsonSerializer.Deserialize<LegalInfoDto>(json, JsonOptions);
                if (loaded is not null)
                {
                    _current = Normalize(loaded);
                }
            }
        }
        catch (Exception ex)
        {
            logger.LogWarning(ex, "Could not load legal settings from {Path}; falling back to configuration defaults.", _filePath);
        }
    }

    public LegalInfoDto Get()
    {
        lock (_lock)
        {
            return _current;
        }
    }

    public LegalInfoDto Update(LegalInfoDto updated)
    {
        var normalized = Normalize(updated);
        lock (_lock)
        {
            _current = normalized;
            var dir = Path.GetDirectoryName(_filePath);
            if (!string.IsNullOrWhiteSpace(dir))
            {
                Directory.CreateDirectory(dir);
            }
            File.WriteAllText(_filePath, JsonSerializer.Serialize(normalized, JsonOptions));
            return _current;
        }
    }

    private static LegalInfoDto Normalize(LegalInfoDto dto) => new(
        (dto.DataControllerName ?? string.Empty).Trim(),
        (dto.DataControllerContact ?? string.Empty).Trim(),
        (dto.DeletionRequestUrl ?? string.Empty).Trim(),
        (dto.RetentionSummary ?? string.Empty).Trim(),
        (dto.DataLocation ?? string.Empty).Trim(),
        (dto.SupervisoryAuthority ?? string.Empty).Trim());
}
