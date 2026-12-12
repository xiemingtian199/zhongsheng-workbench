import { parseMessageDetails } from './parseMessageDetails.ts';

export interface ActionAlertItem {
  label: string;
  body: string;
  source: 'explicit' | 'semantic';
}

export type ActionMarkdownPart =
  | { type: 'markdown'; content: string }
  | { type: 'action'; label: string; body: string; source: 'explicit' | 'semantic' };

export interface PendingActionInfo {
  messageId: string;
  botName: string;
  label: string;
  summary: string;
  createdAt: string;
  count: number;
}

export interface PendingActionItem {
  itemId: string;
  sourceThreadKey: string;
  sourceLabel: string;
  messageId: string;
  alertIndex: number;
  botName: string;
  label: string;
  body: string;
  summary: string;
  createdAt: string;
  mirrorItemIds?: string[];
}

export interface CollectPendingActionsOptions {
  sourceLabels?: Record<string, string>;
  maxMessagesPerThread?: number;
  maxItemsTotal?: number;
  precomputedAutoAcked?: Set<string>;
}

export interface MinimalChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  botName?: string;
  fromBot?: string;
  content: string;
  createdAt: string;
}

const EXPLICIT_TAGS = '需用户操作|需用户确认|待用户拍板|需用户决策';

const EXPLICIT_LINE_RE = new RegExp(
  `^\\s*(?:(?:[-*+]|\\d+\\.)\\s+)?(?:\\*{1,2}|_{1,2})?(?:\\[(${EXPLICIT_TAGS})\\]|【(${EXPLICIT_TAGS})】)(?:\\*{1,2}|_{1,2})?\\s*(?:[：:—–\\-]\\s*)?(.*)$`
);

const CALLOUT_HEADER_RE = new RegExp(
  `^\\s*>\\s*(?:\\[!ACTION\\]|\\[(${EXPLICIT_TAGS})\\]|【(${EXPLICIT_TAGS})】)\\s*(?:[：:—–\\-]\\s*)?(.*)$`,
  'i'
);

const SEMANTIC_COLON_RE =
  /(需用户操作|需用户确认|待用户拍板|需用户决策)\s*[：:]\s*([^\r\n]+)/g;

const SEMANTIC_DIRECT_RE =
  /(请用户确认|请用户拍板|请用户操作|请用户决策|待用户拍板|待用户确认|待用户操作)(?:\s*[：:—–\-，,]\s*([^\r\n]*))?/g;

const NEGATION_PREFIX_RE =
  /(?:暂无需|暂不需要|不需要|无需|无须|不必|不用|没有需要|没有|暂无|不需|免|非|未|无|不)\s*$/;

const NEGATION_BODY_EXACT_RE =
  /^(?:无|暂无|没有|无需|无须|不需要|不必|不用|免|暂无需|暂不需要|无需用户|不需要用户|不必用户|不用用户|无需操作|无需确认|无需决策|无需拍板|无需介入|无须操作|无须确认|不涉及|无待办|无事项|无需要|不用操作|不用确认|none|n\/a|na|-|—|–)$/i;

const NEGATION_BODY_START_RE =
  /^(?:无需|无须|不需要|不必|不用|暂无需|暂不需要|暂无|没有需要|没有需|不涉及|无待办|无事项|无须用户|无需用户|不需要用户|不必用户|不用用户)/;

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

/**
 * Replace inline code spans (`...`) with spaces of equal length so regex matching
 * never triggers on code examples while preserving character indices.
 */
function maskInlineCode(line: string): string {
  if (!line.includes('`')) return line;
  const chars = line.split('');
  let pos = 0;
  while (pos < line.length) {
    if (line[pos] === '`') {
      let ticks = 1;
      while (pos + ticks < line.length && line[pos + ticks] === '`') ticks++;
      const closeSeq = '`'.repeat(ticks);
      const closeIdx = line.indexOf(closeSeq, pos + ticks);
      if (closeIdx !== -1) {
        for (let k = pos; k < closeIdx + ticks; k++) chars[k] = ' ';
        pos = closeIdx + ticks;
        continue;
      }
      pos += ticks;
    } else {
      pos++;
    }
  }
  return chars.join('');
}

function stripOuterDecorators(raw: string): string {
  return raw
    .trim()
    .replace(/^[*_~`「『“"（(\s]+/, '')
    .replace(/[*_~`」』”"）)。.；;，,\s]+$/, '')
    .trim();
}

function firstClause(raw: string): string {
  const trimmed = raw.trim();
  const stopIdx = trimmed.search(/[；;。）)]/);
  return (stopIdx >= 0 ? trimmed.slice(0, stopIdx) : trimmed).trim();
}

export function isNegatedActionBody(rawBody: string): boolean {
  const clause = stripOuterDecorators(firstClause(rawBody));
  if (!clause) return true;
  if (NEGATION_BODY_EXACT_RE.test(clause)) return true;
  if (NEGATION_BODY_START_RE.test(clause)) return true;
  return false;
}

function hasNegationPrefix(maskedLine: string, matchIndex: number): boolean {
  const before = maskedLine.slice(Math.max(0, matchIndex - 6), matchIndex);
  return NEGATION_PREFIX_RE.test(before);
}

function normalizeLabel(raw: string): string {
  const clean = raw.trim();
  if (!clean) return '需用户确认';
  if (clean === '请用户确认' || clean === '待用户确认') return '需用户确认';
  if (clean === '请用户操作' || clean === '待用户操作') return '需用户操作';
  if (clean === '请用户拍板') return '待用户拍板';
  if (clean === '请用户决策') return '需用户决策';
  return clean;
}

function cleanActionBody(raw: string): string {
  return raw
    .trim()
    .replace(/^[：:—–\-]+\s*/, '')
    .replace(/^\*{1,2}\s*$/, '')
    .trim();
}

function extractInlineSemanticActions(line: string): {
  items: ActionAlertItem[];
  replaceWholeLine: boolean;
} {
  const masked = maskInlineCode(line);
  const items: ActionAlertItem[] = [];
  let replaceWholeLine = false;

  // 1. Check `需用户操作：xxx` / `需用户确认：xxx` / `待用户拍板：xxx` / `需用户决策：xxx`
  SEMANTIC_COLON_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = SEMANTIC_COLON_RE.exec(masked)) !== null) {
    if (hasNegationPrefix(masked, m.index)) continue;
    const rawRest = line.slice(m.index + m[0].length - m[2].length);
    const clause = firstClause(rawRest);
    if (isNegatedActionBody(clause)) continue;

    const label = normalizeLabel(m[1]);
    const prefixBefore = line.slice(0, m.index).replace(/^\s*(?:(?:[-*+]|\d+\.)\s+)?/, '').trim();
    const isLineStartTag =
      prefixBefore === '' ||
      /^(?:\*{1,2})?(?:下一步|待办|行动项|卡点|结论)(?:\*{1,2})?\s*[：:]?$/.test(prefixBefore);

    if (isLineStartTag) {
      replaceWholeLine = true;
      items.push({
        label,
        body: cleanActionBody(rawRest),
        source: 'semantic',
      });
    } else {
      items.push({
        label,
        body: cleanActionBody(clause),
        source: 'semantic',
      });
    }
  }

  if (items.length > 0) {
    return { items, replaceWholeLine };
  }

  // 2. Check `请用户确认` / `请用户拍板` / `待用户拍板` etc.
  SEMANTIC_DIRECT_RE.lastIndex = 0;
  while ((m = SEMANTIC_DIRECT_RE.exec(masked)) !== null) {
    if (hasNegationPrefix(masked, m.index)) continue;
    const matchEnd = m.index + m[1].length;
    const rawAfter = line.slice(matchEnd);
    const cleanedAfter = cleanActionBody(rawAfter);

    // If followed immediately by negation (e.g. "待用户拍板：无")
    if (cleanedAfter && isNegatedActionBody(cleanedAfter)) continue;

    const label = normalizeLabel(m[1]);
    const prefixBefore = line.slice(0, m.index).replace(/^\s*(?:(?:[-*+]|\d+\.)\s+)?/, '').trim();
    const isLineStartAction =
      prefixBefore === '' ||
      /^(?:\*{1,2})?(?:下一步|待办|行动项|卡点|结论|提醒)(?:\*{1,2})?\s*[：:]?$/.test(prefixBefore);

    if (isLineStartAction) {
      replaceWholeLine = true;
      const body = cleanedAfter || line.replace(/^\s*(?:(?:[-*+]|\d+\.)\s+)?/, '').trim();
      items.push({ label, body, source: 'semantic' });
    } else {
      const body = cleanedAfter || firstClause(line.slice(m.index));
      items.push({ label, body: cleanActionBody(body), source: 'semantic' });
    }
  }

  return { items, replaceWholeLine };
}

/**
 * Split a Markdown string (already outside <details>) into normal markdown chunks
 * and structured red action-needed alert cards.
 */
export function splitMarkdownActionBlocks(markdown: string): ActionMarkdownPart[] {
  const text = String(markdown ?? '');
  if (!text) return [];

  const lines = text.split(/\r?\n/);
  const parts: ActionMarkdownPart[] = [];
  let mdBuffer: string[] = [];

  const flushMd = () => {
    if (mdBuffer.length === 0) return;
    const joined = mdBuffer.join('\n');
    if (joined.trim().length > 0) {
      parts.push({ type: 'markdown', content: joined });
    }
    mdBuffer = [];
  };

  let activeFence: FenceState | null = null;
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Preserve fenced code blocks verbatim without matching inside them
    if (activeFence) {
      mdBuffer.push(line);
      if (isClosingFenceLine(line, activeFence)) {
        activeFence = null;
      }
      i++;
      continue;
    }

    const openedFence = matchFenceLine(line);
    if (openedFence) {
      activeFence = openedFence;
      mdBuffer.push(line);
      i++;
      continue;
    }

    // 1. Markdown callout blockquote: > [!ACTION] or > [需用户操作]
    const calloutMatch = line.match(CALLOUT_HEADER_RE);
    if (calloutMatch) {
      const label = normalizeLabel(calloutMatch[1] || calloutMatch[2] || '需用户操作');
      const bodyLines: string[] = [];
      const firstLineRest = cleanActionBody(calloutMatch[3] || '');
      if (firstLineRest) bodyLines.push(firstLineRest);

      let j = i + 1;
      while (j < lines.length && /^\s*>/.test(lines[j])) {
        bodyLines.push(lines[j].replace(/^\s*>\s?/, ''));
        j++;
      }

      const combinedBody = bodyLines.join('\n').trim();
      if (combinedBody && !isNegatedActionBody(combinedBody)) {
        flushMd();
        parts.push({
          type: 'action',
          label,
          body: combinedBody,
          source: 'explicit',
        });
        i = j;
        continue;
      }
    }

    // 2. Explicit tag at line start: [需用户操作] / [需用户确认] / [待用户拍板] / [需用户决策]
    const maskedLine = maskInlineCode(line);
    const explicitMatch = maskedLine.match(EXPLICIT_LINE_RE);
    if (explicitMatch) {
      const label = normalizeLabel(explicitMatch[1] || explicitMatch[2] || '需用户确认');
      // Slice original line after tag so inline code inside body is preserved
      const rawTagEnd = line.indexOf(explicitMatch[1] || explicitMatch[2]);
      const closingBracketIdx =
        rawTagEnd >= 0 ? line.slice(rawTagEnd).search(/[\]】]/) : -1;
      let restOfLine =
        rawTagEnd >= 0 && closingBracketIdx >= 0
          ? line.slice(rawTagEnd + closingBracketIdx + 1)
          : explicitMatch[3] || '';
      restOfLine = restOfLine.replace(/^\s*(?:\*{1,2}|_{1,2})?\s*(?:[：:—–\-]\s*)?/, '').trim();

      const bodyLines: string[] = [];
      if (restOfLine) bodyLines.push(restOfLine);

      let j = i + 1;
      // If tag stood alone on its line, absorb following contiguous non-empty lines until blank/heading/new explicit tag
      if (!restOfLine) {
        while (
          j < lines.length &&
          lines[j].trim() !== '' &&
          !/^\s*#{1,6}\s/.test(lines[j]) &&
          !EXPLICIT_LINE_RE.test(maskInlineCode(lines[j])) &&
          !CALLOUT_HEADER_RE.test(lines[j])
        ) {
          bodyLines.push(lines[j]);
          j++;
        }
      }

      const combinedBody = bodyLines.join('\n').trim();
      if (combinedBody && !isNegatedActionBody(combinedBody)) {
        flushMd();
        parts.push({
          type: 'action',
          label,
          body: combinedBody,
          source: 'explicit',
        });
        i = j;
        continue;
      }
    }

    // 3. Semantic fallback detection on normal lines
    const { items, replaceWholeLine } = extractInlineSemanticActions(line);
    if (items.length > 0) {
      if (replaceWholeLine) {
        flushMd();
        for (const item of items) {
          parts.push({
            type: 'action',
            label: item.label,
            body: item.body,
            source: item.source,
          });
        }
      } else {
        // Keep original sentence intact in markdown, then surface the extracted action alert right below
        mdBuffer.push(line);
        flushMd();
        for (const item of items) {
          parts.push({
            type: 'action',
            label: item.label,
            body: item.body,
            source: item.source,
          });
        }
      }
      i++;
      continue;
    }

    mdBuffer.push(line);
    i++;
  }

  flushMd();
  return parts;
}

/**
 * Extract action-needed alerts from top-level visible message content (outside <details>).
 * Used for sidebar red badges and top sticky action reminder banner.
 */
export function extractActionNeededFromMessage(rawContent: string): ActionAlertItem[] {
  const segments = parseMessageDetails(rawContent);
  const alerts: ActionAlertItem[] = [];
  for (const seg of segments) {
    if (seg.type !== 'markdown') continue;
    const parts = splitMarkdownActionBlocks(seg.content);
    for (const part of parts) {
      if (part.type === 'action') {
        alerts.push({
          label: part.label,
          body: part.body,
          source: part.source,
        });
      }
    }
  }
  return alerts;
}

export function makeActionItemId(
  threadKey: string,
  messageId: string,
  alertIndex: number
): string {
  return `${threadKey}:${messageId}:${alertIndex}`;
}

export function summarizeAlertBody(body: string, maxLen = 72): string {
  const plain = body
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*_~#>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (plain.length <= maxLen) return plain;
  return `${plain.slice(0, maxLen - 1)}…`;
}

function defaultSourceLabelForThread(threadKey: string, botName?: string): string {
  if (threadKey.startsWith('channel:')) {
    return '群聊';
  }
  if (botName && botName.trim()) return botName.trim();
  if (threadKey.startsWith('bot:')) {
    return threadKey.slice(4);
  }
  return threadKey;
}

function parseTimestampMs(iso?: string): number {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

const ACTION_REPLY_HEADER_RE = /^\s*>\s*\[回复确认项\s*·\s*([^·\]]+?)\s*·\s*([^\]]+?)\]\s*(.+?)\s*$/gm;

function normalizeSummaryForMatch(raw: string): string {
  return String(raw ?? '')
    .replace(/\s+/g, ' ')
    .replace(/[…]+$/g, '')
    .replace(/\.{3,}$/g, '')
    .trim();
}

function isSummaryMatched(itemSummary: string, replySummary: string): boolean {
  const a = normalizeSummaryForMatch(itemSummary);
  const b = normalizeSummaryForMatch(replySummary);
  if (!a || !b) return false;
  if (a === b) return true;
  const minLen = Math.min(a.length, b.length);
  if (minLen >= 12 && (a.startsWith(b) || b.startsWith(a))) {
    return true;
  }
  return false;
}

interface ParsedActionReply {
  sourceLabel: string;
  label: string;
  summary: string;
  createdAtMs: number;
}

function extractActionRepliesFromHistory(
  history: Record<string, MinimalChatMessage[]>
): ParsedActionReply[] {
  const replies: ParsedActionReply[] = [];
  for (const [threadKey, list] of Object.entries(history || {})) {
    if (!threadKey.startsWith('bot:') && !threadKey.startsWith('channel:')) continue;
    if (!Array.isArray(list) || list.length === 0) continue;
    for (const m of list) {
      if (!m || m.role !== 'user' || typeof m.content !== 'string') continue;
      if (!m.content.includes('[回复确认项')) continue;
      ACTION_REPLY_HEADER_RE.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = ACTION_REPLY_HEADER_RE.exec(m.content)) !== null) {
        replies.push({
          sourceLabel: match[1].trim(),
          label: normalizeLabel(match[2].trim()),
          summary: match[3].trim(),
          createdAtMs: parseTimestampMs(m.createdAt),
        });
      }
    }
  }
  return replies;
}

/**
 * Derive itemIds that have already been explicitly answered via `buildActionReplyMessage`
 * (`> [回复确认项 · 来源 · 标签] 摘要`) in chat history, so all devices (desktop + mobile)
 * automatically stay in sync even for replies sent before server-side ack persistence.
 */
export function collectAutoAckedActionIds(
  history: Record<string, MinimalChatMessage[]>
): Set<string> {
  const autoAcked = new Set<string>();
  const replies = extractActionRepliesFromHistory(history);
  if (replies.length === 0) return autoAcked;

  for (const [threadKey, list] of Object.entries(history || {})) {
    if (!threadKey.startsWith('bot:') && !threadKey.startsWith('channel:')) continue;
    if (!Array.isArray(list) || list.length === 0) continue;
    for (const m of list) {
      if (!m || m.role !== 'assistant') continue;
      const alerts = extractActionNeededFromMessage(m.content);
      if (alerts.length === 0) continue;
      const msgMs = parseTimestampMs(m.createdAt);
      for (let alertIndex = 0; alertIndex < alerts.length; alertIndex++) {
        const alert = alerts[alertIndex];
        const alertSummary = summarizeAlertBody(alert.body);
        const alertSummaryLong = summarizeAlertBody(alert.body, 140);
        const alertLabel = normalizeLabel(alert.label);
        const matched = replies.some((r) => {
          if (r.label !== alertLabel) return false;
          if (msgMs > 0 && r.createdAtMs > 0 && r.createdAtMs + 60_000 < msgMs) return false;
          return isSummaryMatched(alertSummary, r.summary) || isSummaryMatched(alertSummaryLong, r.summary);
        });
        if (matched) {
          autoAcked.add(makeActionItemId(threadKey, m.id, alertIndex));
        }
      }
    }
  }

  return autoAcked;
}

/**
 * Scan all bot and channel threads and aggregate every unacknowledged action-needed item
 * into a unified list (to be surfaced centrally under Baiyou).
 *
 * - Normal user messages in a thread do NOT auto-clear pending items; each item is tracked
 *   independently by its fine-grained `itemId` (`${threadKey}:${messageId}:${alertIndex}`).
 * - Explicit `[回复确认项 · ...]` replies in chat history automatically mark matching items
 *   acknowledged across all devices.
 * - Legacy message-level acked IDs (`messageId`) are also honored for smooth migration.
 * - Duplicate identical reminders mirrored across threads (e.g. channel + bot:baiyou sync)
 *   are deduplicated while preferring the `bot:baiyou` entry or the newest timestamp.
 */
export function collectAllPendingActions(
  history: Record<string, MinimalChatMessage[]>,
  ackedIds: Set<string>,
  options: CollectPendingActionsOptions = {}
): PendingActionItem[] {
  const maxMessagesPerThread = options.maxMessagesPerThread ?? 25;
  const maxItemsTotal = options.maxItemsTotal ?? 30;
  const sourceLabels = options.sourceLabels || {};
  const autoRepliedIds = options.precomputedAutoAcked ?? collectAutoAckedActionIds(history);

  const collected: PendingActionItem[] = [];

  for (const [threadKey, list] of Object.entries(history || {})) {
    if (!threadKey.startsWith('bot:') && !threadKey.startsWith('channel:')) continue;
    if (!Array.isArray(list) || list.length === 0) continue;

    const recentSlice =
      list.length > maxMessagesPerThread ? list.slice(list.length - maxMessagesPerThread) : list;

    for (let i = 0; i < recentSlice.length; i++) {
      const m = recentSlice[i];
      if (!m || m.role !== 'assistant') continue;
      if (ackedIds.has(m.id)) continue;

      const alerts = extractActionNeededFromMessage(m.content);
      if (alerts.length === 0) continue;

      const hasExplicitAlert = alerts.some((a) => a.source === 'explicit');
      const resolvedSourceLabel =
        sourceLabels[threadKey] || defaultSourceLabelForThread(threadKey, m.botName);

      for (let alertIndex = 0; alertIndex < alerts.length; alertIndex++) {
        const alert = alerts[alertIndex];
        // When the same message already has an explicit action card, suppress redundant inline semantic echoes
        if (hasExplicitAlert && alert.source === 'semantic') continue;

        const itemId = makeActionItemId(threadKey, m.id, alertIndex);
        if (ackedIds.has(itemId) || autoRepliedIds.has(itemId)) continue;

        collected.push({
          itemId,
          sourceThreadKey: threadKey,
          sourceLabel: resolvedSourceLabel,
          messageId: m.id,
          alertIndex,
          botName: m.botName || resolvedSourceLabel || '智能体',
          label: alert.label,
          body: alert.body,
          summary: summarizeAlertBody(alert.body),
          createdAt: m.createdAt || '',
        });
      }
    }
  }

  // Sort newest first; within the same message keep original alertIndex order
  collected.sort((a, b) => {
    const diff = parseTimestampMs(b.createdAt) - parseTimestampMs(a.createdAt);
    if (diff !== 0) return diff;
    if (a.messageId === b.messageId) return a.alertIndex - b.alertIndex;
    if (a.sourceThreadKey === 'bot:baiyou' && b.sourceThreadKey !== 'bot:baiyou') return -1;
    if (b.sourceThreadKey === 'bot:baiyou' && a.sourceThreadKey !== 'bot:baiyou') return 1;
    return b.itemId.localeCompare(a.itemId);
  });

  // Deduplicate mirrored alerts across threads (same label + summary from dual-write sync)
  const deduped: PendingActionItem[] = [];
  const seenCrossThread = new Map<string, number>();

  for (const item of collected) {
    const sig = `${item.label}::${item.summary}`;
    const existingIdx = seenCrossThread.get(sig);
    if (existingIdx === undefined) {
      seenCrossThread.set(sig, deduped.length);
      deduped.push(item);
      continue;
    }
    const existing = deduped[existingIdx];
    const timeDiffMs = Math.abs(parseTimestampMs(existing.createdAt) - parseTimestampMs(item.createdAt));
    // Only merge mirrored copies across different threads within 5 minutes
    if (existing.sourceThreadKey !== item.sourceThreadKey && timeDiffMs <= 5 * 60 * 1000) {
      if (existing.sourceThreadKey !== 'bot:baiyou' && item.sourceThreadKey === 'bot:baiyou') {
        const mirrors = [...(existing.mirrorItemIds || []), existing.itemId];
        deduped[existingIdx] = { ...item, mirrorItemIds: mirrors };
      } else {
        existing.mirrorItemIds = [...(existing.mirrorItemIds || []), item.itemId];
      }
      continue;
    }
    // Distinct occurrence (e.g. repeated later or in same thread) -> keep both
    deduped.push(item);
  }

  return deduped.slice(0, maxItemsTotal);
}

/**
 * Remove stale acked IDs that no longer correspond to any message/alert in current history.
 */
export function pruneAckedActionIds(
  ackedIds: string[],
  history: Record<string, MinimalChatMessage[]>
): string[] {
  if (!Array.isArray(ackedIds) || ackedIds.length === 0) return [];
  const validIds = new Set<string>();

  for (const [threadKey, list] of Object.entries(history || {})) {
    if (!threadKey.startsWith('bot:') && !threadKey.startsWith('channel:')) continue;
    if (!Array.isArray(list) || list.length === 0) continue;
    for (const m of list) {
      if (!m || m.role !== 'assistant') continue;
      const alerts = extractActionNeededFromMessage(m.content);
      if (alerts.length === 0) continue;
      validIds.add(m.id);
      for (let idx = 0; idx < alerts.length; idx++) {
        validIds.add(makeActionItemId(threadKey, m.id, idx));
      }
    }
  }

  return ackedIds.filter((id) => validIds.has(id));
}

/**
 * Build the contextual reply text sent to Baiyou when replying to a single pending action item.
 */
export function buildActionReplyMessage(
  item: Pick<PendingActionItem, 'label' | 'sourceLabel' | 'summary'>,
  userReply: string
): string {
  const cleanReply = String(userReply ?? '').trim();
  const header = `> [回复确认项 · ${item.sourceLabel} · ${item.label}] ${item.summary}`;
  return cleanReply ? `${header}\n\n${cleanReply}` : header;
}

/**
 * Legacy single-thread helper kept for backward compatibility.
 * Normal user messages no longer clear unacknowledged items; only explicit ack clears them.
 */
export function findPendingActionForMessages(
  messages: MinimalChatMessage[],
  ackedIds: Set<string>,
  threadKey = 'bot:baiyou'
): PendingActionInfo | null {
  if (!Array.isArray(messages) || messages.length === 0) return null;

  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (!m || m.role !== 'assistant') continue;
    if (ackedIds.has(m.id)) continue;

    const alerts = extractActionNeededFromMessage(m.content);
    const remaining = alerts.filter((_, idx) => !ackedIds.has(makeActionItemId(threadKey, m.id, idx)));
    if (remaining.length > 0) {
      const primary = remaining[0];
      return {
        messageId: m.id,
        botName: m.botName || '智能体',
        label: primary.label,
        summary: summarizeAlertBody(primary.body),
        createdAt: m.createdAt,
        count: remaining.length,
      };
    }
  }

  return null;
}
