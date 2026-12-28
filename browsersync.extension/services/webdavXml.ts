export interface WebDavEntry {
  href: string;
  path: string;
  name: string;
  isCollection: boolean;
  lastModified?: string;
  contentLength?: number;
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

/**
 * Decodes standard XML named and numeric character entities.
 */
export function decodeXmlEntities(input: string): string {
  return input.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (full, entity: string) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const code = Number.parseInt(entity.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : full;
    }
    if (entity.startsWith('#')) {
      const code = Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : full;
    }
    return NAMED_ENTITIES[entity] ?? full;
  });
}

function safeDecodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/**
 * Normalizes a WebDAV href (relative path or full URL) into a decoded canonical path
 * with a leading slash and no trailing slash (except root '/').
 */
export function normalizeHrefPath(hrefOrUrl: string): string {
  let rawPath = (hrefOrUrl || '').trim();
  if (/^https?:\/\//i.test(rawPath)) {
    try {
      rawPath = new URL(rawPath).pathname;
    } catch {
      // Fallback to raw string if URL parsing fails
    }
  } else {
    const queryIdx = rawPath.indexOf('?');
    if (queryIdx !== -1) {
      rawPath = rawPath.slice(0, queryIdx);
    }
  }

  const segments = rawPath
    .split('/')
    .filter((s) => s.length > 0)
    .map(safeDecodeSegment);

  return '/' + segments.join('/');
}

function extractFirstTagText(xml: string, localTagName: string): string | undefined {
  const regex = new RegExp(
    `<(?:[A-Za-z0-9_-]+:)?${localTagName}(?:\\s[^>]*?)?(?<!/)>([\\s\\S]*?)<\\/(?:[A-Za-z0-9_-]+:)?${localTagName}>`,
    'i'
  );
  const match = regex.exec(xml);
  if (!match) return undefined;
  return decodeXmlEntities(match[1].trim());
}

function extractSuccessPropstatBody(responseBody: string): string {
  const propstatRegex =
    /<(?:[A-Za-z0-9_-]+:)?propstat(?:\s[^>]*)?>([\s\S]*?)<\/(?:[A-Za-z0-9_-]+:)?propstat>/gi;
  let match: RegExpExecArray | null;
  while ((match = propstatRegex.exec(responseBody)) !== null) {
    const propstatBody = match[1];
    const statusText = extractFirstTagText(propstatBody, 'status') || '';
    if (/\b200\b/.test(statusText)) {
      return propstatBody;
    }
  }
  return responseBody;
}

function detectCollection(propBody: string, rawHref: string): boolean {
  const resourceTypeRegex =
    /<(?:[A-Za-z0-9_-]+:)?resourcetype(?:\s[^>]*)?(?:\/>|>([\s\S]*?)<\/(?:[A-Za-z0-9_-]+:)?resourcetype>)/i;
  const match = resourceTypeRegex.exec(propBody);
  if (!match) {
    return rawHref.trim().endsWith('/');
  }
  const inner = match[1] || '';
  return /<(?:[A-Za-z0-9_-]+:)?collection(?:\s|>|\/)/i.test(inner);
}

/**
 * Parses a WebDAV PROPFIND (207 Multi-Status) XML response without DOMParser,
 * making it safe for Chrome MV3 Service Workers.
 */
export function parsePropfindXml(xml: string, requestedUrlOrPath?: string): WebDavEntry[] {
  if (!xml || !xml.trim()) {
    return [];
  }

  const selfPath = requestedUrlOrPath ? normalizeHrefPath(requestedUrlOrPath) : null;
  const entries: WebDavEntry[] = [];

  const responseRegex =
    /<(?:[A-Za-z0-9_-]+:)?response(?:\s[^>]*)?>([\s\S]*?)<\/(?:[A-Za-z0-9_-]+:)?response>/gi;

  let match: RegExpExecArray | null;
  while ((match = responseRegex.exec(xml)) !== null) {
    const responseBody = match[1];
    const rawHref = extractFirstTagText(responseBody, 'href');
    if (!rawHref) continue;

    const path = normalizeHrefPath(rawHref);
    if (selfPath && path === selfPath) {
      continue;
    }

    const propBody = extractSuccessPropstatBody(responseBody);
    const isCollection = detectCollection(propBody, rawHref);
    const lastModified = extractFirstTagText(propBody, 'getlastmodified');
    const rawLength = extractFirstTagText(propBody, 'getcontentlength');
    const parsedLength = rawLength !== undefined ? Number.parseInt(rawLength, 10) : Number.NaN;
    const contentLength = Number.isFinite(parsedLength) && parsedLength >= 0 ? parsedLength : undefined;

    const segments = path.split('/').filter(Boolean);
    const name = segments.length > 0 ? segments[segments.length - 1] : '';

    entries.push({
      href: rawHref,
      path,
      name,
      isCollection,
      lastModified,
      contentLength,
    });
  }

  return entries;
}
