import fs from 'node:fs';
import path from 'node:path';

export const SCOREBOARD_BASE_SCORE = 100;
export const SCOREBOARD_RECOVERY_BONUS = 2;
export const SCOREBOARD_PRAISE_BONUS = 3;
export const SCOREBOARD_SEVERITY_PENALTIES = {
  P0: -10,
  P1: -5,
  P2: -2,
};

export const EXCLUDED_SCOREBOARD_BOT_IDS = new Set(['baiyou']);
export const CORE_MEMBER_ORDER = ['kali', 'wuxian', 'luye', 'laojun'];

const MAX_STORED_TASK_RUNS = 300;

export function createInitialScoreboardData(nowIso = '2026-12-09T14:40:00.000+08:00') {
  return {
    version: 1,
    baseScore: SCOREBOARD_BASE_SCORE,
    updatedAt: nowIso,
    incidents: [
      {
        id: 'inc_20261209_wuxian_01',
        botId: 'wuxian',
        date: '2026-12-09',
        severity: 'P0',
        penalty: -10,
        title: 'PR #5465 漏改 线上环境 独有面板、平台C降级缺失及视觉未对齐',
        description:
          'PR #5465 漏改 线上环境 独有 <AgentRuntimeSettings> 预算面板及生图预算拦截；平台C ai-titles 无关联任务未降级抛 500；「我的发布」页面未对齐全站视觉规范。',
        rootCause: '同步改造时未全量排查 线上环境 独有前端组件及空任务兜底路径，未对照全站视觉规范逐页核验。',
        status: 'open',
        recoveryPoints: 0,
        reviewNote: '',
        createdAt: '2026-12-09T14:35:00.000+08:00',
        resolvedAt: null,
      },
      {
        id: 'inc_20261209_luye_01',
        botId: 'luye',
        date: '2026-12-09',
        severity: 'P0',
        penalty: -10,
        title: '线上环境 线上验收存在 3 处关键测试盲区',
        description:
          '线上环境 线上验收存在 3 处盲区：① 未实点高/低价路线与同步库存核对数值变化；② 漏审「我的发布」整体视觉规范割裂；③ 跨页防闪权漏测「资质中心」与多标签直入。',
        rootCause: '回归验收偏重主路径冒烟，缺少交互态数值核验、全站视觉规范比对及多标签直入边界场景覆盖。',
        status: 'open',
        recoveryPoints: 0,
        reviewNote: '',
        createdAt: '2026-12-09T14:36:00.000+08:00',
        resolvedAt: null,
      },
      {
        id: 'inc_20261209_baiyou_01',
        botId: 'baiyou',
        date: '2026-12-09',
        severity: 'P1',
        penalty: -5,
        title: '审核放行与派单漏查 线上环境 独有面板与整页视觉规范',
        description: '审核放行与派单时漏查 线上环境 独有前端面板与整页视觉规范。',
        rootCause: '派单验收标准（DoD）未强制列出 线上环境 独有组件清单与跨页视觉一致性核查项。',
        status: 'resolved',
        recoveryPoints: SCOREBOARD_RECOVERY_BONUS,
        reviewNote: '已完成根因复盘并写入 agents/baiyou/MEMORY.md，后续派单与放行强制覆盖 线上环境 独有面板与全站视觉规范。',
        createdAt: '2026-12-09T14:37:00.000+08:00',
        resolvedAt: '2026-12-09T14:39:00.000+08:00',
      },
    ],
    adjustments: [],
    taskRuns: [],
  };
}

export function getScoreTier(score) {
  if (score >= 90) return 'green';
  if (score >= 75) return 'amber';
  return 'red';
}

export function extractTaskTitleFromPrompt(rawText = '', fallback = '常规任务') {
  const text = String(rawText || '').trim();
  if (!text) return fallback;

  // Prefer explicit [派单 · xxx] header
  const dispatchMatch = text.match(/\[派单\s*[·:：\-]\s*([^\]\r\n]+)\]/);
  if (dispatchMatch && dispatchMatch[1]) {
    return dispatchMatch[1].trim().slice(0, 64);
  }

  // Strip leading system/dispatch wrapper lines
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(
      (l) =>
        l &&
        !l.startsWith('【来自') &&
        !l.startsWith('【系统通知') &&
        !l.startsWith('[附带文件:') &&
        !l.startsWith('```') &&
        !l.startsWith('---')
    );

  const first = (lines[0] || fallback)
    .replace(/^[-*#>\s]+/, '')
    .replace(/^(目标|执行人)\s*[:：]\s*/, '')
    .trim();

  if (!first) return fallback;
  return first.length > 64 ? `${first.slice(0, 63)}…` : first;
}

function normalizeSeverity(severity) {
  const upper = String(severity || 'P1').trim().toUpperCase();
  if (upper === 'P0' || upper === 'P1' || upper === 'P2') return upper;
  return 'P1';
}

function normalizePenalty(severity, customPenalty) {
  if (Number.isFinite(Number(customPenalty)) && Number(customPenalty) !== 0) {
    const n = Math.round(Number(customPenalty));
    return n > 0 ? -n : n;
  }
  return SCOREBOARD_SEVERITY_PENALTIES[normalizeSeverity(severity)] ?? -5;
}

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

function extractHistoricalTasksFromHistory(historyData) {
  if (!historyData || typeof historyData !== 'object') return [];
  const tasks = [];

  for (const [threadKey, messages] of Object.entries(historyData)) {
    if (!Array.isArray(messages) || !threadKey.startsWith('bot:')) continue;
    const threadBotId = threadKey.slice(4);

    for (let i = 0; i < messages.length; i += 1) {
      const msg = messages[i];
      if (!msg || msg.role !== 'assistant') continue;
      const botId = String(msg.botId || threadBotId || '').trim();
      if (!botId) continue;
      const durationMs = Number(msg.durationMs);
      if (!Number.isFinite(durationMs) || durationMs <= 0) continue;

      // Look back for the nearest user prompt in this thread
      let promptText = '';
      let fromBot = null;
      for (let j = i - 1; j >= Math.max(0, i - 3); j -= 1) {
        const prev = messages[j];
        if (prev && prev.role === 'user') {
          promptText = prev.content || '';
          fromBot = prev.fromBot || null;
          break;
        }
      }

      const isDispatch = Boolean(fromBot) || promptText.includes('[派单');
      const taskTitle = extractTaskTitleFromPrompt(
        promptText,
        isDispatch ? '自动派单任务' : '对话任务'
      );
      const finishedAt = msg.createdAt || new Date().toISOString();
      const finishedMs = Date.parse(finishedAt);
      const startedAt = Number.isFinite(finishedMs)
        ? new Date(Math.max(0, finishedMs - durationMs)).toISOString()
        : finishedAt;

      tasks.push({
        id: msg.id || `hist_${botId}_${finishedAt}`,
        runId: null,
        botId,
        taskTitle,
        source: isDispatch ? 'dispatch' : 'chat',
        fromBot,
        engine: msg.engine || 'agy',
        startedAt,
        finishedAt,
        durationMs: Math.round(durationMs),
        exitCode: Number.isFinite(Number(msg.exitCode)) ? Number(msg.exitCode) : 0,
        status: Number(msg.exitCode ?? 0) === 0 ? 'success' : 'failed',
      });
    }
  }

  return tasks;
}

export function createScoreboardStore({
  filePath,
  historyFilePath = null,
  now = () => Date.now(),
} = {}) {
  if (!filePath) {
    throw new Error('createScoreboardStore requires filePath');
  }

  function ensureInitialized() {
    const existing = readJsonSafe(filePath);
    if (existing && typeof existing === 'object' && Array.isArray(existing.incidents)) {
      return {
        version: existing.version || 1,
        baseScore: Number.isFinite(Number(existing.baseScore))
          ? Number(existing.baseScore)
          : SCOREBOARD_BASE_SCORE,
        updatedAt: existing.updatedAt || new Date(now()).toISOString(),
        incidents: existing.incidents,
        adjustments: Array.isArray(existing.adjustments) ? existing.adjustments : [],
        taskRuns: Array.isArray(existing.taskRuns) ? existing.taskRuns : [],
      };
    }
    const initial = createInitialScoreboardData(new Date(now()).toISOString());
    writeJsonAtomic(filePath, initial);
    return initial;
  }

  function saveState(state) {
    const next = {
      ...state,
      updatedAt: new Date(now()).toISOString(),
    };
    writeJsonAtomic(filePath, next);
    return next;
  }

  function recordTaskRun({
    runId = null,
    botId,
    taskTitle = '',
    prompt = '',
    source = 'chat',
    fromBot = null,
    engine = 'agy',
    startedAt = null,
    finishedAt = null,
    durationMs = 0,
    exitCode = 0,
  } = {}) {
    const cleanBotId = String(botId || '').trim();
    if (!cleanBotId) return null;

    const state = ensureInitialized();
    const endMs = finishedAt ? Date.parse(finishedAt) : now();
    const validEndMs = Number.isFinite(endMs) ? endMs : now();
    const safeDuration = Math.max(0, Math.round(Number(durationMs) || 0));
    const startIso = startedAt
      ? new Date(startedAt).toISOString()
      : new Date(Math.max(0, validEndMs - safeDuration)).toISOString();
    const endIso = new Date(validEndMs).toISOString();

    const entry = {
      id: `task_${validEndMs}_${Math.random().toString(36).slice(2, 6)}`,
      runId: runId ? String(runId) : null,
      botId: cleanBotId,
      taskTitle:
        String(taskTitle || '').trim() ||
        extractTaskTitleFromPrompt(prompt, source === 'dispatch' ? '自动派单任务' : '对话任务'),
      source: String(source || 'chat'),
      fromBot: fromBot ? String(fromBot) : null,
      engine: String(engine || 'agy'),
      startedAt: startIso,
      finishedAt: endIso,
      durationMs: safeDuration,
      exitCode: Number.isFinite(Number(exitCode)) ? Number(exitCode) : 0,
      status: Number(exitCode ?? 0) === 0 ? 'success' : 'failed',
    };

    const existingIdx = entry.runId
      ? state.taskRuns.findIndex((t) => t.runId && t.runId === entry.runId)
      : -1;
    if (existingIdx >= 0) {
      state.taskRuns[existingIdx] = entry;
    } else {
      state.taskRuns.push(entry);
    }

    if (state.taskRuns.length > MAX_STORED_TASK_RUNS) {
      state.taskRuns = state.taskRuns.slice(-MAX_STORED_TASK_RUNS);
    }

    saveState(state);
    return entry;
  }

  function addIncident({
    botId,
    date,
    severity = 'P1',
    penalty,
    title = '',
    description = '',
    rootCause = '',
    reviewNote = '',
    status = 'open',
  } = {}) {
    const cleanBotId = String(botId || '').trim();
    if (!cleanBotId) {
      throw new Error('缺少成员 botId');
    }
    const cleanTitle = String(title || '').trim();
    const cleanDesc = String(description || '').trim();
    if (!cleanTitle && !cleanDesc) {
      throw new Error('请填写错题标题或问题描述');
    }

    const state = ensureInitialized();
    const nowIso = new Date(now()).toISOString();
    const normSeverity = normalizeSeverity(severity);
    const normPenalty = normalizePenalty(normSeverity, penalty);
    const isResolved = status === 'resolved';

    const incident = {
      id: `inc_${now()}_${Math.random().toString(36).slice(2, 6)}`,
      botId: cleanBotId,
      date: String(date || nowIso.slice(0, 10)).trim(),
      severity: normSeverity,
      penalty: normPenalty,
      title: cleanTitle || cleanDesc.slice(0, 48),
      description: cleanDesc || cleanTitle,
      rootCause: String(rootCause || '').trim(),
      status: isResolved ? 'resolved' : 'open',
      recoveryPoints: isResolved ? SCOREBOARD_RECOVERY_BONUS : 0,
      reviewNote: String(reviewNote || '').trim(),
      createdAt: nowIso,
      resolvedAt: isResolved ? nowIso : null,
    };

    state.incidents.unshift(incident);
    saveState(state);
    return incident;
  }

  function updateIncident(id, patch = {}) {
    const cleanId = String(id || '').trim();
    if (!cleanId) {
      throw new Error('缺少错题 ID');
    }

    const state = ensureInitialized();
    const idx = state.incidents.findIndex((item) => item.id === cleanId);
    if (idx < 0) {
      return null;
    }

    const current = state.incidents[idx];
    const nowIso = new Date(now()).toISOString();
    const nextSeverity =
      patch.severity !== undefined ? normalizeSeverity(patch.severity) : current.severity;
    const nextPenalty =
      patch.penalty !== undefined
        ? normalizePenalty(nextSeverity, patch.penalty)
        : patch.severity !== undefined
        ? SCOREBOARD_SEVERITY_PENALTIES[nextSeverity]
        : current.penalty;

    let nextStatus = current.status;
    let nextRecovery = Number(current.recoveryPoints || 0);
    let nextResolvedAt = current.resolvedAt || null;

    if (patch.status === 'resolved') {
      nextStatus = 'resolved';
      nextRecovery = Number.isFinite(Number(patch.recoveryPoints))
        ? Math.max(0, Math.round(Number(patch.recoveryPoints)))
        : SCOREBOARD_RECOVERY_BONUS;
      nextResolvedAt = current.resolvedAt || nowIso;
    } else if (patch.status === 'open') {
      nextStatus = 'open';
      nextRecovery = 0;
      nextResolvedAt = null;
    }

    const updated = {
      ...current,
      severity: nextSeverity,
      penalty: nextPenalty,
      title: patch.title !== undefined ? String(patch.title).trim() || current.title : current.title,
      description:
        patch.description !== undefined
          ? String(patch.description).trim() || current.description
          : current.description,
      rootCause:
        patch.rootCause !== undefined ? String(patch.rootCause).trim() : current.rootCause,
      reviewNote:
        patch.reviewNote !== undefined ? String(patch.reviewNote).trim() : current.reviewNote,
      status: nextStatus,
      recoveryPoints: nextRecovery,
      resolvedAt: nextResolvedAt,
    };

    state.incidents[idx] = updated;
    saveState(state);
    return updated;
  }

  function deleteIncident(id) {
    const cleanId = String(id || '').trim();
    if (!cleanId) return false;
    const state = ensureInitialized();
    const before = state.incidents.length;
    state.incidents = state.incidents.filter((item) => item.id !== cleanId);
    if (state.incidents.length === before) return false;
    saveState(state);
    return true;
  }

  function buildSnapshot({ bots = [] } = {}) {
    const state = ensureInitialized();
    const historyData = historyFilePath ? readJsonSafe(historyFilePath) : null;
    const historicalTasks = extractHistoricalTasksFromHistory(historyData);

    // Merge real-time recorded taskRuns with historical tasks from history.json (deduping overlapping finishes)
    const mergedTasks = [...state.taskRuns];
    for (const hTask of historicalTasks) {
      const hTime = Date.parse(hTask.finishedAt || '');
      const isDuplicate = state.taskRuns.some((rt) => {
        if (rt.botId !== hTask.botId) return false;
        const rtTime = Date.parse(rt.finishedAt || '');
        if (!Number.isFinite(hTime) || !Number.isFinite(rtTime)) return false;
        return Math.abs(rtTime - hTime) < 3500 && Math.abs((rt.durationMs || 0) - (hTask.durationMs || 0)) < 2500;
      });
      if (!isDuplicate) {
        mergedTasks.push(hTask);
      }
    }

    mergedTasks.sort((a, b) => {
      const ta = Date.parse(a.finishedAt || a.startedAt || '') || 0;
      const tb = Date.parse(b.finishedAt || b.startedAt || '') || 0;
      return tb - ta;
    });

    const botMap = new Map();
    for (const b of bots) {
      if (b && b.id) botMap.set(b.id, b);
    }

    const memberIds = [];
    for (const id of CORE_MEMBER_ORDER) {
      if (!EXCLUDED_SCOREBOARD_BOT_IDS.has(id) && !memberIds.includes(id)) {
        memberIds.push(id);
      }
    }
    for (const b of bots) {
      if (b?.id && !EXCLUDED_SCOREBOARD_BOT_IDS.has(b.id) && !memberIds.includes(b.id)) {
        memberIds.push(b.id);
      }
    }

    const scoredTasks = mergedTasks.filter((t) => !EXCLUDED_SCOREBOARD_BOT_IDS.has(t.botId));
    const scoredIncidents = state.incidents.filter(
      (inc) => !EXCLUDED_SCOREBOARD_BOT_IDS.has(inc.botId)
    );

    const members = memberIds.map((botId) => {
      const botMeta = botMap.get(botId);
      const memberIncidents = scoredIncidents
        .filter((inc) => inc.botId === botId)
        .sort((a, b) => {
          const dCmp = String(b.date || '').localeCompare(String(a.date || ''));
          if (dCmp !== 0) return dCmp;
          return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
        });

      const memberAdjustments = state.adjustments.filter((adj) => adj.botId === botId);
      const memberTasks = scoredTasks.filter((t) => t.botId === botId);

      const penaltySum = memberIncidents.reduce((sum, inc) => sum + Number(inc.penalty || 0), 0);
      const recoverySum = memberIncidents.reduce(
        (sum, inc) => sum + (inc.status === 'resolved' ? Number(inc.recoveryPoints || 0) : 0),
        0
      );
      const adjustmentSum = memberAdjustments.reduce(
        (sum, adj) => sum + Number(adj.points || 0),
        0
      );
      const score = Math.max(0, state.baseScore + penaltySum + recoverySum + adjustmentSum);

      const validDurations = memberTasks
        .map((t) => Number(t.durationMs))
        .filter((ms) => Number.isFinite(ms) && ms > 0);
      const avgDurationMs =
        validDurations.length > 0
          ? Math.round(validDurations.reduce((a, b) => a + b, 0) / validDurations.length)
          : null;
      const lastDurationMs = validDurations.length > 0 ? validDurations[0] : null;
      const openIncidentCount = memberIncidents.filter((inc) => inc.status !== 'resolved').length;

      return {
        botId,
        name: botMeta?.name || botId,
        role: botMeta?.role || '',
        group: botMeta?.group || '',
        avatar: botMeta?.avatar || botId.slice(0, 1),
        avatarImage: botMeta?.avatarImage || undefined,
        score,
        tier: getScoreTier(score),
        taskCount: memberTasks.length,
        avgDurationMs,
        lastDurationMs,
        incidentCount: memberIncidents.length,
        openIncidentCount,
        recentTasks: memberTasks.slice(0, 30),
        incidents: memberIncidents,
      };
    });

    const sortedIncidents = [...scoredIncidents].sort((a, b) => {
      const dCmp = String(b.date || '').localeCompare(String(a.date || ''));
      if (dCmp !== 0) return dCmp;
      return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
    });

    return {
      baseScore: state.baseScore,
      updatedAt: state.updatedAt,
      rules: {
        baseScore: SCOREBOARD_BASE_SCORE,
        penalties: SCOREBOARD_SEVERITY_PENALTIES,
        recoveryBonus: SCOREBOARD_RECOVERY_BONUS,
        praiseBonus: SCOREBOARD_PRAISE_BONUS,
      },
      summary: {
        averageScore:
          members.length > 0
            ? Math.round((members.reduce((s, m) => s + m.score, 0) / members.length) * 10) / 10
            : SCOREBOARD_BASE_SCORE,
        totalTasks: scoredTasks.length,
        totalIncidents: sortedIncidents.length,
        openIncidents: sortedIncidents.filter((i) => i.status !== 'resolved').length,
      },
      members,
      incidents: sortedIncidents,
      recentTasks: scoredTasks.slice(0, 60),
    };
  }

  return {
    ensureInitialized,
    recordTaskRun,
    addIncident,
    updateIncident,
    deleteIncident,
    buildSnapshot,
  };
}
