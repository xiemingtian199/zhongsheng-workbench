import fs from 'node:fs';
import path from 'node:path';
import { extractDispatchBlocks } from './dispatch.mjs';

export const TASK_LINE_STATUSES = ['developing', 'verifying', 'rejected', 'pending_decision', 'closed'];
export const TASK_LINES_SCHEMA_VERSION = 5;
export const QA_BOT_IDS = new Set(['luye', 'zeyu', 'xuhuai', 'reviewer']);

const MAX_MESSAGE_IDS_PER_LINE = 200;
const AUTO_DISPATCH_WINDOW_MS = 2 * 60 * 60 * 1000;

const EXPLICIT_ACTION_TAGS = '需用户操作|需用户确认|待用户拍板|需用户决策';
const EXPLICIT_ACTION_RE = new RegExp(
  `(?:\\[(${EXPLICIT_ACTION_TAGS})\\]|【(${EXPLICIT_ACTION_TAGS})】)\\s*(?:[：:—–\\-]\\s*)?([^\\r\\n]*)`
);
const SEMANTIC_ACTION_RE =
  /(需用户操作|需用户确认|待用户拍板|需用户决策|请用户确认|请用户拍板|请用户操作|请用户决策|待用户确认|待用户操作)\s*(?:[：:—–\-，,]\s*([^\r\n]*))?/;
const NEGATION_PREFIX_RE =
  /(?:暂无需|暂不需要|不需要|无需|无须|不必|不用|没有需要|没有|暂无|不需|免|非|未|无|不)\s*$/;
const NEGATION_BODY_RE =
  /^(?:(?:暂?无需|暂?无须|暂?不需要|不必|不用|免)(?:用户)?(?:操作|确认|决策|拍板|介入|处理|重跑)?|无|暂无|没有|不涉及|无待办|无事项|none|n\/a|na|-|—|–)(?:[（(。；;，,\s]|$)/i;

const CLOSED_KEYWORDS_RE =
  /(?:正式闭环|闭环交付|正式结案|已结案|已完成并结案|已完成并验收通过|已完成并放行|验证完成|复测结案放行|通过并结案|主线通过并结案|本项已收口|已全部收口|已收口|彻底收口|全面收口|收口完毕|完成闭环|\[结案\]|【结案】|(?:^|[\s`，,、）)])`?T\d{1,3}`?\s*结案)/;
const STRONG_CLOSED_RE =
  /(?:已完成并结案|已完成并验收通过|已完成并放行|复测结案放行|通过并结案|主线通过并结案|正式结案|正式闭环|闭环交付|彻底收口|全面收口|收口完毕|\[结案\]|【结案】|(?:^|[\s`，,、）)])`?T\d{1,3}`?\s*结案)/;
const MERGED_CLOSED_RE =
  /(?:(?:无需重跑|无需重复派单|不再重复派)[^。\r\n]{0,30}(?:已?并入|一并)|(?:该项|两项|本项|此项|修复)已并入[^。\r\n]{0,36}(?:根治|单分支|主线|任务))/;
const ONE_SHOT_TASK_TITLE_RE =
  /(?:只读|审计|体检|核查|诊断|评估|报告|复盘|切换[^。\r\n]{0,12}模型|模型配置|红标)/;
const ONE_SHOT_COMPLETED_RE =
  /(?:\*\*结论\*\*[：:]\s*(?:已完成|[^。\r\n]{0,42}(?:核对已完成|核查已完成|报告已生成|报告更新完毕|已彻底修复|已全部切换|已完成《))|已全部切换[^。\r\n]{0,36}(?:热?生效|完成)|已完成(?:配置修改|纯只读|体检|审计|排查|核查|切换|《)|已完成[^。\r\n]{0,20}(?:并交卷|与在线核验)|(?:复盘|对比|评估|HTML)\s*报告已(?:生成|更新完毕|补齐)|已彻底修复)/;
const BLOCKED_OR_HOLD_RE =
  /(?:暂不放行|暂缓派测|暂缓|卡在|受[^。\r\n]{0,16}阻塞|无需打回|待[^。\r\n]{0,16}(?:补测|重测|放行|白名单)|交你拍板|等待你拍板|待用户拍板)/;
const PASS_KEYWORDS_RE =
  /(?:\[验收\s*[·:：\-]\s*PASS\]|验收通过|实测通过|终验通过|复测通过|全量验收)/i;
const STRICT_PASS_TAG_RE = /\[验收\s*[·:：\-]\s*PASS\]/i;
const REJECT_KEYWORDS_RE =
  /(?:\[验收\s*[·:：\-]\s*FAIL(?:\b|[^\]]*\])|P[01]\s*打回|验收未通过|未通过验收|未通过（打回|打回修复|打回，)/i;
const SUBMIT_QA_KEYWORDS_RE = /\[提测(?:\s*[·:：\-]|\]|\s)/i;
const VERIFYING_HANDOFF_RE =
  /(?:现已立刻派|立刻派|已派|已自动派单|已自动转交|转交)[^。\r\n]{0,28}(?:验收|终验|复测)/;

function readJsonSafe(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '').trim();
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function writeJsonAtomic(filePath, payload) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const serialized = JSON.stringify(payload, null, 2);
  const tmpPath = `${filePath}.tmp`;
  try {
    fs.writeFileSync(tmpPath, serialized, 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch {
    try {
      fs.writeFileSync(filePath, serialized, 'utf8');
    } finally {
      if (fs.existsSync(tmpPath)) {
        try {
          fs.unlinkSync(tmpPath);
        } catch {
          // ignore
        }
      }
    }
  }
}

export function normalizeTaskLineId(raw) {
  const m = String(raw || '').trim().match(/^T?(\d{1,3})$/i);
  if (!m) return null;
  const num = Number(m[1]);
  if (!Number.isFinite(num) || num <= 0) return null;
  return `T${String(num).padStart(2, '0')}`;
}

function stripMarkdownNoise(text) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/<details[\s\S]*?<\/details>/gi, ' ')
    .trim();
}

const PLACEHOLDER_TITLE_RE =
  /^(?:任务简称|任务名称?|简称|任务标题|标题|示例|例子|模板|待定|xxx|\.{2,}|…+)$/i;

function isPlaceholderTitle(title) {
  return PLACEHOLDER_TITLE_RE.test(String(title || '').trim());
}
function cleanShortTitle(raw, fallback = '未命名任务线') {
  const cleaned = String(raw || '')
    .replace(/[`*_~]/g, '')
    .replace(/^[\s·:：\-—–「『【\[]+/, '')
    .replace(/[\s·:：\-—–」』】\]]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return fallback;
  return cleaned.length > 36 ? `${cleaned.slice(0, 35)}…` : cleaned;
}

function normalizeLabel(raw) {
  const clean = String(raw || '').trim();
  if (!clean) return '需用户确认';
  if (clean === '请用户确认' || clean === '待用户确认') return '需用户确认';
  if (clean === '请用户操作' || clean === '待用户操作') return '需用户操作';
  if (clean === '请用户拍板') return '待用户拍板';
  if (clean === '请用户决策') return '需用户决策';
  return clean;
}

function summarizeActionPlain(raw, maxLen = 72) {
  const plain = String(raw || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*_~#>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (plain.length <= maxLen) return plain;
  return `${plain.slice(0, maxLen - 1)}…`;
}

/**
 * Detect all active (non-negated) action requests for Dongdong in a message.
 */
export function detectAllPendingActionsInText(rawText) {
  const body = stripMarkdownNoise(rawText);
  if (!body) return [];

  const results = [];
  const lines = body.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    const explicit = trimmed.match(EXPLICIT_ACTION_RE);
    if (explicit) {
      const idx = explicit.index ?? 0;
      const before = trimmed.slice(Math.max(0, idx - 6), idx);
      const rest = String(explicit[3] || '').trim();
      if (!NEGATION_PREFIX_RE.test(before) && (!rest || !NEGATION_BODY_RE.test(rest))) {
        const rawBody = rest || trimmed;
        results.push({
          label: normalizeLabel(explicit[1] || explicit[2]),
          summary: cleanShortTitle(rawBody, '待用户确认'),
          plainSummary: summarizeActionPlain(rawBody, 72),
          plainLong: summarizeActionPlain(rawBody, 160),
          source: 'explicit',
        });
      }
      continue;
    }

    const semantic = trimmed.match(SEMANTIC_ACTION_RE);
    if (semantic) {
      const idx = semantic.index ?? 0;
      const before = trimmed.slice(Math.max(0, idx - 6), idx);
      let rest = String(semantic[2] || '').trim();
      // Handle Markdown bold/compound headers like "- **需用户决策或协助**：无需用户操作。"
      if (!rest) {
        const afterTag = trimmed.slice(idx + semantic[1].length);
        const colonMatch = afterTag.match(/^[^：:\r\n]{0,12}[：:]\s*([^\r\n]*)/);
        if (colonMatch) {
          rest = colonMatch[1].replace(/^[\s*_`]+/, '').trim();
        }
      } else {
        rest = rest.replace(/^[\s*_`]+/, '').trim();
      }
      if (!NEGATION_PREFIX_RE.test(before) && (!rest || !NEGATION_BODY_RE.test(rest))) {
        const rawBody = rest || trimmed;
        results.push({
          label: normalizeLabel(semantic[1]),
          summary: cleanShortTitle(rawBody, '待用户确认'),
          plainSummary: summarizeActionPlain(rawBody, 72),
          plainLong: summarizeActionPlain(rawBody, 160),
          source: 'semantic',
        });
      }
    }
  }

  return results;
}

/**
 * Detect whether a message contains an active (non-negated) action request for Dongdong.
 */
export function detectPendingActionInText(rawText) {
  const all = detectAllPendingActionsInText(rawText);
  if (all.length === 0) return null;
  const primary = all.find((a) => a.source === 'explicit') || all[0];
  return {
    label: primary.label,
    summary: primary.summary,
    all,
  };
}

const ACTION_REPLY_HEADER_RE = /^\s*>\s*\[回复确认项\s*·\s*([^·\]]+?)\s*·\s*([^\]]+?)\]\s*(.+?)\s*$/gm;

function normalizeActionSummaryForMatch(raw) {
  return String(raw ?? '')
    .replace(/[`*_~#>]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/[…]+$/g, '')
    .replace(/\.{3,}$/g, '')
    .trim();
}

function isActionSummaryMatched(candidate, replySummary) {
  const a = normalizeActionSummaryForMatch(candidate);
  const b = normalizeActionSummaryForMatch(replySummary);
  if (!a || !b) return false;
  if (a === b) return true;
  const minLen = Math.min(a.length, b.length);
  if (minLen >= 10 && (a.startsWith(b) || b.startsWith(a) || a.includes(b) || b.includes(a))) {
    return true;
  }
  return false;
}

function extractActionRepliesFromMessage(content) {
  const text = String(content || '');
  if (!text.includes('[回复确认项')) return [];
  const replies = [];
  ACTION_REPLY_HEADER_RE.lastIndex = 0;
  let match;
  while ((match = ACTION_REPLY_HEADER_RE.exec(text)) !== null) {
    replies.push({
      sourceLabel: match[1].trim(),
      label: normalizeLabel(match[2].trim()),
      summary: match[3].trim(),
    });
  }
  return replies;
}

function isMessagePendingAcked(msgId, threadKey, ackedSet) {
  if (!ackedSet || ackedSet.size === 0 || !msgId) return false;
  if (ackedSet.has(msgId)) return true;
  if (threadKey) {
    const prefix = `${threadKey}:${msgId}:`;
    for (const id of ackedSet) {
      if (id.startsWith(prefix)) return true;
    }
  }
  const midToken = `:${msgId}:`;
  for (const id of ackedSet) {
    if (id.includes(midToken)) return true;
  }
  return false;
}

function buildBotLookup(bots = []) {
  const byId = new Map();
  const tokenPairs = [];
  for (const b of bots || []) {
    if (!b || !b.id) continue;
    byId.set(b.id, b);
    const tokens = [...new Set([b.name, b.handle, b.id].map((v) => String(v || '').trim()).filter(Boolean))];
    for (const token of tokens) {
      tokenPairs.push({ token, bot: b });
    }
  }
  tokenPairs.sort((a, b) => b.token.length - a.token.length);
  return { byId, tokenPairs };
}

function findMentionedBotInSnippet(snippet, botLookup, { excludeBaiyou = false } = {}) {
  const text = String(snippet || '');
  if (!text) return null;
  let bestBot = null;
  let bestIndex = Infinity;
  let bestLen = 0;
  for (const { token, bot } of botLookup.tokenPairs) {
    if (excludeBaiyou && bot.id === 'baiyou') continue;
    const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`@${escaped}(?=$|[\\s\`)*\\]）】」"'：:,，、；;。！!?？/])`, 'i');
    const m = re.exec(text);
    if (m && (m.index < bestIndex || (m.index === bestIndex && token.length > bestLen))) {
      bestIndex = m.index;
      bestLen = token.length;
      bestBot = bot;
    }
  }
  return bestBot;
}

function extractDispatchInfo(content, botLookup) {
  const blocks = extractDispatchBlocks(content);
  const results = [];
  for (const block of blocks) {
    const firstLine = (block.content.split(/\r?\n/)[0] || '').trim();
    const headerMatch = firstLine.match(/\[派单\s*[·:：\-]\s*([^\]\r\n]+)\]/);
    const rawTitle = headerMatch ? headerMatch[1].trim() : '';

    // Check if the dispatch header or body mentions a T-code
    const tMatch = block.content.match(/\[T(\d{1,3})(?:\s*[·:：\-]\s*([^\]\r\n]{2,48}))?\]/i);
    const taskId = tMatch ? normalizeTaskLineId(tMatch[1]) : null;
    const explicitTitle = tMatch && tMatch[2] ? cleanShortTitle(tMatch[2]) : null;

    // Extract assignee line
    let assigneeBot = null;
    const assigneeLineMatch = block.content.match(
      /(?:执行人|负责人|指派给?|派给|接收人|Assignee)\s*[：:]\s*([^\r\n]+)/i
    );
    if (assigneeLineMatch) {
      assigneeBot = findMentionedBotInSnippet(assigneeLineMatch[1], botLookup, { excludeBaiyou: true });
    }
    if (!assigneeBot) {
      assigneeBot = findMentionedBotInSnippet(firstLine, botLookup, { excludeBaiyou: true });
    }

    results.push({
      taskId,
      title: explicitTitle || cleanShortTitle(rawTitle, ''),
      rawTitle,
      assigneeBot,
    });
  }
  return results;
}

function extractExplicitTaskTags(content, botLookup) {
  const text = String(content || '');
  const found = [];
  const seen = new Set();

  // 1. `[T03 · 任务简称]` (optionally wrapped in backticks)
  const bracketRe = /`?\[T(\d{1,3})\s*[·:：\-]\s*([^\]`\r\n]{2,48})\]`?/gi;
  let m;
  while ((m = bracketRe.exec(text)) !== null) {
    const id = normalizeTaskLineId(m[1]);
    if (!id) continue;
    const title = cleanShortTitle(m[2], '');
    if (!title || isPlaceholderTitle(title)) continue;
    const after = text.slice(m.index + m[0].length, m.index + m[0].length + 40);
    const ownerBot = findMentionedBotInSnippet(after, botLookup, { excludeBaiyou: true });
    if (!seen.has(id)) {
      seen.add(id);
      found.push({ id, title, ownerBot, isPrimary: m.index < 60 });
    }
  }

  // 2. Inline grouping format: `` `T01 · 线上环境打包PR` `@无限` ``
  const inlineGroupRe = /`T(\d{1,3})\s*[·:：\-]\s*([^`\r\n]{2,40})`\s*(?:`?(@[^\s`，,。/）)]+)`?)?/gi;
  while ((m = inlineGroupRe.exec(text)) !== null) {
    const id = normalizeTaskLineId(m[1]);
    if (!id) continue;
    const title = cleanShortTitle(m[2], '');
    if (!title || isPlaceholderTitle(title)) continue;
    const ownerBot = m[3] ? findMentionedBotInSnippet(m[3], botLookup, { excludeBaiyou: true }) : null;
    if (!seen.has(id)) {
      seen.add(id);
      found.push({ id, title, ownerBot, isPrimary: false });
    }
  }

  return found;
}

function extractReferencedTaskIds(content) {
  const text = String(content || '');
  const ids = new Set();

  const bracketOnlyRe = /\[T(\d{1,3})\]/gi;
  let m;
  while ((m = bracketOnlyRe.exec(text)) !== null) {
    const id = normalizeTaskLineId(m[1]);
    if (id) ids.add(id);
  }

  const standaloneRe = /(?:^|[\s（(【\[「"`：:,，、/])T(\d{2,3})(?=$|[\s）)】\]」"`：:,，、。！!？?·\-/])/g;
  while ((m = standaloneRe.exec(text)) !== null) {
    const id = normalizeTaskLineId(m[1]);
    if (id) ids.add(id);
  }

  return [...ids];
}

/**
 * When a summary/handoff message mentions multiple T-codes across status bullets,
 * check whether its opening conclusion line unambiguously names a single primary T-code.
 */
function extractPrimaryReferencedTaskId(summaryBody) {
  const text = String(summaryBody || '').trim();
  if (!text) return null;
  const firstLine = (text.split(/\r?\n/).find((l) => l.trim().length > 0) || '').trim();
  if (!firstLine) return null;
  const firstLineIds = extractReferencedTaskIds(firstLine);
  if (firstLineIds.length === 1) {
    return firstLineIds[0];
  }
  return null;
}

function tokenizeTitleForMatch(title) {
  const clean = String(title || '')
    .toLowerCase()
    .replace(/[^\u4e00-\u9fa5a-z0-9]+/g, ' ')
    .trim();
  if (!clean) return [];
  const tokens = new Set();
  for (const part of clean.split(/\s+/)) {
    if (!part) continue;
    if (/^[a-z0-9]+$/.test(part)) {
      if (part.length >= 2) tokens.add(part);
    } else if (part.length >= 2) {
      // CJK 2-grams for robust fuzzy title matching
      for (let i = 0; i <= part.length - 2; i += 1) {
        tokens.add(part.slice(i, i + 2));
      }
    }
  }
  return [...tokens];
}

function findBestMatchingActiveTask(
  title,
  itemsMap,
  { minOverlap = 3, minRatio = 0.45, ownerBotId = null, maxCreatedAtTs = Infinity } = {}
) {
  const targetTokens = tokenizeTitleForMatch(title);
  if (targetTokens.length === 0) return null;
  const targetSet = new Set(targetTokens);

  let best = null;
  let bestScore = 0;
  let bestUpdatedTs = 0;
  for (const item of itemsMap.values()) {
    if (item.status === 'closed') continue;
    if (ownerBotId && item.ownerBotId !== ownerBotId) continue;
    const createdTs = Date.parse(item.createdAt || '') || 0;
    if (Number.isFinite(maxCreatedAtTs) && createdTs > maxCreatedAtTs) continue;
    const candidateTitles = [item.title, ...(item.dispatchTitles || [])];
    const updatedTs = Date.parse(item.updatedAt || item.createdAt || '') || 0;
    for (const ct of candidateTitles) {
      const cTokens = tokenizeTitleForMatch(ct);
      if (cTokens.length === 0) continue;
      let overlap = 0;
      for (const tok of cTokens) {
        if (targetSet.has(tok)) overlap += 1;
      }
      const ratio = overlap / Math.min(targetSet.size, cTokens.length);
      const jaccard = overlap / (targetSet.size + cTokens.length - overlap);
      const score = ratio * 0.65 + jaccard * 0.35;
      if (
        overlap >= minOverlap &&
        ratio >= minRatio &&
        (score > bestScore || (score === bestScore && updatedTs > bestUpdatedTs))
      ) {
        bestScore = score;
        bestUpdatedTs = updatedTs;
        best = item;
      }
    }
  }
  return best;
}

function getActiveTasksForOwner(itemsMap, ownerBotId, maxCreatedAtTs = Infinity) {
  if (!ownerBotId) return [];
  const res = [];
  for (const item of itemsMap.values()) {
    if (item.status === 'closed') continue;
    if (item.ownerBotId !== ownerBotId) continue;
    const createdTs = Date.parse(item.createdAt || '') || 0;
    if (Number.isFinite(maxCreatedAtTs) && createdTs > maxCreatedAtTs) continue;
    res.push(item);
  }
  return res;
}

function allocateNextTaskId(itemsMap) {
  let maxNum = 0;
  for (const id of itemsMap.keys()) {
    const m = String(id).match(/^T(\d+)$/i);
    if (m) {
      maxNum = Math.max(maxNum, Number(m[1]));
    }
  }
  return `T${String(maxNum + 1).padStart(2, '0')}`;
}

function inferOwnerFromMessage(msg, threadKey, botLookup) {
  const content = String(msg.content || '');
  const summaryBody = stripMarkdownNoise(content);

  // 1. Explicit "现已立刻派 @xxx" / "打回 @xxx" / "派单给 @xxx" (exclude future/conditional plans like "等部署后告知我，我立刻派 @xxx")
  const handoffRe =
    /(?:现已立刻派|立刻派|已派|已立刻打回|打回给?|派给|交由|转交)\s*\*{0,2}`?(@[^\s`*`，,。/）)]+)`?\*{0,2}/g;
  let handoffMatch;
  while ((handoffMatch = handoffRe.exec(summaryBody)) !== null) {
    const lineStart = summaryBody.lastIndexOf('\n', handoffMatch.index) + 1;
    const beforeInLine = summaryBody.slice(Math.max(lineStart, handoffMatch.index - 24), handoffMatch.index);
    if (/(?:将|会|再|后|待|等|若|如果|一旦|准备|计划|拟|无需|无须|不必|不用|不再|不|未|免)/.test(beforeInLine)) {
      continue;
    }
    const target = findMentionedBotInSnippet(handoffMatch[1], botLookup, { excludeBaiyou: true });
    if (target) return target;
  }

  // 2. If the message is from a non-baiyou assistant directly in their thread
  if (msg.role === 'assistant') {
    const botId = String(msg.botId || (threadKey.startsWith('bot:') ? threadKey.slice(4) : '')).trim();
    if (botId && botId !== 'baiyou' && botLookup.byId.has(botId)) {
      return botLookup.byId.get(botId);
    }
  }

  return null;
}

function sortTaskLines(items) {
  const priorityRank = (item) => {
    if (item.status === 'pending_decision') return 0;
    if (item.status === 'rejected') return 1;
    if (item.status === 'verifying') return 2;
    if (item.status === 'developing') return 3;
    return 4;
  };
  return [...items].sort((a, b) => {
    const rankDiff = priorityRank(a) - priorityRank(b);
    if (rankDiff !== 0) return rankDiff;
    const ta = Date.parse(a.updatedAt || a.createdAt || '') || 0;
    const tb = Date.parse(b.updatedAt || b.createdAt || '') || 0;
    if (tb !== ta) return tb - ta;
    return String(a.id).localeCompare(String(b.id));
  });
}

function addUniqueCapped(list, value, cap) {
  if (!value) return list;
  const set = new Set(list || []);
  set.add(value);
  const arr = [...set];
  return arr.length > cap ? arr.slice(-cap) : arr;
}

export function createTaskLinesStore({
  filePath,
  historyFilePath = null,
  ackedActionsFilePath = null,
  now = () => Date.now(),
} = {}) {
  if (!filePath) {
    throw new Error('createTaskLinesStore requires filePath');
  }

  function loadAckedActionSet() {
    if (!ackedActionsFilePath) return new Set();
    const parsed = readJsonSafe(ackedActionsFilePath);
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.ids) ? parsed.ids : [];
    const set = new Set();
    for (const raw of list) {
      const id = String(raw || '').trim();
      if (id) set.add(id);
    }
    return set;
  }

  function loadRaw() {
    const existing = readJsonSafe(filePath);
    if (existing && typeof existing === 'object' && Array.isArray(existing.items)) {
      return {
        version: existing.version || 1,
        updatedAt: existing.updatedAt || new Date(now()).toISOString(),
        items: existing.items,
      };
    }
    return {
      version: 1,
      updatedAt: new Date(now()).toISOString(),
      items: [],
    };
  }

  function saveRaw(state) {
    const next = {
      version: TASK_LINES_SCHEMA_VERSION,
      updatedAt: new Date(now()).toISOString(),
      items: sortTaskLines(state.items || []),
    };
    writeJsonAtomic(filePath, next);
    return next;
  }

  function syncFromHistory(historyData, bots = []) {
    const current = loadRaw();
    const botLookup = buildBotLookup(bots);
    const existingMetaById = new Map();
    const itemsMap = new Map();
    const pendingMetaById = new Map();
    const recentlyApprovedByUserTs = new Map();
    const ackedActionSet = loadAckedActionSet();

    for (const item of current.items) {
      if (!item || !item.id) continue;
      existingMetaById.set(item.id, {
        manualCreated: Boolean(item.manualCreated),
        manualStatus: item.manualStatus || null,
        manualUpdatedAt: item.manualUpdatedAt || null,
        manualOwnerBotId: item.manualOwnerBotId ?? null,
        manualOwnerName: item.manualOwnerName ?? '',
        manualTitle: item.manualTitle || null,
        manualClosedAt: item.manualStatus === 'closed' ? item.closedAt || item.manualUpdatedAt || null : null,
      });
      if (item.manualCreated) {
        itemsMap.set(item.id, {
          ...item,
          sourceThreadKeys: Array.isArray(item.sourceThreadKeys) ? [...item.sourceThreadKeys] : [],
          messageIds: Array.isArray(item.messageIds) ? [...item.messageIds] : [],
          dispatchTitles: Array.isArray(item.dispatchTitles) ? [...item.dispatchTitles] : [],
        });
      }
    }

    if (!historyData || typeof historyData !== 'object') {
      return saveRaw({ items: current.items });
    }

    // Flatten messages across all threads sorted chronologically
    const timeline = [];
    for (const [threadKey, messages] of Object.entries(historyData)) {
      if (!Array.isArray(messages)) continue;
      if (!threadKey.startsWith('bot:') && !threadKey.startsWith('channel:')) continue;
      for (const msg of messages) {
        if (!msg || !msg.id || !msg.content) continue;
        timeline.push({
          threadKey,
          msg,
          ts: Date.parse(msg.createdAt || '') || 0,
        });
      }
    }
    timeline.sort((a, b) => a.ts - b.ts);

    const nowMs = now();

    // Determine earliest explicit T-code timestamp so legacy untagged dispatches before
    // T-code adoption never flood or hijack T01/T02/T03 numbering.
    let earliestExplicitTagTs = Infinity;
    for (const { msg, ts } of timeline) {
      const tags = extractExplicitTaskTags(msg.content, botLookup);
      if (tags.length > 0 && ts > 0 && ts < earliestExplicitTagTs) {
        earliestExplicitTagTs = ts;
      }
    }
    const autoDispatchFloorTs = Number.isFinite(earliestExplicitTagTs)
      ? earliestExplicitTagTs
      : nowMs - AUTO_DISPATCH_WINDOW_MS;

    const ensureTaskLine = ({ id, title, ownerBot, createdAt, threadKey, messageId, dispatchTitle }) => {
      let item = itemsMap.get(id);
      const savedMeta = existingMetaById.get(id);
      if (!item) {
        item = {
          id,
          title: savedMeta?.manualTitle || cleanShortTitle(title, `任务线 ${id}`),
          status: ownerBot && QA_BOT_IDS.has(ownerBot.id) ? 'verifying' : 'developing',
          ownerBotId: ownerBot?.id || null,
          ownerName: ownerBot?.name || '',
          sourceThreadKeys: [],
          messageIds: [],
          dispatchTitles: [],
          pendingActionSummary: null,
          pendingActionLabel: null,
          manualCreated: Boolean(savedMeta?.manualCreated),
          manualStatus: savedMeta?.manualStatus || null,
          manualUpdatedAt: savedMeta?.manualUpdatedAt || null,
          manualOwnerBotId: savedMeta?.manualOwnerBotId ?? null,
          manualOwnerName: savedMeta?.manualOwnerName ?? '',
          manualTitle: savedMeta?.manualTitle || null,
          createdAt: createdAt || new Date(nowMs).toISOString(),
          updatedAt: createdAt || new Date(nowMs).toISOString(),
          closedAt: null,
          lastMessagePreview: '',
        };
        itemsMap.set(id, item);
      } else {
        if (!item.manualTitle && title && (item.title === `任务线 ${id}` || item.title === '未命名任务线')) {
          item.title = cleanShortTitle(title, item.title);
        }
        if (ownerBot && !item.ownerBotId) {
          item.ownerBotId = ownerBot.id;
          item.ownerName = ownerBot.name;
        }
      }

      if (threadKey) {
        item.sourceThreadKeys = addUniqueCapped(item.sourceThreadKeys, threadKey, 20);
      }
      if (messageId) {
        item.messageIds = addUniqueCapped(item.messageIds, messageId, MAX_MESSAGE_IDS_PER_LINE);
      }
      if (dispatchTitle) {
        item.dispatchTitles = addUniqueCapped(item.dispatchTitles, dispatchTitle, 20);
      }
      return item;
    };

    const applyMessageStateToTask = (
      item,
      msg,
      threadKey,
      { isPrimaryContext = true, dispatchOwner = null, isExplicitDispatch = false } = {}
    ) => {
      if (!isPrimaryContext) {
        return;
      }

      const msgTs = Date.parse(msg.createdAt || '') || 0;
      const manualTs = Date.parse(item.manualUpdatedAt || '') || 0;
      const isBeforeManualOverride = Boolean(item.manualStatus && manualTs > 0 && msgTs <= manualTs);

      item.sourceThreadKeys = addUniqueCapped(item.sourceThreadKeys, threadKey, 20);
      item.messageIds = addUniqueCapped(item.messageIds, msg.id, MAX_MESSAGE_IDS_PER_LINE);
      if (msg.createdAt && msgTs >= (Date.parse(item.updatedAt || '') || 0)) {
        item.updatedAt = msg.createdAt;
        const preview = stripMarkdownNoise(msg.content).replace(/\s+/g, ' ').trim();
        if (preview) {
          item.lastMessagePreview = preview.slice(0, 120);
        }
      }

      if (isBeforeManualOverride) {
        return;
      }

      const content = String(msg.content || '');
      const summaryBody = stripMarkdownNoise(content);
      const senderBotId =
        msg.role === 'assistant'
          ? String(msg.botId || (threadKey.startsWith('bot:') ? threadKey.slice(4) : '')).trim()
          : '';
      const isBaiyou = msg.role === 'assistant' && (senderBotId === 'baiyou' || threadKey === 'bot:baiyou');
      const isQaSender = Boolean(senderBotId && QA_BOT_IDS.has(senderBotId));
      const isDevSender = Boolean(senderBotId && senderBotId !== 'baiyou' && !isQaSender);

      // Update owner
      if (dispatchOwner) {
        item.ownerBotId = dispatchOwner.id;
        item.ownerName = dispatchOwner.name;
      } else {
        const inferredOwner = inferOwnerFromMessage(msg, threadKey, botLookup);
        if (inferredOwner) {
          item.ownerBotId = inferredOwner.id;
          item.ownerName = inferredOwner.name;
        }
      }

      const resolvePendingOnTask = (targetItem, replyMsg, replyThreadKey) => {
        const meta = pendingMetaById.get(targetItem.id);
        const fallbackStatus =
          targetItem.ownerBotId && QA_BOT_IDS.has(targetItem.ownerBotId) ? 'verifying' : 'developing';
        const nextStatus = meta?.resolveStatus || fallbackStatus;
        targetItem.status = nextStatus;
        targetItem.pendingActionSummary = null;
        targetItem.pendingActionLabel = null;
        targetItem.closedAt =
          nextStatus === 'closed'
            ? meta?.resolveClosedAt || replyMsg?.createdAt || new Date(nowMs).toISOString()
            : null;
        pendingMetaById.delete(targetItem.id);
        if (replyThreadKey) {
          targetItem.sourceThreadKeys = addUniqueCapped(targetItem.sourceThreadKeys, replyThreadKey, 20);
        }
        if (replyMsg?.id) {
          targetItem.messageIds = addUniqueCapped(targetItem.messageIds, replyMsg.id, MAX_MESSAGE_IDS_PER_LINE);
        }
      };

      // User reply clears pending_decision when replying to this task
      if (msg.role === 'user' && !msg.fromBot) {
        if (item.status === 'pending_decision') {
          resolvePendingOnTask(item, msg, threadKey);
        }
        return;
      }

      // 0. Explicit dispatch deterministically sets status by assignee role (dev -> developing, QA -> verifying)
      //    so DoD boilerplate mentioning "[提测]" or "验收" never mislabels a dev dispatch as verifying.
      if (isExplicitDispatch && dispatchOwner) {
        item.status = QA_BOT_IDS.has(dispatchOwner.id) ? 'verifying' : 'developing';
        item.pendingActionSummary = null;
        item.pendingActionLabel = null;
        item.closedAt = null;
        pendingMetaById.delete(item.id);
        return;
      }

      const firstLine = (summaryBody.split(/\r?\n/).find((l) => l.trim().length > 0) || '').trim();
      const hasBlockedHold = isBaiyou && BLOCKED_OR_HOLD_RE.test(firstLine);
      const hasReject = !hasBlockedHold && REJECT_KEYWORDS_RE.test(summaryBody);
      const hasPass = PASS_KEYWORDS_RE.test(summaryBody);
      const hasStrictPassTag = STRICT_PASS_TAG_RE.test(summaryBody);
      const hasActiveHandoffInFirstLine = isBaiyou && VERIFYING_HANDOFF_RE.test(firstLine);
      const isMergedClose = isBaiyou && !hasReject && !hasBlockedHold && MERGED_CLOSED_RE.test(summaryBody);
      const isMultiStageLine = (item.dispatchTitles || []).length > 2;
      const isOneShotTask =
        !isMultiStageLine &&
        (ONE_SHOT_TASK_TITLE_RE.test(String(item.title || '')) ||
          (item.dispatchTitles || []).some((t) => ONE_SHOT_TASK_TITLE_RE.test(String(t || ''))) ||
          item.ownerBotId === 'laojun');
      const isOneShotDone =
        isBaiyou &&
        !hasReject &&
        !hasBlockedHold &&
        !hasActiveHandoffInFirstLine &&
        isOneShotTask &&
        ONE_SHOT_COMPLETED_RE.test(summaryBody);
      const hasCloseSignal =
        !hasReject &&
        !hasBlockedHold &&
        ((isBaiyou && CLOSED_KEYWORDS_RE.test(summaryBody) && (hasPass || STRONG_CLOSED_RE.test(summaryBody))) ||
          (isBaiyou && hasStrictPassTag && !hasActiveHandoffInFirstLine) ||
          isMergedClose ||
          isOneShotDone ||
          (isQaSender && hasStrictPassTag));

      // 1. Pending decision check (highest visual priority for active lines, unless already acked)
      const pendingAction = detectPendingActionInText(content);
      if (pendingAction && isMessagePendingAcked(msg.id, threadKey, ackedActionSet)) {
        recentlyApprovedByUserTs.set(item.id, msgTs || nowMs);
      }
      if (pendingAction && !isMessagePendingAcked(msg.id, threadKey, ackedActionSet)) {
        const prevStatus = item.status;
        const fallbackStatus =
          item.ownerBotId && QA_BOT_IDS.has(item.ownerBotId) ? 'verifying' : 'developing';
        const resolveStatus = hasCloseSignal
          ? 'closed'
          : prevStatus && prevStatus !== 'pending_decision' && prevStatus !== 'closed'
          ? prevStatus
          : fallbackStatus;
        const summaries = [];
        for (const a of pendingAction.all || [pendingAction]) {
          if (a.summary) summaries.push(a.summary);
          if (a.plainSummary) summaries.push(a.plainSummary);
          if (a.plainLong) summaries.push(a.plainLong);
        }
        const labels = new Set((pendingAction.all || [pendingAction]).map((a) => normalizeLabel(a.label)));
        pendingMetaById.set(item.id, {
          labels,
          summaries,
          msgTs,
          resolveStatus,
          resolveClosedAt: hasCloseSignal ? msg.createdAt || new Date(nowMs).toISOString() : null,
        });
        item.status = 'pending_decision';
        item.pendingActionLabel = pendingAction.label;
        item.pendingActionSummary = pendingAction.summary;
        item.closedAt = null;
        return;
      }

      // 2. Closed check (Baiyou explicitly closes, or QA directly outputs [验收 · PASS])
      if (hasCloseSignal) {
        item.status = 'closed';
        item.pendingActionSummary = null;
        item.pendingActionLabel = null;
        item.closedAt = msg.createdAt || new Date(nowMs).toISOString();
        pendingMetaById.delete(item.id);

        // Cascade-close closely related predecessor lines ONLY on explicit QA PASS / acceptance closure
        // (never on one-shot read-only audit/report completion, so e.g. a 线上环境 audit never closes a local dev line).
        const isPassClosure =
          hasStrictPassTag || (isBaiyou && CLOSED_KEYWORDS_RE.test(summaryBody) && hasPass);
        if (isPassClosure) {
          const closeTs = Date.parse(item.closedAt || '') || msgTs || nowMs;
          const closedText = `${item.title} ${(item.dispatchTitles || []).join(' ')} ${firstLine}`;
          const closedTokens = new Set(tokenizeTitleForMatch(closedText));
          const closedIs588 = /线上环境/.test(closedText) && !/本地|测试环境/.test(closedText);
          const closedIsLocal = /本地|测试环境/.test(closedText) && !/线上环境/.test(closedText);
          if (closedTokens.size >= 3) {
            for (const sibling of itemsMap.values()) {
              if (sibling.id === item.id || sibling.status === 'closed' || sibling.status === 'pending_decision') {
                continue;
              }
              const sibUpdatedTs = Date.parse(sibling.updatedAt || sibling.createdAt || '') || 0;
              if (!sibUpdatedTs || sibUpdatedTs > closeTs || closeTs - sibUpdatedTs > 24 * 60 * 60 * 1000) {
                continue;
              }
              const sibManualTs = Date.parse(sibling.manualUpdatedAt || '') || 0;
              if (sibling.manualStatus && sibManualTs > 0 && closeTs <= sibManualTs) continue;
              const sibText = `${sibling.title} ${(sibling.dispatchTitles || []).join(' ')}`;
              const sibIs588 = /线上环境/.test(sibText) && !/本地|测试环境/.test(sibText);
              const sibIsLocal = /本地|测试环境/.test(sibText) && !/线上环境/.test(sibText);
              if ((closedIs588 && sibIsLocal) || (closedIsLocal && sibIs588)) continue;
              const sibTokens = tokenizeTitleForMatch(sibText);
              if (sibTokens.length === 0) continue;
              let overlap = 0;
              for (const tok of sibTokens) {
                if (closedTokens.has(tok)) overlap += 1;
              }
              const ratio = overlap / Math.min(closedTokens.size, sibTokens.length);
              if (overlap >= 4 && ratio >= 0.25) {
                sibling.status = 'closed';
                sibling.pendingActionSummary = null;
                sibling.pendingActionLabel = null;
                sibling.closedAt = item.closedAt;
                pendingMetaById.delete(sibling.id);
              }
            }
          }
        }
        return;
      }

      // 3. Rejected check ([验收 · FAIL] or explicit bounce without a follow-up dispatch)
      if (hasReject) {
        item.status = 'rejected';
        item.pendingActionSummary = null;
        item.pendingActionLabel = null;
        item.closedAt = null;
        pendingMetaById.delete(item.id);
        return;
      }

      // 4. Verifying check (dev submits [提测], Baiyou hands off to QA, QA blocked hold, or QA posts an in-progress update)
      if (
        (isDevSender && SUBMIT_QA_KEYWORDS_RE.test(summaryBody)) ||
        (isBaiyou && (VERIFYING_HANDOFF_RE.test(summaryBody) || (hasBlockedHold && QA_BOT_IDS.has(item.ownerBotId)))) ||
        isQaSender
      ) {
        item.status = 'verifying';
        item.pendingActionSummary = null;
        item.pendingActionLabel = null;
        item.closedAt = null;
        pendingMetaById.delete(item.id);
        return;
      }

      // 5. Dev progress reply keeps/restores developing
      if (isDevSender && item.status !== 'closed') {
        item.status = 'developing';
        item.pendingActionSummary = null;
        item.pendingActionLabel = null;
        item.closedAt = null;
        pendingMetaById.delete(item.id);
      }
    };

    const recentSubBotReplies = []; // { botId, ts, taskId }
    const handoffBatchTaskId = new Map(); // msg_<ts> -> taskId (dedup dm/wr mirrored handoff callbacks)

    for (const { threadKey, msg, ts } of timeline) {
      // Skip legacy messages predating T-code adoption so old dispatches never contaminate new lines
      if (ts > 0 && ts < autoDispatchFloorTs) {
        continue;
      }

      const content = String(msg.content || '');
      const explicitTags = extractExplicitTaskTags(content, botLookup);
      const dispatches = extractDispatchInfo(content, botLookup);
      const referencedIds = extractReferencedTaskIds(content);

      const touchedIds = new Set();

      // A. Process explicit `[T01 · 简称]` and inline group tags
      for (const tag of explicitTags) {
        const isPrimary = tag.isPrimary || explicitTags.length === 1;
        const matchingDispatch = dispatches.find((d) => d.taskId === tag.id) || (isPrimary ? dispatches[0] : null);
        const ownerBot = matchingDispatch?.assigneeBot || tag.ownerBot || null;
        const item = ensureTaskLine({
          id: tag.id,
          title: tag.title,
          ownerBot,
          createdAt: msg.createdAt,
          threadKey,
          messageId: isPrimary ? msg.id : null,
          dispatchTitle: matchingDispatch?.rawTitle || null,
        });
        applyMessageStateToTask(item, msg, threadKey, {
          isPrimaryContext: isPrimary,
          dispatchOwner: matchingDispatch?.assigneeBot || (isPrimary ? tag.ownerBot : null),
          isExplicitDispatch: Boolean(matchingDispatch?.assigneeBot),
        });
        touchedIds.add(tag.id);
      }

      // B. Process `[派单 · ...]` blocks
      for (const disp of dispatches) {
        if (disp.taskId && touchedIds.has(disp.taskId)) continue;

        let targetItem = disp.taskId ? itemsMap.get(disp.taskId) : null;
        if (!targetItem && disp.title) {
          targetItem = findBestMatchingActiveTask(disp.title, itemsMap);
        }

        if (!targetItem && disp.title && ts >= autoDispatchFloorTs) {
          const newId = disp.taskId || allocateNextTaskId(itemsMap);
          targetItem = ensureTaskLine({
            id: newId,
            title: disp.title,
            ownerBot: disp.assigneeBot,
            createdAt: msg.createdAt,
            threadKey,
            messageId: msg.id,
            dispatchTitle: disp.rawTitle,
          });
        }

        if (targetItem) {
          if (disp.rawTitle) {
            targetItem.dispatchTitles = addUniqueCapped(targetItem.dispatchTitles, disp.rawTitle, 20);
          }
          applyMessageStateToTask(targetItem, msg, threadKey, {
            isPrimaryContext: true,
            dispatchOwner: disp.assigneeBot,
            isExplicitDispatch: Boolean(disp.assigneeBot),
          });
          touchedIds.add(targetItem.id);

          // If this follow-up dispatch (e.g. pushing PR) landed on an existing umbrella line (T01)
          // right after the user approved a sibling pre-PR bundle line (e.g. T12) for the same owner,
          // close the superseded pre-PR line so it doesn't linger as a duplicate "developing" item.
          if (disp.assigneeBot && ts > 0) {
            const dispTokens = new Set(tokenizeTitleForMatch(disp.rawTitle || disp.title || ''));
            for (const sibling of itemsMap.values()) {
              if (sibling.id === targetItem.id || sibling.status === 'closed') continue;
              if (sibling.ownerBotId !== disp.assigneeBot.id) continue;
              const approvedTs = recentlyApprovedByUserTs.get(sibling.id) || 0;
              if (!approvedTs || ts - approvedTs > 15 * 60 * 1000 || ts < approvedTs) continue;
              const sibTokens = tokenizeTitleForMatch(`${sibling.title} ${(sibling.dispatchTitles || []).join(' ')}`);
              let overlap = 0;
              for (const tok of sibTokens) {
                if (dispTokens.has(tok)) overlap += 1;
              }
              if (overlap >= 2) {
                const manualTs = Date.parse(sibling.manualUpdatedAt || '') || 0;
                if (!(sibling.manualStatus && manualTs > 0 && ts <= manualTs)) {
                  sibling.status = 'closed';
                  sibling.pendingActionSummary = null;
                  sibling.pendingActionLabel = null;
                  sibling.closedAt = msg.createdAt || new Date(nowMs).toISOString();
                  pendingMetaById.delete(sibling.id);
                }
              }
            }
          }
        }
      }

      // C. Process bare `[T01]` / `T01` references when this message unambiguously targets a single task
      //    (either only 1 T-code in the whole message, or a single primary T-code in its opening conclusion line).
      if (touchedIds.size === 0 && referencedIds.length > 0) {
        const primaryRefId =
          referencedIds.length === 1
            ? referencedIds[0]
            : extractPrimaryReferencedTaskId(stripMarkdownNoise(content));
        if (primaryRefId) {
          const existing = itemsMap.get(primaryRefId);
          // Platform maintenance DM (bot:laojun) mentioning an unrelated business task ID
          // (e.g. debugging why T01 stayed red) must never hijack that task's owner or status.
          const isUnrelatedPlatformDm = threadKey === 'bot:laojun' && existing && existing.ownerBotId !== 'laojun';
          if (existing && !isUnrelatedPlatformDm) {
            applyMessageStateToTask(existing, msg, threadKey, {
              isPrimaryContext: true,
            });
            touchedIds.add(primaryRefId);
          }
        }
      }

      // C2. User contextual `[回复确认项 · 来源 · 标签] 摘要` replies clear matching pending_decision lines
      //     even when the quoted summary does not include a T-code.
      if (msg.role === 'user' && !msg.fromBot) {
        const actionReplies = extractActionRepliesFromMessage(content);
        if (actionReplies.length > 0) {
          for (const reply of actionReplies) {
            for (const item of itemsMap.values()) {
              if (item.status !== 'pending_decision') continue;
              const meta = pendingMetaById.get(item.id);
              if (!meta) continue;
              if (meta.msgTs > 0 && ts > 0 && ts + 60_000 < meta.msgTs) continue;
              if (!meta.labels.has(reply.label)) continue;
              const matchedSummary = meta.summaries.some((cand) => isActionSummaryMatched(cand, reply.summary));
              if (!matchedSummary) continue;

              const manualTs = Date.parse(item.manualUpdatedAt || '') || 0;
              if (item.manualStatus && manualTs > 0 && ts <= manualTs) continue;

              const fallbackStatus =
                item.ownerBotId && QA_BOT_IDS.has(item.ownerBotId) ? 'verifying' : 'developing';
              const nextStatus = meta.resolveStatus || fallbackStatus;
              item.status = nextStatus;
              item.pendingActionSummary = null;
              item.pendingActionLabel = null;
              item.closedAt =
                nextStatus === 'closed'
                  ? meta.resolveClosedAt || msg.createdAt || new Date(nowMs).toISOString()
                  : null;
              pendingMetaById.delete(item.id);
              recentlyApprovedByUserTs.set(item.id, ts || nowMs);
              item.sourceThreadKeys = addUniqueCapped(item.sourceThreadKeys, threadKey, 20);
              item.messageIds = addUniqueCapped(item.messageIds, msg.id, MAX_MESSAGE_IDS_PER_LINE);
              touchedIds.add(item.id);
            }
          }
        }
      }

      // D. Untagged status-bearing assistant messages (e.g., Baiyou handoff callbacks / QA PASS or FAIL / dev [提测])
      //    match back to the active task line ONLY when no T-code was explicitly referenced.
      if (touchedIds.size === 0 && referencedIds.length === 0 && msg.role === 'assistant') {
        const summaryBody = stripMarkdownNoise(content);
        const firstLine = (summaryBody.split(/\r?\n/).find((l) => l.trim().length > 0) || '').trim();
        const senderBotId = String(msg.botId || (threadKey.startsWith('bot:') ? threadKey.slice(4) : '')).trim();
        const isBaiyouMsg = senderBotId === 'baiyou' || threadKey === 'bot:baiyou';
        const isHandoffCallback = isBaiyouMsg && String(msg.id || '').includes('_handoff_baiyou');
        const hasStatusSignal =
          isHandoffCallback ||
          CLOSED_KEYWORDS_RE.test(summaryBody) ||
          MERGED_CLOSED_RE.test(summaryBody) ||
          ONE_SHOT_COMPLETED_RE.test(summaryBody) ||
          STRICT_PASS_TAG_RE.test(summaryBody) ||
          REJECT_KEYWORDS_RE.test(summaryBody) ||
          SUBMIT_QA_KEYWORDS_RE.test(summaryBody) ||
          VERIFYING_HANDOFF_RE.test(summaryBody) ||
          Boolean(detectPendingActionInText(content));

        if (hasStatusSignal) {
          let matched = null;

          // D1. For Baiyou auto-handoff callbacks, resolve the reporting sub-bot first
          //     (preferring a sub-bot that just replied in its DM within 90s and is mentioned in the callback),
          //     then match within that bot's active task lines.
          //     Mirrored `_dm_handoff_baiyou` / `_wr_handoff_baiyou` pairs share the same batch key and target.
          if (isHandoffCallback) {
            const batchMatch = String(msg.id || '').match(/^(msg_\d+)_(?:dm|wr)_handoff_baiyou$/);
            const batchKey = batchMatch ? batchMatch[1] : null;
            if (batchKey && handoffBatchTaskId.has(batchKey)) {
              const prevTaskId = handoffBatchTaskId.get(batchKey);
              const prevTask = prevTaskId ? itemsMap.get(prevTaskId) : null;
              if (prevTask) {
                prevTask.sourceThreadKeys = addUniqueCapped(prevTask.sourceThreadKeys, threadKey, 20);
                prevTask.messageIds = addUniqueCapped(prevTask.messageIds, msg.id, MAX_MESSAGE_IDS_PER_LINE);
                touchedIds.add(prevTask.id);
              }
              continue;
            }

            // First check if the opening conclusion line directly & strongly matches an active task title
            // (prevents a status bullet mentioning another concurrent bot from hijacking this callback).
            matched = findBestMatchingActiveTask(firstLine, itemsMap, {
              minOverlap: 3,
              minRatio: 0.45,
              maxCreatedAtTs: ts || Infinity,
            });

            let reportingBot = null;
            let reportingTaskId = null;
            if (!matched && ts > 0) {
              for (let i = recentSubBotReplies.length - 1; i >= 0; i -= 1) {
                const rec = recentSubBotReplies[i];
                if (ts - rec.ts > 90_000) break;
                if (ts < rec.ts) continue;
                const botObj = botLookup.byId.get(rec.botId);
                if (!botObj) continue;
                const botName = botObj.name || botObj.id;
                if (summaryBody.includes(`@${botName}`) || summaryBody.includes(`@${botObj.id}`)) {
                  reportingBot = botObj;
                  reportingTaskId = rec.taskId || null;
                  break;
                }
              }
            }
            if (!matched && !reportingBot) {
              reportingBot =
                findMentionedBotInSnippet(firstLine, botLookup, { excludeBaiyou: true }) ||
                findMentionedBotInSnippet(summaryBody.slice(0, 260), botLookup, { excludeBaiyou: true });
            }
            if (reportingTaskId) {
              const cand = itemsMap.get(reportingTaskId);
              if (cand && cand.status !== 'closed') {
                matched = cand;
              }
            }
            if (!matched && reportingBot) {
              const ownerTasks = getActiveTasksForOwner(itemsMap, reportingBot.id, ts || Infinity);
              if (ownerTasks.length === 1) {
                matched = ownerTasks[0];
              } else if (ownerTasks.length > 1) {
                matched =
                  findBestMatchingActiveTask(firstLine, itemsMap, {
                    minOverlap: 2,
                    minRatio: 0.2,
                    ownerBotId: reportingBot.id,
                    maxCreatedAtTs: ts || Infinity,
                  }) ||
                  findBestMatchingActiveTask(`${firstLine}\n${summaryBody.slice(0, 500)}`, itemsMap, {
                    minOverlap: 2,
                    minRatio: 0.2,
                    ownerBotId: reportingBot.id,
                    maxCreatedAtTs: ts || Infinity,
                  }) ||
                  ownerTasks.sort((a, b) => (Date.parse(b.createdAt || '') || 0) - (Date.parse(a.createdAt || '') || 0))[0];
              }
            }
            if (batchKey && matched) {
              handoffBatchTaskId.set(batchKey, matched.id);
            }
          }

          // D2. For non-Baiyou sub-bot direct replies in their own DM (e.g. QA [验收 · FAIL] or dev receipt),
          //     match within that sub-bot's active task lines.
          if (!matched && !isBaiyouMsg && senderBotId && threadKey === `bot:${senderBotId}`) {
            const ownerTasks = getActiveTasksForOwner(itemsMap, senderBotId, ts || Infinity);
            if (ownerTasks.length === 1) {
              matched = ownerTasks[0];
            } else if (ownerTasks.length > 1) {
              matched = findBestMatchingActiveTask(summaryBody.slice(0, 600), itemsMap, {
                minOverlap: 2,
                minRatio: 0.25,
                ownerBotId: senderBotId,
                maxCreatedAtTs: ts || Infinity,
              });
            }
          }

          // D3. Fallback global fuzzy title match
          if (!matched) {
            matched = findBestMatchingActiveTask(summaryBody, itemsMap, {
              minOverlap: 4,
              minRatio: 0.55,
              maxCreatedAtTs: ts || Infinity,
            });
          }

          if (matched) {
            applyMessageStateToTask(matched, msg, threadKey, {
              isPrimaryContext: true,
            });
            touchedIds.add(matched.id);
          }
        }
      }

      // Track non-Baiyou sub-bot direct DM replies so subsequent Baiyou auto-handoff callbacks
      // within 90s can deterministically attribute back to the reporting bot & task line.
      if (msg.role === 'assistant' && threadKey.startsWith('bot:')) {
        const subBotId = String(msg.botId || threadKey.slice(4)).trim();
        if (subBotId && subBotId !== 'baiyou' && ts > 0) {
          let linkedTaskId = touchedIds.size === 1 ? [...touchedIds][0] : null;
          if (!linkedTaskId) {
            const ownerTasks = getActiveTasksForOwner(itemsMap, subBotId, ts);
            if (ownerTasks.length === 1) {
              linkedTaskId = ownerTasks[0].id;
            } else if (ownerTasks.length > 1) {
              const best = findBestMatchingActiveTask(stripMarkdownNoise(content).slice(0, 600), itemsMap, {
                minOverlap: 2,
                minRatio: 0.2,
                ownerBotId: subBotId,
                maxCreatedAtTs: ts,
              });
              linkedTaskId = best?.id || null;
            }
          }
          recentSubBotReplies.push({ botId: subBotId, ts, taskId: linkedTaskId });
          if (recentSubBotReplies.length > 40) {
            recentSubBotReplies.shift();
          }
        }
      }
    }

    // Re-apply active manual overrides when no newer primary message superseded them
    for (const [id, meta] of existingMetaById.entries()) {
      if (!meta.manualStatus) continue;
      const item = itemsMap.get(id);
      if (!item) continue;
      const manualTs = Date.parse(meta.manualUpdatedAt || '') || 0;
      const latestMsgTs = Date.parse(item.updatedAt || '') || 0;
      if (manualTs >= latestMsgTs) {
        item.status = meta.manualStatus;
        item.manualStatus = meta.manualStatus;
        item.manualUpdatedAt = meta.manualUpdatedAt;
        if (meta.manualTitle) item.title = meta.manualTitle;
        if (meta.manualOwnerBotId) {
          item.ownerBotId = meta.manualOwnerBotId;
          item.ownerName = meta.manualOwnerName || botLookup.byId.get(meta.manualOwnerBotId)?.name || item.ownerName;
        }
        if (meta.manualStatus === 'closed') {
          item.closedAt = meta.manualClosedAt || meta.manualUpdatedAt;
          item.pendingActionSummary = null;
          item.pendingActionLabel = null;
        } else {
          item.closedAt = null;
          if (meta.manualStatus !== 'pending_decision') {
            item.pendingActionSummary = null;
            item.pendingActionLabel = null;
          }
        }
      }
    }

    return saveRaw({ items: [...itemsMap.values()] });
  }

  function ensureInitialized(bots = []) {
    const existing = readJsonSafe(filePath);
    if (
      existing &&
      Array.isArray(existing.items) &&
      existing.items.length > 0 &&
      Number(existing.version || 1) >= TASK_LINES_SCHEMA_VERSION
    ) {
      return loadRaw();
    }
    if (historyFilePath) {
      const historyData = readJsonSafe(historyFilePath);
      if (historyData) {
        return syncFromHistory(historyData, bots);
      }
    }
    if (existing && Array.isArray(existing.items) && existing.items.length > 0) {
      return saveRaw({ items: existing.items });
    }
    return saveRaw({ items: [] });
  }

  function list() {
    const state = loadRaw();
    return {
      updatedAt: state.updatedAt,
      items: sortTaskLines(state.items),
    };
  }

  function createManual({ id, title, status = 'developing', ownerBotId = null, bots = [] } = {}) {
    const cleanTitle = cleanShortTitle(title, '');
    if (!cleanTitle) {
      throw new Error('任务线简称不能为空');
    }
    const state = loadRaw();
    const itemsMap = new Map(state.items.map((it) => [it.id, it]));
    const normalizedId = id ? normalizeTaskLineId(id) : allocateNextTaskId(itemsMap);
    if (!normalizedId) {
      throw new Error('任务线编号格式无效（示例：T01）');
    }
    if (itemsMap.has(normalizedId)) {
      throw new Error(`任务线 ${normalizedId} 已存在`);
    }
    const safeStatus = TASK_LINE_STATUSES.includes(status) ? status : 'developing';
    const ownerBot = ownerBotId ? (bots || []).find((b) => b.id === ownerBotId) || null : null;
    const nowIso = new Date(now()).toISOString();

    const created = {
      id: normalizedId,
      title: cleanTitle,
      status: safeStatus,
      ownerBotId: ownerBot?.id || null,
      ownerName: ownerBot?.name || '',
      sourceThreadKeys: ['bot:baiyou'],
      messageIds: [],
      dispatchTitles: [],
      pendingActionSummary: safeStatus === 'pending_decision' ? cleanTitle : null,
      pendingActionLabel: safeStatus === 'pending_decision' ? '待用户拍板' : null,
      manualCreated: true,
      manualStatus: safeStatus,
      manualUpdatedAt: nowIso,
      manualOwnerBotId: ownerBot?.id || null,
      manualOwnerName: ownerBot?.name || '',
      manualTitle: cleanTitle,
      createdAt: nowIso,
      updatedAt: nowIso,
      closedAt: safeStatus === 'closed' ? nowIso : null,
      lastMessagePreview: '',
    };

    itemsMap.set(normalizedId, created);
    const saved = saveRaw({ items: [...itemsMap.values()] });
    return { item: created, snapshot: saved };
  }

  function update(id, patch = {}, bots = []) {
    const normalizedId = normalizeTaskLineId(id) || String(id || '').trim();
    const state = loadRaw();
    const idx = state.items.findIndex((it) => it.id === normalizedId);
    if (idx === -1) return null;

    const current = { ...state.items[idx] };
    const nowIso = new Date(now()).toISOString();

    if (typeof patch.title === 'string' && patch.title.trim()) {
      current.title = cleanShortTitle(patch.title, current.title);
      current.manualTitle = current.title;
    }
    if (typeof patch.status === 'string' && TASK_LINE_STATUSES.includes(patch.status)) {
      current.status = patch.status;
      current.manualStatus = patch.status;
      current.manualUpdatedAt = nowIso;
      if (patch.status === 'closed') {
        current.closedAt = nowIso;
        current.pendingActionSummary = null;
        current.pendingActionLabel = null;
      } else {
        current.closedAt = null;
        if (patch.status !== 'pending_decision') {
          current.pendingActionSummary = null;
          current.pendingActionLabel = null;
        }
      }
    }
    if (patch.ownerBotId !== undefined) {
      const ownerBot = patch.ownerBotId
        ? (bots || []).find((b) => b.id === patch.ownerBotId) || null
        : null;
      current.ownerBotId = ownerBot?.id || null;
      current.ownerName = ownerBot?.name || '';
      current.manualOwnerBotId = current.ownerBotId;
      current.manualOwnerName = current.ownerName;
      if (!current.manualUpdatedAt) {
        current.manualUpdatedAt = nowIso;
      }
    }

    current.updatedAt = nowIso;
    const nextItems = [...state.items];
    nextItems[idx] = current;
    const saved = saveRaw({ items: nextItems });
    return { item: current, snapshot: saved };
  }

  function remove(id) {
    const normalizedId = normalizeTaskLineId(id) || String(id || '').trim();
    const state = loadRaw();
    const nextItems = state.items.filter((it) => it.id !== normalizedId);
    if (nextItems.length === state.items.length) return null;
    const saved = saveRaw({ items: nextItems });
    return { deletedId: normalizedId, snapshot: saved };
  }

  return {
    ensureInitialized,
    syncFromHistory,
    list,
    createManual,
    update,
    remove,
  };
}
