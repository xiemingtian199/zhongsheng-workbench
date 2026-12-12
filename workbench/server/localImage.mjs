import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const ALLOWED_IMAGE_MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
};

function safeDecodeURIComponent(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Normalize a raw `file:///` URL or Windows/POSIX path into a local filesystem path.
 */
export function normalizeLocalFilePath(rawInput) {
  let raw = String(rawInput || '').trim().replace(/^<|>$/g, '');
  if (!raw) return '';

  // Strip query/hash fragments if any were accidentally attached
  raw = raw.replace(/[?#].*$/, '');

  if (/^file:\/\//i.test(raw)) {
    raw = raw.replace(/^file:\/\//i, '');
    // Handle file:///C:/... -> C:/...
    if (/^\/[A-Za-z]:[\\/]/.test(raw)) {
      raw = raw.slice(1);
    }
    raw = safeDecodeURIComponent(raw);
  } else {
    raw = safeDecodeURIComponent(raw);
  }

  // Reject NUL bytes
  if (raw.includes('\0')) return '';

  return path.resolve(raw);
}

/**
 * Build default allowed root directories for local image preview.
 */
export function getDefaultAllowedImageRoots({
  repoRoot,
  userProfile = process.env.USERPROFILE || os.homedir() || '',
  tmpDir = os.tmpdir(),
} = {}) {
  const candidates = [
    repoRoot,
    'C:\\workspace',
    userProfile ? path.join(userProfile, '.gemini') : '',
    userProfile ? path.join(userProfile, 'ego') : '',
    userProfile ? path.join(userProfile, '.codex') : '',
    userProfile ? path.join(userProfile, '.agents') : '',
    tmpDir,
  ].filter(Boolean);

  const unique = new Set();
  for (const dir of candidates) {
    const resolved = path.resolve(dir);
    try {
      unique.add(fs.realpathSync(resolved));
    } catch {
      unique.add(resolved);
    }
  }
  return [...unique];
}

function isPathWithinRoot(targetPath, rootPath) {
  const isWin = process.platform === 'win32';
  const normTarget = isWin ? targetPath.toLowerCase() : targetPath;
  const normRoot = isWin ? rootPath.toLowerCase() : rootPath;
  const rel = path.relative(normRoot, normTarget);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * Validate and resolve a local image file path against extension & directory allowlists.
 * Returns `{ ok: true, filePath, contentType, ext }` or `{ ok: false, status, error }`.
 */
export function resolveAllowedLocalImage(rawInput, { allowedRoots = [] } = {}) {
  const normalized = normalizeLocalFilePath(rawInput);
  if (!normalized) {
    return { ok: false, status: 400, error: 'Missing or invalid image path' };
  }

  const ext = path.extname(normalized).toLowerCase();
  const contentType = ALLOWED_IMAGE_MIME_BY_EXT[ext];
  if (!contentType) {
    return { ok: false, status: 403, error: `Unsupported file type: ${ext || '(none)'}` };
  }

  // First check normalized path against roots before touching disk
  const normalizedAllowed = allowedRoots.some((root) =>
    isPathWithinRoot(normalized, path.resolve(root))
  );
  if (!normalizedAllowed) {
    return { ok: false, status: 403, error: 'Path is outside allowed preview directories' };
  }

  let realTarget;
  try {
    realTarget = fs.realpathSync(normalized);
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
      return { ok: false, status: 404, error: 'Image file not found' };
    }
    return { ok: false, status: 403, error: 'Unable to access image file' };
  }

  // Re-verify realpath (prevents symlink escape outside allowed roots)
  const realAllowed = allowedRoots.some((root) => {
    let realRoot;
    try {
      realRoot = fs.realpathSync(path.resolve(root));
    } catch {
      realRoot = path.resolve(root);
    }
    return isPathWithinRoot(realTarget, realRoot);
  });
  if (!realAllowed) {
    return { ok: false, status: 403, error: 'Resolved path is outside allowed preview directories' };
  }

  let stat;
  try {
    stat = fs.statSync(realTarget);
  } catch {
    return { ok: false, status: 404, error: 'Image file not found' };
  }
  if (!stat.isFile()) {
    return { ok: false, status: 400, error: 'Target path is not a file' };
  }

  return {
    ok: true,
    filePath: realTarget,
    contentType,
    ext,
    size: stat.size,
  };
}
