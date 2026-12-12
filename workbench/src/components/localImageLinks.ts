export interface NormalizedImageLink {
  url: string;
  filename: string;
  isLocalProxy: boolean;
}

const IMAGE_EXT_RE = /\.(?:png|jpe?g|gif|webp|bmp|svg|avif|ico)$/i;

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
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
    const decoded = safeDecode(part);
    if (decoded === '.' || decoded === '..' || decoded.includes('\\') || decoded.includes('/')) {
      return null;
    }
  }
  return parts.map((p) => encodeURIComponent(safeDecode(p))).join('/');
}

function extractFilenameFromPath(p: string): string {
  const clean = p.replace(/[?#].*$/, '').replace(/\\/g, '/');
  const segs = clean.split('/').filter(Boolean);
  return safeDecode(segs[segs.length - 1] || 'image');
}

/**
 * Normalize a local `file:///`, Windows path, or workbench static image URL into a browser-accessible URL.
 * - `.data/uploads/...` -> `/uploads/...`
 * - `workbench/public/avatars/...` -> `/avatars/...`
 * - Other local image paths (`file:///...` or `C:/...`) -> `/api/local-image?path=...`
 * - Existing `/api/local-image?path=...`, `/uploads/...`, `/avatars/...` -> preserved as previewable image links
 */
export function normalizeLocalImageUrl(rawInput: string): NormalizedImageLink | null {
  const raw = String(rawInput || '').trim().replace(/^<|>$/g, '');
  if (!raw) return null;

  // 1. Already a `/api/local-image?path=...` proxy URL
  if (/^\/api\/local-image\?/i.test(raw)) {
    try {
      const u = new URL(raw, 'http://localhost');
      const p = u.searchParams.get('path') || '';
      return {
        url: raw,
        filename: extractFilenameFromPath(p || 'image'),
        isLocalProxy: true,
      };
    } catch {
      return { url: raw, filename: 'image', isLocalProxy: true };
    }
  }

  const suffixMatch = raw.match(/([?#].*)$/);
  const suffix = suffixMatch ? suffixMatch[1] : '';
  const withoutSuffix = suffix ? raw.slice(0, raw.length - suffix.length) : raw;
  const normalizedSlash = withoutSuffix.replace(/\\/g, '/');

  if (!IMAGE_EXT_RE.test(normalizedSlash)) return null;

  // 2. Direct workbench relative image URLs: `/uploads/...` or `/avatars/...`
  const directRel = normalizedSlash.match(/^\/(uploads|avatars)\/(.+)$/i);
  if (directRel) {
    const encoded = encodeRelativePath(directRel[2]);
    if (!encoded) return null;
    const prefix = `/${directRel[1].toLowerCase()}/`;
    return {
      url: `${prefix}${encoded}${suffix}`,
      filename: extractFilenameFromPath(encoded),
      isLocalProxy: false,
    };
  }

  // 3. Full HTTP(S) URLs pointing to `/uploads/...` or `/avatars/...`
  if (/^https?:\/\//i.test(normalizedSlash)) {
    const httpMatch = normalizedSlash.match(/^https?:\/\/[^/]+\/(uploads|avatars)\/(.+)$/i);
    if (httpMatch) {
      const encoded = encodeRelativePath(httpMatch[2]);
      if (!encoded) return null;
      const prefix = `/${httpMatch[1].toLowerCase()}/`;
      return {
        url: `${prefix}${encoded}${suffix}`,
        filename: extractFilenameFromPath(encoded),
        isLocalProxy: false,
      };
    }
    return null;
  }

  // 4. Local `file:///` URL or Windows absolute path `C:/...`
  const isFileUrl = /^file:\/\//i.test(normalizedSlash);
  const isWinAbs = /^[A-Za-z]:\//.test(normalizedSlash);
  if (!isFileUrl && !isWinAbs) return null;

  let localPath = normalizedSlash;
  if (isFileUrl) {
    localPath = localPath.replace(/^file:\/\//i, '');
    if (/^\/[A-Za-z]:\//.test(localPath)) {
      localPath = localPath.slice(1);
    }
    localPath = safeDecode(localPath);
  } else {
    localPath = safeDecode(localPath);
  }

  // Fast-path: map `.data/uploads/` directly to `/uploads/`
  const uploadsMatch = localPath.match(/(?:^|\/)\.data\/uploads\/(.+)$/i);
  if (uploadsMatch) {
    const encoded = encodeRelativePath(uploadsMatch[1]);
    if (encoded) {
      return {
        url: `/uploads/${encoded}${suffix}`,
        filename: extractFilenameFromPath(encoded),
        isLocalProxy: false,
      };
    }
  }

  // Fast-path: map `workbench/public/avatars/` or `workbench/dist/avatars/` directly to `/avatars/`
  const avatarsMatch = localPath.match(/(?:^|\/)workbench\/(?:public|dist)\/avatars\/(.+)$/i);
  if (avatarsMatch) {
    const encoded = encodeRelativePath(avatarsMatch[1]);
    if (encoded) {
      return {
        url: `/avatars/${encoded}${suffix}`,
        filename: extractFilenameFromPath(encoded),
        isLocalProxy: false,
      };
    }
  }

  // General local image path -> `/api/local-image?path=...`
  return {
    url: `/api/local-image?path=${encodeURIComponent(localPath)}`,
    filename: extractFilenameFromPath(localPath),
    isLocalProxy: true,
  };
}

/**
 * Rewrite Markdown links/images pointing to local `file:///` or Windows image paths
 * into browser-safe `/api/local-image?path=...` (or `/uploads/...`, `/avatars/...`) URLs.
 * Fenced code blocks are left untouched.
 */
export function rewriteLocalImageLinksInMarkdown(markdown: string): string {
  const text = String(markdown ?? '');
  if (!text || !/\.(?:png|jpe?g|gif|webp|bmp|svg|avif|ico)/i.test(text)) return text;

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

    // Rewrite both `[label](target)` and `![alt](target)`
    return line.replace(/(!?\[[^\]]*\])\(([^)\s]+)\)/g, (full, prefix, target) => {
      const normalized = normalizeLocalImageUrl(target);
      if (!normalized) return full;
      return `${prefix}(${normalized.url})`;
    });
  });

  return rewritten.join('\n');
}
