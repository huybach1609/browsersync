namespace BrowserSync.Backend.DTOs;

public class SyncHistoryItem
{
    public string Url { get; set; } = string.Empty;
    public string? Title { get; set; }
    public long VisitTime { get; set; } // Unix epoch ms
    public int VisitCount { get; set; } = 1;
}

public class SyncHistoryRequest
{
    public string DeviceId { get; set; } = string.Empty;
    public string DeviceName { get; set; } = string.Empty;
    public long LastSyncTimestamp { get; set; } // Unix epoch ms
    public List<SyncHistoryItem> Items { get; set; } = new();
}

public class SyncHistoryResponse
{
    public long ServerTimestamp { get; set; } // Unix epoch ms
    public int SavedCount { get; set; }
    public List<PulledHistoryItem> PulledItems { get; set; } = new();
}

public class PulledHistoryItem
{
    public string Url { get; set; } = string.Empty;
    public string? Title { get; set; }
    public long VisitTime { get; set; }
    public string DeviceId { get; set; } = string.Empty;
    public long CreatedAt { get; set; }
}

public class DeviceDto
{
    public string Id { get; set; } = string.Empty;
    public string DeviceName { get; set; } = string.Empty;
    public DateTime LastActiveAtUtc { get; set; }
    public DateTime CreatedAtUtc { get; set; }
}

public class HistoryQueryResponse
{
    public int TotalCount { get; set; }
    public int Page { get; set; }
    public int PageSize { get; set; }
    public List<HistoryRecordDto> Items { get; set; } = new();
}

public class HistoryRecordDto
{
    public long Id { get; set; }
    public string DeviceId { get; set; } = string.Empty;
    public string Url { get; set; } = string.Empty;
    public string Title { get; set; } = string.Empty;
    public long VisitTime { get; set; }
    public int VisitCount { get; set; }
    public long CreatedAtEpochMs { get; set; }
}
