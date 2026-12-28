using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.ChangeTracking;
using Microsoft.EntityFrameworkCore.Storage.ValueConversion;
using Orb.Server.Data.Entities;
using System.Text.Json;

namespace Orb.Server.Data;

public sealed class OrbDbContext(DbContextOptions<OrbDbContext> options) : DbContext(options)
{
    public DbSet<User> Users => Set<User>();
    public DbSet<ExternalIdentity> ExternalIdentities => Set<ExternalIdentity>();
    public DbSet<RelayToken> RelayTokens => Set<RelayToken>();
    public DbSet<RecordingSession> RecordingSessions => Set<RecordingSession>();
    public DbSet<PilotProfile> PilotProfiles => Set<PilotProfile>();
    public DbSet<LegalSettings> LegalSettings => Set<LegalSettings>();

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        base.OnModelCreating(modelBuilder);

        modelBuilder.Entity<User>(entity =>
        {
            entity.ToTable("users");
            entity.HasKey(u => u.Id);
            entity.Property(u => u.Callsign).HasMaxLength(128).IsRequired();
            entity.Property(u => u.AvatarUrl).HasMaxLength(512);
            entity.Property(u => u.Role).HasConversion<string>().HasMaxLength(32);
        });

        modelBuilder.Entity<ExternalIdentity>(entity =>
        {
            entity.ToTable("external_identities");
            entity.HasKey(e => e.Id);
            entity.Property(e => e.Provider).HasMaxLength(64).IsRequired();
            entity.Property(e => e.ProviderSubjectId).HasMaxLength(128).IsRequired();
            entity.Property(e => e.Username).HasMaxLength(128);
            entity.HasIndex(e => new { e.Provider, e.ProviderSubjectId }).IsUnique();
            entity.HasOne(e => e.User)
                .WithMany(u => u.ExternalIdentities)
                .HasForeignKey(e => e.UserId)
                .OnDelete(DeleteBehavior.Cascade);
        });

        modelBuilder.Entity<RelayToken>(entity =>
        {
            entity.ToTable("relay_tokens");
            entity.HasKey(t => t.Id);
            entity.Property(t => t.Label).HasMaxLength(128).IsRequired();
            entity.Property(t => t.TokenPrefix).HasMaxLength(24).IsRequired();
            entity.Property(t => t.TokenHash).HasMaxLength(64).IsRequired();
            entity.HasIndex(t => t.TokenHash).IsUnique();
            entity.HasOne(t => t.User)
                .WithMany(u => u.RelayTokens)
                .HasForeignKey(t => t.UserId)
                .OnDelete(DeleteBehavior.Cascade);
        });

        modelBuilder.Entity<RecordingSession>(entity =>
        {
            entity.ToTable("recording_sessions");
            entity.HasKey(r => r.Id);
            entity.Property(r => r.Name).HasMaxLength(200).IsRequired();
            entity.Property(r => r.Status).HasConversion<string>().HasMaxLength(32);
            entity.Property(r => r.StorageRelativePath).HasMaxLength(512).IsRequired();
            entity.Property(r => r.ErrorMessage).HasMaxLength(1024);
            entity.HasIndex(r => r.StartedAt);
        });

        var jsonListConverter = new ValueConverter<List<string>, string>(
            list => JsonSerializer.Serialize(list, (JsonSerializerOptions?)null),
            json => JsonSerializer.Deserialize<List<string>>(json) ?? new List<string>());

        // Mutating a List<string> in place does not change its reference, so EF needs a
        // value comparer to detect changes to the converted jsonb columns.
        var jsonListComparer = new ValueComparer<List<string>>(
            (a, b) => (a == null && b == null) || (a != null && b != null && a.SequenceEqual(b)),
            v => v == null ? 0 : v.Aggregate(0, (hash, item) => HashCode.Combine(hash, item == null ? 0 : item.GetHashCode())),
            v => v == null ? new List<string>() : v.ToList());

        modelBuilder.Entity<PilotProfile>(entity =>
        {
            entity.ToTable("pilot_profiles");
            entity.HasKey(p => p.UserId);
            entity.HasOne(p => p.User)
                .WithMany()
                .HasForeignKey(p => p.UserId)
                .OnDelete(DeleteBehavior.Cascade);
            entity.Property(p => p.DisabledFields)
                .HasConversion(jsonListConverter)
                .HasColumnType("jsonb")
                .Metadata.SetValueComparer(jsonListComparer);
            entity.Property(p => p.DisabledCategories)
                .HasConversion(jsonListConverter)
                .HasColumnType("jsonb")
                .Metadata.SetValueComparer(jsonListComparer);
        });

        modelBuilder.Entity<LegalSettings>(entity =>
        {
            entity.ToTable("legal_settings");
            entity.HasKey(l => l.Id);
            entity.Property(l => l.Id).ValueGeneratedNever();
            entity.Property(l => l.DataControllerName).HasMaxLength(120).IsRequired();
            entity.Property(l => l.DataControllerContact).HasMaxLength(200).IsRequired();
            entity.Property(l => l.DataLocation).HasMaxLength(200).IsRequired();
            entity.Property(l => l.SupervisoryAuthority).HasMaxLength(200).IsRequired();
            entity.Property(l => l.DeletionRequestUrl).HasMaxLength(300).IsRequired();
            entity.Property(l => l.RetentionSummary).HasMaxLength(500).IsRequired();
        });
    }
}
