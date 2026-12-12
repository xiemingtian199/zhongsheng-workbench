import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_CODEX_EXTRA_WRITE_DIRS = (process.env.EXTRA_WRITE_DIRS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
export const DEFAULT_AGY_PRINT_TIMEOUT = '30m';
export const DEFAULT_AGY_MODEL = 'gemini-4-neon-medium';

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchFenceOpen(line) {
  const m = String(line || '').match(/^\s{0,3}(`{3,}|~{3,})/);
  if (!m) return null;
  return { char: m[1][0], length: m[1].length };
}

function isFenceClose(line, fence) {
  if (!fence) return false;
  const re = new RegExp(`^\\s{0,3}${escapeRegExp(fence.char)}{${fence.length},}\\s*$`);
  return re.test(String(line || ''));
}

function findFenceCloseIndex(lines, openIdx, fence) {
  for (let j = openIdx + 1; j < lines.length; j++) {
    if (isFenceClose(lines[j], fence)) {
      return j;
    }
  }
  return lines.length;
}

function isDispatchHeaderLine(line) {
  return /^\s*(?:>\s*)?\[派单[^\]]*\]/.test(String(line || ''));
}

function isAdjacentHeading(lines, headingIdx, targetIdx) {
  if (headingIdx < 0 || headingIdx >= targetIdx) return false;
  for (let k = headingIdx + 1; k < targetIdx; k++) {
    const t = lines[k].trim();
    if (!t) continue;
    if (/^<details\b[^>]*>$/i.test(t) || /^<summary\b[^>]*>.*<\/summary>$/i.test(t)) continue;
    return false;
  }
  return true;
}

/**
 * Extract independent [派单 ...] blocks from a Markdown reply.
 * - Keeps fenced-code-block [派单 ...] intact (never splits on inner `1. ` or inline `[派单` text).
 * - Isolates bare [派单 ...] blocks until the next dispatch block, section heading, horizontal rule, or </details>.
 * - Preserves an immediately preceding Markdown heading (if adjacent) for assignee fallback.
 */
export function extractDispatchBlocks(replyText) {
  const text = String(replyText || '');
  if (!/\[派单/.test(text)) return [];

  const lines = text.split(/\r?\n/);
  const blocks = [];
  let lastHeading = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // Case 1: Fenced code block — check if its first non-empty line starts a [派单...] block
    const fence = matchFenceOpen(line);
    if (fence) {
      const closeIdx = findFenceCloseIndex(lines, i, fence);
      const innerLines = lines.slice(i + 1, closeIdx);
      const firstNonEmpty = innerLines.find((l) => l.trim().length > 0) || '';
      if (isDispatchHeaderLine(firstNonEmpty)) {
        const content = innerLines.join('\n').trim();
        if (content) {
          const headingContext =
            lastHeading && isAdjacentHeading(lines, lastHeading.lineIdx, i) ? lastHeading.text : '';
          blocks.push({ content, headingContext });
        }
      }
      lastHeading = null;
      i = closeIdx;
      continue;
    }

    // Case 2: Bare [派单...] block in Markdown body
    if (isDispatchHeaderLine(line)) {
      const headingContext =
        lastHeading && isAdjacentHeading(lines, lastHeading.lineIdx, i) ? lastHeading.text : '';
      const collected = [line];
      let subFence = null;
      let j = i + 1;

      for (; j < lines.length; j++) {
        const cur = lines[j];
        if (subFence) {
          collected.push(cur);
          if (isFenceClose(cur, subFence)) {
            subFence = null;
          }
          continue;
        }

        const innerFence = matchFenceOpen(cur);
        if (innerFence) {
          const innerClose = findFenceCloseIndex(lines, j, innerFence);
          const firstInner = lines.slice(j + 1, innerClose).find((l) => l.trim().length > 0) || '';
          if (isDispatchHeaderLine(firstInner)) {
            break;
          }
          subFence = innerFence;
          collected.push(cur);
          continue;
        }

        if (
          isDispatchHeaderLine(cur) ||
          /^\s*<\/details>/i.test(cur) ||
          /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(cur) ||
          /^\s*#{1,4}\s+/.test(cur)
        ) {
          break;
        }

        collected.push(cur);
      }

      const content = collected.join('\n').trim();
      if (content) {
        blocks.push({ content, headingContext });
      }
      lastHeading = null;
      i = j - 1;
      continue;
    }

    // Track immediately preceding Markdown headings for fallback matching
    if (/^\s*#{1,6}\s+/.test(line)) {
      lastHeading = { text: line.trim(), lineIdx: i };
    } else if (
      line.trim() &&
      !/^<details\b[^>]*>$/i.test(line.trim()) &&
      !/^<summary\b[^>]*>.*<\/summary>$/i.test(line.trim())
    ) {
      lastHeading = null;
    }
  }

  return blocks;
}

function matchMentionedBots(snippet, candidates) {
  const text = String(snippet || '');
  if (!text) return [];

  const matched = [];
  for (const bot of candidates) {
    const tokens = [...new Set([bot.handle, bot.name, bot.id].map((v) => String(v || '').trim()).filter(Boolean))];
    const hit = tokens.some((token) => {
      const re = new RegExp(
        `(?:^|[\\s\`(*\\[（【「"'：:,，、；;/])@${escapeRegExp(token)}(?=$|[\\s\`)*\\]）】」"'：:,，、；;。！!?？/])`,
        'i'
      );
      return re.test(text);
    });
    if (hit) matched.push(bot);
  }
  return matched;
}

function resolveDispatchBlockTargets(block, candidates) {
  const lines = block.content.split(/\r?\n/);

  // Priority 1: Explicit assignee field lines (e.g. "- 执行人：@无限")
  const explicitAssigneeValues = [];
  let inSubFence = null;
  for (const line of lines) {
    if (inSubFence) {
      if (isFenceClose(line, inSubFence)) inSubFence = null;
      continue;
    }
    const opened = matchFenceOpen(line);
    if (opened) {
      inSubFence = opened;
      continue;
    }
    const m = line.match(
      /^\s*(?:>\s*)?(?:[-*•]\s*)?(?:\*\*)?(?:执行人|负责人|指派给?|派给|接收人|Assignee)(?:\*\*)?\s*[：:]\s*(.+)$/i
    );
    if (m) {
      explicitAssigneeValues.push(m[1]);
    }
  }
  if (explicitAssigneeValues.length > 0) {
    return matchMentionedBots(explicitAssigneeValues.join(' '), candidates);
  }

  // Priority 2: Dispatch header line itself (e.g. "[派单 · 修复] @无限")
  const firstLine = lines[0] || '';
  const fromHeader = matchMentionedBots(firstLine, candidates);
  if (fromHeader.length > 0) {
    return fromHeader;
  }

  // Priority 3: Immediately adjacent preceding Markdown heading (e.g. "#### 1. P0 · 立刻执行：`@鹿野`")
  if (block.headingContext) {
    const fromHeading = matchMentionedBots(block.headingContext, candidates);
    if (fromHeading.length > 0) {
      return fromHeading;
    }
  }

  // Priority 4: Explicit goal line fallback (e.g. "- 目标：请 @无限 ...")
  const goalValues = [];
  inSubFence = null;
  for (const line of lines) {
    if (inSubFence) {
      if (isFenceClose(line, inSubFence)) inSubFence = null;
      continue;
    }
    const opened = matchFenceOpen(line);
    if (opened) {
      inSubFence = opened;
      continue;
    }
    const m = line.match(/^\s*(?:>\s*)?(?:[-*•]\s*)?(?:\*\*)?目标(?:\*\*)?\s*[：:]\s*(.+)$/i);
    if (m) {
      goalValues.push(m[1]);
    }
  }
  if (goalValues.length > 0) {
    return matchMentionedBots(goalValues.join(' '), candidates);
  }

  return [];
}

/**
 * Parse [派单] directives from a bot's reply and return background dispatch tasks.
 * Strictly limits target resolution to [派单...] blocks to avoid false dispatches
 * when the summary/report mentions other @roles outside dispatch directives.
 */
export function extractDispatchesFromReply(sourceBot, replyText, allBots) {
  const text = String(replyText || '');
  if (!/\[派单/.test(text)) return [];

  const candidates = (allBots || []).filter((candidate) => candidate && candidate.id !== sourceBot?.id);
  if (candidates.length === 0) return [];

  const blocks = extractDispatchBlocks(text);
  if (blocks.length === 0) return [];

  const tasksByBotId = new Map();
  for (const block of blocks) {
    const assignedBots = resolveDispatchBlockTargets(block, candidates);
    for (const targetBot of assignedBots) {
      if (!tasksByBotId.has(targetBot.id)) {
        tasksByBotId.set(targetBot.id, { targetBot, contents: [] });
      }
      const entry = tasksByBotId.get(targetBot.id);
      if (!entry.contents.includes(block.content)) {
        entry.contents.push(block.content);
      }
    }
  }

  const targets = [];
  for (const candidate of candidates) {
    const entry = tasksByBotId.get(candidate.id);
    if (!entry || entry.contents.length === 0) continue;
    targets.push({
      targetBot: entry.targetBot,
      taskPrompt: `【来自 ${sourceBot?.name || '总控'} 的自动派单】\n\n${entry.contents.join('\n\n')}`,
    });
  }
  return targets;
}

/**
 * Build `--add-dir` CLI flags for Codex `workspace-write` mode when configured directories exist.
 */
export function buildCodexExtraWriteDirFlags({
  sandboxMode,
  runCwd,
  extraDirs = DEFAULT_CODEX_EXTRA_WRITE_DIRS,
  envExtra = process.env.WORKBENCH_EXTRA_WRITE_DIRS || '',
  existsSync = fs.existsSync,
} = {}) {
  if (sandboxMode !== 'workspace-write') return [];

  const envDirs = String(envExtra || '')
    .split(';')
    .map((d) => d.trim())
    .filter(Boolean);
  const combined = [...(Array.isArray(extraDirs) ? extraDirs : []), ...envDirs];

  const seen = new Set();
  if (runCwd) {
    seen.add(path.resolve(runCwd).toLowerCase());
  }

  const flags = [];
  for (const rawDir of combined) {
    const trimmed = String(rawDir || '').trim();
    if (!trimmed) continue;
    const resolved = path.resolve(trimmed);
    const key = resolved.toLowerCase();
    if (seen.has(key)) continue;
    if (!existsSync(resolved)) continue;
    seen.add(key);
    flags.push('--add-dir', resolved);
  }
  return flags;
}

/**
 * Determine whether `agy` headless print mode should pass `--dangerously-skip-permissions`.
 * Fails closed to readonly (false) when `autonomy` is omitted, blank, or `'readonly'`,
 * and returns true for any non-readonly autonomy tier (`'low'`, `'medium'`, etc.).
 */
export function shouldAgySkipPermissions(autonomy) {
  const normalized = String(autonomy ?? '').trim().toLowerCase();
  return Boolean(normalized) && normalized !== 'readonly';
}

/**
 * Resolve the model name for `agy` print mode.
 * Priority: explicit `model` > `envModel` (defaults to `process.env.WORKBENCH_AGY_MODEL`) > `DEFAULT_AGY_MODEL`.
 */
export function resolveAgyModel(model, envModel = process.env.WORKBENCH_AGY_MODEL) {
  const explicit = String(model ?? '').trim();
  if (explicit) return explicit;
  const fromEnv = String(envModel ?? '').trim();
  if (fromEnv) return fromEnv;
  return DEFAULT_AGY_MODEL;
}

/**
 * Build CLI arguments and redacted command label for `agy` print mode.
 * Always passes the prompt via stdin (`--input-format text`) instead of `-p <prompt>`
 * so large prompts never hit Windows `CreateProcess` command-line length limits (`ENAMETOOLONG`).
 */
export function buildAgyCliInvocation({
  prompt,
  autonomy,
  runCwd = '',
  model,
  envModel = process.env.WORKBENCH_AGY_MODEL,
  printTimeout = DEFAULT_AGY_PRINT_TIMEOUT,
  extraDirs = ['C:\\workspace'],
  existsSync = fs.existsSync,
} = {}) {
  const skipPermissions = shouldAgySkipPermissions(autonomy);
  const resolvedModel = resolveAgyModel(model, envModel);
  const timeoutVal = String(printTimeout || DEFAULT_AGY_PRINT_TIMEOUT).trim() || DEFAULT_AGY_PRINT_TIMEOUT;
  const args = [];
  if (skipPermissions) {
    args.push('--dangerously-skip-permissions', '--mode', 'accept-edits');
  }
  for (const dir of extraDirs || []) {
    if (dir && existsSync(dir)) {
      args.push('--add-dir', dir);
    }
  }
  args.push('--model', resolvedModel, '--input-format', 'text', '--output-format', 'stream-json', '--print-timeout', timeoutVal);

  const labelParts = skipPermissions ? ['--dangerously-skip-permissions', '--mode', 'accept-edits'] : [];
  labelParts.push('--model', resolvedModel, '--input-format', 'text', '--output-format', 'stream-json', '--print-timeout', timeoutVal, '<stdin>');
  const cmdLabel = runCwd ? `${labelParts.join(' ')} (cwd: ${runCwd})` : labelParts.join(' ');

  return {
    args,
    cmdLabel,
    skipPermissions,
    model: resolvedModel,
    useStdin: true,
    stdinPayload: String(prompt ?? ''),
  };
}

/**
 * Resolve attachments that should be forwarded along with an auto-dispatched task:
 * 1. Always keep attachments uploaded on the triggering user turn.
 * 2. If the triggering turn had no attachments (e.g. user sent images in the prior turn,
 *    then replied "按方案A派给无限"), inherit attachments from the most recent user turn
 *    within the last 3 user turns when it is the immediately previous user turn or when
 *    the dispatch text references images/screenshots/attachments.
 * 3. Hydrate any explicit local upload file paths cited inside `taskPrompt` (e.g. from
 *    cross-bot global awareness), deduplicated by normalized path.
 */
export function resolveDispatchAttachments({
  currentAttachments = [],
  recentThreadTurns = [],
  taskPrompt = '',
  uploadsDir = '',
  existsSync = fs.existsSync,
} = {}) {
  const result = [];
  const seenPaths = new Set();

  const addAtt = (att) => {
    if (!att || !att.path) return;
    const normKey = path.resolve(String(att.path)).toLowerCase();
    if (seenPaths.has(normKey)) return;
    seenPaths.add(normKey);
    result.push(att);
  };

  // 1. Direct attachments from the triggering user message
  if (Array.isArray(currentAttachments)) {
    for (const att of currentAttachments) addAtt(att);
  }

  // 2. Fallback to recent user turn attachments when user confirms in a follow-up turn
  const taskPromptText = String(taskPrompt || '');
  const explicitNoAttachment =
    /(?:无需(?:任何)?(?:附件|图片|原图|参考图)|不需要(?:任何)?(?:附件|图片|原图|参考图)|不带(?:任何)?(?:附件|图片|旧图)|忽略[^。\n]{0,16}(?:旧文件|旧图|旧附件|自动透传))/.test(
      taskPromptText
    );
  if (
    !explicitNoAttachment &&
    result.length === 0 &&
    Array.isArray(recentThreadTurns) &&
    recentThreadTurns.length > 0
  ) {
    // Only match explicit visual/attachment references; never match standalone "图"
    // so ordinary words like "图标 / 视图 / 企图 / 试图 / 布局图例" do not pull stale images.
    const promptMentionsMedia =
      /(?:截图|图片|原图|参考图|附图|附件|照片|这张图|那张图|上图|下图|配图|色卡图|设计图|效果图|原型图|示意图|报错图|实拍图|主图|详情图|对比图|标注图|screenshot|image|\.(?:png|jpe?g|gif|webp|bmp|svg|pdf)(?![a-z0-9_]))/i.test(
        taskPromptText
      );
    const recentUserTurns = recentThreadTurns
      .filter((m) => m && m.role === 'user' && !m.fromBot)
      .slice(-3)
      .reverse();
    for (let idx = 0; idx < recentUserTurns.length; idx++) {
      const turn = recentUserTurns[idx];
      if (Array.isArray(turn.attachments) && turn.attachments.length > 0) {
        if (idx === 0 || promptMentionsMedia) {
          for (const att of turn.attachments) addAtt(att);
        }
        break;
      }
    }
  }

  // 3. Hydrate any explicit local paths inside uploadsDir mentioned in taskPrompt
  if (uploadsDir && taskPrompt) {
    const resolvedUploadsDir = path.resolve(uploadsDir);
    const uploadsNormPrefix = resolvedUploadsDir.toLowerCase();
    const pathMatches = String(taskPrompt).match(/(?:file:\/\/\/)?[A-Za-z]:[\\/][^\s)\]`"'<>]+?\.(?:png|jpe?g|gif|webp|bmp|svg|pdf|txt|md|csv|json|xlsx|docx)/gi) || [];
    for (const rawHit of pathMatches) {
      let cleaned = rawHit.replace(/^file:\/\/\//i, '');
      try {
        cleaned = decodeURIComponent(cleaned);
      } catch {
        // keep raw if not valid URI encoding
      }
      const fullPath = path.resolve(cleaned);
      if (!fullPath.toLowerCase().startsWith(uploadsNormPrefix)) continue;
      if (!existsSync(fullPath)) continue;
      const storedName = path.basename(fullPath);
      const displayName = storedName.replace(/^\d+_[a-z0-9]+_/i, '') || storedName;
      const isImage = /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(storedName);
      let sizeKB = 0;
      try {
        sizeKB = Math.round((fs.statSync(fullPath).size / 1024) * 10) / 10;
      } catch {
        // ignore stat failure in mocked tests
      }
      addAtt({
        id: `att_ref_${storedName}`,
        name: displayName,
        url: `/uploads/${encodeURIComponent(storedName)}`,
        path: fullPath,
        mime: isImage ? `image/${path.extname(storedName).slice(1).toLowerCase()}` : 'application/octet-stream',
        sizeKB,
        isImage,
      });
    }
  }

  return result;
}
