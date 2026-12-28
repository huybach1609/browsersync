using System.Security.Claims;
using System.Text;
using BrowserSync.Backend.Data;
using BrowserSync.Backend.DTOs;
using BrowserSync.Backend.Models;
using BrowserSync.Backend.Services;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.EntityFrameworkCore;
using Microsoft.IdentityModel.Tokens;

var builder = WebApplication.CreateBuilder(args);

// 1. Database Configuration (SQLite)
var connectionString = builder.Configuration.GetConnectionString("DefaultConnection")
    ?? "Data Source=browsersync.db";
builder.Services.AddDbContext<AppDbContext>(options =>
    options.UseSqlite(connectionString));

// 2. Services Registration
builder.Services.AddSingleton<JwtService>();

// 3. JWT Authentication & Authorization
var jwtKey = builder.Configuration["Jwt:Key"]
    ?? "BrowsersyncDefaultSecretKeyMustBe32CharsLongAtLeast!";
var jwtIssuer = builder.Configuration["Jwt:Issuer"] ?? "BrowserSync";
var jwtAudience = builder.Configuration["Jwt:Audience"] ?? "BrowserSyncClient";

builder.Services.AddAuthentication(JwtBearerDefaults.AuthenticationScheme)
    .AddJwtBearer(options =>
    {
        options.TokenValidationParameters = new TokenValidationParameters
        {
            ValidateIssuer = true,
            ValidateAudience = true,
            ValidateLifetime = true,
            ValidateIssuerSigningKey = true,
            ValidIssuer = jwtIssuer,
            ValidAudience = jwtAudience,
            IssuerSigningKey = new SymmetricSecurityKey(Encoding.UTF8.GetBytes(jwtKey))
        };
    });
builder.Services.AddAuthorization();

// 4. CORS Policy - allow extension origins
builder.Services.AddCors(options =>
{
    options.AddPolicy("AllowAll", policy =>
    {
        policy.AllowAnyOrigin()
              .AllowAnyMethod()
              .AllowAnyHeader();
    });
});

var app = builder.Build();

app.UseCors("AllowAll");
app.UseAuthentication();
app.UseAuthorization();

// 5. Ensure Database Created & Migrated
using (var scope = app.Services.CreateScope())
{
    var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
    db.Database.EnsureCreated();

    // Idempotent SQLite upgrade for existing databases created before BookmarkRecords existed
    db.Database.ExecuteSqlRaw(@"
        CREATE TABLE IF NOT EXISTS ""BookmarkRecords"" (
            ""Id"" INTEGER NOT NULL CONSTRAINT ""PK_BookmarkRecords"" PRIMARY KEY AUTOINCREMENT,
            ""UserId"" INTEGER NOT NULL,
            ""SyncId"" TEXT NOT NULL,
            ""DeviceId"" TEXT NOT NULL,
            ""Url"" TEXT NOT NULL,
            ""NormalizedUrl"" TEXT NOT NULL,
            ""Title"" TEXT NOT NULL,
            ""Folder"" TEXT NOT NULL,
            ""TagsJson"" TEXT NOT NULL,
            ""Note"" TEXT NOT NULL,
            ""FaviconUrl"" TEXT NULL,
            ""CreatedAtEpochMs"" INTEGER NOT NULL,
            ""UpdatedAtEpochMs"" INTEGER NOT NULL,
            ""DeletedAtEpochMs"" INTEGER NULL,
            ""ServerUpdatedAtEpochMs"" INTEGER NOT NULL,
            CONSTRAINT ""FK_BookmarkRecords_Users_UserId"" FOREIGN KEY (""UserId"") REFERENCES ""Users"" (""Id"") ON DELETE CASCADE
        );
        CREATE UNIQUE INDEX IF NOT EXISTS ""IX_BookmarkRecords_UserId_SyncId""
            ON ""BookmarkRecords"" (""UserId"", ""SyncId"");
        CREATE INDEX IF NOT EXISTS ""IX_BookmarkRecords_UserId_ServerUpdatedAtEpochMs""
            ON ""BookmarkRecords"" (""UserId"", ""ServerUpdatedAtEpochMs"");
        CREATE INDEX IF NOT EXISTS ""IX_BookmarkRecords_UserId_NormalizedUrl""
            ON ""BookmarkRecords"" (""UserId"", ""NormalizedUrl"");
    ");
}

var appVersion = typeof(Program).Assembly.GetName().Version?.ToString(3) ?? "0.0.1";

// -------------------------------------------------------------
// Health Check Endpoint
// -------------------------------------------------------------
app.MapGet("/api/health", () => Results.Ok(new
{
    status = "ok",
    version = appVersion,
    serverTimestamp = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()
}));

// -------------------------------------------------------------
// Auth Endpoints
// -------------------------------------------------------------
app.MapPost("/api/auth/register", async (RegisterRequest req, AppDbContext db, JwtService jwt) =>
{
    if (string.IsNullOrWhiteSpace(req.Username) || req.Username.Trim().Length < 3)
        return Results.BadRequest(new { error = "Tên đăng nhập phải có ít nhất 3 ký tự." });

    if (string.IsNullOrWhiteSpace(req.Password) || req.Password.Length < 6)
        return Results.BadRequest(new { error = "Mật khẩu phải có ít nhất 6 ký tự." });

    var username = req.Username.Trim().ToLowerInvariant();
    var exists = await db.Users.AnyAsync(u => u.Username == username);
    if (exists)
        return Results.Conflict(new { error = "Tên đăng nhập đã được sử dụng." });

    var (hash, salt) = PasswordHasher.HashPassword(req.Password);
    var user = new User
    {
        Username = username,
        PasswordHash = hash,
        PasswordSalt = salt,
        CreatedAtUtc = DateTime.UtcNow
    };

    db.Users.Add(user);
    await db.SaveChangesAsync();

    var token = jwt.GenerateToken(user);
    return Results.Ok(new AuthResponse(token, user.Username, user.Id));
});

app.MapPost("/api/auth/login", async (LoginRequest req, AppDbContext db, JwtService jwt) =>
{
    if (string.IsNullOrWhiteSpace(req.Username) || string.IsNullOrWhiteSpace(req.Password))
        return Results.BadRequest(new { error = "Vui lòng nhập đầy đủ tài khoản và mật khẩu." });

    var username = req.Username.Trim().ToLowerInvariant();
    var user = await db.Users.FirstOrDefaultAsync(u => u.Username == username);
    if (user == null || !PasswordHasher.VerifyPassword(req.Password, user.PasswordHash, user.PasswordSalt))
        return Results.Unauthorized();

    var token = jwt.GenerateToken(user);
    return Results.Ok(new AuthResponse(token, user.Username, user.Id));
});

app.MapGet("/api/auth/me", async (ClaimsPrincipal principal, AppDbContext db) =>
{
    var userIdStr = principal.FindFirstValue(ClaimTypes.NameIdentifier);
    if (!int.TryParse(userIdStr, out var userId))
        return Results.Unauthorized();

    var user = await db.Users.FindAsync(userId);
    if (user == null) return Results.NotFound();

    return Results.Ok(new UserProfileResponse(user.Id, user.Username, user.CreatedAtUtc));
}).RequireAuthorization();

// -------------------------------------------------------------
// History Sync Endpoints
// -------------------------------------------------------------
app.MapPost("/api/history/sync", async (SyncHistoryRequest req, ClaimsPrincipal principal, AppDbContext db) =>
{
    var userIdStr = principal.FindFirstValue(ClaimTypes.NameIdentifier);
    if (!int.TryParse(userIdStr, out var userId))
        return Results.Unauthorized();

    if (string.IsNullOrWhiteSpace(req.DeviceId))
        return Results.BadRequest(new { error = "DeviceId is required." });

    var nowUtc = DateTime.UtcNow;
    var nowEpochMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();

    // 1. Update or create device info
    var device = await db.Devices.FirstOrDefaultAsync(d => d.Id == req.DeviceId && d.UserId == userId);
    if (device == null)
    {
        device = new Device
        {
            Id = req.DeviceId,
            UserId = userId,
            DeviceName = string.IsNullOrWhiteSpace(req.DeviceName) ? "Unknown Device" : req.DeviceName.Trim(),
            CreatedAtUtc = nowUtc,
            LastActiveAtUtc = nowUtc
        };
        db.Devices.Add(device);
    }
    else
    {
        if (!string.IsNullOrWhiteSpace(req.DeviceName))
            device.DeviceName = req.DeviceName.Trim();
        device.LastActiveAtUtc = nowUtc;
    }

    // 2. Save incoming items
    int savedCount = 0;
    if (req.Items != null && req.Items.Count > 0)
    {
        // Filter out internal / empty URLs
        var validItems = req.Items
            .Where(i => !string.IsNullOrWhiteSpace(i.Url) &&
                        !i.Url.StartsWith("chrome://", StringComparison.OrdinalIgnoreCase) &&
                        !i.Url.StartsWith("helium://", StringComparison.OrdinalIgnoreCase) &&
                        !i.Url.StartsWith("chrome-extension://", StringComparison.OrdinalIgnoreCase) &&
                        !i.Url.StartsWith("about:", StringComparison.OrdinalIgnoreCase))
            .ToList();

        // Batch check existing records to avoid duplicates
        foreach (var item in validItems)
        {
            var exists = await db.HistoryRecords.AnyAsync(h =>
                h.UserId == userId &&
                h.Url == item.Url &&
                h.VisitTime == item.VisitTime);

            if (!exists)
            {
                db.HistoryRecords.Add(new HistoryRecord
                {
                    UserId = userId,
                    DeviceId = req.DeviceId,
                    Url = item.Url,
                    Title = item.Title ?? string.Empty,
                    VisitTime = item.VisitTime > 0 ? item.VisitTime : nowEpochMs,
                    VisitCount = item.VisitCount > 0 ? item.VisitCount : 1,
                    CreatedAtEpochMs = nowEpochMs
                });
                savedCount++;
            }
        }

        await db.SaveChangesAsync();
    }
    else
    {
        await db.SaveChangesAsync();
    }

    // 3. Pull new items from other devices
    var pulled = await db.HistoryRecords
        .AsNoTracking()
        .Where(h => h.UserId == userId &&
                    h.DeviceId != req.DeviceId &&
                    h.CreatedAtEpochMs > req.LastSyncTimestamp)
        .OrderBy(h => h.CreatedAtEpochMs)
        .Take(500)
        .Select(h => new PulledHistoryItem
        {
            Url = h.Url,
            Title = h.Title,
            VisitTime = h.VisitTime,
            DeviceId = h.DeviceId,
            CreatedAt = h.CreatedAtEpochMs
        })
        .ToListAsync();

    return Results.Ok(new SyncHistoryResponse
    {
        ServerTimestamp = nowEpochMs,
        SavedCount = savedCount,
        PulledItems = pulled
    });
}).RequireAuthorization();

// -------------------------------------------------------------
// History Query & Device Listing
// -------------------------------------------------------------
app.MapGet("/api/history", async (
    ClaimsPrincipal principal,
    AppDbContext db,
    int page = 1,
    int pageSize = 50,
    string? search = null) =>
{
    var userIdStr = principal.FindFirstValue(ClaimTypes.NameIdentifier);
    if (!int.TryParse(userIdStr, out var userId))
        return Results.Unauthorized();

    page = Math.Max(1, page);
    pageSize = Math.Clamp(pageSize, 1, 200);

    var query = db.HistoryRecords.AsNoTracking().Where(h => h.UserId == userId);

    if (!string.IsNullOrWhiteSpace(search))
    {
        var s = search.Trim();
        query = query.Where(h => h.Url.Contains(s) || h.Title.Contains(s));
    }

    var totalCount = await query.CountAsync();
    var items = await query
        .OrderByDescending(h => h.VisitTime)
        .Skip((page - 1) * pageSize)
        .Take(pageSize)
        .Select(h => new HistoryRecordDto
        {
            Id = h.Id,
            DeviceId = h.DeviceId,
            Url = h.Url,
            Title = h.Title,
            VisitTime = h.VisitTime,
            VisitCount = h.VisitCount,
            CreatedAtEpochMs = h.CreatedAtEpochMs
        })
        .ToListAsync();

    return Results.Ok(new HistoryQueryResponse
    {
        TotalCount = totalCount,
        Page = page,
        PageSize = pageSize,
        Items = items
    });
}).RequireAuthorization();

app.MapGet("/api/devices", async (ClaimsPrincipal principal, AppDbContext db) =>
{
    var userIdStr = principal.FindFirstValue(ClaimTypes.NameIdentifier);
    if (!int.TryParse(userIdStr, out var userId))
        return Results.Unauthorized();

    var devices = await db.Devices
        .AsNoTracking()
        .Where(d => d.UserId == userId)
        .OrderByDescending(d => d.LastActiveAtUtc)
        .Select(d => new DeviceDto
        {
            Id = d.Id,
            DeviceName = d.DeviceName,
            LastActiveAtUtc = d.LastActiveAtUtc,
            CreatedAtUtc = d.CreatedAtUtc
        })
        .ToListAsync();

    return Results.Ok(devices);
}).RequireAuthorization();

// -------------------------------------------------------------
// Bookmark Sync & Query Endpoints
// -------------------------------------------------------------
static BookmarkItemDto MapBookmarkDto(BookmarkRecord record) => new()
{
    Id = record.SyncId,
    Url = record.Url,
    NormalizedUrl = record.NormalizedUrl,
    Title = record.Title,
    Folder = record.Folder,
    Tags = BookmarkNormalizer.DeserializeTags(record.TagsJson),
    Note = record.Note,
    FaviconUrl = record.FaviconUrl,
    DeviceId = record.DeviceId,
    CreatedAt = record.CreatedAtEpochMs,
    UpdatedAt = record.UpdatedAtEpochMs,
    DeletedAt = record.DeletedAtEpochMs
};

app.MapPost("/api/bookmarks/sync", async (BookmarkSyncRequest req, ClaimsPrincipal principal, AppDbContext db) =>
{
    var userIdStr = principal.FindFirstValue(ClaimTypes.NameIdentifier);
    if (!int.TryParse(userIdStr, out var userId))
        return Results.Unauthorized();

    if (string.IsNullOrWhiteSpace(req.DeviceId))
        return Results.BadRequest(new { error = "DeviceId is required." });

    var nowUtc = DateTime.UtcNow;
    var nowEpochMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();

    // 1. Update or create device info
    var device = await db.Devices.FirstOrDefaultAsync(d => d.Id == req.DeviceId && d.UserId == userId);
    if (device == null)
    {
        device = new Device
        {
            Id = req.DeviceId,
            UserId = userId,
            DeviceName = string.IsNullOrWhiteSpace(req.DeviceName) ? "Unknown Device" : req.DeviceName.Trim(),
            CreatedAtUtc = nowUtc,
            LastActiveAtUtc = nowUtc
        };
        db.Devices.Add(device);
    }
    else
    {
        if (!string.IsNullOrWhiteSpace(req.DeviceName))
            device.DeviceName = req.DeviceName.Trim();
        device.LastActiveAtUtc = nowUtc;
    }

    // 2. Batch-load existing bookmarks and apply deterministic LWW upsert
    int savedCount = 0;
    var conflictWinners = new List<BookmarkRecord>();

    if (req.Items != null && req.Items.Count > 0)
    {
        var incomingIds = req.Items
            .Where(i => !string.IsNullOrWhiteSpace(i.Id))
            .Select(i => i.Id.Trim())
            .Distinct(StringComparer.Ordinal)
            .ToList();

        var existingBySyncId = incomingIds.Count > 0
            ? await db.BookmarkRecords
                .Where(b => b.UserId == userId && incomingIds.Contains(b.SyncId))
                .ToDictionaryAsync(b => b.SyncId, StringComparer.Ordinal)
            : new Dictionary<string, BookmarkRecord>(StringComparer.Ordinal);

        foreach (var item in req.Items)
        {
            var syncId = (item.Id ?? string.Empty).Trim();
            if (string.IsNullOrEmpty(syncId))
                continue;

            var normalizedUrl = BookmarkNormalizer.NormalizeUrl(item.Url);
            if (normalizedUrl == null)
                continue;

            var rawUrl = item.Url.Trim();
            var itemDeviceId = string.IsNullOrWhiteSpace(item.DeviceId) ? req.DeviceId : item.DeviceId.Trim();
            var createdAt = item.CreatedAt > 0 ? item.CreatedAt : nowEpochMs;
            var updatedAt = item.UpdatedAt > 0 ? item.UpdatedAt : createdAt;
            long? deletedAt = item.DeletedAt.HasValue && item.DeletedAt.Value > 0 ? item.DeletedAt.Value : null;
            var title = string.IsNullOrWhiteSpace(item.Title) ? normalizedUrl : item.Title.Trim();
            var folder = BookmarkNormalizer.NormalizeFolder(item.Folder);
            var tagsJson = BookmarkNormalizer.SerializeTags(BookmarkNormalizer.NormalizeTags(item.Tags));
            var note = item.Note ?? string.Empty;
            var faviconUrl = string.IsNullOrWhiteSpace(item.FaviconUrl) ? null : item.FaviconUrl.Trim();

            if (!existingBySyncId.TryGetValue(syncId, out var existing))
            {
                var record = new BookmarkRecord
                {
                    UserId = userId,
                    SyncId = syncId,
                    DeviceId = itemDeviceId,
                    Url = rawUrl,
                    NormalizedUrl = normalizedUrl,
                    Title = title,
                    Folder = folder,
                    TagsJson = tagsJson,
                    Note = note,
                    FaviconUrl = faviconUrl,
                    CreatedAtEpochMs = createdAt,
                    UpdatedAtEpochMs = updatedAt,
                    DeletedAtEpochMs = deletedAt,
                    ServerUpdatedAtEpochMs = nowEpochMs
                };
                db.BookmarkRecords.Add(record);
                existingBySyncId[syncId] = record;
                savedCount++;
            }
            else if (BookmarkNormalizer.IsIncomingNewer(updatedAt, itemDeviceId, existing.UpdatedAtEpochMs, existing.DeviceId))
            {
                existing.DeviceId = itemDeviceId;
                existing.Url = rawUrl;
                existing.NormalizedUrl = normalizedUrl;
                existing.Title = title;
                existing.Folder = folder;
                existing.TagsJson = tagsJson;
                existing.Note = note;
                existing.FaviconUrl = faviconUrl;
                existing.CreatedAtEpochMs = Math.Min(existing.CreatedAtEpochMs, createdAt);
                existing.UpdatedAtEpochMs = updatedAt;
                existing.DeletedAtEpochMs = deletedAt;
                existing.ServerUpdatedAtEpochMs = nowEpochMs;
                savedCount++;
            }
            else if (BookmarkNormalizer.IsIncomingNewer(existing.UpdatedAtEpochMs, existing.DeviceId, updatedAt, itemDeviceId))
            {
                conflictWinners.Add(existing);
            }
        }
    }

    await db.SaveChangesAsync();

    // 3. Pull incremental updates (limit 500 per batch, keyset cursor on ServerUpdatedAtEpochMs + Id)
    var lastCursorId = req.LastCursorId ?? 0;
    var pulledRaw = await db.BookmarkRecords
        .AsNoTracking()
        .Where(b => b.UserId == userId &&
                    (b.ServerUpdatedAtEpochMs > req.LastBookmarkSyncTimestamp ||
                     (b.ServerUpdatedAtEpochMs == req.LastBookmarkSyncTimestamp && b.Id > lastCursorId)) &&
                    (req.LastBookmarkSyncTimestamp == 0 || req.IncludeOwnDevice || b.DeviceId != req.DeviceId))
        .OrderBy(b => b.ServerUpdatedAtEpochMs)
        .ThenBy(b => b.Id)
        .Take(501)
        .ToListAsync();

    var hasMore = pulledRaw.Count > 500;
    var pulledPage = hasMore ? pulledRaw.Take(500).ToList() : pulledRaw;
    var responseTimestamp = hasMore ? pulledPage[^1].ServerUpdatedAtEpochMs : nowEpochMs;
    long? nextCursorId = hasMore ? pulledPage[^1].Id : null;

    var pulledIds = new HashSet<string>(pulledPage.Select(b => b.SyncId), StringComparer.Ordinal);
    var pulledDtos = pulledPage.Select(MapBookmarkDto).ToList();

    foreach (var winner in conflictWinners)
    {
        if (pulledIds.Add(winner.SyncId))
        {
            pulledDtos.Add(MapBookmarkDto(winner));
        }
    }

    return Results.Ok(new BookmarkSyncResponse
    {
        ServerTimestamp = responseTimestamp,
        NextCursorId = nextCursorId,
        SavedCount = savedCount,
        PulledItems = pulledDtos,
        HasMore = hasMore
    });
}).RequireAuthorization();

app.MapGet("/api/bookmarks", async (
    ClaimsPrincipal principal,
    AppDbContext db,
    int page = 1,
    int pageSize = 50,
    string? search = null,
    string? folder = null,
    string? tag = null,
    bool includeDeleted = false) =>
{
    var userIdStr = principal.FindFirstValue(ClaimTypes.NameIdentifier);
    if (!int.TryParse(userIdStr, out var userId))
        return Results.Unauthorized();

    page = Math.Max(1, page);
    pageSize = Math.Clamp(pageSize, 1, 200);

    var query = db.BookmarkRecords.AsNoTracking().Where(b => b.UserId == userId);

    if (!includeDeleted)
    {
        query = query.Where(b => b.DeletedAtEpochMs == null);
    }

    if (!string.IsNullOrWhiteSpace(folder))
    {
        var rawFolder = folder.Trim();
        if (rawFolder == "__uncategorized__")
        {
            query = query.Where(b => b.Folder == string.Empty);
        }
        else
        {
            var normFolder = BookmarkNormalizer.NormalizeFolder(rawFolder);
            if (!string.IsNullOrEmpty(normFolder))
            {
                var prefix = normFolder + "/";
                query = query.Where(b => b.Folder == normFolder || b.Folder.StartsWith(prefix));
            }
        }
    }

    if (!string.IsNullOrWhiteSpace(search))
    {
        var s = search.Trim();
        query = query.Where(b =>
            b.Title.Contains(s) ||
            b.Url.Contains(s) ||
            b.Note.Contains(s) ||
            b.TagsJson.Contains(s));
    }

    var normTag = string.IsNullOrWhiteSpace(tag) ? null : tag.Trim().ToLowerInvariant();
    if (normTag != null)
    {
        var candidates = await query
            .OrderByDescending(b => b.UpdatedAtEpochMs)
            .ToListAsync();

        var filtered = candidates
            .Where(b => BookmarkNormalizer.DeserializeTags(b.TagsJson).Contains(normTag, StringComparer.Ordinal))
            .ToList();

        var paged = filtered
            .Skip((page - 1) * pageSize)
            .Take(pageSize)
            .Select(MapBookmarkDto)
            .ToList();

        return Results.Ok(new BookmarkQueryResponse
        {
            TotalCount = filtered.Count,
            Page = page,
            PageSize = pageSize,
            Items = paged
        });
    }

    var totalCount = await query.CountAsync();
    var records = await query
        .OrderByDescending(b => b.UpdatedAtEpochMs)
        .Skip((page - 1) * pageSize)
        .Take(pageSize)
        .ToListAsync();

    return Results.Ok(new BookmarkQueryResponse
    {
        TotalCount = totalCount,
        Page = page,
        PageSize = pageSize,
        Items = records.Select(MapBookmarkDto).ToList()
    });
}).RequireAuthorization();

app.Run();
