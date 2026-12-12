import { extractDispatchesFromReply } from './dispatch.mjs';
import { releaseBotRunState } from './botQueue.mjs';
import { buildResumePromptPrefix, DEFAULT_MAX_RESUME_ATTEMPTS } from './runPersistence.mjs';

export const DEFAULT_MAX_HANDOFF_DEPTH = 60;
export const DEFAULT_TERMINAL_PASS_BONUS_HOPS = 1;
export const DEFAULT_HANDOFF_COOLDOWN_MS = 10_000;
export const DEFAULT_WAR_ROOM_KEY = 'channel:dev-qa-room';
export const DEFAULT_ORCHESTRATOR_BOT_ID = 'baiyou';

const TERMINAL_PASS_MARKER_RE = /\[(?:验收|复核|终局|QA)\s*(?:[·•:：\-—/]\s*|\s+)PASS\b[^\]]*\]/i;
const TERMINAL_FAIL_MARKER_RE = /\[(?:验收|复核|终局|QA)\s*(?:[·•:：\-—/]\s*|\s+)FAIL\b[^\]]*\]/i;

export function hasTerminalPassMarker(receiptContent = '') {
  const text = String(receiptContent || '');
  if (!text) return false;
  if (TERMINAL_FAIL_MARKER_RE.test(text)) return false;
  return TERMINAL_PASS_MARKER_RE.test(text);
}

const MAX_RECEIPT_CHARS = 3600;
const RECEIPT_HEAD_CHARS = 2300;
const RECEIPT_TAIL_CHARS = 900;
const MAX_TAIL_LOG_CHARS = 1400;
const MAX_TRACKED_RUN_IDS = 500;

export function formatDurationReadable(durationMs = 0) {
  const ms = Math.max(0, Number(durationMs || 0));
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const mins = Math.floor(sec / 60);
  const remSec = (sec % 60).toFixed(0).padStart(2, '0');
  return `${mins}m${remSec}s（${sec.toFixed(1)}s）`;
}

export function formatTailLogsExcerpt(tailLogs, maxChars = MAX_TAIL_LOG_CHARS) {
  if (!tailLogs) return '';
  let combined = '';
  if (Array.isArray(tailLogs)) {
    combined = tailLogs
      .map((entry) => {
        if (!entry) return '';
        if (typeof entry === 'string') return entry;
        const stream = entry.stream ? `[${entry.stream}] ` : '';
        return `${stream}${String(entry.text || '')}`;
      })
      .join('')
      .trim();
  } else {
    combined = String(tailLogs || '').trim();
  }
  if (!combined) return '';
  if (combined.length <= maxChars) return combined;
  return `...(仅保留末尾 ${maxChars} 字日志)\n${combined.slice(-maxChars).trimStart()}`;
}

export function extractDispatchTaskTitle(taskPrompt = '') {
  const text = String(taskPrompt || '');
  const m = text.match(/\[派单(?:\s*[·•:\-—]\s*([^\]]+))?\]/);
  if (!m) return '';
  return String(m[1] || '').trim().slice(0, 120);
}

/**
 * Compact a sub-bot completion receipt for orchestrator callback prompts:
 * - Preserves head (top brief/conclusion) and tail (final verdict/links) when over budget.
 * - Preserves any HTML report links found in the omitted middle section so nothing critical is lost.
 */
export function compactReceiptForCallback(rawReceipt, maxChars = MAX_RECEIPT_CHARS) {
  const text = String(rawReceipt || '').trim();
  if (!text) return '（无正文输出）';
  if (text.length <= maxChars) return text;

  const headBudget = Math.min(RECEIPT_HEAD_CHARS, Math.floor(maxChars * 0.65));
  const tailBudget = Math.min(RECEIPT_TAIL_CHARS, Math.max(200, maxChars - headBudget - 180));
  const head = text.slice(0, headBudget).trimEnd();
  const tail = text.slice(-tailBudget).trimStart();
  const omitted = text.slice(headBudget, text.length - tailBudget);

  const linkRe = /(?:https?:\/\/[^\s)\]`"'<>]+?\.html|\/(?:reports|uploads)\/[^\s)\]`"'<>]+?\.html|(?:file:\/\/\/)?[A-Za-z]:[\\/][^\s)\]`"'<>]+?docs[\\/]reports[\\/][^\s)\]`"'<>]+?\.html)/gi;
  const preservedLinks = [];
  const seen = new Set();
  for (const hit of omitted.match(linkRe) || []) {
    const clean = hit.trim();
    if (!clean || seen.has(clean) || head.includes(clean) || tail.includes(clean)) continue;
    seen.add(clean);
    preservedLinks.push(clean);
    if (preservedLinks.length >= 6) break;
  }

  const linkNotice =
    preservedLinks.length > 0
      ? `\n\n[已保留被省略区中的报告链接：${preservedLinks.join(' 、 ')}]`
      : '';

  return `${head}\n\n...(中间省略 ${omitted.length} 字，完整回执见 #多 Agent 协作群)${linkNotice}\n\n${tail}`;
}

export function buildOrchestratorCallbackPrompt({
  sourceBot,
  orchestratorBot,
  receiptContent,
  taskTitle = '',
  exitCode = 0,
  durationMs = 0,
  handoffDepth,
  maxDepth = DEFAULT_MAX_HANDOFF_DEPTH,
  chainId,
  isTerminalExemption = false,
}) {
  const receiptExcerpt = compactReceiptForCallback(receiptContent, MAX_RECEIPT_CHARS);

  const durationLabel = `${(Number(durationMs || 0) / 1000).toFixed(1)}s`;
  const orchestratorId = orchestratorBot?.id || DEFAULT_ORCHESTRATOR_BOT_ID;
  const cleanTitle = String(taskTitle || '').trim();
  const statusLabel = exitCode === 0 ? '已完成（exitCode 0）' : `异常退出（exitCode ${exitCode}）`;
  const hopHeading = isTerminalExemption
    ? `【系统内部自动接力回调 · 终局汇报豁免跳（第 ${handoffDepth}/${maxDepth} 跳 +${DEFAULT_TERMINAL_PASS_BONUS_HOPS}）】`
    : `【系统内部自动接力回调 · 第 ${handoffDepth}/${maxDepth} 跳】`;
  const lastHopWarning = isTerminalExemption
    ? `\n- **终局豁免锁定**：本链路已触达 ${maxDepth} 跳上限，因下游回执包含明确终局通过标记（如 \`[验收 · PASS]\`）特额外放行本跳仅用于终局汇报；**系统已锁定本跳严禁派生任何下游 \`[派单\` 块**，请直接汇总汇报并停机等待用户拍板。`
    : handoffDepth >= maxDepth
      ? `\n- **熔断提示**：当前已是本链路第 ${handoffDepth}/${maxDepth} 跳（最后一次自动接力）。若本轮仍需派单，下游完工后除明确 \`[验收 · PASS]\` 终局汇报豁免外，系统将自动熔断并等待用户介入。`
      : '';

  return [
    hopHeading,
    `- 链路 ID：${chainId}`,
    `- 刚完工角色：@${sourceBot.name}（${sourceBot.id}，耗时 ${durationLabel}）`,
    ...(cleanTitle ? [`- 任务简称：${cleanTitle}`] : []),
    `- 执行状态：${statusLabel}`,
    `- 落盘说明：你的本次回复将**同步落入 #多 Agent 协作群 与 用户的 1 对 1 私聊（bot:${orchestratorId}）**。请严格按「**极简简报（结论 / 做了什么与已做好哪些 / 是否遇到卡点 / 下一步）** + \`<details><summary>展开详情</summary>...</details>\` 折叠详情」格式输出，让用户在 1 对 1 私聊里一眼看清关键进展，完整 \`[派单]\` 正文或排查细节放入 \`<details>\` 折叠块内。`,
    '',
    `### @${sourceBot.name} 刚提交的完工回执`,
    receiptExcerpt,
    '',
    '### 请总控按规则立即裁决并接力',
    `1. 若这是 @无限 的 \`[提测]\` 回执：请核对提测要素，在极简简报中说明已完成项、有无卡点及已转交验收，并在 \`<details>\` 折叠块内输出标准 \`[派单 · 任务名]\` 块并明确 \`- 执行人：@鹿野\`，系统将自动拉起 @鹿野 验收。`,
    `2. 若这是 @鹿野 的 \`[验收 · FAIL]\` 回执：请评估缺陷并在未超熔断轮次时于 \`<details>\` 折叠块内输出标准 \`[派单 · 任务名]\` 块并明确 \`- 执行人：@无限\` 打回修复；若已不宜继续循环，请直接汇报卡点原因且**不要输出 \`[派单\` 块**。`,
    `3. 若这是 @鹿野 的 \`[验收 · PASS]\` 回执：请向用户输出极简终局简报（做了什么/已做好哪些/无卡点/等待拍板）并停机等待「推 PR / 发布」指令，**严禁输出 \`[派单\` 块，严禁擅自推 PR**。`,
    `4. 若属于其他常规子任务回执（如 @卡里、@老君 等单次审核/平台维护任务）：无需继续流转时请按「结论/状态/卡点/下一步」极简汇总向用户汇报并停机，**严禁输出多余 \`[派单\` 块，避免循环派单**。${lastHopWarning}`,
    '',
    `（总控角色：@${orchestratorBot?.name || '白游'}）`,
  ].join('\n');
}

export function buildOrchestratorErrorDiagnosisPrompt({
  sourceBot,
  orchestratorBot,
  receiptContent,
  tailLogs = [],
  taskTitle = '',
  exitCode = 1,
  durationMs = 0,
  handoffDepth,
  maxDepth = DEFAULT_MAX_HANDOFF_DEPTH,
  chainId,
}) {
  const receiptExcerpt = compactReceiptForCallback(receiptContent, MAX_RECEIPT_CHARS);
  const tailLogsExcerpt = formatTailLogsExcerpt(tailLogs, MAX_TAIL_LOG_CHARS);
  const durationLabel = formatDurationReadable(durationMs);
  const orchestratorId = orchestratorBot?.id || DEFAULT_ORCHESTRATOR_BOT_ID;
  const cleanTitle = String(taskTitle || '').trim();
  const exitCodeLabel = exitCode !== undefined && exitCode !== null ? String(exitCode) : '未知';
  const exitCodeHint =
    Number(exitCode) === 124
      ? '（注：exitCode 124 表示底座防卡死超时熔断，系统已自动终止挂起进程树以防死等 30 分钟）'
      : Number(exitCode) === 3
        ? '（注：exitCode 3 通常表示 agy 单次执行超时被截断）'
        : Number(exitCode) === 1
          ? '（注：exitCode 1 多为 CLI 运行报错、网络中断或环境异常）'
          : '';
  const lastHopWarning =
    handoffDepth >= maxDepth
      ? `\n- **熔断提示**：当前已是本链路第 ${handoffDepth}/${maxDepth} 跳（最后一次自动接力）。若本轮仍选择派单，下游完工后系统将自动熔断并等待用户介入。`
      : '';

  const showSeparateLogs =
    Boolean(tailLogsExcerpt) && (!receiptExcerpt || receiptExcerpt === '（无正文输出）' || !receiptExcerpt.includes(tailLogsExcerpt.slice(-120)));

  return [
    `【系统内部异常诊断回调 · @${sourceBot.name} 异常退出（第 ${handoffDepth}/${maxDepth} 跳）】`,
    `- 链路 ID：${chainId}`,
    `- 失败角色：@${sourceBot.name}（${sourceBot.id}）`,
    ...(cleanTitle ? [`- 任务简称：${cleanTitle}`] : []),
    `- 退出码：${exitCodeLabel}${exitCodeHint}`,
    `- 实际耗时：${durationLabel}`,
    `- 落盘说明：你的本次回复将**同步落入 #多 Agent 协作群 与 用户的 1 对 1 私聊（bot:${orchestratorId}）**。不要把原始裸日志直接甩给用户，请先消化异常上下文后，用简明中文结构化汇报（正文置顶 3 要素，排查细节与完整 \`[派单]\` 放入 \`<details><summary>展开详情</summary>...</details>\`）。`,
    '',
    `### @${sourceBot.name} 异常输出摘要`,
    receiptExcerpt,
    ...(showSeparateLogs ? ['', '### 末尾运行日志摘要', tailLogsExcerpt] : []),
    '',
    '### 请总控按以下三要素诊断并汇报用户',
    '1. **问题原因**：结合退出码、实际耗时与末尾日志，给出最可能的根因判断（如单次任务过重触发超时、环境/网络中断、工具报错等）。',
    '2. **大致解决方案**：给出可执行且稳妥的解决或规避思路（如缩小单次任务范围、拆步重试、先修底座或排查前置依赖）。',
    '3. **需用户决策或协助项**：明确说明是否需要用户拍板、补充授权/信息或人工介入；若无需用户介入且有把握调整后自动推进，可在 `<details>` 折叠块内输出标准 `[派单 · 任务名]` 块继续调度（**严禁不改条件盲目原样重试**）；若需等待用户拍板，则**不要输出 `[派单` 块**。' +
      lastHopWarning,
    '',
    `（总控角色：@${orchestratorBot?.name || '白游'}）`,
  ].join('\n');
}

export function createHandoffOrchestrator({
  maxDepth = DEFAULT_MAX_HANDOFF_DEPTH,
  cooldownMs = DEFAULT_HANDOFF_COOLDOWN_MS,
  warRoomKey = DEFAULT_WAR_ROOM_KEY,
  orchestratorBotId = DEFAULT_ORCHESTRATOR_BOT_ID,
  enabled = true,
  listBots,
  loadHistory,
  saveHistory,
  botRunStates,
  botExecutionQueue = null,
  runPersistenceStore = null,
  queueBusyTargets = false,
  buildPromptForBot,
  runCliAgent,
  launchBackgroundBotTask,
  resolveDispatchAttachments,
  uploadsDir = '',
  defaultModel,
  repoRoot,
  now = () => Date.now(),
}) {
  let autoHandoffEnabled = Boolean(enabled);
  const completedRunIds = new Set();
  const recentHandoffTimestamps = new Map();
  const pendingQueue = [];
  let draining = false;

  function trackCompletedRun(runId) {
    if (!runId) return;
    completedRunIds.add(runId);
    if (completedRunIds.size > MAX_TRACKED_RUN_IDS) {
      const oldest = completedRunIds.values().next().value;
      if (oldest) completedRunIds.delete(oldest);
    }
  }

  const orchestratorThreadKey = `bot:${orchestratorBotId}`;

  function appendHistoryEntries(entriesByKey) {
    const history = loadHistory();
    for (const [threadKey, entry] of Object.entries(entriesByKey)) {
      if (!entry) continue;
      if (!history[threadKey]) history[threadKey] = [];
      history[threadKey].push(entry);
    }
    saveHistory(history);
  }

  function appendWarRoomEntry(entry) {
    appendHistoryEntries({ [warRoomKey]: entry });
  }

  function appendOrchestratorDmEntry(entry) {
    appendHistoryEntries({ [orchestratorThreadKey]: entry });
  }

  function isEnabled() {
    return autoHandoffEnabled;
  }

  function setEnabled(nextValue) {
    autoHandoffEnabled = Boolean(nextValue);
    return autoHandoffEnabled;
  }

  function getState() {
    return {
      enabled: autoHandoffEnabled,
      maxDepth,
      terminalPassBonusHops: DEFAULT_TERMINAL_PASS_BONUS_HOPS,
      cooldownMs,
      queueLength: pendingQueue.length,
    };
  }

  function appendErrorFallbackAlert({
    sourceBot,
    orchestratorName,
    effectiveChainId,
    sourceResult,
    tailLogs = [],
    diagnosisFailureReason = '',
    diagnosisExitCode,
  }) {
    const exitCodeLabel =
      sourceResult && sourceResult.exitCode !== undefined && sourceResult.exitCode !== null
        ? sourceResult.exitCode
        : '未知';
    const durationLabel = formatDurationReadable(sourceResult?.durationMs || 0);
    const rawErr = String(sourceResult?.content || '').trim();
    const errExcerpt =
      rawErr.length > 800
        ? `${rawErr.slice(0, 800)}\n...(已截断，完整日志请见 #多 Agent 协作群)`
        : rawErr || '（无错误输出）';
    const tailLogExcerpt = formatTailLogsExcerpt(tailLogs, 600);
    const fallbackReasonLine = diagnosisFailureReason
      ? `- **降级原因**：尝试先唤醒 \`@${orchestratorName}\` 自动诊断失败（${diagnosisFailureReason}${diagnosisExitCode !== undefined ? `，退出码 \`${diagnosisExitCode}\`` : ''}），系统已降级发送兜底告警。`
      : `- **降级原因**：无法唤醒 \`@${orchestratorName}\` 自动诊断，系统已降级发送兜底告警。`;

    const detailsParts = [errExcerpt];
    if (tailLogExcerpt && !errExcerpt.includes(tailLogExcerpt.slice(-100))) {
      detailsParts.push('', '--- 末尾运行日志 ---', tailLogExcerpt);
    }

    const fallbackTs = now();
    const fallbackIso = new Date(fallbackTs).toISOString();
    const fallbackContent = [
      `⚠️ **卡点提醒（异常诊断降级告警）**：\`@${sourceBot.name}\` 执行异常退出（退出码 \`${exitCodeLabel}\`，耗时 ${durationLabel}），已暂停自动接力。`,
      `- **状态**：\`@${sourceBot.name}\` 本轮任务未正常完工（链路 \`${effectiveChainId}\`）。`,
      fallbackReasonLine,
      `- **下一步**：请用户查看下方异常与日志摘要后，决定重试派单、调整范围或人工介入。`,
      '',
      '<details>',
      '<summary>展开异常与末尾日志摘要</summary>',
      '',
      detailsParts.join('\n'),
      '',
      '</details>',
    ].join('\n');

    appendHistoryEntries({
      [warRoomKey]: {
        id: `msg_${fallbackTs}_wr_handoff_err_${sourceBot.id}`,
        role: 'assistant',
        botId: orchestratorBotId,
        botName: `${orchestratorName} · 异常诊断降级告警`,
        botRole: `@${sourceBot.name} 异常退出（退出码 ${exitCodeLabel} · 耗时 ${durationLabel}）`,
        engine: 'system',
        content: fallbackContent,
        exitCode: sourceResult?.exitCode ?? 1,
        durationMs: sourceResult?.durationMs || 0,
        createdAt: fallbackIso,
      },
      [orchestratorThreadKey]: {
        id: `msg_${fallbackTs}_dm_handoff_err_${sourceBot.id}`,
        role: 'assistant',
        botId: orchestratorBotId,
        botName: orchestratorName,
        botRole: `卡点提醒 · @${sourceBot.name} 异常退出（退出码 ${exitCodeLabel} · 耗时 ${durationLabel}）`,
        engine: 'system',
        content: fallbackContent,
        exitCode: sourceResult?.exitCode ?? 1,
        durationMs: sourceResult?.durationMs || 0,
        createdAt: fallbackIso,
      },
    });
  }

  function persistCallbackItem(item) {
    if (!runPersistenceStore || !item?.callbackRunId) return;
    runPersistenceStore.upsertRun({
      runId: item.callbackRunId,
      kind: 'handoff_callback',
      status: 'queued',
      botId: orchestratorBotId,
      botName: '白游',
      threadKey: orchestratorThreadKey,
      targetType: 'bot',
      targetId: orchestratorBotId,
      sourceBotId: item.sourceBot?.id || '',
      sourceBotName: item.sourceBot?.name || '',
      model: item.model || '',
      autonomy: item.autonomy || 'medium',
      includeContext: item.includeContext !== false,
      attachments: Array.isArray(item.attachments) ? item.attachments : [],
      chainId: item.chainId || '',
      chainHop: item.nextDepth || 1,
      handoffPayload: {
        sourceRunId: item.runId || '',
        sourceBot: item.sourceBot
          ? {
              id: item.sourceBot.id,
              name: item.sourceBot.name,
              role: item.sourceBot.role || '',
              defaultEngine: item.sourceBot.defaultEngine || 'agy',
            }
          : null,
        result: item.result
          ? {
              exitCode: item.result.exitCode ?? 0,
              content: String(item.result.content || '').slice(0, 12000),
              durationMs: item.result.durationMs || 0,
            }
          : { exitCode: 0, content: '', durationMs: 0 },
        tailLogs: Array.isArray(item.tailLogs) ? item.tailLogs.slice(-30) : [],
        taskTitle: item.taskTitle || '',
        isErrorDiagnosis: Boolean(item.isErrorDiagnosis),
        isTerminalExemption: Boolean(item.isTerminalExemption),
        nextDepth: item.nextDepth || 1,
      },
      resumeAttempts: Number(item.resumeAttempt || 0),
    });
  }

  async function executeCallbackItem(item) {
    const {
      sourceBot,
      result,
      tailLogs = [],
      taskTitle = '',
      isErrorDiagnosis = false,
      isTerminalExemption = false,
      nextDepth,
      chainId,
      attachments = [],
      autonomy = 'medium',
      includeContext = true,
      model,
      resumeAttempt = 0,
      maxResumeAttempts = DEFAULT_MAX_RESUME_ATTEMPTS,
      previousStatus = 'running',
      interruptedAt = null,
    } = item;

    const allBots = listBots();
    const orchestrator = allBots.find((b) => b.id === orchestratorBotId);
    const callbackRunId =
      item.callbackRunId ||
      `handoff_${now()}_${orchestrator?.id || orchestratorBotId}_d${nextDepth}_${Math.random().toString(36).slice(2, 5)}`;

    try {
      if (!orchestrator) {
        if (isErrorDiagnosis) {
          appendErrorFallbackAlert({
            sourceBot,
            orchestratorName: '白游',
            effectiveChainId: chainId,
            sourceResult: result,
            tailLogs,
            diagnosisFailureReason: '未找到总控角色配置',
          });
        }
        return { status: 'skipped', reason: 'orchestrator_not_found', isErrorDiagnosis };
      }

      const sourceExitCodeLabel =
        result && result.exitCode !== undefined && result.exitCode !== null ? result.exitCode : '未知';
      const sourceDurationLabel = formatDurationReadable(result?.durationMs || 0);
      const engine = orchestrator.defaultEngine || 'agy';
      const resolvedModel = String(model ?? '').trim() || orchestrator.defaultModel || defaultModel;

      const runCallbackCore = async () => {
        runPersistenceStore?.markRunning(callbackRunId);
        const state = {
          runId: callbackRunId,
          botId: orchestrator.id,
          botName: orchestrator.name,
          engine,
          fromBot: isErrorDiagnosis
            ? `${sourceBot.name} (异常诊断 #${nextDepth}/${maxDepth})`
            : isTerminalExemption
              ? `${sourceBot.name} (终局汇报豁免 #${nextDepth}/${maxDepth})`
              : `${sourceBot.name} (自动接力 #${nextDepth}/${maxDepth})`,
          startedAt: now(),
          logs: [
            {
              stream: 'system',
              text: isErrorDiagnosis
                ? `▶ 检测到 @${sourceBot.name} 异常退出（退出码 ${sourceExitCodeLabel}，耗时 ${sourceDurationLabel}），正在唤醒 @${orchestrator.name} 诊断根因并拟定方案…\n`
                : isTerminalExemption
                  ? `▶ 收到 @${sourceBot.name} 终局通过回执（已触达 ${maxDepth} 跳上限，触发终局汇报豁免 +${DEFAULT_TERMINAL_PASS_BONUS_HOPS} 跳），正在由 @${orchestrator.name} 输出终局简报…\n`
                  : `▶ 收到 @${sourceBot.name} 完工自动回调（第 ${nextDepth}/${maxDepth} 跳），正在由 @${orchestrator.name} 裁决下一环节…\n`,
            },
          ],
        };
        botRunStates.set(orchestrator.id, state);

        const historySnapshot = loadHistory();
        const baiyouPriorTurns = [...(historySnapshot[`bot:${orchestrator.id}`] || [])];

        const baseCallbackPrompt = isErrorDiagnosis
          ? buildOrchestratorErrorDiagnosisPrompt({
              sourceBot,
              orchestratorBot: orchestrator,
              receiptContent: result?.content || '',
              tailLogs,
              taskTitle,
              exitCode: result?.exitCode ?? 1,
              durationMs: result?.durationMs || 0,
              handoffDepth: nextDepth,
              maxDepth,
              chainId,
            })
          : buildOrchestratorCallbackPrompt({
              sourceBot,
              orchestratorBot: orchestrator,
              receiptContent: result?.content || '',
              taskTitle,
              exitCode: result?.exitCode ?? 0,
              durationMs: result?.durationMs || 0,
              handoffDepth: nextDepth,
              maxDepth,
              chainId,
              isTerminalExemption,
            });

        const callbackPrompt =
          resumeAttempt > 0
            ? `${buildResumePromptPrefix({
                resumeAttempt,
                maxResumeAttempts,
                previousStatus,
                interruptedAt,
              })}${baseCallbackPrompt}`
            : baseCallbackPrompt;

        const fullPrompt = buildPromptForBot(orchestrator, callbackPrompt, {
          isChannel: false,
          channelName: '',
          priorReplies: [],
          recentThreadTurns: baiyouPriorTurns,
          includeContext,
          isHandoffCallback: true,
        });

        let callbackResult;
        try {
          callbackResult = await runCliAgent({
            runId: callbackRunId,
            engine,
            prompt: fullPrompt,
            autonomy,
            cwd: repoRoot,
            model: resolvedModel,
            imagePaths: [],
            onLog: (txt, stream) => {
              state.logs.push({ stream, text: txt });
              if (state.logs.length > 200) state.logs.shift();
            },
          });
        } catch (err) {
          callbackResult = {
            exitCode: 1,
            content: `自动接力回调 @${orchestrator.name} 执行异常：${err instanceof Error ? err.message : String(err)}`,
            durationMs: Math.max(0, now() - state.startedAt),
          };
        } finally {
          releaseBotRunState(botRunStates, orchestrator.id, callbackRunId);
        }
        return { callbackResult, baiyouPriorTurns };
      };

      const queueOutcome = botExecutionQueue
        ? await botExecutionQueue.enqueue(orchestrator.id, runCallbackCore, {
            runId: callbackRunId,
            label: isErrorDiagnosis
              ? `异常诊断回调 #${nextDepth}/${maxDepth}`
              : `自动接力回调 #${nextDepth}/${maxDepth}`,
            fromBot: sourceBot.name,
          }).promise
        : await runCallbackCore();

      if (queueOutcome && queueOutcome.cancelled) {
        return { status: 'cancelled', runId: callbackRunId };
      }

      const { callbackResult, baiyouPriorTurns } = queueOutcome;

      if (isErrorDiagnosis && (!callbackResult || callbackResult.exitCode !== 0)) {
        const diagReason = String(callbackResult?.content || '').trim().slice(0, 200) || '总控执行返回非 0 退出码';
        appendErrorFallbackAlert({
          sourceBot,
          orchestratorName: orchestrator.name,
          effectiveChainId: chainId,
          sourceResult: result,
          tailLogs,
          diagnosisFailureReason: diagReason,
          diagnosisExitCode: callbackResult?.exitCode ?? 1,
        });
        return {
          status: 'callback_failed',
          isErrorDiagnosis: true,
          fallbackAlertSent: true,
          exitCode: callbackResult?.exitCode ?? 1,
          sourceExitCode: result?.exitCode ?? 1,
        };
      }

      const doneIso = new Date(now()).toISOString();
      const durationSec = (Number(callbackResult.durationMs || 0) / 1000).toFixed(1);
      const ts = now();
      // Write to both #多 Agent 协作群 (warRoomKey) AND 用户 <-> 白游 1-on-1 chat (bot:baiyou)
      appendHistoryEntries({
        [warRoomKey]: {
          id: `msg_${ts}_wr_handoff_${orchestrator.id}`,
          role: 'assistant',
          botId: orchestrator.id,
          botName: isErrorDiagnosis
            ? `${orchestrator.name} · 异常诊断调度（第 ${nextDepth}/${maxDepth} 跳）`
            : isTerminalExemption
              ? `${orchestrator.name} · 终局汇报豁免（第 ${nextDepth}/${maxDepth} 跳）`
              : `${orchestrator.name} · 自动接力调度（第 ${nextDepth}/${maxDepth} 跳）`,
          botRole: isErrorDiagnosis
            ? `@${sourceBot.name} 异常诊断完成（原退出码 ${sourceExitCodeLabel} · 耗时 ${durationSec}s）`
            : callbackResult.exitCode === 0
              ? isTerminalExemption
                ? `终局汇报豁免完成（禁止下游派单 · 耗时 ${durationSec}s）`
                : `自动回调完成（耗时 ${durationSec}s）`
              : `自动回调异常（退出码 ${callbackResult.exitCode}）`,
          engine,
          content: callbackResult.content,
          exitCode: callbackResult.exitCode,
          durationMs: callbackResult.durationMs,
          createdAt: doneIso,
        },
        [orchestratorThreadKey]: {
          id: `msg_${ts}_dm_handoff_${orchestrator.id}`,
          role: 'assistant',
          botId: orchestrator.id,
          botName: orchestrator.name,
          botRole: isErrorDiagnosis
            ? `@${sourceBot.name} 异常诊断汇报（原退出码 ${sourceExitCodeLabel} · 耗时 ${durationSec}s）`
            : callbackResult.exitCode === 0
              ? isTerminalExemption
                ? `@${sourceBot.name} 终局验收通过汇报（豁免跳 · 耗时 ${durationSec}s）`
                : `@${sourceBot.name} 完工回执同步（第 ${nextDepth}/${maxDepth} 跳 · 耗时 ${durationSec}s）`
              : `自动接力回调异常（来自 @${sourceBot.name} · 退出码 ${callbackResult.exitCode}）`,
          engine,
          content: callbackResult.content,
          exitCode: callbackResult.exitCode,
          durationMs: callbackResult.durationMs,
          createdAt: doneIso,
        },
      });

      if (callbackResult.exitCode !== 0) {
        return { status: 'callback_failed', exitCode: callbackResult.exitCode };
      }

      const freshBots = listBots();
      const dispatches = extractDispatchesFromReply(orchestrator, callbackResult.content, freshBots);
      if (isTerminalExemption) {
        if (dispatches.length > 0) {
          const blockedNames = dispatches.map((d) => `@${d.targetBot.name}`).join('、');
          appendWarRoomEntry({
            id: `msg_${now()}_wr_handoff_terminal_guard`,
            role: 'assistant',
            botId: orchestrator.id,
            botName: `${orchestrator.name} · 终局豁免防循环`,
            botRole: '终局汇报跳已拦截下游派单',
            engine: 'system',
            content: `🛡️ 当前为触达 ${maxDepth} 跳上限后的终局汇报豁免跳，已拦截对 ${blockedNames} 的后续派单（链路 \`${chainId}\`），请用户人工拍板后续动作。`,
            createdAt: new Date(now()).toISOString(),
          });
        }
        return {
          status: 'completed_no_dispatch',
          terminalExemption: true,
          handoffDepth: nextDepth,
          chainId,
          ...(dispatches.length > 0 ? { suppressedDispatches: dispatches.map((d) => d.targetBot.name) } : {}),
        };
      }
      if (dispatches.length === 0) {
        return {
          status: 'completed_no_dispatch',
          ...(isErrorDiagnosis ? { isErrorDiagnosis: true } : {}),
          handoffDepth: nextDepth,
          chainId,
        };
      }

      const launched = [];
      const skippedBusy = [];
      const skippedSelfLoop = [];
      for (const d of dispatches) {
        if (!isErrorDiagnosis && d.targetBot.id === sourceBot.id) {
          skippedSelfLoop.push(d.targetBot.name);
          continue;
        }
        if (!queueBusyTargets && botRunStates.has(d.targetBot.id)) {
          skippedBusy.push(d.targetBot.name);
          continue;
        }

        const dispatchAttachments = resolveDispatchAttachments
          ? resolveDispatchAttachments({
              currentAttachments: attachments,
              recentThreadTurns: baiyouPriorTurns,
              taskPrompt: d.taskPrompt,
              uploadsDir,
            })
          : attachments;

        const taskInfo = launchBackgroundBotTask({
          sourceBot: orchestrator,
          targetBot: d.targetBot,
          taskPrompt: d.taskPrompt,
          attachments: dispatchAttachments,
          autonomy,
          includeContext,
          model,
          handoffDepth: nextDepth,
          chainId,
        });
        launched.push(taskInfo);
      }

      if (skippedSelfLoop.length > 0) {
        appendWarRoomEntry({
          id: `msg_${now()}_wr_handoff_self_loop`,
          role: 'assistant',
          botId: orchestrator.id,
          botName: `${orchestrator.name} · 自动接力防回环`,
          botRole: '已拦截同角色重复派单',
          engine: 'system',
          content: `🛡️ 已拦截对刚完工角色 ${skippedSelfLoop.map((n) => `@${n}`).join('、')} 的同源回环派单（链路 \`${chainId}\`），防止自动接力死循环。`,
          createdAt: new Date(now()).toISOString(),
        });
      }

      if (skippedBusy.length > 0) {
        appendWarRoomEntry({
          id: `msg_${now()}_wr_handoff_busy`,
          role: 'assistant',
          botId: orchestrator.id,
          botName: `${orchestrator.name} · 自动接力提示`,
          botRole: '目标忙碌已跳过重复拉起',
          engine: 'system',
          content: `ℹ️ 目标角色 ${skippedBusy.map((n) => `@${n}`).join('、')} 当前已有任务在执行中，本次自动接力未重复拉起（链路 \`${chainId}\`）。`,
          createdAt: new Date(now()).toISOString(),
        });
      }

      if (launched.length === 0) {
        return {
          status: 'completed_no_dispatch',
          ...(isErrorDiagnosis ? { isErrorDiagnosis: true } : {}),
          handoffDepth: nextDepth,
          chainId,
          skippedBusy,
          skippedSelfLoop,
        };
      }

      return {
        status: 'dispatched',
        ...(isErrorDiagnosis ? { isErrorDiagnosis: true } : {}),
        handoffDepth: nextDepth,
        chainId,
        launched,
        skippedBusy,
        skippedSelfLoop,
      };
    } finally {
      runPersistenceStore?.removeRun(callbackRunId);
    }
  }

  async function drainQueue() {
    if (draining) return [];
    if (botRunStates.has(orchestratorBotId)) return [];
    if (pendingQueue.length === 0) return [];

    draining = true;
    const results = [];
    try {
      while (pendingQueue.length > 0 && !botRunStates.has(orchestratorBotId)) {
        if (!autoHandoffEnabled) {
          pendingQueue.length = 0;
          break;
        }
        const nextItem = pendingQueue.shift();
        const res = await executeCallbackItem(nextItem);
        results.push(res);
      }
    } finally {
      draining = false;
    }
    return results;
  }

  async function handleTaskCompletion({
    runId,
    sourceBot,
    result,
    tailLogs = [],
    taskPrompt = '',
    taskTitle = '',
    handoffDepth = 0,
    chainId,
    attachments = [],
    autonomy = 'medium',
    includeContext = true,
    model,
  }) {
    if (!autoHandoffEnabled) {
      return { status: 'disabled' };
    }
    if (!sourceBot || !sourceBot.id) {
      return { status: 'skipped', reason: 'missing_source_bot' };
    }
    if (sourceBot.id === orchestratorBotId) {
      return { status: 'skipped', reason: 'orchestrator_self' };
    }
    if (runId && completedRunIds.has(runId)) {
      return { status: 'skipped', reason: 'duplicate_run' };
    }
    trackCompletedRun(runId);

    const safeDepth = Number.isFinite(Number(handoffDepth)) ? Math.max(0, Number(handoffDepth)) : 0;
    const nextDepth = safeDepth + 1;
    const effectiveChainId = chainId || `chain_${now()}_${sourceBot.id}`;
    const isErrorDiagnosis = !result || result.exitCode !== 0;

    // Circuit breaker: enforce max handoff hops (default 6), with +1 terminal PASS report exemption
    const isTerminalExemption =
      !isErrorDiagnosis &&
      nextDepth === maxDepth + DEFAULT_TERMINAL_PASS_BONUS_HOPS &&
      hasTerminalPassMarker(result?.content);

    if (nextDepth > maxDepth && !isTerminalExemption) {
      const allBots = listBots();
      const orchestrator = allBots.find((b) => b.id === orchestratorBotId);
      const orchestratorName = orchestrator?.name || '白游';
      if (isErrorDiagnosis) {
        appendErrorFallbackAlert({
          sourceBot,
          orchestratorName,
          effectiveChainId,
          sourceResult: result,
          tailLogs,
          diagnosisFailureReason: `本链路已达自动接力上限（${maxDepth}/${maxDepth} 跳），触发防死循环熔断`,
        });
        return {
          status: 'circuit_broken',
          isErrorDiagnosis: true,
          handoffDepth: safeDepth,
          maxDepth,
          chainId: effectiveChainId,
        };
      }
      const fuseTs = now();
      const fuseIso = new Date(fuseTs).toISOString();
      const warRoomFuseContent = [
        `⚠️ **自动接力熔断已触发**（链路 \`${effectiveChainId}\` 已完成 ${maxDepth}/${maxDepth} 跳自动交接）。`,
        '',
        `- 刚完工角色：@${sourceBot.name}`,
        `- 为防止多 Agent 无限循环派单，系统已暂停自动回调 @${orchestratorName} 与后续派单。`,
        `- 请用户查看上方最新回执后，人工决定继续推进或收口。`,
      ].join('\n');
      const dmFuseContent = [
        `⚠️ **卡点提醒（自动接力熔断）**：链路 \`${effectiveChainId}\` 已达上限（${maxDepth}/${maxDepth} 跳），已暂停自动推进。`,
        `- **状态**：\`@${sourceBot.name}\` 已提交最新回执（完整内容已落盘至 #多 Agent 协作群）。`,
        `- **卡点**：连续自动流转已满 ${maxDepth} 跳，触发防死循环熔断护栏。`,
        `- **下一步**：请用户查看回执后拍板继续推进、调整方案或人工收口。`,
      ].join('\n');
      appendHistoryEntries({
        [warRoomKey]: {
          id: `msg_${fuseTs}_wr_handoff_fuse_${sourceBot.id}`,
          role: 'assistant',
          botId: orchestratorBotId,
          botName: `${orchestratorName} · 自动接力熔断`,
          botRole: `已达上限（${maxDepth}/${maxDepth} 跳）`,
          engine: 'system',
          content: warRoomFuseContent,
          createdAt: fuseIso,
        },
        [orchestratorThreadKey]: {
          id: `msg_${fuseTs}_dm_handoff_fuse_${sourceBot.id}`,
          role: 'assistant',
          botId: orchestratorBotId,
          botName: orchestratorName,
          botRole: `卡点提醒 · 自动接力熔断（${maxDepth}/${maxDepth} 跳）`,
          engine: 'system',
          content: dmFuseContent,
          createdAt: fuseIso,
        },
      });
      return { status: 'circuit_broken', handoffDepth: safeDepth, maxDepth, chainId: effectiveChainId };
    }

    // Cooldown lock for identical (chainId, sourceBot, nextDepth)
    const cooldownKey = `${effectiveChainId}:${sourceBot.id}:${nextDepth}`;
    const lastTs = recentHandoffTimestamps.get(cooldownKey);
    const currentTs = now();
    if (lastTs !== undefined && currentTs - lastTs < cooldownMs) {
      return { status: 'skipped', reason: 'cooldown_active', chainId: effectiveChainId };
    }
    recentHandoffTimestamps.set(cooldownKey, currentTs);
    if (recentHandoffTimestamps.size > MAX_TRACKED_RUN_IDS) {
      const oldestKey = recentHandoffTimestamps.keys().next().value;
      if (oldestKey) recentHandoffTimestamps.delete(oldestKey);
    }

    const resolvedTaskTitle = String(taskTitle || '').trim() || extractDispatchTaskTitle(taskPrompt);
    const callbackRunId = `handoff_${now()}_${orchestratorBotId}_d${nextDepth}_${Math.random().toString(36).slice(2, 5)}`;
    const item = {
      callbackRunId,
      runId,
      sourceBot,
      result,
      tailLogs,
      taskTitle: resolvedTaskTitle,
      isErrorDiagnosis,
      isTerminalExemption,
      nextDepth,
      chainId: effectiveChainId,
      attachments,
      autonomy,
      includeContext,
      model,
    };
    persistCallbackItem(item);

    if (botRunStates.has(orchestratorBotId) || draining) {
      pendingQueue.push(item);
      return { status: 'queued', handoffDepth: nextDepth, chainId: effectiveChainId, queueLength: pendingQueue.length };
    }

    pendingQueue.push(item);
    const results = await drainQueue();
    return results[0] || { status: 'queued', handoffDepth: nextDepth, chainId: effectiveChainId };
  }

  function resumeCallbackItem(persistedRun, { maxResumeAttempts = DEFAULT_MAX_RESUME_ATTEMPTS } = {}) {
    if (!persistedRun || !persistedRun.handoffPayload) {
      return Promise.resolve({ status: 'skipped', reason: 'invalid_persisted_callback' });
    }
    const payload = persistedRun.handoffPayload;
    const allBots = listBots();
    const sourceBot =
      (payload.sourceBot?.id && allBots.find((b) => b.id === payload.sourceBot.id)) ||
      payload.sourceBot || {
        id: persistedRun.sourceBotId || 'unknown',
        name: persistedRun.sourceBotName || '成员',
        role: '',
        defaultEngine: 'agy',
      };
    const item = {
      callbackRunId: persistedRun.runId,
      runId: payload.sourceRunId || persistedRun.runId,
      sourceBot,
      result: payload.result || { exitCode: 0, content: '', durationMs: 0 },
      tailLogs: Array.isArray(payload.tailLogs) ? payload.tailLogs : [],
      taskTitle: payload.taskTitle || '',
      isErrorDiagnosis: Boolean(payload.isErrorDiagnosis),
      isTerminalExemption: Boolean(payload.isTerminalExemption),
      nextDepth: Number(payload.nextDepth || persistedRun.chainHop || 1),
      chainId: persistedRun.chainId || `chain_${now()}_${sourceBot.id}`,
      attachments: Array.isArray(persistedRun.attachments) ? persistedRun.attachments : [],
      autonomy: persistedRun.autonomy || 'medium',
      includeContext: persistedRun.includeContext !== false,
      model: persistedRun.model || undefined,
      resumeAttempt: Number(persistedRun.resumeAttempts || 1),
      maxResumeAttempts,
      previousStatus: persistedRun.previousStatus || 'running',
      interruptedAt: persistedRun.createdAt || null,
    };

    pendingQueue.push(item);
    if (botRunStates.has(orchestratorBotId) || draining) {
      return Promise.resolve({
        status: 'queued',
        handoffDepth: item.nextDepth,
        chainId: item.chainId,
        queueLength: pendingQueue.length,
      });
    }
    return drainQueue().then((results) => results[0] || { status: 'queued', handoffDepth: item.nextDepth, chainId: item.chainId });
  }

  return {
    isEnabled,
    setEnabled,
    getState,
    handleTaskCompletion,
    resumeCallbackItem,
    drainQueue,
  };
}
