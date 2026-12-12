import fs from 'fs';
import path from 'path';

const ALLOWED_REPORT_EXTS = new Set([
  '.html',
  '.htm',
  '.md',
  '.markdown',
  '.pdf',
  '.txt',
  '.json',
  '.csv',
  '.tsv',
  '.xlsx',
  '.xls',
  '.docx',
  '.doc',
  '.pptx',
  '.ppt',
]);

const PREVIEWABLE_EXTS = new Set(['.html', '.htm', '.pdf', '.md', '.markdown', '.txt']);

const FORMAT_LABELS = {
  '.html': 'HTML',
  '.htm': 'HTML',
  '.md': 'MD',
  '.markdown': 'MD',
  '.pdf': 'PDF',
  '.txt': 'TXT',
  '.json': 'JSON',
  '.csv': 'CSV',
  '.tsv': 'TSV',
  '.xlsx': 'XLSX',
  '.xls': 'XLS',
  '.docx': 'DOCX',
  '.doc': 'DOC',
  '.pptx': 'PPTX',
  '.ppt': 'PPT',
};

function decodeBasicHtmlEntities(input) {
  return String(input || '')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&middot;/gi, '·')
    .replace(/&mdash;/gi, '—')
    .replace(/&ndash;/gi, '–')
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : '';
    });
}

function readFileHeadUtf8(filePath, maxBytes = 8192) {
  let fd = null;
  try {
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.allocUnsafe(maxBytes);
    const bytesRead = fs.readSync(fd, buf, 0, maxBytes, 0);
    return buf.subarray(0, bytesRead).toString('utf8');
  } catch {
    return '';
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

export function extractReportTitle(filePath, ext, filename) {
  const fallback = String(filename || path.basename(filePath || '')).replace(/\.[^.]+$/, '') || filename;
  const lowerExt = String(ext || '').toLowerCase();

  if (lowerExt === '.html' || lowerExt === '.htm') {
    const head = readFileHeadUtf8(filePath, 16384);
    const titleMatch = head.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    if (titleMatch && titleMatch[1]) {
      const cleaned = decodeBasicHtmlEntities(titleMatch[1]).replace(/\s+/g, ' ').trim();
      if (cleaned) return cleaned;
    }
    const h1Match = head.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
    if (h1Match && h1Match[1]) {
      const textOnly = h1Match[1].replace(/<[^>]+>/g, ' ');
      const cleaned = decodeBasicHtmlEntities(textOnly).replace(/\s+/g, ' ').trim();
      if (cleaned) return cleaned;
    }
    return fallback;
  }

  if (lowerExt === '.md' || lowerExt === '.markdown') {
    const head = readFileHeadUtf8(filePath, 4096);
    const stripped = head.replace(/^\uFEFF/, '').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
    const lines = stripped.split(/\r?\n/);
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;
      const heading = line.match(/^#{1,3}\s+(.+?)\s*#*$/);
      if (heading && heading[1]) {
        const cleaned = heading[1].replace(/[`*_~]/g, '').trim();
        if (cleaned) return cleaned;
      }
      break;
    }
    return fallback;
  }

  return fallback;
}

function encodePosixRelPath(relPosix) {
  return relPosix
    .split('/')
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

function collectReportFilesFromRoot(rootDir, source, { maxDepth = 2 } = {}) {
  if (!rootDir || !fs.existsSync(rootDir)) return [];
  const results = [];

  function walk(currentDir, depth) {
    let entries;
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (!entry.name || entry.name.startsWith('.')) continue;
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        if (depth < maxDepth) {
          walk(fullPath, depth + 1);
        }
        continue;
      }
      if (!entry.isFile()) continue;

      const ext = path.extname(entry.name).toLowerCase();
      if (!ALLOWED_REPORT_EXTS.has(ext)) continue;

      let stat;
      try {
        stat = fs.statSync(fullPath);
      } catch {
        continue;
      }
      if (!stat.isFile()) continue;

      const relNative = path.relative(rootDir, fullPath);
      const relativePath = relNative.split(path.sep).join('/');
      if (!relativePath || relativePath.startsWith('..')) continue;

      const encodedRel = encodePosixRelPath(relativePath);
      const url = `/reports/${encodedRel}`;
      const isHtml = ext === '.html' || ext === '.htm';
      const inlineUrl = isHtml ? url : `${url}?inline=1`;
      const downloadUrl = `${url}?download=1`;

      results.push({
        id: relativePath,
        filename: entry.name,
        relativePath,
        title: extractReportTitle(fullPath, ext, entry.name),
        ext: ext.slice(1),
        format: FORMAT_LABELS[ext] || ext.slice(1).toUpperCase(),
        previewable: PREVIEWABLE_EXTS.has(ext),
        isHtml,
        sizeBytes: stat.size,
        updatedAt: stat.mtime.toISOString(),
        mtimeMs: stat.mtimeMs,
        url,
        inlineUrl,
        downloadUrl,
        localPath: fullPath,
        source,
      });
    }
  }

  walk(rootDir, 0);
  return results;
}

/**
 * List report files across configured roots.
 * Roots are scanned in priority order; duplicate relative paths keep the first matching root
 * so the returned item always matches the static `/reports` middleware precedence.
 */
export function listReportFiles(roots = []) {
  const seen = new Set();
  const items = [];

  for (const entry of roots) {
    const dir = typeof entry === 'string' ? entry : entry?.dir;
    const source = typeof entry === 'string' ? 'reports' : entry?.source || 'reports';
    const found = collectReportFilesFromRoot(dir, source);
    for (const item of found) {
      const key = item.relativePath.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      items.push(item);
    }
  }

  items.sort((a, b) => {
    if (b.mtimeMs !== a.mtimeMs) return b.mtimeMs - a.mtimeMs;
    return a.filename.localeCompare(b.filename, 'zh-CN');
  });

  return items;
}
