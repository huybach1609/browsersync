namespace BrowserSync.Backend.Models;

public class User
{
    public int Id { get; set; }
    public string Username { get; set; } = string.Empty;
    public string PasswordHash { get; set; } = string.Empty;
    public string PasswordSalt { get; set; } = string.Empty;
    public DateTime CreatedAtUtc { get; set; } = DateTime.UtcNow;

    public List<Device> Devices { get; set; } = new();
    public List<HistoryRecord> HistoryRecords { get; set; } = new();
    public List<BookmarkRecord> BookmarkRecords { get; set; } = new();
}

public class Device
{
    public string Id { get; set; } = string.Empty; // Client-generated UUID
    public int UserId { get; set; }
    public User? User { get; set; }
    public string DeviceName { get; set; } = string.Empty;
    public DateTime LastActiveAtUtc { get; set; } = DateTime.UtcNow;
    public DateTime CreatedAtUtc { get; set; } = DateTime.UtcNow;
}

public class HistoryRecord
{
    public long Id { get; set; }
    public int UserId { get; set; }
    public User? User { get; set; }
    public string DeviceId { get; set; } = string.Empty;
    public string Url { get; set; } = string.Empty;
    public string Title { get; set; } = string.Empty;
    public long VisitTime { get; set; } // Unix epoch ms
    public int VisitCount { get; set; } = 1;
    public long CreatedAtEpochMs { get; set; } // Server timestamp for incremental pull
}

public class BookmarkRecord
{
    public long Id { get; set; }
    public int UserId { get; set; }
    public User? User { get; set; }
    public string SyncId { get; set; } = string.Empty;
    public string DeviceId { get; set; } = string.Empty;
    public string Url { get; set; } = string.Empty;
    public string NormalizedUrl { get; set; } = string.Empty;
    public string Title { get; set; } = string.Empty;
    public string Folder { get; set; } = string.Empty;
    public string TagsJson { get; set; } = "[]";
    public string Note { get; set; } = string.Empty;
    public string? FaviconUrl { get; set; }
    public long CreatedAtEpochMs { get; set; }
    public long UpdatedAtEpochMs { get; set; }
    public long? DeletedAtEpochMs { get; set; }
    public long ServerUpdatedAtEpochMs { get; set; }
}
