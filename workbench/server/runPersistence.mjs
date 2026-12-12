import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_RESUME_WINDOW_MS = 2 * 60 * 60 * 1000; // 2 hours
export const DEFAULT_MAX_RESUME_ATTEMPTS = 2;

/**
 * Build a concise prompt prefix injected when a task is automatically resumed after a 3847 restart.
 */
export function buildResumePromptPrefix({
  resumeAttempt = 1,
  maxResumeAttempts = DEFAULT_MAX_RESUME_ATTEMPTS,
  previousStatus = 'running',
  interruptedAt = null,
} = {}) {
  const prevLabel = previousStatus === 'queued' ? '排队中' : '执行中';
  const tsLabel = interruptedAt ? `（原登记时间：${new Date(interruptedAt).toLocaleString('zh-CN', { hour12: false })}）` : '';
  return [
    `【系统通知 · 服务重启自动续跑（第 ${resumeAttempt}/${maxResumeAttempts} 次恢复）】`,
    `- 本任务此前处于「${prevLabel}」状态，因「众生之门」3847 服务重启而被打断，现已由系统自动恢复续跑${tsLabel}。`,
    `- **请先检查磁盘已有修改、Git 状态或已生成的产物/测试结果**，直接承接已有进度继续完成，避免盲目从头覆盖已完成工作。`,
    '- 以下是原任务指令：',
    '',
  ].join('\n');
}

/**
 * Build a lightweight system notice appended to the original thread when a task resumes.
 */
export function buildResumeThreadNotice({
  botName = '',
  resumeAttempt = 1,
  maxResumeAttempts = DEFAULT_MAX_RESUME_ATTEMPTS,
  previousStatus = 'running',
  kind = 'chat',
} = {}) {
  const prevLabel = previousStatus === 'queued' ? '排队中' : '执行中';
  const kindLabel =
    kind === 'dispatch' ? '自动派单任务' : kind === 'handoff_callback' ? '自动接力回调任务' : '对话任务';
  const target = botName ? `@${botName} 的` : '';
  return `🔄 检测到 3847 服务重启，已自动恢复并续跑 ${target}${kindLabel}（原状态：${prevLabel} · 第 ${resumeAttempt}/${maxResumeAttempts} 次续跑）。`;
}

/**
 * Atomic-ish JSON persistence store for active (queued / running) workbench tasks.
 * Stored at `workbench/.data/active-runs.json` by default.
 */
export function createRunPersistenceStore({
  filePath,
  now = () => Date.now(),
  resumeWindowMs = DEFAULT_RESUME_WINDOW_MS,
  maxResumeAttempts = DEFAULT_MAX_RESUME_ATTEMPTS,
} = {}) {
  if (!filePath) {
    throw new Error('createRunPersistenceStore requires filePath');
  }

  function ensureParentDir() {
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  function readAllRaw() {
    try {
      if (!fs.existsSync(filePath)) return [];
      const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '').trim();
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed.filter((item) => item && typeof item.runId === 'string');
      if (parsed && Array.isArray(parsed.runs)) {
        return parsed.runs.filter((item) => item && typeof item.runId === 'string');
      }
      return [];
    } catch {
      return [];
    }
  }

  function writeAllRaw(runs) {
    ensureParentDir();
    const payload = JSON.stringify(
      {
        version: 1,
        updatedAt: now(),
        runs,
      },
      null,
      2
    );
    const tmpPath = `${filePath}.tmp`;
    try {
      fs.writeFileSync(tmpPath, payload, 'utf8');
      fs.renameSync(tmpPath, filePath);
    } catch {
      try {
        fs.writeFileSync(filePath, payload, 'utf8');
      } finally {
        if (fs.existsSync(tmpPath)) {
          try {
            fs.unlinkSync(tmpPath);
          } catch {
            // ignore cleanup error
          }
        }
      }
    }
  }

  function listRuns() {
    return readAllRaw();
  }

  function getRun(runId) {
    if (!runId) return null;
    return readAllRaw().find((r) => r.runId === runId) || null;
  }

  function upsertRun(record) {
    if (!record || !record.runId) return null;
    const runs = readAllRaw();
    const ts = now();
    const idx = runs.findIndex((r) => r.runId === record.runId);
    const existing = idx >= 0 ? runs[idx] : null;
    const nextRecord = {
      ...(existing || {}),
      ...record,
      runId: String(record.runId),
      status: record.status || existing?.status || 'queued',
      createdAt: Number.isFinite(Number(record.createdAt))
        ? Number(record.createdAt)
        : existing?.createdAt ?? ts,
      updatedAt: ts,
      resumeAttempts: Number.isFinite(Number(record.resumeAttempts))
        ? Math.max(0, Number(record.resumeAttempts))
        : existing?.resumeAttempts ?? 0,
      cancelled: Boolean(record.cancelled ?? existing?.cancelled ?? false),
    };
    if (idx >= 0) {
      runs[idx] = nextRecord;
    } else {
      runs.push(nextRecord);
    }
    writeAllRaw(runs);
    return nextRecord;
  }

  function markRunning(runId, patch = {}) {
    if (!runId) return null;
    const runs = readAllRaw();
    const idx = runs.findIndex((r) => r.runId === runId);
    if (idx < 0) return null;
    const ts = now();
    const updated = {
      ...runs[idx],
      ...patch,
      status: 'running',
      startedAt: runs[idx].startedAt || ts,
      updatedAt: ts,
    };
    runs[idx] = updated;
    writeAllRaw(runs);
    return updated;
  }

  function removeRun(runId) {
    if (!runId) return false;
    const runs = readAllRaw();
    const filtered = runs.filter((r) => r.runId !== runId);
    if (filtered.length === runs.length) return false;
    writeAllRaw(filtered);
    return true;
  }

  /**
   * Remove a run and any sibling child runs sharing the same parentRunId (e.g. multi-bot channel runs).
   */
  function removeByRunOrParent(runId) {
    if (!runId) return [];
    const runs = readAllRaw();
    const removed = [];
    const kept = [];
    for (const r of runs) {
      if (r.runId === runId || r.parentRunId === runId || r.runId.startsWith(`${runId}_`)) {
        removed.push(r);
      } else {
        kept.push(r);
      }
    }
    if (removed.length > 0) {
      writeAllRaw(kept);
    }
    return removed;
  }

  /**
   * Inspect persisted incomplete runs on server boot and partition them into:
   * - `resumable`: within window, not cancelled, and resumeAttempts < maxResumeAttempts
   *   (their resumeAttempts is incremented and status reset to 'queued' on disk)
   * - `exhausted`: resumeAttempts >= maxResumeAttempts (removed from disk; caller alerts @白游)
   * - `expired`: older than resumeWindowMs (removed from disk)
   * - `cancelled`: marked cancelled (removed from disk)
   */
  function planRecoveryOnStartup({
    windowMs = resumeWindowMs,
    maxAttempts = maxResumeAttempts,
  } = {}) {
    const rawRuns = readAllRaw();
    if (rawRuns.length === 0) {
      return { resumable: [], exhausted: [], expired: [], cancelled: [] };
    }

    const currentTs = now();
    const sorted = [...rawRuns].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));

    const resumable = [];
    const exhausted = [];
    const expired = [];
    const cancelled = [];

    for (const run of sorted) {
      if (run.cancelled) {
        cancelled.push(run);
        continue;
      }
      const createdAt = Number.isFinite(Number(run.createdAt)) ? Number(run.createdAt) : currentTs;
      if (windowMs > 0 && currentTs - createdAt > windowMs) {
        expired.push(run);
        continue;
      }
      const prevAttempts = Number.isFinite(Number(run.resumeAttempts)) ? Math.max(0, Number(run.resumeAttempts)) : 0;
      if (prevAttempts >= maxAttempts) {
        exhausted.push({
          ...run,
          previousStatus: run.status || 'running',
          resumeAttempts: prevAttempts,
        });
        continue;
      }
      const prepared = {
        ...run,
        previousStatus: run.status || 'running',
        status: 'queued',
        resumeAttempts: prevAttempts + 1,
        updatedAt: currentTs,
      };
      resumable.push(prepared);
    }

    // Persist only the resumable runs (with incremented resumeAttempts); drop cancelled/expired/exhausted
    writeAllRaw(resumable);
    return { resumable, exhausted, expired, cancelled };
  }

  return {
    filePath,
    resumeWindowMs,
    maxResumeAttempts,
    listRuns,
    getRun,
    upsertRun,
    markRunning,
    removeRun,
    removeByRunOrParent,
    planRecoveryOnStartup,
  };
}

/**
 * Coordinate startup recovery of interrupted tasks after a 3847 restart:
 * - Resumes valid queued/running tasks in original order (writing a lightweight thread notice).
 * - Circuit-breaks tasks that exceeded maxResumeAttempts and alerts @白游 via error diagnosis handoff.
 */
export function createStartupRecoveryCoordinator({
  runPersistenceStore,
  listBots,
  loadHistory,
  saveHistory,
  resumeChatTask,
  resumeDispatchTask,
  resumeHandoffCallback,
  handoffOrchestrator = null,
  warRoomKey = 'channel:dev-qa-room',
  orchestratorBotId = 'baiyou',
  now = () => Date.now(),
} = {}) {
  function appendHistoryEntries(entriesByKey) {
    const history = loadHistory();
    for (const [key, entry] of Object.entries(entriesByKey)) {
      if (!key || !entry) continue;
      if (!history[key]) history[key] = [];
      history[key].push(entry);
    }
    saveHistory(history);
  }

  function appendExhaustedSelfAlert(run, maxAttempts) {
    const ts = now();
    const iso = new Date(ts).toISOString();
    const orchestratorThreadKey = `bot:${orchestratorBotId}`;
    const excerpt = String(run.message || run.handoffPayload?.taskTitle || '').trim().slice(0, 300);
    const content = [
      `⚠️ **重启续跑熔断告警**：\`@${run.botName || run.botId}\` 的任务已连续自动续跑 ${run.resumeAttempts}/${maxAttempts} 次仍被打断，系统已停止自动续跑以防死循环。`,
      `- **任务 ID**：\`${run.runId}\`${run.chainId ? `（链路 \`${run.chainId}\`）` : ''}`,
      `- **原状态**：${run.previousStatus === 'queued' ? '排队中' : '执行中'}`,
      ...(excerpt ? [`- **任务摘要**：${excerpt}`] : []),
      '- **下一步**：请用户确认是否需要人工排查或重新下发指令。',
    ].join('\n');

    appendHistoryEntries({
      [warRoomKey]: {
        id: `msg_${ts}_wr_resume_fuse_${run.botId || 'bot'}`,
        role: 'assistant',
        botId: orchestratorBotId,
        botName: '系统 · 重启续跑熔断',
        botRole: `已达续跑上限（${run.resumeAttempts}/${maxAttempts} 次）`,
        engine: 'system',
        content,
        createdAt: iso,
      },
      [orchestratorThreadKey]: {
        id: `msg_${ts}_dm_resume_fuse_${run.botId || 'bot'}`,
        role: 'assistant',
        botId: orchestratorBotId,
        botName: '白游',
        botRole: `卡点提醒 · 重启续跑熔断（${run.resumeAttempts}/${maxAttempts} 次）`,
        engine: 'system',
        content,
        createdAt: iso,
      },
    });
  }

  async function recoverOnStartup() {
    const maxAttempts = runPersistenceStore.maxResumeAttempts || DEFAULT_MAX_RESUME_ATTEMPTS;
    const plan = runPersistenceStore.planRecoveryOnStartup();
    const allBots = listBots();
    const botMap = new Map(allBots.map((b) => [b.id, b]));

    const resumedRunIds = [];
    const exhaustedRunIds = [];
    const promises = [];

    // 1. Handle tasks that exceeded maxResumeAttempts -> circuit break & notify @白游
    for (const run of plan.exhausted) {
      exhaustedRunIds.push(run.runId);
      const sourceBot = botMap.get(run.botId);
      const excerpt = String(run.message || '').trim().slice(0, 500);
      const fuseDetail = [
        `⚠️ **重启自动续跑熔断**：任务 \`${run.runId}\` 在 3847 服务重启后已连续自动续跑 ${run.resumeAttempts}/${maxAttempts} 次仍未完成（上次中断前状态：${run.previousStatus === 'queued' ? '排队中' : '执行中'}），已触发防死循环熔断并停止继续自动续跑。`,
        excerpt ? `\n原任务指令摘要：\n${excerpt}` : '',
      ]
        .filter(Boolean)
        .join('\n');

      if (handoffOrchestrator && sourceBot && sourceBot.id !== orchestratorBotId) {
        const p = Promise.resolve(
          handoffOrchestrator.handleTaskCompletion({
            runId: `${run.runId}_resume_fuse_${now()}`,
            sourceBot,
            result: {
              exitCode: 1,
              content: fuseDetail,
              durationMs: 0,
            },
            tailLogs: [
              {
                stream: 'system',
                text: `[resume-circuit-breaker] runId=${run.runId} resumeAttempts=${run.resumeAttempts}/${maxAttempts} previousStatus=${run.previousStatus}`,
              },
            ],
            taskPrompt: run.message || '',
            handoffDepth: Number(run.chainHop || 0),
            chainId: run.chainId || undefined,
            attachments: Array.isArray(run.attachments) ? run.attachments : [],
            autonomy: run.autonomy || 'medium',
            includeContext: run.includeContext !== false,
            model: run.model || undefined,
          })
        ).catch((err) => {
          console.error('[recovery] notify orchestrator for exhausted run failed:', err);
        });
        promises.push(p);
      } else {
        appendExhaustedSelfAlert(run, maxAttempts);
      }
    }

    // 2. Resume valid interrupted tasks in original chronological order
    for (const run of plan.resumable) {
      const targetBot = botMap.get(run.botId);
      if (!targetBot && run.kind !== 'handoff_callback') {
        runPersistenceStore.removeRun(run.runId);
        continue;
      }

      const ts = now();
      const noticeText = buildResumeThreadNotice({
        botName: targetBot?.name || run.botName || run.botId,
        resumeAttempt: run.resumeAttempts,
        maxResumeAttempts: maxAttempts,
        previousStatus: run.previousStatus,
        kind: run.kind,
      });

      if (run.threadKey) {
        appendHistoryEntries({
          [run.threadKey]: {
            id: `msg_${ts}_resume_${run.botId || 'bot'}_${Math.random().toString(36).slice(2, 5)}`,
            role: 'assistant',
            botId: targetBot?.id || run.botId || orchestratorBotId,
            botName: `${targetBot?.name || run.botName || '系统'} · 重启续跑`,
            botRole: `自动恢复（第 ${run.resumeAttempts}/${maxAttempts} 次）`,
            engine: 'system',
            content: noticeText,
            createdAt: new Date(ts).toISOString(),
          },
        });
      }

      resumedRunIds.push(run.runId);

      if (run.kind === 'dispatch' && typeof resumeDispatchTask === 'function') {
        const res = resumeDispatchTask(run, { maxResumeAttempts: maxAttempts });
        if (res && typeof res.then === 'function') {
          promises.push(res.catch((err) => console.error('[recovery] resumeDispatchTask failed:', err)));
        }
      } else if (run.kind === 'handoff_callback' && typeof resumeHandoffCallback === 'function') {
        const res = resumeHandoffCallback(run, { maxResumeAttempts: maxAttempts });
        if (res && typeof res.then === 'function') {
          promises.push(res.catch((err) => console.error('[recovery] resumeHandoffCallback failed:', err)));
        }
      } else if (typeof resumeChatTask === 'function') {
        const res = resumeChatTask(run, { maxResumeAttempts: maxAttempts });
        if (res && typeof res.then === 'function') {
          promises.push(res.catch((err) => console.error('[recovery] resumeChatTask failed:', err)));
        }
      }
    }

    return {
      resumableCount: resumedRunIds.length,
      exhaustedCount: exhaustedRunIds.length,
      expiredCount: plan.expired.length,
      cancelledCount: plan.cancelled.length,
      resumedRunIds,
      exhaustedRunIds,
      waitForAll: () => Promise.allSettled(promises),
    };
  }

  return {
    recoverOnStartup,
  };
}
