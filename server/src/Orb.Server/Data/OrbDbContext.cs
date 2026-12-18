using Microsoft.EntityFrameworkCore;
using Orb.Server.Data.Entities;

namespace Orb.Server.Data;

public sealed class OrbDbContext(DbContextOptions<OrbDbContext> options) : DbContext(options)
{
    public DbSet<User> Users => Set<User>();
    public DbSet<ExternalIdentity> ExternalIdentities => Set<ExternalIdentity>();
    public DbSet<RelayToken> RelayTokens => Set<RelayToken>();
    public DbSet<RecordingSession> RecordingSessions => Set<RecordingSession>();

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
    }
}
