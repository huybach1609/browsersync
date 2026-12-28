using BrowserSync.Backend.Models;
using Microsoft.EntityFrameworkCore;

namespace BrowserSync.Backend.Data;

public class AppDbContext : DbContext
{
    public AppDbContext(DbContextOptions<AppDbContext> options) : base(options) { }

    public DbSet<User> Users => Set<User>();
    public DbSet<Device> Devices => Set<Device>();
    public DbSet<HistoryRecord> HistoryRecords => Set<HistoryRecord>();
    public DbSet<BookmarkRecord> BookmarkRecords => Set<BookmarkRecord>();

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        base.OnModelCreating(modelBuilder);

        modelBuilder.Entity<User>(entity =>
        {
            entity.HasIndex(u => u.Username).IsUnique();
        });

        modelBuilder.Entity<HistoryRecord>(entity =>
        {
            entity.HasIndex(h => new { h.UserId, h.Url, h.VisitTime });
            entity.HasIndex(h => new { h.UserId, h.CreatedAtEpochMs });
        });

        modelBuilder.Entity<Device>(entity =>
        {
            entity.HasKey(d => d.Id);
            entity.HasIndex(d => new { d.UserId, d.Id });
        });

        modelBuilder.Entity<BookmarkRecord>(entity =>
        {
            entity.HasIndex(b => new { b.UserId, b.SyncId }).IsUnique();
            entity.HasIndex(b => new { b.UserId, b.ServerUpdatedAtEpochMs });
            entity.HasIndex(b => new { b.UserId, b.NormalizedUrl });
        });
    }
}
