export type MessageSegment =
  | { type: 'markdown'; content: string }
  | { type: 'details'; summary: string; body: string; defaultOpen: boolean };

export const LONG_MESSAGE_LINE_THRESHOLD = 18;
export const LONG_MESSAGE_CHAR_THRESHOLD = 1200;

interface FenceState {
  char: '`' | '~';
  length: number;
}

function matchFenceLine(line: string): FenceState | null {
  const m = line.match(/^\s{0,3}(`{3,}|~{3,})/);
  if (!m) return null;
  const seq = m[1];
  return { char: seq[0] as '`' | '~', length: seq.length };
}

function isClosingFenceLine(line: string, fence: FenceState): boolean {
  const escaped = fence.char === '`' ? '`' : '~';
  const re = new RegExp(`^\\s{0,3}${escaped}{${fence.length},}\\s*$`);
  return re.test(line);
}

function sanitizeSummaryText(raw: string): string {
  const cleaned = raw
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || '展开详情';
}

function extractSummaryAndBody(innerText: string): { summary: string; body: string } {
  const leadingMatch = innerText.match(/^\s*<summary(?:\s[^>]*)?>([\s\S]*?)<\/summary>/i);
  if (leadingMatch) {
    return {
      summary: sanitizeSummaryText(leadingMatch[1]),
      body: innerText.slice(leadingMatch[0].length).trim(),
    };
  }
  return {
    summary: '展开详情',
    body: innerText.trim(),
  };
}

/**
 * Safely parse top-level <details><summary>...</summary>...</details> blocks from Markdown.
 * - Ignores tags inside fenced code blocks (``` or ~~~) and inline code (`...`)
 * - Supports nested <details> (parsed recursively when rendering)
 * - Falls back gracefully to plain markdown if a <details> tag is unclosed
 */
export function parseMessageDetails(rawContent: string): MessageSegment[] {
  const text = String(rawContent ?? '');
  if (!text) return [];
  if (!/<details\b/i.test(text)) {
    return [{ type: 'markdown', content: text }];
  }

  const protectedRanges: Array<[number, number]> = [];
  const lines = text.split(/\r?\n/);
  let offset = 0;
  let activeFence: FenceState | null = null;
  let fenceStartOffset = -1;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineLen = line.length;
    const nextChar = text[offset + lineLen];
    const eolLen = nextChar === '\r' && text[offset + lineLen + 1] === '\n' ? 2 : nextChar === '\n' ? 1 : 0;
    const lineEnd = offset + lineLen + eolLen;

    if (!activeFence) {
      const opened = matchFenceLine(line);
      if (opened) {
        activeFence = opened;
        fenceStartOffset = offset;
      } else {
        let pos = 0;
        while (pos < line.length) {
          if (line[pos] === '`') {
            let ticks = 1;
            while (pos + ticks < line.length && line[pos + ticks] === '`') ticks++;
            const closeSeq = '`'.repeat(ticks);
            const closeIdx = line.indexOf(closeSeq, pos + ticks);
            if (closeIdx !== -1) {
              protectedRanges.push([offset + pos, offset + closeIdx + ticks]);
              pos = closeIdx + ticks;
              continue;
            }
            pos += ticks;
          } else {
            pos++;
          }
        }
      }
    } else if (isClosingFenceLine(line, activeFence)) {
      protectedRanges.push([fenceStartOffset, lineEnd]);
      activeFence = null;
      fenceStartOffset = -1;
    }

    offset = lineEnd;
  }

  if (activeFence && fenceStartOffset >= 0) {
    protectedRanges.push([fenceStartOffset, text.length]);
  }

  const isProtected = (index: number): boolean => {
    for (let i = 0; i < protectedRanges.length; i++) {
      const [start, end] = protectedRanges[i];
      if (index < start) return false;
      if (index >= start && index < end) return true;
    }
    return false;
  };

  const tagRe = /<(\/?)details(\s[^>]*)?>/gi;
  const tokens: Array<{ index: number; end: number; isClose: boolean; attrs: string }> = [];
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(text)) !== null) {
    if (isProtected(m.index)) continue;
    tokens.push({
      index: m.index,
      end: m.index + m[0].length,
      isClose: m[1] === '/',
      attrs: m[2] || '',
    });
  }

  if (tokens.length === 0) {
    return [{ type: 'markdown', content: text }];
  }

  const segments: MessageSegment[] = [];
  let cursor = 0;
  let i = 0;

  while (i < tokens.length) {
    const tok = tokens[i];
    if (tok.isClose) {
      i++;
      continue;
    }

    let depth = 1;
    let closeIdx = -1;
    for (let j = i + 1; j < tokens.length; j++) {
      if (tokens[j].isClose) {
        depth--;
        if (depth === 0) {
          closeIdx = j;
          break;
        }
      } else {
        depth++;
      }
    }

    if (closeIdx === -1) {
      break;
    }

    const before = text.slice(cursor, tok.index);
    if (before.trim()) {
      segments.push({ type: 'markdown', content: before });
    }

    const closeTok = tokens[closeIdx];
    const innerRaw = text.slice(tok.end, closeTok.index);
    const { summary, body } = extractSummaryAndBody(innerRaw);
    const defaultOpen = /\bopen(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?/i.test(tok.attrs);

    segments.push({
      type: 'details',
      summary,
      body,
      defaultOpen,
    });

    cursor = closeTok.end;
    i = closeIdx + 1;
  }

  const tail = text.slice(cursor);
  if (tail.trim() || segments.length === 0) {
    segments.push({ type: 'markdown', content: tail });
  }

  return segments;
}

export function shouldAutoCollapseLongMessage(content: string, segments: MessageSegment[]): boolean {
  const hasDetails = segments.some((s) => s.type === 'details');
  if (hasDetails) return false;
  const text = String(content ?? '');
  const lineCount = text ? text.split(/\r?\n/).length : 0;
  return lineCount > LONG_MESSAGE_LINE_THRESHOLD || text.length > LONG_MESSAGE_CHAR_THRESHOLD;
}
