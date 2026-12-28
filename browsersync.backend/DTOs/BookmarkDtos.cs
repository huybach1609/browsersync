namespace BrowserSync.Backend.DTOs;

public class BookmarkItemDto
{
    public string Id { get; set; } = string.Empty;
    public string Url { get; set; } = string.Empty;
    public string NormalizedUrl { get; set; } = string.Empty;
    public string Title { get; set; } = string.Empty;
    public string Folder { get; set; } = string.Empty;
    public List<string> Tags { get; set; } = new();
    public string Note { get; set; } = string.Empty;
    public string? FaviconUrl { get; set; }
    public string DeviceId { get; set; } = string.Empty;
    public long CreatedAt { get; set; }
    public long UpdatedAt { get; set; }
    public long? DeletedAt { get; set; }
}

public class BookmarkSyncRequest
{
    public string DeviceId { get; set; } = string.Empty;
    public string DeviceName { get; set; } = string.Empty;
    public long LastBookmarkSyncTimestamp { get; set; }
    public long? LastCursorId { get; set; }
    public bool IncludeOwnDevice { get; set; }
    public List<BookmarkItemDto> Items { get; set; } = new();
}

public class BookmarkSyncResponse
{
    public long ServerTimestamp { get; set; }
    public long? NextCursorId { get; set; }
    public int SavedCount { get; set; }
    public List<BookmarkItemDto> PulledItems { get; set; } = new();
    public bool HasMore { get; set; }
}

public class BookmarkQueryResponse
{
    public int TotalCount { get; set; }
    public int Page { get; set; }
    public int PageSize { get; set; }
    public List<BookmarkItemDto> Items { get; set; } = new();
}
