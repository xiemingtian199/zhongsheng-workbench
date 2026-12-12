export interface ReportLinkItem {
  url: string;
  filename: string;
  title: string;
  badge: string;
}

export interface DownloadableReportLink {
  url: string;
  downloadUrl: string;
  filename: string;
  ext: string;
}

const DOWNLOADABLE_DOC_EXT_RE =
  /\.(md|markdown|txt|sql|json|csv|tsv|log|ya?ml|xml|pdf|zip|7z|tar|gz|xlsx?|docx?|pptx?)$/i;

function appendDownloadQuery(url: string): string {
  const hashIdx = url.indexOf('#');
  const beforeHash = hashIdx >= 0 ? url.slice(0, hashIdx) : url;
  const hash = hashIdx >= 0 ? url.slice(hashIdx) : '';
  if (/[?&]download=(?:1|true)\b/i.test(beforeHash)) {
    return url;
  }
  const sep = beforeHash.includes('?') ? '&' : '?';
  return `${beforeHash}${sep}download=1${hash}`;
}

function resolveReportOrUploadTarget(rawInput: string): {
  prefix: '/reports/' | '/uploads/';
  encodedRel: string;
  filename: string;
  suffix: string;
  normalizedSlash: string;
} | null {
  const raw = String(rawInput || '').trim().replace(/^<|>$/g, '');
  if (!raw) return null;

  const suffixMatch = raw.match(/([?#].*)$/);
  const suffix = suffixMatch ? suffixMatch[1] : '';
  const withoutSuffix = suffix ? raw.slice(0, raw.length - suffix.length) : raw;
  const normalizedSlash = withoutSuffix.replace(/\\/g, '/');

  let prefix: '/reports/' | '/uploads/' | null = null;
  let relPath = '';

  // 1. Direct relative URL `/reports/...` or `/uploads/...`
  const directRel = normalizedSlash.match(/^\/(reports|uploads)\/(.+)$/i);
  if (directRel) {
    prefix = directRel[1].toLowerCase() === 'reports' ? '/reports/' : '/uploads/';
    relPath = directRel[2];
  }

  // 2. Full HTTP(S) URL pointing to `/reports/...` or `/uploads/...`
  if (!prefix && /^https?:\/\//i.test(normalizedSlash)) {
    const httpMatch = normalizedSlash.match(/^https?:\/\/[^/]+\/(reports|uploads)\/(.+)$/i);
    if (httpMatch) {
      prefix = httpMatch[1].toLowerCase() === 'reports' ? '/reports/' : '/uploads/';
      relPath = httpMatch[2];
    }
  }

  // 3. Local file:/// or Windows/POSIX path under `docs/reports/` or `.data/reports/`
  if (!prefix) {
    const docsReportsMatch = normalizedSlash.match(/(?:^|\/)(?:docs|\.data)\/reports\/(.+)$/i);
    if (docsReportsMatch) {
      prefix = '/reports/';
      relPath = docsReportsMatch[1];
    }
  }

  // 4. Local file:/// or Windows/POSIX path under `.data/uploads/`
  if (!prefix) {
    const uploadsMatch = normalizedSlash.match(/(?:^|\/)\.data\/uploads\/(.+)$/i);
    if (uploadsMatch) {
      prefix = '/uploads/';
      relPath = uploadsMatch[1];
    }
  }

  if (!prefix || !relPath) return null;

  const encodedRel = encodeRelativePath(relPath);
  if (!encodedRel) return null;

  const segments = encodedRel.split('/');
  const filename = safeDecodeSegment(segments[segments.length - 1] || '');
  if (!filename) return null;

  return { prefix, encodedRel, filename, suffix, normalizedSlash };
}

function safeDecodeSegment(seg: string): string {
  try {
    return decodeURIComponent(seg);
  } catch {
    return seg;
  }
}

function encodeRelativePath(relPath: string): string | null {
  const parts = relPath
    .replace(/\\/g, '/')
    .split('/')
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return null;
  for (const part of parts) {
    const decoded = safeDecodeSegment(part);
    if (decoded === '.' || decoded === '..' || decoded.includes('\\') || decoded.includes('/')) {
      return null;
    }
  }
  return parts.map((p) => encodeURIComponent(safeDecodeSegment(p))).join('/');
}

/**
 * Normalize an HTML report link/path into a browser-safe relative URL (`/reports/...` or `/uploads/...`).
 * Supports:
 * - Relative URLs: `/reports/foo.html`, `/uploads/foo.html`
 * - Absolute HTTP(S) URLs pointing to `/reports/...` or `/uploads/...` (compatible with localhost, LAN, Tailscale)
 * - Local `file:///` URLs or Windows/POSIX paths under `docs/reports/*.html` or `.data/uploads/*.html`
 */
export function normalizeReportUrl(rawInput: string): { url: string; filename: string; badge: string } | null {
  const resolved = resolveReportOrUploadTarget(rawInput);
  if (!resolved) return null;
  if (!/\.html?$/i.test(resolved.normalizedSlash)) return null;

  return {
    url: `${resolved.prefix}${resolved.encodedRel}${resolved.suffix}`,
    filename: resolved.filename,
    badge: resolved.prefix === '/reports/' ? 'HTML 报告' : '附件网页',
  };
}

/**
 * Normalize a downloadable document link/path under `/reports/...` or `/uploads/...`
 * (e.g. `.md`, `.txt`, `.sql`, `.json`, `.csv`, `.pdf`, `.zip`, Office docs).
 * Excludes `.html?` (handled by in-page preview modal) and images (handled by image lightbox).
 */
export function normalizeDownloadableReportUrl(rawInput: string): DownloadableReportLink | null {
  const resolved = resolveReportOrUploadTarget(rawInput);
  if (!resolved) return null;
  const extMatch = resolved.normalizedSlash.match(DOWNLOADABLE_DOC_EXT_RE);
  if (!extMatch) return null;

  const url = `${resolved.prefix}${resolved.encodedRel}${resolved.suffix}`;
  return {
    url,
    downloadUrl: appendDownloadQuery(url),
    filename: resolved.filename,
    ext: extMatch[1].toLowerCase(),
  };
}

function isMeaningfulLabel(label: string, filename: string): boolean {
  const clean = label.trim();
  if (!clean) return false;
  if (clean === filename) return false;
  if (/^(?:file:\/\/\/|https?:\/\/|\/reports\/|\/uploads\/|[A-Za-z]:[\\/])/i.test(clean)) return false;
  return true;
}

/**
 * Rewrite Markdown links `[label](file:///.../docs/reports/x.html)` or `[label](http://.../reports/x.html)`
 * to safe relative links `[label](/reports/x.html)` so clicking inline links works on PC, LAN, and Tailscale
 * without triggering browser `file://` security blocks. Fenced code blocks are left untouched.
 */
export function rewriteReportLinksInMarkdown(markdown: string): string {
  const text = String(markdown ?? '');
  if (!text || !/(?:\.html?|\.(?:md|markdown|txt|sql|json|csv|tsv|log|ya?ml|xml|pdf|zip|7z|tar|gz|xlsx?|docx?|pptx?))/i.test(text)) {
    return text;
  }

  const lines = text.split(/\r?\n/);
  let inFence: { char: string; len: number } | null = null;

  const rewritten = lines.map((line) => {
    const fenceOpen: RegExpMatchArray | null = !inFence ? line.match(/^\s{0,3}(`{3,}|~{3,})/) : null;
    if (fenceOpen) {
      inFence = { char: fenceOpen[1][0], len: fenceOpen[1].length };
      return line;
    }
    if (inFence) {
      const closeRe = new RegExp(`^\\s{0,3}${inFence.char === '`' ? '`' : '~'}{${inFence.len},}\\s*$`);
      if (closeRe.test(line)) inFence = null;
      return line;
    }

    // Rewrite standard markdown links `[label](target)`
    return line.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (full, label, target) => {
      const normalized = normalizeReportUrl(target) || normalizeDownloadableReportUrl(target);
      if (!normalized) return full;
      return `[${label}](${normalized.url})`;
    });
  });

  return rewritten.join('\n');
}

/**
 * Detect whether an HTML response body is actually the workbench SPA `index.html` fallback
 * rather than a real report document (guards against iframe recursion when backend returns SPA shell).
 */
export function isWorkbenchSpaFallbackHtml(html: string): boolean {
  const text = String(html || '');
  if (!text) return false;
  const hasRootMount = /<div\s+id=["']root["']\s*>\s*<\/div>/i.test(text);
  const hasWorkbenchBundle =
    /<script[^>]+src=["'][^"']*\/(?:assets\/index-[^"']+\.js|src\/main\.tsx)["']/i.test(text);
  const hasWorkbenchTitle = /<title>\s*众生之门/i.test(text);
  return hasRootMount && (hasWorkbenchBundle || hasWorkbenchTitle);
}

/**
 * Extract deduplicated HTML report links from a Markdown segment (outside fenced code blocks)
 * for rendering clickable preview cards.
 */
export function extractReportLinks(markdown: string): ReportLinkItem[] {
  const text = String(markdown ?? '');
  if (!text || !/\.html?/i.test(text)) return [];

  const results: ReportLinkItem[] = [];
  const seen = new Set<string>();

  const addCandidate = (rawUrl: string, rawLabel?: string) => {
    const normalized = normalizeReportUrl(rawUrl);
    if (!normalized) return;
    if (seen.has(normalized.url)) {
      if (rawLabel && isMeaningfulLabel(rawLabel, normalized.filename)) {
        const existing = results.find((r) => r.url === normalized.url);
        if (existing && existing.title === existing.filename) {
          existing.title = rawLabel.trim();
        }
      }
      return;
    }
    seen.add(normalized.url);
    const title = rawLabel && isMeaningfulLabel(rawLabel, normalized.filename)
      ? rawLabel.trim()
      : normalized.filename;
    results.push({
      url: normalized.url,
      filename: normalized.filename,
      title,
      badge: normalized.badge,
    });
  };

  // Strip fenced code blocks before scanning
  const lines = text.split(/\r?\n/);
  const visibleLines: string[] = [];
  let inFence: { char: string; len: number } | null = null;
  for (const line of lines) {
    const fenceOpen: RegExpMatchArray | null = !inFence ? line.match(/^\s{0,3}(`{3,}|~{3,})/) : null;
    if (fenceOpen) {
      inFence = { char: fenceOpen[1][0], len: fenceOpen[1].length };
      continue;
    }
    if (inFence) {
      const closeRe = new RegExp(`^\\s{0,3}${inFence.char === '`' ? '`' : '~'}{${inFence.len},}\\s*$`);
      if (closeRe.test(line)) inFence = null;
      continue;
    }
    visibleLines.push(line);
  }
  const visibleText = visibleLines.join('\n');

  // 1. Markdown links: [label](target)
  const mdLinkRe = /\[([^\]]+)\]\(([^)\s]+)\)/g;
  let m: RegExpExecArray | null;
  while ((m = mdLinkRe.exec(visibleText)) !== null) {
    addCandidate(m[2], m[1]);
  }

  // 2. Bare URLs / file:/// paths / Windows paths / relative /reports/ or /uploads/ paths
  const bareRe = /(?:(?:file:\/\/\/|https?:\/\/)[^\s)\]`"'<>]+?\.html?(?:[?#][^\s)\]`"'<>]*)?|(?:[A-Za-z]:[\\/][^\s)\]`"'<>]+?\.html?)|(?:\/(?:reports|uploads)\/[^\s)\]`"'<>]+?\.html?(?:[?#][^\s)\]`"'<>]*)?)|(?:docs[\\/]reports[\\/][^\s)\]`"'<>]+?\.html?))/gi;
  while ((m = bareRe.exec(visibleText)) !== null) {
    addCandidate(m[0]);
  }

  return results;
}
