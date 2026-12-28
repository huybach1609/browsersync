using System.Text.Json;

namespace BrowserSync.Backend.Services;

public static class BookmarkNormalizer
{
    public const int MaxTags = 20;

    public static string? NormalizeUrl(string? rawUrl)
    {
        var trimmed = (rawUrl ?? string.Empty).Trim();
        if (string.IsNullOrEmpty(trimmed))
            return null;

        if (!Uri.TryCreate(trimmed, UriKind.Absolute, out var uri))
            return null;

        var scheme = uri.Scheme.ToLowerInvariant();
        if (scheme != "http" && scheme != "https")
            return null;

        var host = uri.Host.ToLowerInvariant();
        var hostAndPort = uri.IsDefaultPort ? host : $"{host}:{uri.Port}";

        var path = uri.AbsolutePath;
        var cleanPath = path.Length > 1 ? path.TrimEnd('/') : "/";
        if (string.IsNullOrEmpty(cleanPath))
            cleanPath = "/";

        var cleanHash = uri.Fragment.Length > 1 ? uri.Fragment : string.Empty;
        return $"{scheme}://{hostAndPort}{cleanPath}{uri.Query}{cleanHash}";
    }

    public static string NormalizeFolder(string? rawFolder)
    {
        if (string.IsNullOrWhiteSpace(rawFolder))
            return string.Empty;

        var segments = rawFolder
            .Replace('\\', '/')
            .Split('/', StringSplitOptions.RemoveEmptyEntries)
            .Select(s => s.Trim())
            .Where(s => s.Length > 0);

        return string.Join('/', segments);
    }

    public static List<string> NormalizeTags(IEnumerable<string>? rawTags)
    {
        if (rawTags == null)
            return new List<string>();

        var seen = new HashSet<string>(StringComparer.Ordinal);
        var result = new List<string>();

        foreach (var raw in rawTags)
        {
            if (string.IsNullOrWhiteSpace(raw))
                continue;

            var tag = raw.Trim().ToLowerInvariant();
            if (tag.Length == 0 || !seen.Add(tag))
                continue;

            result.Add(tag);
            if (result.Count >= MaxTags)
                break;
        }

        return result;
    }

    public static string SerializeTags(List<string> tags)
    {
        return JsonSerializer.Serialize(tags);
    }

    public static List<string> DeserializeTags(string? tagsJson)
    {
        if (string.IsNullOrWhiteSpace(tagsJson))
            return new List<string>();

        try
        {
            return JsonSerializer.Deserialize<List<string>>(tagsJson) ?? new List<string>();
        }
        catch
        {
            return new List<string>();
        }
    }

    public static bool IsIncomingNewer(
        long incomingUpdatedAt,
        string incomingDeviceId,
        long existingUpdatedAt,
        string existingDeviceId)
    {
        if (incomingUpdatedAt != existingUpdatedAt)
            return incomingUpdatedAt > existingUpdatedAt;

        return string.Compare(incomingDeviceId ?? string.Empty, existingDeviceId ?? string.Empty, StringComparison.Ordinal) > 0;
    }
}
