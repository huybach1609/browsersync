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

app.Run();
