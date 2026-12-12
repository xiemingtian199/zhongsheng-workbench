import express from 'express';
import cors from 'cors';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  buildAgyCliInvocation,
  buildCodexExtraWriteDirFlags,
  DEFAULT_AGY_MODEL,
  extractDispatchesFromReply,
  resolveDispatchAttachments,
} from './dispatch.mjs';
import {
  createHandoffOrchestrator,
  DEFAULT_MAX_HANDOFF_DEPTH,
} from './handoff.mjs';
import {
  createBotExecutionQueue,
  releaseBotRunState,
} from './botQueue.mjs';
import {
  buildResumePromptPrefix,
  createRunPersistenceStore,
  createStartupRecoveryCoordinator,
  DEFAULT_MAX_RESUME_ATTEMPTS,
} from './runPersistence.mjs';
import {
  loadTtsConfig,
  maskSecret,
  normalizeReferenceAudio,
  planBotSpeech,
  saveTtsConfig,
  streamBotSpeechToResponse,
  synthesizeBotSpeech,
  uploadVoiceToSiliconFlow,
} from './tts.mjs';
import { createScoreboardStore } from './scoreboard.mjs';
import {
  createMuseVideoTask,
  loadMuseConfig,
  loadProvidersConfig,
  queryMuseVideoTask,
  resolveApiProvider,
  runOpenAiCompatAgent,
  saveMuseConfig,
  saveProvidersConfig,
  serializeMuseConfig,
  serializeProvidersConfig,
} from './providers.mjs';
import { createTaskLinesStore } from './taskLines.mjs';
import {
  getDefaultAllowedImageRoots,
  resolveAllowedLocalImage,
} from './localImage.mjs';
import {
  applyNonInteractiveEnv,
  createProcessStallGuard,
  STALL_EXIT_CODE,
  terminateProcessTree,
} from './processGuard.mjs';
import { listReportFiles } from './reports.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WORKBENCH_DIR = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(WORKBENCH_DIR, '..');
const AGENTS_DIR = path.join(REPO_ROOT, 'agents');
const DATA_DIR = process.env.WORKBENCH_DATA_DIR
  ? path.resolve(process.env.WORKBENCH_DATA_DIR)
  : path.join(WORKBENCH_DIR, '.data');
const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
const REPORTS_DIR = path.join(REPO_ROOT, 'docs', 'reports');
const DATA_REPORTS_DIR = path.join(DATA_DIR, 'reports');
const TTS_CACHE_DIR = path.join(DATA_DIR, 'tts-cache');
const TTS_CONFIG_FILE = path.join(DATA_DIR, 'tts-config.json');
const PROVIDERS_CONFIG_FILE = path.join(DATA_DIR, 'api-providers.json');
const MUSE_CONFIG_FILE = path.join(DATA_DIR, 'muse-config.json');
const USER_VOICE_ID = 'dongdong';
const USER_VOICE_DIR = path.join(DATA_DIR, 'user-voice');
const HISTORY_FILE = path.join(DATA_DIR, 'history.json');
const CODEX_FORKS_FILE = path.join(DATA_DIR, 'codex-forks.json');
const WATCHDOG_STATE_FILE = path.join(DATA_DIR, 'xuanli-watchdog.json');
const ACTIVE_RUNS_FILE = path.join(DATA_DIR, 'active-runs.json');
const SCOREBOARD_FILE = path.join(DATA_DIR, 'scoreboard.json');
const TASK_LINES_FILE = path.join(DATA_DIR, 'task-lines.json');
const ACKED_ACTIONS_FILE = path.join(DATA_DIR, 'acked-actions.json');
const DIST_DIR = path.join(WORKBENCH_DIR, 'dist');
const PORT = Number(process.env.PORT || 3847);

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOADS_DIR, { recursive: true });
fs.mkdirSync(REPORTS_DIR, { recursive: true });
fs.mkdirSync(DATA_REPORTS_DIR, { recursive: true });
fs.mkdirSync(TTS_CACHE_DIR, { recursive: true });

const scoreboardStore = createScoreboardStore({
  filePath: SCOREBOARD_FILE,
  historyFilePath: HISTORY_FILE,
});
scoreboardStore.ensureInitialized();

const taskLinesStore = createTaskLinesStore({
  filePath: TASK_LINES_FILE,
  historyFilePath: HISTORY_FILE,
  ackedActionsFilePath: ACKED_ACTIONS_FILE,
});
let taskLinesBootstrapped = false;
function ensureTaskLinesReady() {
  if (taskLinesBootstrapped) return;
  taskLinesBootstrapped = true;
  try {
    taskLinesStore.ensureInitialized(listBots());
  } catch (err) {
    console.error('[task-lines] init failed:', err);
  }
}

const app = express();
app.use(cors());
app.use((req, res, next) => {
  const acceptEncoding = String(req.headers['accept-encoding'] || '');
  if (!/\bgzip\b/i.test(acceptEncoding)) return next();
  const origJson = res.json.bind(res);
  res.json = (body) => {
    try {
      const jsonStr = JSON.stringify(body);
      if (jsonStr && jsonStr.length > 1024) {
        const gz = zlib.gzipSync(Buffer.from(jsonStr, 'utf8'), { level: 6 });
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Vary', 'Accept-Encoding');
        res.setHeader('Content-Length', String(gz.length));
        return res.status(res.statusCode || 200).send(gz);
      }
    } catch {
      // fall back to uncompressed json
    }
    return origJson(body);
  };
  return next();
});
app.use(express.json({ limit: '50mb' }));
const DOWNLOADABLE_REPORT_EXT_RE =
  /\.(?:md|markdown|txt|sql|json|csv|tsv|log|ya?ml|xml|pdf|zip|7z|tar|gz|xlsx?|docx?|pptx?)$/i;

function buildContentDispositionAttachment(filename) {
  const safeBase = path.basename(String(filename || 'download'));
  const asciiFallback = safeBase.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(safeBase).replace(/['()]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

function createStaticDownloadMiddleware(
  rootDir,
  { maxAge, autoAttachDocuments = false, markReportFile = false } = {}
) {
  return (req, res, next) => {
    const forceDownload = req.query?.download === '1' || req.query?.download === 'true';
    const forceInline = req.query?.inline === '1' || req.query?.inline === 'true';
    res.locals._forceDownload = forceDownload;
    res.locals._forceInline = forceInline;
    return express.static(rootDir, {
      ...(maxAge ? { maxAge } : {}),
      setHeaders: (staticRes, filePath) => {
        if (markReportFile) {
          staticRes.setHeader('X-Workbench-Report-File', '1');
        }
        const shouldAttach =
          staticRes.locals?._forceDownload ||
          (autoAttachDocuments && !staticRes.locals?._forceInline && DOWNLOADABLE_REPORT_EXT_RE.test(filePath));
        if (shouldAttach) {
          staticRes.setHeader('Content-Disposition', buildContentDispositionAttachment(filePath));
          staticRes.setHeader('X-Content-Type-Options', 'nosniff');
        }
      },
    })(req, res, next);
  };
}

function escapeHtmlBasic(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderReportNotFoundHtml(reqPath) {
  const safePath = escapeHtmlBasic(reqPath || '/reports/');
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>报告未找到 · 404</title>
  <style>
    body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; background: #0f141d; color: #e5e7eb; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; padding: 20px; box-sizing: border-box; }
    .card { max-width: 440px; width: 100%; background: rgba(24, 30, 44, 0.96); border: 1px solid rgba(255, 255, 255, 0.12); border-radius: 12px; padding: 24px; text-align: center; }
    h1 { margin: 0 0 10px; font-size: 18px; color: #f9fafb; }
    p { margin: 0 0 8px; font-size: 13px; line-height: 1.6; color: #9ca3af; word-break: break-all; }
    code { display: inline-block; margin-top: 6px; padding: 4px 8px; border-radius: 6px; background: rgba(255, 255, 255, 0.06); color: #fca5a5; font-size: 12px; }
  </style>
</head>
<body>
  <div class="card">
    <h1>报告文件不存在 (404)</h1>
    <p>该报告尚未生成、已被移除或路径有误，未能加载正文。</p>
    <code>${safePath}</code>
  </div>
</body>
</html>`;
}

app.use('/uploads', createStaticDownloadMiddleware(UPLOADS_DIR, { maxAge: '7d', autoAttachDocuments: false }));
app.use('/reports', createStaticDownloadMiddleware(DATA_REPORTS_DIR, { autoAttachDocuments: true, markReportFile: true }));
app.use('/reports', createStaticDownloadMiddleware(REPORTS_DIR, { autoAttachDocuments: true, markReportFile: true }));
app.use('/tts-cache', express.static(TTS_CACHE_DIR, { maxAge: '7d' }));

function resolveBinary(name) {
  const userProfile = process.env.USERPROFILE || '';
  const localAppData = process.env.LOCALAPPDATA || '';
  const candidates =
    name === 'agy'
      ? [path.join(localAppData, 'agy', 'bin', 'agy.exe')]
      : name === 'codex'
      ? [
          path.join(localAppData, 'Programs', 'OpenAI', 'Codex', 'bin', 'codex.exe'),
          path.join(process.env.APPDATA || '', 'npm', 'codex.cmd'),
        ]
      : [
          path.join(userProfile, 'bin', 'droid.exe'),
          path.join(userProfile, '.local', 'bin', 'droid.exe'),
          path.join(userProfile, '.factory', 'bin', 'droid.exe'),
        ];

  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  try {
    const out = execFileSync('where.exe', [name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const first = out.split(/\r?\n/).find((l) => l.trim());
    if (first) return first.trim();
  } catch {
    // ignore
  }
  return null;
}

function getNetworkUrls() {
  const ifaces = os.networkInterfaces();
  let lanIp = null;
  let easytierIp = null;
  let tailscaleIp = null;

  for (const [name, list] of Object.entries(ifaces)) {
    if (!list) continue;
    for (const info of list) {
      if (info.family !== 'IPv4' || info.internal) continue;
      const ip = info.address;
      const lower = name.toLowerCase();
      if (lower.includes('tailscale') || ip.startsWith('100.')) {
        if (!tailscaleIp) tailscaleIp = ip;
      } else if (lower.includes('et_') || ip.startsWith('10.144.')) {
        if (!easytierIp) easytierIp = ip;
      } else if (
        !lower.includes('vethernet') &&
        !lower.includes('meta') &&
        (ip.startsWith('192.168.') || ip.startsWith('10.') || ip.startsWith('172.'))
      ) {
        if (!lanIp || (ip.startsWith('192.168.') && !lanIp.startsWith('192.168.'))) {
          lanIp = ip;
        }
      }
    }
  }

  return {
    local: `http://127.0.0.1:${PORT}`,
    lan: lanIp ? `http://${lanIp}:${PORT}` : null,
    easytier: easytierIp ? `http://${easytierIp}:${PORT}` : null,
    tailscale: tailscaleIp ? `http://${tailscaleIp}:${PORT}` : null,
  };
}

function safeRead(filePath, fallback = '') {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return fallback;
  }
}

function loadHistory() {
  try {
    if (fs.existsSync(HISTORY_FILE)) {
      return JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8'));
    }
  } catch {
    // ignore
  }
  return {};
}

let historyVersionSeq = 0;

function getHistoryVersion() {
  try {
    if (fs.existsSync(HISTORY_FILE)) {
      const st = fs.statSync(HISTORY_FILE);
      return `${Math.trunc(st.mtimeMs)}_${st.size}_${historyVersionSeq}`;
    }
  } catch {}
  return `0_0_${historyVersionSeq}`;
}

function saveHistory(history) {
  fs.writeFileSync(HISTORY_FILE, JSON.stringify(history, null, 2), 'utf8');
  historyVersionSeq += 1;
  try {
    taskLinesBootstrapped = true;
    taskLinesStore.syncFromHistory(history, listBots());
  } catch (err) {
    console.error('[task-lines] sync failed:', err);
  }
}

function loadCodexForks() {
  try {
    if (fs.existsSync(CODEX_FORKS_FILE)) {
      return JSON.parse(fs.readFileSync(CODEX_FORKS_FILE, 'utf8'));
    }
  } catch {}
  return {};
}

function saveCodexForks(forks) {
  fs.writeFileSync(CODEX_FORKS_FILE, JSON.stringify(forks, null, 2), 'utf8');
}

const DEFAULT_BOT_META = {
  builder: {
    name: '主力开发',
    handle: '主力开发',
    role: '功能实现与代码修复',
    group: '研发工程',
    defaultEngine: 'droid',
    avatar: '开',
    avatarImage: '/avatars/builder.svg',
    accent: 'emerald',
    pinned: true,
  },
  reviewer: {
    name: '审查验收',
    handle: '审查验收',
    role: '独立审查与运行态验收',
    group: '研发工程',
    defaultEngine: 'agy',
    avatar: '验',
    avatarImage: '/avatars/reviewer.svg',
    accent: 'amber',
    pinned: true,
  },
  'ops-reviewer': {
    name: '运营视角',
    handle: '运营视角',
    role: '一线运营体验评审',
    group: '产品评审',
    defaultEngine: 'agy',
    avatar: '运',
    avatarImage: '/avatars/ops-reviewer.svg',
    accent: 'sky',
    pinned: true,
  },
};

const CHANNELS = [
  {
    id: 'dev-qa-room',
    name: '多 Agent 协作群',
    description: '白游极速总控 → 卡里业务审核 → 无限+哪吒(+小黑替补)并行开发 → 鹿野+泽宇(+虚淮候补)三轨并行测试 · 派单与回执总汇',
    members: ['baiyou', 'wuxian', 'nezha', 'xiaohei', 'luye', 'zeyu', 'xuhuai', 'kali'],
    pinned: true,
  },
];

const BOT_ORDER = { baiyou: 1, wuxian: 2, nezha: 3, xiaohei: 4, luye: 5, zeyu: 6, xuhuai: 7, kali: 8, laojun: 9 };
const BOT_ORDER_FILE = path.join(DATA_DIR, 'bot-order.json');

function loadCustomBotOrder() {
  try {
    if (fs.existsSync(BOT_ORDER_FILE)) {
      const arr = JSON.parse(fs.readFileSync(BOT_ORDER_FILE, 'utf8'));
      if (Array.isArray(arr)) return arr.map((x) => String(x));
    }
  } catch {}
  return [];
}

function saveCustomBotOrder(order) {
  const clean = Array.isArray(order) ? [...new Set(order.map((x) => String(x).trim()).filter(Boolean))] : [];
  fs.writeFileSync(BOT_ORDER_FILE, JSON.stringify(clean, null, 2), 'utf8');
  return clean;
}

function listBotKnowledge(botDir) {
  const kDir = path.join(botDir, 'knowledge');
  if (!fs.existsSync(kDir)) return [];
  const out = [];
  for (const ent of fs.readdirSync(kDir, { withFileTypes: true })) {
    if (!ent.isFile()) continue;
    const full = path.join(kDir, ent.name);
    const stat = fs.statSync(full);
    out.push({
      name: ent.name,
      sizeKB: Math.round((stat.size / 1024) * 10) / 10,
      updatedAt: stat.mtime.toISOString(),
    });
  }
  out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return out;
}

function listBots() {
  if (!fs.existsSync(AGENTS_DIR)) return [];
  const entries = fs.readdirSync(AGENTS_DIR, { withFileTypes: true });
  const bots = [];
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const id = ent.name;
    const dir = path.join(AGENTS_DIR, id);
    const soulPath = path.join(dir, 'SOUL.md');
    const memoryPath = path.join(dir, 'MEMORY.md');
    const metaPath = path.join(dir, 'meta.json');
    const soul = safeRead(soulPath, '');
    const memory = safeRead(memoryPath, '# MEMORY\n\n- 尚未沉淀历史经验。\n');
    let customMeta = {};
    if (fs.existsSync(metaPath)) {
      try {
        customMeta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      } catch {
        // ignore
      }
    }
    const base = DEFAULT_BOT_META[id] || {
      name: id,
      handle: id.replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]/g, ''),
      role: '自定义子 Agent',
      group: '渠道客户 / 垂类裂变',
      defaultEngine: 'agy',
      avatar: id.slice(0, 1).toUpperCase(),
      avatarImage: '/avatars/explorer.svg',
      accent: 'violet',
      pinned: false,
    };
    bots.push({
      id,
      ...base,
      ...customMeta,
      soul,
      memory,
      knowledgeFiles: listBotKnowledge(dir),
      hasVoiceSample: fs.existsSync(path.join(dir, 'voice.wav')),
      soulPath,
      memoryPath,
    });
  }
  const customOrder = loadCustomBotOrder();
  const customRank = new Map(customOrder.map((id, idx) => [id, idx]));
  bots.sort((a, b) => {
    const ra = customRank.has(a.id) ? customRank.get(a.id) : 1000 + (BOT_ORDER[a.id] || 99);
    const rb = customRank.has(b.id) ? customRank.get(b.id) : 1000 + (BOT_ORDER[b.id] || 99);
    return ra - rb;
  });
  return bots;
}

// ==================== EXTERNAL SESSIONS (ANTIGRAVITY + CODEX) ====================

const nodeRequire = createRequire(import.meta.url);
let cachedSqliteDatabaseSync;

function getSqliteDatabaseSync() {
  if (cachedSqliteDatabaseSync !== undefined) return cachedSqliteDatabaseSync;
  try {
    const mod = nodeRequire('node:sqlite');
    cachedSqliteDatabaseSync = typeof mod?.DatabaseSync === 'function' ? mod.DatabaseSync : null;
  } catch {
    cachedSqliteDatabaseSync = null;
  }
  return cachedSqliteDatabaseSync;
}

function getAntigravitySummariesDbPath() {
  return path.join(
    process.env.USERPROFILE || process.env.HOME || '',
    '.gemini',
    'antigravity',
    'conversation_summaries.db'
  );
}

function normalizeAntigravityTitle(raw) {
  return String(raw || '').replace(/\s+/g, ' ').trim();
}

function resolveAntigravityTitle(summaryEntry, fallback = '') {
  const title = normalizeAntigravityTitle(summaryEntry?.title);
  if (title) return title;
  const preview = normalizeAntigravityTitle(summaryEntry?.preview);
  if (preview) return preview;
  return normalizeAntigravityTitle(fallback);
}

function loadAntigravityTitleMap(options = {}) {
  const map = new Map();
  const DatabaseSync = getSqliteDatabaseSync();
  if (!DatabaseSync) return map;

  const dbPath = options.dbPath || getAntigravitySummariesDbPath();
  if (!dbPath || !fs.existsSync(dbPath)) return map;

  let db = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true, timeout: 1000 });
    const cols = db.prepare('PRAGMA table_info(conversation_summaries)').all();
    if (!Array.isArray(cols) || cols.length === 0) return map;

    const colSet = new Set(cols.map((c) => String(c?.name || '')));
    const idCol = colSet.has('conversation_id')
      ? 'conversation_id'
      : colSet.has('id')
      ? 'id'
      : null;
    const hasTitle = colSet.has('title');
    const hasPreview = colSet.has('preview');
    if (!idCol || (!hasTitle && !hasPreview)) return map;

    const selectCols = [
      `${idCol} AS id`,
      hasTitle ? 'title AS title' : "'' AS title",
      hasPreview ? 'preview AS preview' : "'' AS preview",
    ].join(', ');

    let rows;
    if (Array.isArray(options.ids) && options.ids.length > 0) {
      const uniqueIds = Array.from(new Set(options.ids.map((x) => String(x || '')).filter(Boolean)));
      if (uniqueIds.length === 0) return map;
      const placeholders = uniqueIds.map(() => '?').join(', ');
      rows = db
        .prepare(`SELECT ${selectCols} FROM conversation_summaries WHERE ${idCol} IN (${placeholders})`)
        .all(...uniqueIds);
    } else {
      rows = db.prepare(`SELECT ${selectCols} FROM conversation_summaries`).all();
    }

    for (const row of rows) {
      const id = String(row?.id || '').trim();
      if (!id) continue;
      map.set(id, {
        title: normalizeAntigravityTitle(row?.title),
        preview: normalizeAntigravityTitle(row?.preview),
      });
    }
  } catch {
    return new Map();
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // ignore close errors
      }
    }
  }
  return map;
}

function cleanAntigravityUserText(raw) {
  let s = String(raw || '');
  const reqMatch = s.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/);
  if (reqMatch) {
    s = reqMatch[1];
  } else {
    s = s.replace(/<ADDITIONAL_METADATA>[\s\S]*$/g, '').replace(/<USER_SETTINGS_CHANGE>[\s\S]*$/g, '');
  }
  return s.trim();
}

function listAntigravitySessions(limit = 15) {
  const brainRoot = path.join(process.env.USERPROFILE || process.env.HOME || '', '.gemini', 'antigravity', 'brain');
  if (!fs.existsSync(brainRoot)) return [];
  const titleMap = loadAntigravityTitleMap();
  const items = [];
  for (const ent of fs.readdirSync(brainRoot, { withFileTypes: true })) {
    if (!ent.isDirectory()) continue;
    const transcript = path.join(brainRoot, ent.name, '.system_generated', 'logs', 'transcript.jsonl');
    if (!fs.existsSync(transcript)) continue;
    const stat = fs.statSync(transcript);
    let preview = resolveAntigravityTitle(titleMap.get(ent.name), '');
    if (!preview) {
      try {
        const fd = fs.openSync(transcript, 'r');
        const buf = Buffer.alloc(24576);
        const bytes = fs.readSync(fd, buf, 0, buf.length, 0);
        fs.closeSync(fd);
        const chunk = buf.slice(0, bytes).toString('utf8');
        for (const line of chunk.split(/\r?\n/)) {
          if (!line.trim()) continue;
          try {
            const obj = JSON.parse(line);
            if (obj.type === 'USER_INPUT' && obj.content) {
              preview = cleanAntigravityUserText(obj.content).replace(/\s+/g, ' ').slice(0, 56);
              if (preview) break;
            }
          } catch {
            // partial line
          }
        }
      } catch {
        // ignore
      }
    }
    if (!preview) continue;
    items.push({
      id: ent.name,
      source: 'antigravity',
      lastWrite: stat.mtime.toISOString(),
      sizeKB: Math.round((stat.size / 1024) * 10) / 10,
      preview,
      title: preview,
    });
  }
  items.sort((a, b) => b.lastWrite.localeCompare(a.lastWrite));
  return items.slice(0, limit);
}

function readAntigravitySession(id) {
  const safeId = path.basename(id);
  const transcript = path.join(
    process.env.USERPROFILE || process.env.HOME || '',
    '.gemini',
    'antigravity',
    'brain',
    safeId,
    '.system_generated',
    'logs',
    'transcript.jsonl'
  );
  if (!fs.existsSync(transcript)) return null;

  const lines = fs.readFileSync(transcript, 'utf8').split(/\r?\n/);
  const messages = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }
    if (obj.type === 'USER_INPUT' && obj.content) {
      const text = cleanAntigravityUserText(obj.content);
      if (!text) continue;
      messages.push({
        id: `agy_${safeId}_${i}`,
        role: 'user',
        content: text,
        createdAt: obj.created_at || new Date().toISOString(),
      });
    } else if (obj.type === 'PLANNER_RESPONSE' && obj.content) {
      const text = String(obj.content).trim();
      if (!text) continue;
      messages.push({
        id: `agy_${safeId}_${i}`,
        role: 'assistant',
        botName: 'Antigravity',
        botRole: '桌面端原对话',
        engine: 'agy',
        content: text,
        createdAt: obj.created_at || new Date().toISOString(),
      });
    }
  }

  // Merge any continuation turns made inside workbench
  const history = loadHistory();
  const extra = history[`antigravity:${safeId}`] || [];
  const allMessages = [...messages.slice(-80), ...extra];
  const fallbackTitle =
    messages.find((m) => m.role === 'user')?.content.replace(/\s+/g, ' ').slice(0, 48) || safeId.slice(0, 8);
  const titleMap = loadAntigravityTitleMap({ ids: [safeId] });
  const title = resolveAntigravityTitle(titleMap.get(safeId), fallbackTitle);

  return {
    meta: {
      id: safeId,
      source: 'antigravity',
      title,
      totalOriginalTurns: messages.length,
    },
    messages: allMessages,
  };
}

function walkJsonlFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walkJsonlFiles(full, out);
    else if (ent.isFile() && ent.name.endsWith('.jsonl')) {
      const stat = fs.statSync(full);
      out.push({ fullPath: full, mtimeMs: stat.mtimeMs, mtimeIso: stat.mtime.toISOString(), size: stat.size });
    }
  }
  return out;
}

function isCodexBoilerplate(text) {
  const t = text.trim();
  return (
    !t ||
    t.startsWith('<environment_context>') ||
    t.startsWith('<permissions') ||
    t.startsWith('<turn_aborted>') ||
    t.startsWith('# AGENTS.md') ||
    t.startsWith('<INSTRUCTIONS>')
  );
}

function extractCodexText(content) {
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === 'string' ? part : part?.text || ''))
      .filter(Boolean)
      .join('\n')
      .trim();
  }
  return '';
}

function findCodexSessionFileById(sessionId) {
  const root = path.join(process.env.USERPROFILE || '', '.codex', 'sessions');
  const files = walkJsonlFiles(root);
  const safeId = path.basename(sessionId);
  return files.find((f) => f.fullPath.includes(safeId)) || null;
}

function listCodexSessions(limit = 15) {
  const root = path.join(process.env.USERPROFILE || '', '.codex', 'sessions');
  const files = walkJsonlFiles(root);
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);

  const items = [];
  for (const f of files.slice(0, limit * 2)) {
    let sessionId = '';
    let cwd = '';
    let preview = '';
    try {
      const fd = fs.openSync(f.fullPath, 'r');
      const buf = Buffer.alloc(512 * 1024);
      const bytes = fs.readSync(fd, buf, 0, buf.length, 0);
      fs.closeSync(fd);
      const lines = buf.slice(0, bytes).toString('utf8').split(/\r?\n/);
      for (const line of lines) {
        if (!line.trim()) continue;
        let obj;
        try {
          obj = JSON.parse(line);
        } catch {
          continue;
        }
        if (obj.type === 'session_meta' && obj.payload) {
          sessionId = obj.payload.id || sessionId;
          cwd = obj.payload.cwd || cwd;
        } else if (
          obj.type === 'response_item' &&
          obj.payload?.type === 'message' &&
          obj.payload?.role === 'user'
        ) {
          const text = extractCodexText(obj.payload.content);
          if (!isCodexBoilerplate(text)) {
            preview = text.replace(/\s+/g, ' ').slice(0, 56);
            break;
          }
        }
      }
    } catch {
      // ignore
    }

    if (!sessionId) {
      const m = path.basename(f.fullPath).match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
      sessionId = m ? m[1] : path.basename(f.fullPath, '.jsonl');
    }
    // Skip internal/hash-only subagent sessions with no readable user prompt
    if (!preview || /^[0-9a-f]{24,}$/i.test(preview.trim())) continue;
    items.push({
      id: sessionId,
      source: 'codex',
      cwd,
      lastWrite: f.mtimeIso,
      sizeKB: Math.round((f.size / 1024) * 10) / 10,
      preview,
    });
    if (items.length >= limit) break;
  }
  return items;
}

function readCodexSession(sessionId) {
  const forks = loadCodexForks();
  const effectiveId = forks[sessionId] || sessionId;
  const fileInfo = findCodexSessionFileById(effectiveId) || findCodexSessionFileById(sessionId);
  if (!fileInfo) return null;

  const lines = fs.readFileSync(fileInfo.fullPath, 'utf8').split(/\r?\n/);
  let cwd = '';
  let realId = sessionId;
  const messages = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }
    if (obj.type === 'session_meta' && obj.payload) {
      if (obj.payload.id) realId = obj.payload.id;
      if (obj.payload.cwd) cwd = obj.payload.cwd;
    } else if (obj.type === 'response_item' && obj.payload?.type === 'message') {
      const role = obj.payload.role;
      if (role !== 'user' && role !== 'assistant') continue;
      const text = extractCodexText(obj.payload.content);
      if (role === 'user' && isCodexBoilerplate(text)) continue;
      if (!text) continue;
      messages.push({
        id: `codex_${realId}_${i}`,
        role,
        botName: role === 'assistant' ? 'Codex' : undefined,
        botRole: role === 'assistant' ? (cwd ? path.basename(cwd) : 'OpenAI 订阅') : undefined,
        engine: role === 'assistant' ? 'codex' : undefined,
        content: text,
        createdAt: obj.timestamp || fileInfo.mtimeIso,
      });
    }
  }

  const title = messages.find((m) => m.role === 'user')?.content.replace(/\s+/g, ' ').slice(0, 48) || realId.slice(0, 8);
  return {
    meta: {
      id: realId,
      source: 'codex',
      cwd,
      title,
      totalOriginalTurns: messages.length,
    },
    messages: messages.slice(-100),
  };
}

// Active child processes & live background bot execution tracking
const activeRuns = new Map();
const botRunStates = new Map(); // botId -> { runId, botId, botName, engine, fromBot, startedAt, logs: [] }
const botExecutionQueue = createBotExecutionQueue();
const runPersistenceStore = createRunPersistenceStore({ filePath: ACTIVE_RUNS_FILE });
const cancelledRunIds = new Set();
let lastRecoverySummary = null;

function markRunCancelled(runId) {
  if (!runId) return;
  cancelledRunIds.add(runId);
  if (cancelledRunIds.size > 500) {
    const oldest = cancelledRunIds.values().next().value;
    if (oldest) cancelledRunIds.delete(oldest);
  }
}

function isRunCancelled(runId, parentRunId = null) {
  if (runId && cancelledRunIds.has(runId)) return true;
  if (parentRunId && cancelledRunIds.has(parentRunId)) return true;
  return false;
}

function getRunningBotsSnapshot() {
  const out = {};
  for (const [botId, st] of botRunStates.entries()) {
    out[botId] = {
      runId: st.runId,
      botId: st.botId,
      botName: st.botName,
      engine: st.engine,
      fromBot: st.fromBot || null,
      startedAt: st.startedAt,
      queuedCount: botExecutionQueue.getQueueLength(botId),
      recentLogs: st.logs.slice(-40),
    };
  }
  return out;
}

function getWatchdogStatus() {
  const idle = { active: false, phase: 'idle', pid: null, message: '', updatedAt: null };
  try {
    if (!fs.existsSync(WATCHDOG_STATE_FILE)) return idle;
    const raw = fs.readFileSync(WATCHDOG_STATE_FILE, 'utf8').replace(/^\uFEFF/, '').trim();
    if (!raw) return idle;
    const data = JSON.parse(raw);
    if (!data || data.active !== true) {
      return {
        active: false,
        phase: data?.phase || 'idle',
        pid: data?.pid ?? null,
        message: data?.message || '',
        updatedAt: data?.updatedAt || null,
      };
    }
    const updatedMs = Date.parse(data.updatedAt || data.startedAt || '');
    if (!Number.isFinite(updatedMs) || Date.now() - updatedMs > 45000) {
      return idle;
    }
    const pid = Number(data.pid);
    if (Number.isInteger(pid) && pid > 0) {
      try {
        process.kill(pid, 0);
      } catch (err) {
        if (err && err.code === 'ESRCH') return idle;
      }
    }
    return {
      active: true,
      phase: data.phase || 'waiting_idle',
      pid: Number.isInteger(pid) ? pid : null,
      message: data.message || '玄离（看门狗）值守中',
      startedAt: data.startedAt || null,
      updatedAt: data.updatedAt || null,
    };
  } catch {
    return idle;
  }
}

function normalizeAckedActionIds(rawList) {
  if (!Array.isArray(rawList)) return [];
  const seen = new Set();
  const out = [];
  for (const item of rawList) {
    const id = typeof item === 'string' ? item.trim() : '';
    if (!id || id.length > 260 || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out.slice(-500);
}

function loadAckedActions() {
  try {
    if (!fs.existsSync(ACKED_ACTIONS_FILE)) return [];
    const parsed = JSON.parse(fs.readFileSync(ACKED_ACTIONS_FILE, 'utf8'));
    if (Array.isArray(parsed)) return normalizeAckedActionIds(parsed);
    if (Array.isArray(parsed?.ids)) return normalizeAckedActionIds(parsed.ids);
  } catch {
    // ignore corrupt file
  }
  return [];
}

function saveAckedActions(ids) {
  const normalized = normalizeAckedActionIds(ids);
  const tmpPath = `${ACKED_ACTIONS_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(
    tmpPath,
    JSON.stringify({ updatedAt: new Date().toISOString(), ids: normalized }, null, 2),
    'utf8'
  );
  fs.renameSync(tmpPath, ACKED_ACTIONS_FILE);
  return normalized;
}

function mergeAckedActions(addIds) {
  const current = loadAckedActions();
  const merged = normalizeAckedActionIds([...current, ...(Array.isArray(addIds) ? addIds : [])]);
  if (merged.length !== current.length || merged.some((id, idx) => id !== current[idx])) {
    return saveAckedActions(merged);
  }
  return current;
}

app.get('/api/runs/status', (req, res) => {
  const historyVersion = getHistoryVersion();
  const sinceVersion = String(req.query?.sinceVersion || '').trim();
  const includeHistory = !sinceVersion || sinceVersion !== historyVersion;
  const payload = {
    runningBots: getRunningBotsSnapshot(),
    queuedCounts: botExecutionQueue.getQueuedCounts(),
    botQueue: botExecutionQueue.getQueueSummary(),
    persistedRunsCount: runPersistenceStore.listRuns().length,
    lastRecovery: lastRecoverySummary,
    historyVersion,
    historyUnchanged: !includeHistory,
    ackedActionIds: loadAckedActions(),
    autoHandoff: handoffOrchestrator.getState(),
    watchdog: getWatchdogStatus(),
  };
  if (includeHistory) {
    payload.history = loadHistory();
  }
  res.json(payload);
});

app.get('/api/acked-actions', (_req, res) => {
  res.json({ ok: true, ackedActionIds: loadAckedActions() });
});

app.post('/api/acked-actions', (req, res) => {
  const { add, ids, replace } = req.body || {};
  try {
    const next = Array.isArray(replace)
      ? saveAckedActions(replace)
      : mergeAckedActions(Array.isArray(add) ? add : ids);
    try {
      taskLinesBootstrapped = true;
      taskLinesStore.syncFromHistory(loadHistory(), listBots());
    } catch (syncErr) {
      console.error('[task-lines] sync after acked-actions failed:', syncErr);
    }
    res.json({ ok: true, ackedActionIds: next });
  } catch (err) {
    res.status(500).json({ ok: false, error: err?.message || '保存待确认状态失败' });
  }
});

app.get('/api/handoff/status', (_req, res) => {
  res.json({ ok: true, ...handoffOrchestrator.getState() });
});

app.post('/api/handoff/config', (req, res) => {
  const { enabled } = req.body || {};
  if (typeof enabled === 'boolean') {
    handoffOrchestrator.setEnabled(enabled);
  }
  res.json({ ok: true, ...handoffOrchestrator.getState() });
});

app.get('/api/scoreboard', (_req, res) => {
  try {
    const snapshot = scoreboardStore.buildSnapshot({ bots: listBots() });
    res.json({ ok: true, ...snapshot });
  } catch (err) {
    res.status(500).json({ ok: false, error: err?.message || '读取得分看板失败' });
  }
});

app.post('/api/scoreboard/incidents', (req, res) => {
  try {
    const incident = scoreboardStore.addIncident(req.body || {});
    const snapshot = scoreboardStore.buildSnapshot({ bots: listBots() });
    res.status(201).json({ ok: true, incident, ...snapshot });
  } catch (err) {
    res.status(400).json({ ok: false, error: err?.message || '登记错题失败' });
  }
});

app.patch('/api/scoreboard/incidents/:id', (req, res) => {
  try {
    const updated = scoreboardStore.updateIncident(req.params.id, req.body || {});
    if (!updated) {
      return res.status(404).json({ ok: false, error: '未找到对应的错题记录' });
    }
    const snapshot = scoreboardStore.buildSnapshot({ bots: listBots() });
    res.json({ ok: true, incident: updated, ...snapshot });
  } catch (err) {
    res.status(400).json({ ok: false, error: err?.message || '更新错题状态失败' });
  }
});

app.delete('/api/scoreboard/incidents/:id', (req, res) => {
  try {
    const deleted = scoreboardStore.deleteIncident(req.params.id);
    if (!deleted) {
      return res.status(404).json({ ok: false, error: '未找到对应的错题记录' });
    }
    const snapshot = scoreboardStore.buildSnapshot({ bots: listBots() });
    res.json({ ok: true, ...snapshot });
  } catch (err) {
    res.status(400).json({ ok: false, error: err?.message || '删除错题记录失败' });
  }
});

app.get('/api/task-lines', (_req, res) => {
  try {
    ensureTaskLinesReady();
    const snapshot = taskLinesStore.list();
    res.json({ ok: true, ...snapshot });
  } catch (err) {
    res.status(500).json({ ok: false, error: err?.message || '读取任务线看板失败' });
  }
});

app.post('/api/task-lines', (req, res) => {
  try {
    ensureTaskLinesReady();
    const result = taskLinesStore.createManual({
      ...(req.body || {}),
      bots: listBots(),
    });
    res.status(201).json({ ok: true, item: result.item, ...result.snapshot });
  } catch (err) {
    res.status(400).json({ ok: false, error: err?.message || '创建任务线失败' });
  }
});

app.patch('/api/task-lines/:id', (req, res) => {
  try {
    ensureTaskLinesReady();
    const result = taskLinesStore.update(req.params.id, req.body || {}, listBots());
    if (!result) {
      return res.status(404).json({ ok: false, error: '未找到对应的任务线' });
    }
    res.json({ ok: true, item: result.item, ...result.snapshot });
  } catch (err) {
    res.status(400).json({ ok: false, error: err?.message || '更新任务线失败' });
  }
});

app.delete('/api/task-lines/:id', (req, res) => {
  try {
    ensureTaskLinesReady();
    const result = taskLinesStore.remove(req.params.id);
    if (!result) {
      return res.status(404).json({ ok: false, error: '未找到对应的任务线' });
    }
    res.json({ ok: true, deletedId: result.deletedId, ...result.snapshot });
  } catch (err) {
    res.status(400).json({ ok: false, error: err?.message || '删除任务线失败' });
  }
});

app.get('/api/health', (_req, res) => {
  const agyPath = resolveBinary('agy');
  const droidPath = resolveBinary('droid');
  const codexPath = resolveBinary('codex');
  res.json({
    ok: true,
    repoRoot: REPO_ROOT,
    urls: getNetworkUrls(),
    engines: {
      agy: { available: Boolean(agyPath), path: agyPath },
      droid: { available: Boolean(droidPath), path: droidPath },
      codex: { available: Boolean(codexPath), path: codexPath },
    },
  });
});

app.get('/api/workspace', (_req, res) => {
  res.json({
    repoRoot: REPO_ROOT,
    bots: listBots(),
    channels: CHANNELS,
    docs: {
      qaChecklist: safeRead(path.join(REPO_ROOT, 'checklists', 'QA_CHECKLIST.md')),
      progress: safeRead(path.join(REPO_ROOT, 'docs', 'PROGRESS.md')),
      handoff: safeRead(path.join(REPO_ROOT, 'docs', 'HANDOFF_CONTEXT.md')),
      latestGuiSync: safeRead(path.join(REPO_ROOT, 'docs', 'gui-handoff', 'latest-gui-sync.md')),
    },
    history: loadHistory(),
    ackedActionIds: loadAckedActions(),
  });
});

app.get('/api/external-sessions', (_req, res) => {
  res.json({
    antigravity: listAntigravitySessions(15),
    codex: listCodexSessions(15),
  });
});

app.get('/api/external-sessions/:source/:id', (req, res) => {
  const { source, id } = req.params;
  const data =
    source === 'antigravity'
      ? readAntigravitySession(id)
      : source === 'codex'
      ? readCodexSession(id)
      : null;
  if (!data) return res.status(404).json({ error: '未找到对应历史会话' });
  res.json(data);
});

app.get('/api/gui-conversations', (_req, res) => {
  res.json({ conversations: listAntigravitySessions(15) });
});

app.post('/api/gui-conversations/sync', (req, res) => {
  const { conversationId } = req.body || {};
  const scriptPath = path.join(REPO_ROOT, 'scripts', 'sync-gui-conversations.ps1');
  const args = ['-ExecutionPolicy', 'Bypass', '-File', scriptPath];
  if (conversationId) {
    args.push('-ConversationId', String(conversationId));
  }
  try {
    const stdout = execFileSync('powershell', args, { cwd: REPO_ROOT, encoding: 'utf8', timeout: 30000 });
    const latest = safeRead(path.join(REPO_ROOT, 'docs', 'gui-handoff', 'latest-gui-sync.md'));
    res.json({ ok: true, output: stdout.trim(), content: latest });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/bots', (req, res) => {
  const { id, name, role, group, defaultEngine, soul } = req.body || {};
  const cleanId = String(id || name || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!cleanId) {
    return res.status(400).json({ error: '请提供有效的子 Agent 名称或 ID' });
  }
  const dir = path.join(AGENTS_DIR, cleanId);
  fs.mkdirSync(dir, { recursive: true });
  const displayName = String(name || cleanId).trim();
  const botMeta = {
    name: displayName,
    handle: displayName.replace(/\s+/g, ''),
    role: String(role || '垂类渠道子 Agent').trim(),
    group: String(group || '渠道客户 / 垂类裂变').trim(),
    defaultEngine: defaultEngine === 'droid' || defaultEngine === 'codex' ? defaultEngine : 'agy',
    avatar: displayName.slice(0, 1).toUpperCase(),
    avatarImage: String(req.body?.avatarImage || '/avatars/explorer.svg'),
    accent: 'violet',
    pinned: false,
  };
  const soulContent =
    String(soul || '').trim() ||
    `# SOUL — ${displayName}\n\n## 角色定位\n- **分组**：${botMeta.group}\n- **核心职责**：${botMeta.role}\n\n## 工作原则\n1. 基于真实用户语料与业务数据发表独立观点，拒绝空洞套话。\n2. 发现问题时给出具体场景、痛点证据与可执行建议。\n`;
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(botMeta, null, 2), 'utf8');
  fs.writeFileSync(path.join(dir, 'SOUL.md'), soulContent, 'utf8');
  if (!fs.existsSync(path.join(dir, 'MEMORY.md'))) {
    fs.writeFileSync(path.join(dir, 'MEMORY.md'), `# MEMORY — ${displayName}\n\n- 初始化于 ${new Date().toISOString()}\n`, 'utf8');
  }
  res.json({ ok: true, id: cleanId, bots: listBots() });
});

app.put('/api/bots/order', (req, res) => {
  const order = Array.isArray(req.body?.order) ? req.body.order : null;
  if (!order) {
    return res.status(400).json({ error: '缺少 order 数组' });
  }
  const saved = saveCustomBotOrder(order);
  res.json({ ok: true, order: saved, bots: listBots() });
});

app.put('/api/bots/:id', (req, res) => {
  const safeId = path.basename(req.params.id);
  const dir = path.join(AGENTS_DIR, safeId);
  if (!fs.existsSync(dir)) {
    return res.status(404).json({ error: '未找到该角色目录' });
  }
  const metaPath = path.join(dir, 'meta.json');
  let cur = DEFAULT_BOT_META[safeId] ? { ...DEFAULT_BOT_META[safeId] } : {};
  if (fs.existsSync(metaPath)) {
    try {
      cur = { ...cur, ...JSON.parse(fs.readFileSync(metaPath, 'utf8')) };
    } catch {}
  }
  const { name, role, group, defaultEngine, avatarImage, apiProviderId } = req.body || {};
  if (typeof name === 'string' && name.trim()) {
    cur.name = name.trim();
    cur.handle = name.trim().replace(/\s+/g, '');
    cur.avatar = name.trim().slice(0, 1).toUpperCase();
  }
  if (typeof role === 'string') cur.role = role.trim();
  if (typeof group === 'string' && group.trim()) cur.group = group.trim();
  if (defaultEngine === 'agy' || defaultEngine === 'droid' || defaultEngine === 'codex' || defaultEngine === 'api') {
    cur.defaultEngine = defaultEngine;
  }
  if (typeof apiProviderId === 'string') {
    cur.apiProviderId = apiProviderId.trim();
  }
  if (typeof avatarImage === 'string' && avatarImage.trim()) {
    cur.avatarImage = avatarImage.trim();
  }
  fs.writeFileSync(metaPath, JSON.stringify(cur, null, 2), 'utf8');
  res.json({ ok: true, bots: listBots() });
});

// ==================== THIRD-PARTY / RELAY API PROVIDERS ====================

app.get('/api/providers', (_req, res) => {
  const cfg = loadProvidersConfig(PROVIDERS_CONFIG_FILE);
  res.json({ ok: true, ...serializeProvidersConfig(cfg) });
});

app.put('/api/providers', (req, res) => {
  const cur = loadProvidersConfig(PROVIDERS_CONFIG_FILE);
  const { activeProviderId, upsert, deleteId } = req.body || {};
  if (typeof deleteId === 'string' && deleteId.trim()) {
    cur.providers = cur.providers.filter((p) => p.id !== deleteId.trim());
    if (cur.activeProviderId === deleteId.trim()) {
      cur.activeProviderId = cur.providers[0]?.id || '';
    }
  }
  if (upsert && typeof upsert === 'object') {
    const id = String(upsert.id || `api_${Date.now().toString(36)}`).trim();
    const existing = cur.providers.find((p) => p.id === id);
    const nextItem = {
      id,
      name: String(upsert.name || existing?.name || '自定义 API').trim(),
      baseUrl: String(upsert.baseUrl || existing?.baseUrl || '').trim(),
      model: String(upsert.model || existing?.model || 'gpt-4o').trim(),
      apiKey:
        typeof upsert.apiKey === 'string' && upsert.apiKey.trim()
          ? upsert.apiKey.trim()
          : existing?.apiKey || '',
      temperature: typeof upsert.temperature === 'number' ? upsert.temperature : existing?.temperature ?? 0.7,
    };
    if (existing) {
      Object.assign(existing, nextItem);
    } else {
      cur.providers.push(nextItem);
    }
    if (!cur.activeProviderId) cur.activeProviderId = id;
  }
  if (typeof activeProviderId === 'string') {
    cur.activeProviderId = activeProviderId.trim();
  }
  saveProvidersConfig(PROVIDERS_CONFIG_FILE, cur);
  res.json({ ok: true, ...serializeProvidersConfig(cur) });
});

app.post('/api/providers/test', async (req, res) => {
  const cfg = loadProvidersConfig(PROVIDERS_CONFIG_FILE);
  const { providerId } = req.body || {};
  const provider = resolveApiProvider(cfg, providerId);
  if (!provider) {
    return res.status(400).json({ ok: false, error: '未找到可用的 API 配置或缺少 API Key' });
  }
  const out = await runOpenAiCompatAgent({
    provider,
    prompt: '请只回复两个字母：OK',
  });
  res.json({ ok: out.exitCode === 0, reply: out.content, durationMs: out.durationMs });
});

// ==================== MUSE VIDEO GENERATION STUDIO ====================

app.get('/api/muse/config', (_req, res) => {
  const cfg = loadMuseConfig(MUSE_CONFIG_FILE);
  res.json({ ok: true, config: serializeMuseConfig(cfg) });
});

app.put('/api/muse/config', (req, res) => {
  const cur = loadMuseConfig(MUSE_CONFIG_FILE);
  const body = req.body || {};
  if (typeof body.baseUrl === 'string') cur.baseUrl = body.baseUrl.trim();
  if (typeof body.apiKey === 'string' && body.apiKey.trim()) cur.apiKey = body.apiKey.trim();
  if (typeof body.model === 'string' && body.model.trim()) cur.model = body.model.trim();
  if (typeof body.createPath === 'string' && body.createPath.trim()) cur.createPath = body.createPath.trim();
  if (typeof body.statusPath === 'string' && body.statusPath.trim()) cur.statusPath = body.statusPath.trim();
  if (body.defaultSeconds !== undefined) cur.defaultSeconds = Number(body.defaultSeconds) || 5;
  if (typeof body.defaultAspectRatio === 'string' && body.defaultAspectRatio.trim()) {
    cur.defaultAspectRatio = body.defaultAspectRatio.trim();
  }
  if (typeof body.defaultResolution === 'string' && body.defaultResolution.trim()) {
    cur.defaultResolution = body.defaultResolution.trim();
  }
  saveMuseConfig(MUSE_CONFIG_FILE, cur);
  res.json({ ok: true, config: serializeMuseConfig(cur) });
});

app.post('/api/muse/videos', async (req, res) => {
  const cfg = loadMuseConfig(MUSE_CONFIG_FILE);
  const { prompt, seconds, aspectRatio, resolution, imageDataUrl, model } = req.body || {};
  if (!String(prompt || '').trim()) {
    return res.status(400).json({ ok: false, error: '请输入视频画面与声音描述 Prompt' });
  }
  try {
    const task = await createMuseVideoTask({
      config: cfg,
      prompt: String(prompt),
      seconds,
      aspectRatio,
      resolution,
      imageDataUrl,
      model,
    });
    res.json({ ok: true, task });
  } catch (err) {
    res.status(500).json({ ok: false, error: err?.message || 'Muse 视频创建失败' });
  }
});

app.get('/api/muse/videos/:id', async (req, res) => {
  const cfg = loadMuseConfig(MUSE_CONFIG_FILE);
  const taskId = String(req.params.id || '').trim();
  if (!taskId) return res.status(400).json({ ok: false, error: '缺少 taskId' });
  try {
    const task = await queryMuseVideoTask({ config: cfg, taskId });
    res.json({ ok: true, task });
  } catch (err) {
    res.status(500).json({ ok: false, error: err?.message || '查询 Muse 视频状态失败' });
  }
});

// ==================== VOICE CLONING & TTS API ====================

function getUserVoiceProfile(cfg = loadTtsConfig(TTS_CONFIG_FILE)) {
  const wavPath = path.join(USER_VOICE_DIR, 'voice.wav');
  return {
    id: USER_VOICE_ID,
    name: '用户',
    hasVoiceSample: fs.existsSync(wavPath),
    siliconflowVoiceUri: String(cfg.userSiliconflowVoiceUri || '').trim(),
  };
}

function resolveSpeechActor(botId, cfg) {
  const safeId = String(botId || '').trim();
  if (safeId === USER_VOICE_ID) {
    return getUserVoiceProfile(cfg);
  }
  const allBots = listBots();
  return allBots.find((b) => b.id === safeId) || { id: safeId || 'baiyou', name: '成员' };
}

function serializeTtsConfig(cfg) {
  return {
    provider: cfg.provider || 'edge',
    hasSiliconflowKey: Boolean(cfg.siliconflowApiKey),
    siliconflowKeyMask: maskSecret(cfg.siliconflowApiKey),
    siliconflowBaseUrl: cfg.siliconflowBaseUrl || 'https://api.siliconflow.cn/v1',
    siliconflowModel: cfg.siliconflowModel || 'FunAudioLLM/CosyVoice2-0.5B',
    hasFishKey: Boolean(cfg.fishApiKey),
    fishKeyMask: maskSecret(cfg.fishApiKey),
    autoSpeak: Boolean(cfg.autoSpeak),
    userVoice: getUserVoiceProfile(cfg),
  };
}

app.get('/api/tts/config', (_req, res) => {
  const cfg = loadTtsConfig(TTS_CONFIG_FILE);
  res.json({ ok: true, config: serializeTtsConfig(cfg) });
});

app.put('/api/tts/config', (req, res) => {
  const cur = loadTtsConfig(TTS_CONFIG_FILE);
  const body = req.body || {};
  if (body.provider === 'siliconflow' || body.provider === 'fish' || body.provider === 'edge') {
    cur.provider = body.provider;
  }
  if (typeof body.siliconflowApiKey === 'string' && body.siliconflowApiKey.trim()) {
    cur.siliconflowApiKey = body.siliconflowApiKey.trim();
  }
  if (typeof body.siliconflowBaseUrl === 'string' && body.siliconflowBaseUrl.trim()) {
    cur.siliconflowBaseUrl = body.siliconflowBaseUrl.trim();
  }
  if (typeof body.siliconflowModel === 'string' && body.siliconflowModel.trim()) {
    cur.siliconflowModel = body.siliconflowModel.trim();
  }
  if (typeof body.fishApiKey === 'string' && body.fishApiKey.trim()) {
    cur.fishApiKey = body.fishApiKey.trim();
  }
  if (typeof body.autoSpeak === 'boolean') {
    cur.autoSpeak = body.autoSpeak;
  }
  saveTtsConfig(TTS_CONFIG_FILE, cur);
  res.json({ ok: true, config: serializeTtsConfig(cur) });
});

app.post('/api/bots/:id/voice', async (req, res) => {
  const safeId = path.basename(req.params.id);
  const isUserVoice = safeId === USER_VOICE_ID;
  const dir = isUserVoice ? USER_VOICE_DIR : path.join(AGENTS_DIR, safeId);
  if (isUserVoice) {
    fs.mkdirSync(dir, { recursive: true });
  } else if (!fs.existsSync(dir)) {
    return res.status(404).json({ error: '未找到该角色目录' });
  }
  const { filename, dataBase64, refText } = req.body || {};
  if (!dataBase64) {
    return res.status(400).json({ error: '缺少参考音频文件数据' });
  }
  const ext = path.extname(String(filename || 'voice.wav')) || '.wav';
  const tmpIn = path.join(TTS_CACHE_DIR, `upload_${safeId}_${Date.now()}${ext}`);
  const outWav = path.join(dir, 'voice.wav');
  try {
    const raw = String(dataBase64).replace(/^data:[^;]+;base64,/, '');
    fs.writeFileSync(tmpIn, Buffer.from(raw, 'base64'));
    await normalizeReferenceAudio({ inputPath: tmpIn, outputWavPath: outWav });
    if (typeof refText === 'string' && refText.trim()) {
      fs.writeFileSync(path.join(dir, 'voice.txt'), refText.trim(), 'utf8');
    }
    if (isUserVoice) {
      const cfg = loadTtsConfig(TTS_CONFIG_FILE);
      cfg.userSiliconflowVoiceUri = '';
      saveTtsConfig(TTS_CONFIG_FILE, cfg);
      return res.json({ ok: true, bots: listBots(), config: serializeTtsConfig(cfg) });
    }
    // Clear cached SiliconFlow URI so user can re-sync the new voice clip
    const metaPath = path.join(dir, 'meta.json');
    if (fs.existsSync(metaPath)) {
      try {
        const cur = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
        delete cur.siliconflowVoiceUri;
        fs.writeFileSync(metaPath, JSON.stringify(cur, null, 2), 'utf8');
      } catch {}
    }
    res.json({ ok: true, bots: listBots() });
  } catch (err) {
    res.status(500).json({ error: `音频转码失败：${err.message}` });
  } finally {
    try {
      if (fs.existsSync(tmpIn)) fs.unlinkSync(tmpIn);
    } catch {}
  }
});

app.post('/api/tts/sync-voices', async (req, res) => {
  const cfg = loadTtsConfig(TTS_CONFIG_FILE);
  if (!cfg.siliconflowApiKey) {
    return res.status(400).json({ error: '请先填写并保存硅基流动 API Key' });
  }
  const targetBotIds = Array.isArray(req.body?.botIds) && req.body.botIds.length > 0 ? req.body.botIds : null;
  const allBots = listBots().filter((b) => !targetBotIds || targetBotIds.includes(b.id));
  const results = [];
  for (const bot of allBots) {
    const dir = path.join(AGENTS_DIR, bot.id);
    const wavPath = path.join(dir, 'voice.wav');
    const txtPath = path.join(dir, 'voice.txt');
    if (!fs.existsSync(wavPath)) {
      results.push({ botId: bot.id, botName: bot.name, ok: false, error: '缺少 voice.wav 参考干音' });
      continue;
    }
    try {
      const refText = safeRead(txtPath, '').trim();
      const uri = await uploadVoiceToSiliconFlow({
        apiKey: cfg.siliconflowApiKey,
        baseUrl: cfg.siliconflowBaseUrl,
        model: cfg.siliconflowModel,
        botId: bot.id,
        wavPath,
        refText,
      });
      const metaPath = path.join(dir, 'meta.json');
      let cur = {};
      if (fs.existsSync(metaPath)) {
        try {
          cur = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
        } catch {}
      }
      cur.siliconflowVoiceUri = uri;
      fs.writeFileSync(metaPath, JSON.stringify(cur, null, 2), 'utf8');
      results.push({ botId: bot.id, botName: bot.name, ok: true, uri });
    } catch (err) {
      results.push({ botId: bot.id, botName: bot.name, ok: false, error: err.message });
    }
  }
  const shouldSyncUserVoice = !targetBotIds || targetBotIds.includes(USER_VOICE_ID);
  const userWavPath = path.join(USER_VOICE_DIR, 'voice.wav');
  if (shouldSyncUserVoice && fs.existsSync(userWavPath)) {
    try {
      const refText = safeRead(path.join(USER_VOICE_DIR, 'voice.txt'), '').trim();
      const uri = await uploadVoiceToSiliconFlow({
        apiKey: cfg.siliconflowApiKey,
        baseUrl: cfg.siliconflowBaseUrl,
        model: cfg.siliconflowModel,
        botId: USER_VOICE_ID,
        wavPath: userWavPath,
        refText,
      });
      cfg.userSiliconflowVoiceUri = uri;
      results.push({ botId: USER_VOICE_ID, botName: '用户', ok: true, uri });
    } catch (err) {
      results.push({ botId: USER_VOICE_ID, botName: '用户', ok: false, error: err.message });
    }
  }
  if (results.some((r) => r.ok)) {
    cfg.provider = 'siliconflow';
    saveTtsConfig(TTS_CONFIG_FILE, cfg);
  }
  res.json({ ok: true, results, bots: listBots(), config: serializeTtsConfig(cfg) });
});

app.post('/api/tts/plan', (req, res) => {
  const { botId, text } = req.body || {};
  if (!String(text || '').trim()) {
    return res.status(400).json({ error: '缺少朗读内容' });
  }
  const cfg = loadTtsConfig(TTS_CONFIG_FILE);
  const bot = resolveSpeechActor(botId, cfg);
  try {
    const plan = planBotSpeech({
      bot,
      text: String(text),
      config: cfg,
      cacheDir: TTS_CACHE_DIR,
    });
    res.json({ ok: true, ...plan });
  } catch (err) {
    res.status(400).json({ error: err.message || '无法规划语音内容' });
  }
});

app.get('/api/tts/stream', async (req, res) => {
  const botId = String(req.query.botId || 'baiyou').trim() || 'baiyou';
  const text = String(req.query.text || '').trim();
  const skipExtract = req.query.raw !== '0';
  if (!text) {
    return res.status(400).json({ error: '缺少朗读内容' });
  }
  const cfg = loadTtsConfig(TTS_CONFIG_FILE);
  const bot = resolveSpeechActor(botId, cfg);
  const ac = new AbortController();
  const onClose = () => ac.abort();
  res.on('close', onClose);
  try {
    await streamBotSpeechToResponse({
      bot,
      text,
      config: cfg,
      cacheDir: TTS_CACHE_DIR,
      skipExtract,
      res,
      signal: ac.signal,
    });
  } catch (err) {
    if (ac.signal.aborted || err?.name === 'AbortError') return;
    if (!res.headersSent) {
      res.status(500).json({ error: err.message || '流式语音合成失败' });
    } else if (!res.writableEnded) {
      res.end();
    }
  } finally {
    res.off('close', onClose);
  }
});

app.post('/api/tts/speak', async (req, res) => {
  const { botId, text, skipExtract } = req.body || {};
  if (!String(text || '').trim()) {
    return res.status(400).json({ error: '缺少朗读内容' });
  }
  const cfg = loadTtsConfig(TTS_CONFIG_FILE);
  const bot = resolveSpeechActor(botId, cfg);
  try {
    const out = await synthesizeBotSpeech({
      bot,
      text: String(text),
      config: cfg,
      cacheDir: TTS_CACHE_DIR,
      skipExtract: Boolean(skipExtract),
    });
    res.json({ ok: true, ...out });
  } catch (err) {
    res.status(500).json({ error: err.message || '语音合成失败' });
  }
});

app.delete('/api/bots/:id', (req, res) => {
  const safeId = path.basename(req.params.id);
  const dir = path.join(AGENTS_DIR, safeId);
  if (!fs.existsSync(dir)) {
    return res.status(404).json({ error: '未找到该角色' });
  }
  fs.rmSync(dir, { recursive: true, force: true });
  const history = loadHistory();
  delete history[`bot:${safeId}`];
  saveHistory(history);
  res.json({ ok: true, bots: listBots() });
});

app.post('/api/bots/:id/knowledge', (req, res) => {
  const safeId = path.basename(req.params.id);
  const dir = path.join(AGENTS_DIR, safeId);
  if (!fs.existsSync(dir)) {
    return res.status(404).json({ error: '未找到该角色目录' });
  }
  const { filename, content } = req.body || {};
  const cleanName = path.basename(String(filename || '')).replace(/[<>:"/\\|?*]+/g, '_').trim();
  if (!cleanName) {
    return res.status(400).json({ error: '文件名无效' });
  }
  const kDir = path.join(dir, 'knowledge');
  fs.mkdirSync(kDir, { recursive: true });
  fs.writeFileSync(path.join(kDir, cleanName), String(content ?? ''), 'utf8');
  res.json({ ok: true, bots: listBots() });
});

app.delete('/api/bots/:id/knowledge/:filename', (req, res) => {
  const safeId = path.basename(req.params.id);
  const safeName = path.basename(req.params.filename);
  const target = path.join(AGENTS_DIR, safeId, 'knowledge', safeName);
  if (fs.existsSync(target)) {
    fs.unlinkSync(target);
  }
  res.json({ ok: true, bots: listBots() });
});

app.put('/api/bots/:id/files', (req, res) => {
  const { id } = req.params;
  const { file, content } = req.body || {};
  if (file !== 'SOUL.md' && file !== 'MEMORY.md') {
    return res.status(400).json({ error: '仅允许编辑 SOUL.md 或 MEMORY.md' });
  }
  const safeId = path.basename(id);
  const target = path.join(AGENTS_DIR, safeId, file);
  if (!fs.existsSync(path.dirname(target))) {
    return res.status(404).json({ error: '未找到该 Bot 目录' });
  }
  fs.writeFileSync(target, String(content ?? ''), 'utf8');
  res.json({ ok: true, bots: listBots() });
});

app.put('/api/docs/:key', (req, res) => {
  const { key } = req.params;
  const { content } = req.body || {};
  const map = {
    qaChecklist: path.join(REPO_ROOT, 'checklists', 'QA_CHECKLIST.md'),
    progress: path.join(REPO_ROOT, 'docs', 'PROGRESS.md'),
  };
  const target = map[key];
  if (!target) return res.status(400).json({ error: '不支持的文档类型' });
  fs.writeFileSync(target, String(content ?? ''), 'utf8');
  res.json({ ok: true });
});

app.delete('/api/history/:threadKey', (req, res) => {
  const { threadKey } = req.params;
  const history = loadHistory();
  delete history[threadKey];
  saveHistory(history);
  res.json({ ok: true });
});

app.post('/api/uploads', (req, res) => {
  const { filename, mime, dataBase64 } = req.body || {};
  if (!filename || !dataBase64) {
    return res.status(400).json({ error: '缺少文件名或文件内容' });
  }
  const safeOriginal = path.basename(String(filename)).replace(/[<>:"/\\|?*]+/g, '_').trim() || 'file.bin';
  const storedName = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}_${safeOriginal}`;
  const fullPath = path.join(UPLOADS_DIR, storedName);
  const rawBase64 = String(dataBase64).replace(/^data:[^;]+;base64,/, '');
  const buf = Buffer.from(rawBase64, 'base64');
  fs.writeFileSync(fullPath, buf);
  const mimeStr = String(mime || '');
  const isImage = mimeStr.startsWith('image/') || /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(safeOriginal);
  res.json({
    ok: true,
    attachment: {
      id: `att_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: safeOriginal,
      url: `/uploads/${encodeURIComponent(storedName)}`,
      path: fullPath,
      mime: mimeStr,
      sizeKB: Math.round((buf.length / 1024) * 10) / 10,
      isImage,
    },
  });
});

app.post('/api/chat/stop', (req, res) => {
  const { runId } = req.body || {};
  if (runId) {
    markRunCancelled(runId);
    // Kill exact matching or multi-bot child processes
    for (const [activeId, proc] of [...activeRuns.entries()]) {
      if (activeId === runId || activeId.startsWith(`${runId}_`)) {
        markRunCancelled(activeId);
        try {
          terminateProcessTree(proc);
        } catch {
          // ignore
        }
        activeRuns.delete(activeId);
      }
    }
    // Remove any still-queued tasks for this runId
    const cancelledQueued = botExecutionQueue.cancelQueued(runId);
    for (const cid of cancelledQueued) {
      markRunCancelled(cid);
    }
    // Remove immediately from active-runs.json so manually cancelled tasks never resume on restart
    runPersistenceStore.removeByRunOrParent(runId);
  }
  res.json({ ok: true });
});

function buildPromptForBot(bot, userMessage, { isChannel, channelName, priorReplies, recentThreadTurns = [], includeContext, isHandoffCallback = false }) {
  const sections = [];
  sections.push(`你现在扮演多 Agent 工作台中的角色「${bot.name}」（职责：${bot.role}）。`);
  if (bot.soul) {
    sections.push(`以下是你的 SOUL.md 人设与原则：\n${bot.soul}`);
  }
  if (bot.memory) {
    sections.push(`以下是你的 MEMORY.md 历史记忆：\n${bot.memory}`);
  }
  // Load uploaded knowledge base files for this bot (capped to keep context crisp)
  const kDir = path.join(AGENTS_DIR, bot.id, 'knowledge');
  if (fs.existsSync(kDir)) {
    const kFiles = fs.readdirSync(kDir, { withFileTypes: true }).filter((e) => e.isFile());
    if (kFiles.length > 0) {
      const chunks = [];
      let budget = 16000;
      for (const kf of kFiles) {
        if (budget <= 0) break;
        const txt = safeRead(path.join(kDir, kf.name), '').trim();
        if (!txt) continue;
        const slice = txt.length > budget ? txt.slice(0, budget) + '\n...(资料较长已截断)' : txt;
        chunks.push(`【资料文件：${kf.name}】\n${slice}`);
        budget -= slice.length;
      }
      if (chunks.length > 0) {
        sections.push(`以下是你专属记忆库中上传的一手业务资料（请优先结合这些真实资料分析）：\n\n${chunks.join('\n\n---\n\n')}`);
      }
    }
  }
  if (includeContext) {
    const progress = safeRead(path.join(REPO_ROOT, 'docs', 'PROGRESS.md'));
    if (progress) {
      sections.push(`当前仓库进度看板（docs/PROGRESS.md）：\n${progress}`);
    }
  }
  const formatTurnAttachmentHint = (m) => {
    if (!Array.isArray(m?.attachments) || m.attachments.length === 0) return '';
    const items = m.attachments
      .filter((a) => a && a.path)
      .map((a) => `${a.isImage ? '图片' : '附件'}「${a.name || path.basename(a.path)}」(${a.path})`);
    return items.length > 0 ? `\n[附带文件: ${items.join('；')}]` : '';
  };
  if (!isChannel && recentThreadTurns.length > 0) {
    const turnLimit = isHandoffCallback ? 4 : 8;
    const turnChars = isHandoffCallback ? 800 : 1500;
    const histText = recentThreadTurns
      .slice(-turnLimit)
      .map(
        (m) =>
          `【${m.role === 'user' ? (m.fromBot ? `来自${m.fromBot}派单` : '用户') : (m.botName || bot.name)}】:\n${String(m.content || '').slice(0, turnChars)}${formatTurnAttachmentHint(m)}`
      )
      .join('\n\n---\n\n');
    sections.push(`以下是本单聊通道最近的对话历史（请承接上下文，避免重复或遗忘）：\n${histText}`);
  }
  // For the orchestrator (白游), enable 全局感知 (烛微): auto-inject #多 Agent 协作群 + recent 1-on-1 turns of all other team bots
  if (!isChannel && bot.id === 'baiyou') {
    const allHist = loadHistory();
    const warRoomLimit = isHandoffCallback ? 4 : 6;
    const warRoomChars = isHandoffCallback ? 500 : 800;
    const warRoom = (allHist['channel:dev-qa-room'] || []).slice(-warRoomLimit);
    if (warRoom.length > 0) {
      const warText = warRoom
        .map(
          (m) =>
            `【${m.botName || (m.fromBot ? `${m.fromBot}派单` : '成员')}】:\n${String(m.content || '').slice(0, warRoomChars)}${formatTurnAttachmentHint(m)}`
        )
        .join('\n\n---\n\n');
      sections.push(`以下是「#多 Agent 协作群」协作群最新的派单与执行回执动态（仅供你总控掌握进度与向老板精简汇报）：\n${warText}`);
    }

    const otherBots = listBots().filter((b) => b.id !== 'baiyou');
    const peerSummaries = [];
    const peerTurnLimit = isHandoffCallback ? 2 : 4;
    const peerTurnChars = isHandoffCallback ? 300 : 600;
    for (const ob of otherBots) {
      const obTurns = (allHist[`bot:${ob.id}`] || []).slice(-peerTurnLimit);
      if (obTurns.length === 0) continue;
      const lines = obTurns
        .map((m) => {
          const speaker = m.role === 'user' ? (m.fromBot ? `来自${m.fromBot}派单` : '老板私聊') : ob.name;
          return `[${speaker}]: ${String(m.content || '').slice(0, peerTurnChars)}${formatTurnAttachmentHint(m)}`;
        })
        .join('\n');
      peerSummaries.push(`### 「${ob.name}」单聊最新动态（最近 ${obTurns.length} 条）\n${lines}`);
    }
    if (peerSummaries.length > 0) {
      sections.push(
        `以下是你通过【全局感知 · 烛微】实时掌握到的老板与其他成员的单聊记录（界面不会刷屏展示，供你统筹全局，无需让老板重复交代）：\n\n${peerSummaries.join('\n\n')}`
      );
    }
  }
  if (isChannel) {
    sections.push(`当前所在群聊频道：#${channelName}。请严格站在你自己的角色视角发言，简洁、直接、有针对性，不要泛泛而谈。`);
    if (priorReplies.length > 0) {
      const prev = priorReplies.map((r) => `【${r.botName}】:\n${r.content}`).join('\n\n---\n\n');
      sections.push(`同频道其他 Agent 刚才的发言：\n${prev}`);
    }
  }
  sections.push(`最新指令：\n${userMessage}`);
  return sections.join('\n\n====================\n\n');
}

// Parse [派单] directives via hardened ./dispatch.mjs module (imported at top of file)

function launchBackgroundBotTask({
  sourceBot,
  targetBot,
  taskPrompt,
  attachments = [],
  autonomy,
  includeContext,
  model,
  handoffDepth = 0,
  chainId,
  resumeOptions = null,
}) {
  const targetThreadKey = `bot:${targetBot.id}`;
  const warRoomKey = 'channel:dev-qa-room';
  const isResumed = Boolean(resumeOptions && resumeOptions.resumeAttempt > 0);
  const runId =
    (isResumed && resumeOptions.runId) ||
    `bg_${Date.now()}_${targetBot.id}_${Math.random().toString(36).slice(2, 5)}`;
  const effectiveChainId = chainId || `chain_${Date.now()}_${targetBot.id}`;
  const engine = targetBot.defaultEngine || 'agy';
  const resolvedModel = String(model ?? '').trim() || targetBot.defaultModel || DEFAULT_AGY_MODEL;
  const safeDispAttachments = Array.isArray(attachments) ? attachments.filter((a) => a && a.path) : [];

  let dispatchMsgId = (isResumed && resumeOptions.dispatchMsgId) || '';
  if (!isResumed) {
    // 1. Immediately record incoming task in target bot's own chat AND mirror dispatch order to #核心作战群
    const history = loadHistory();
    if (!history[targetThreadKey]) history[targetThreadKey] = [];
    if (!history[warRoomKey]) history[warRoomKey] = [];
    const nowIso = new Date().toISOString();
    dispatchMsgId = `msg_${Date.now()}_disp_${targetBot.id}_${Math.random().toString(36).slice(2, 5)}`;

    history[targetThreadKey].push({
      id: dispatchMsgId,
      role: 'user',
      fromBot: sourceBot.name,
      content: taskPrompt,
      attachments: safeDispAttachments,
      createdAt: nowIso,
    });

    history[warRoomKey].push({
      id: `msg_${Date.now()}_wr_disp_${targetBot.id}`,
      role: 'assistant',
      botId: sourceBot.id,
      botName: `${sourceBot.name} → @${targetBot.name} 派单`,
      botRole: handoffDepth > 0 ? `自动派单同步（第 ${handoffDepth}/${DEFAULT_MAX_HANDOFF_DEPTH} 跳）` : '自动派单同步',
      engine: sourceBot.defaultEngine || 'agy',
      content: taskPrompt,
      attachments: safeDispAttachments,
      createdAt: nowIso,
    });
    saveHistory(history);

    runPersistenceStore.upsertRun({
      runId,
      kind: 'dispatch',
      status: 'queued',
      botId: targetBot.id,
      botName: targetBot.name,
      threadKey: targetThreadKey,
      targetType: 'bot',
      targetId: targetBot.id,
      sourceBotId: sourceBot.id,
      sourceBotName: sourceBot.name,
      engine,
      model: model || '',
      autonomy: autonomy || 'medium',
      includeContext: includeContext !== false,
      message: taskPrompt,
      userMsgId: dispatchMsgId,
      attachments: safeDispAttachments,
      chainId: effectiveChainId,
      chainHop: handoffDepth,
      resumeAttempts: 0,
    });
  }

  const attNotice = safeDispAttachments.length > 0 ? `（已随单透传 ${safeDispAttachments.length} 个原图/附件）` : '';
  const dispatchAttachmentBlock = formatAttachmentsForPrompt(safeDispAttachments, { isDispatch: true });
  const dispatchImagePaths = safeDispAttachments.filter((a) => a?.isImage && a?.path).map((a) => a.path);

  // 2. Enqueue per targetBot.id (FIFO serial per bot, fully parallel across different bots)
  const enqueued = botExecutionQueue.enqueue(
    targetBot.id,
    async () => {
      if (isRunCancelled(runId)) {
        runPersistenceStore.removeRun(runId);
        return;
      }

      runPersistenceStore.markRunning(runId);

      const state = {
        runId,
        botId: targetBot.id,
        botName: targetBot.name,
        engine,
        fromBot: isResumed ? `${sourceBot.name} (重启续跑)` : sourceBot.name,
        startedAt: Date.now(),
        logs: [
          {
            stream: 'system',
            text: isResumed
              ? `🔄 3847 重启自动续跑（第 ${resumeOptions.resumeAttempt}/${resumeOptions.maxResumeAttempts || DEFAULT_MAX_RESUME_ATTEMPTS} 次），承接来自 ${sourceBot.name} 的自动派单${attNotice}…\n`
              : `▶ 收到来自 ${sourceBot.name} 的自动派单${attNotice}，正在通过 ${engine} 执行…\n`,
          },
        ],
      };
      botRunStates.set(targetBot.id, state);

      // Re-read latest history when turn actually starts so queued tasks see prior finished turns
      const freshHistory = loadHistory();
      const threadTurns = Array.isArray(freshHistory[targetThreadKey]) ? freshHistory[targetThreadKey] : [];
      const selfIdx = dispatchMsgId ? threadTurns.findIndex((m) => m && m.id === dispatchMsgId) : -1;
      const priorTurns = selfIdx >= 0 ? threadTurns.slice(0, selfIdx) : threadTurns;

      const effectiveTaskMessage = isResumed
        ? `${buildResumePromptPrefix({
            resumeAttempt: resumeOptions.resumeAttempt,
            maxResumeAttempts: resumeOptions.maxResumeAttempts || DEFAULT_MAX_RESUME_ATTEMPTS,
            previousStatus: resumeOptions.previousStatus,
            interruptedAt: resumeOptions.interruptedAt,
          })}${taskPrompt}${dispatchAttachmentBlock}`
        : `${taskPrompt}${dispatchAttachmentBlock}`;

      const fullPrompt = buildPromptForBot(targetBot, effectiveTaskMessage, {
        isChannel: false,
        channelName: '',
        priorReplies: [],
        recentThreadTurns: priorTurns,
        includeContext,
      });

      let result;
      try {
        result = await runCliAgent({
          runId,
          engine,
          prompt: fullPrompt,
          autonomy,
          cwd: REPO_ROOT,
          model: resolvedModel,
          imagePaths: dispatchImagePaths,
          onLog: (txt, stream) => {
            state.logs.push({ stream, text: txt });
            if (state.logs.length > 200) state.logs.shift();
          },
        });
      } finally {
        releaseBotRunState(botRunStates, targetBot.id, runId);
      }

      if (isRunCancelled(runId)) {
        runPersistenceStore.removeRun(runId);
        return;
      }

      const doneIso = new Date().toISOString();
      const replyEntry = {
        id: `msg_${Date.now()}_${targetBot.id}`,
        role: 'assistant',
        botId: targetBot.id,
        botName: targetBot.name,
        botRole: targetBot.role,
        engine,
        content: result.content,
        exitCode: result.exitCode,
        durationMs: result.durationMs,
        createdAt: doneIso,
      };

      const h = loadHistory();
      if (!h[targetThreadKey]) h[targetThreadKey] = [];
      h[targetThreadKey].push(replyEntry);

      // Post completion receipt into #核心作战群 (keeping 白游 1-on-1 chat clean!)
      if (!h[warRoomKey]) h[warRoomKey] = [];
      h[warRoomKey].push({
        id: `msg_${Date.now()}_wr_receipt_${targetBot.id}`,
        role: 'assistant',
        botId: targetBot.id,
        botName: `${targetBot.name} · 派单回执`,
        botRole:
          result.exitCode === 0
            ? `已完成（耗时 ${(result.durationMs / 1000).toFixed(1)}s）`
            : `异常退出（退出码 ${result.exitCode} · 耗时 ${(result.durationMs / 1000).toFixed(1)}s）`,
        engine,
        content: result.content,
        exitCode: result.exitCode,
        durationMs: result.durationMs,
        createdAt: doneIso,
      });
      saveHistory(h);

      try {
        scoreboardStore.recordTaskRun({
          runId,
          botId: targetBot.id,
          prompt: taskPrompt,
          source: isResumed ? 'resume' : 'dispatch',
          fromBot: sourceBot.name,
          engine,
          startedAt: state.startedAt,
          finishedAt: doneIso,
          durationMs: result.durationMs,
          exitCode: result.exitCode,
        });
      } catch (err) {
        console.error('[scoreboard] failed to record dispatch run:', err);
      }

      // Plan A: Auto-callback @白游 in #多 Agent 协作群 & bot:baiyou 1-on-1 chat to orchestrate next hop.
      // Invoke before removing this runId so the downstream callback snapshot is already persisted on disk.
      const handoffPromise = handoffOrchestrator
        .handleTaskCompletion({
          runId,
          sourceBot: targetBot,
          result,
          tailLogs: state.logs,
          taskPrompt,
          handoffDepth,
          chainId: effectiveChainId,
          attachments: safeDispAttachments,
          autonomy,
          includeContext,
          model,
        })
        .catch((err) => {
          console.error('[handoff] auto-callback failed:', err);
        });

      runPersistenceStore.removeRun(runId);
      void handoffPromise;
    },
    {
      runId,
      label: isResumed ? '自动派单（重启续跑）' : '自动派单',
      fromBot: sourceBot.name,
      onQueued: (position) => {
        const activeState = botRunStates.get(targetBot.id);
        if (activeState) {
          activeState.logs.push({
            stream: 'system',
            text: `📥 收到来自 ${sourceBot.name} 的新派单，已进入 @${targetBot.name} 串行队列（排队第 ${position} 位），待当前任务结束后自动执行…\n`,
          });
          if (activeState.logs.length > 200) activeState.logs.shift();
        }
      },
      onCancel: () => {
        runPersistenceStore.removeRun(runId);
      },
    }
  );

  enqueued.promise.catch((err) => {
    console.error(`[botQueue] background task failed for ${targetBot.id}:`, err);
    releaseBotRunState(botRunStates, targetBot.id, runId);
    runPersistenceStore.removeRun(runId);
  });

  return {
    botId: targetBot.id,
    botName: targetBot.name,
    engine,
    runId,
    chainId: effectiveChainId,
    handoffDepth,
    queued: enqueued.queued,
    queuePosition: enqueued.position,
  };
}

const handoffOrchestrator = createHandoffOrchestrator({
  maxDepth: DEFAULT_MAX_HANDOFF_DEPTH,
  listBots,
  loadHistory,
  saveHistory,
  botRunStates,
  botExecutionQueue,
  runPersistenceStore,
  queueBusyTargets: true,
  buildPromptForBot,
  runCliAgent,
  launchBackgroundBotTask,
  resolveDispatchAttachments,
  uploadsDir: UPLOADS_DIR,
  defaultModel: DEFAULT_AGY_MODEL,
  repoRoot: REPO_ROOT,
});

function formatAttachmentsForPrompt(attachments, { isDispatch = false } = {}) {
  if (!Array.isArray(attachments) || attachments.length === 0) return '';
  const blocks = [];
  for (const att of attachments) {
    if (!att || !att.path) continue;
    const isTextLike = !att.isImage && /\.(md|txt|csv|json|log|tsv|xml|yaml|yml|js|ts|tsx|py|ps1|html|css|sql)$/i.test(att.name || '');
    if (isTextLike && fs.existsSync(att.path)) {
      const content = safeRead(att.path, '');
      const excerpt = content.length > 8000 ? content.slice(0, 8000) + '\n...(文件内容较长已截断，完整文件请直接读取原路径)' : content;
      blocks.push(`- 文本附件「${att.name}」（本地路径：${att.path}）：\n\`\`\`\n${excerpt}\n\`\`\``);
    } else if (att.isImage) {
      blocks.push(`- 图片附件「${att.name}」（本地路径：${att.path}，**请务必先用 read_file 查看该原图，严禁仅凭文字猜测盲改**）`);
    } else {
      blocks.push(`- 文件附件「${att.name}」（本地路径：${att.path}，大小：${att.sizeKB || 0} KB，请按需读取分析）`);
    }
  }
  const header = isDispatch ? '【随任务交接自动透传的老板原图/附件（动手前必须逐张查看）】' : '【用户随消息上传的附件】';
  return blocks.length > 0 ? `\n\n${header}\n${blocks.join('\n')}` : '';
}

let cachedWinProxy = { checkedAt: 0, url: '' };

function resolveWindowsSystemProxyUrl() {
  const now = Date.now();
  if (now - cachedWinProxy.checkedAt < 60_000) return cachedWinProxy.url;
  let proxyUrl = '';
  try {
    const out = execFileSync(
      'reg',
      ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'],
      { encoding: 'utf8', windowsHide: true, timeout: 2500 }
    );
    const enabled = /ProxyEnable\s+REG_DWORD\s+0x1\b/i.test(out);
    const serverMatch = out.match(/ProxyServer\s+REG_SZ\s+([^\r\n]+)/i);
    if (enabled && serverMatch && serverMatch[1]) {
      const raw = serverMatch[1].trim();
      if (raw && !raw.includes('=')) {
        proxyUrl = /^https?:\/\//i.test(raw) ? raw : `http://${raw}`;
      }
    }
  } catch {
    // ignore registry lookup failure
  }
  cachedWinProxy = { checkedAt: now, url: proxyUrl };
  return proxyUrl;
}

function buildChildProcessEnv() {
  const env = applyNonInteractiveEnv(process.env);
  const hasProxy = Boolean(env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy);
  if (!hasProxy) {
    const winProxy = resolveWindowsSystemProxyUrl();
    if (winProxy) {
      env.HTTP_PROXY = winProxy;
      env.HTTPS_PROXY = winProxy;
      env.ALL_PROXY = winProxy;
      if (!env.NO_PROXY && !env.no_proxy) {
        env.NO_PROXY = '127.0.0.1,localhost,192.168.0.0/16,10.0.0.0/8,100.64.0.0/10';
      }
    }
  }
  return env;
}

function isTransientAgyNetworkError(result) {
  if (!result || result.exitCode === 0) return false;
  if (result.stallReason || Number(result.exitCode) === STALL_EXIT_CODE) return false;
  const text = `${result.content || ''}\n${result.rawOutput || ''}`;
  return /Eligibility check failed|loadCodeAssist.*EOF|unexpected EOF|TLS handshake timeout|connection reset by peer|Client\.Timeout exceeded/i.test(text);
}

async function runCliAgent(opts) {
  if (opts.engine === 'api' || String(opts.engine || '').startsWith('api:')) {
    const cfg = loadProvidersConfig(PROVIDERS_CONFIG_FILE);
    const preferredId = String(opts.engine || '').startsWith('api:')
      ? String(opts.engine).slice(4)
      : opts.apiProviderId || '';
    const provider = resolveApiProvider(cfg, preferredId);
    const ac = new AbortController();
    activeRuns.set(opts.runId, { kill: () => ac.abort() });
    try {
      return await runOpenAiCompatAgent({
        provider,
        prompt: opts.prompt,
        imagePaths: opts.imagePaths || [],
        modelOverride: opts.modelOverride || '',
        onLog: opts.onLog,
        signal: ac.signal,
      });
    } finally {
      activeRuns.delete(opts.runId);
    }
  }
  const maxRetries = opts.engine === 'agy' ? 2 : 0;
  let attempt = 0;
  let totalDurationMs = 0;
  while (true) {
    const res = await runCliAgentOnce(opts);
    totalDurationMs += res.durationMs || 0;
    if (attempt < maxRetries && isTransientAgyNetworkError(res)) {
      attempt += 1;
      opts.onLog?.(`\n🔄 检测到代理/网络瞬断（EOF），2.5 秒后自动重试（第 ${attempt}/${maxRetries} 次）…\n`, 'system');
      await new Promise((r) => setTimeout(r, 2500));
      continue;
    }
    return { ...res, durationMs: totalDurationMs };
  }
}

function runCliAgentOnce({ runId, engine, prompt, autonomy, cwd, model, codexResumeId, codexForkId, imagePaths = [], onLog }) {
  return new Promise((resolve) => {
    const bin = resolveBinary(engine);
    if (!bin) {
      return resolve({
        exitCode: 127,
        content: `未检测到本机 ${engine} CLI，请确认已安装并加入 PATH。`,
        durationMs: 0,
        rawOutput: '',
      });
    }

    const runCwd = cwd && fs.existsSync(cwd) ? cwd : REPO_ROOT;
    const startedAt = Date.now();
    let args = [];
    let useStdin = false;
    let codexOutFile = null;
    const validImages = (imagePaths || []).filter((p) => p && fs.existsSync(p));

    let codexAddDirFlags = [];
    let agyCmdLabel = '';

    let stdinPayload = String(prompt ?? '');

    if (engine === 'agy') {
      const agyInvocation = buildAgyCliInvocation({ prompt, autonomy, runCwd, model });
      args = agyInvocation.args;
      agyCmdLabel = agyInvocation.cmdLabel;
      useStdin = Boolean(agyInvocation.useStdin);
      if (agyInvocation.stdinPayload !== undefined) {
        stdinPayload = agyInvocation.stdinPayload;
      }
    } else if (engine === 'codex') {
      codexOutFile = path.join(DATA_DIR, `codex-out-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.txt`);
      const imgFlags = validImages.flatMap((p) => ['-i', p]);
      if (codexForkId) {
        args = ['exec', 'fork', '--skip-git-repo-check', ...imgFlags, '-o', codexOutFile, codexForkId, '-'];
      } else if (codexResumeId) {
        args = ['exec', 'resume', '--all', '--skip-git-repo-check', ...imgFlags, '-o', codexOutFile, codexResumeId, '-'];
      } else {
        const sandboxMode = autonomy === 'readonly' ? 'read-only' : 'workspace-write';
        codexAddDirFlags = buildCodexExtraWriteDirFlags({ sandboxMode, runCwd });
        args = [
          'exec',
          '-C',
          runCwd,
          '-s',
          sandboxMode,
          ...codexAddDirFlags,
          '--color',
          'never',
          '--ephemeral',
          ...imgFlags,
          '-o',
          codexOutFile,
          '-',
        ];
      }
      useStdin = true;
    } else {
      args = ['exec', '--cwd', runCwd, '-o', 'text'];
      if (autonomy === 'low' || autonomy === 'medium') {
        args.push('--auto', autonomy);
      }
      useStdin = true;
    }

    const cmdLabel =
      engine === 'agy'
        ? agyCmdLabel
        : engine === 'codex'
        ? codexForkId
          ? `exec fork ${codexForkId} - (cwd: ${runCwd})`
          : codexResumeId
          ? `exec resume ${codexResumeId} - (cwd: ${runCwd})`
          : `exec -C ${runCwd} -s ${autonomy === 'readonly' ? 'read-only' : 'workspace-write'}${codexAddDirFlags.length ? ' ' + codexAddDirFlags.join(' ') : ''} -`
        : `exec --cwd ${runCwd} -o text <stdin>`;
    onLog(`$ ${path.basename(bin)} ${cmdLabel}\n`, 'system');

    let child;
    try {
      child = spawn(bin, args, {
        cwd: runCwd,
        env: buildChildProcessEnv(),
        windowsHide: true,
      });
    } catch (err) {
      if (codexOutFile && fs.existsSync(codexOutFile)) {
        try { fs.unlinkSync(codexOutFile); } catch {}
      }
      return resolve({
        exitCode: 1,
        content: `启动 ${engine} 失败：${err instanceof Error ? err.message : String(err)}`,
        durationMs: Date.now() - startedAt,
        rawOutput: '',
      });
    }
    activeRuns.set(runId, child);

    if (useStdin && child.stdin) {
      child.stdin.on('error', () => {
        // ignore EPIPE if child exits early
      });
      child.stdin.write(stdinPayload, 'utf8');
      child.stdin.end();
    }

    let stdoutBuf = '';
    let stderrBuf = '';
    let agyLineBuf = '';
    let agyTextBuf = '';
    let agyFinalResponse = '';
    let consecutiveErrorSteps = 0;
    const seenAgySteps = new Set();

    const stallGuard = createProcessStallGuard({
      engine,
      onWarn: (msg) => {
        onLog(msg, 'system');
      },
      onStall: (info) => {
        onLog(
          `\n🛑 底座防卡死超时熔断 [${info.reason}]：${info.detail}，正在强制终止进程树（PID ${child.pid ?? 'unknown'}）…\n`,
          'stderr'
        );
        try {
          terminateProcessTree(child);
        } catch {
          // ignore
        }
      },
    });

    const handleAgyJsonLine = (rawLine) => {
      const trimmed = rawLine.trim();
      if (!trimmed) return;
      let obj;
      try {
        obj = JSON.parse(trimmed);
      } catch {
        stallGuard.recordOutput(trimmed, { stream: 'stdout', isMeaningfulProgress: false });
        onLog(`${trimmed}\n`, 'stdout');
        return;
      }
      if (obj.event === 'init' && obj.init) {
        stallGuard.recordStep(`init · ${obj.init.model || 'default'}`);
        onLog(`⚡ 已连接模型: ${obj.init.model || 'default'} | 权限模式: ${obj.init.permission_mode || 'auto'}\n`, 'system');
      } else if (obj.event === 'step_update' && obj.step_update) {
        const su = obj.step_update;
        const stepType = String(su.step_type || '');
        if (su.text_delta) {
          consecutiveErrorSteps = 0;
          agyTextBuf += su.text_delta;
          stallGuard.recordOutput(su.text_delta, { stream: 'stdout', isMeaningfulProgress: true });
          onLog(su.text_delta, 'stdout');
        } else if (stepType && stepType !== 'user_input' && stepType !== 'agent_response') {
          const stepKey = `${su.step_index}:${stepType}:${su.state}`;
          if (!seenAgySteps.has(stepKey)) {
            seenAgySteps.add(stepKey);
            const detail = su.tool_name || su.summary || su.command || '';
            const dur = typeof su.duration_seconds === 'number' ? ` (${su.duration_seconds.toFixed(1)}s)` : '';
            const stepSummary = `[步骤 #${su.step_index}] ${stepType}${detail ? ` · ${detail}` : ''} [${su.state}]`;
            stallGuard.recordStep(stepSummary);
            onLog(`🔧 ${stepSummary}${dur}\n`, 'system');
            if (stepType === 'error_message' && su.state === 'DONE') {
              consecutiveErrorSteps += 1;
              if (consecutiveErrorSteps >= 4) {
                agyFinalResponse = `⚠️ **检测到模型连续报错死循环（已连续 ${consecutiveErrorSteps} 次 error_message）**，已自动熔断中止以释放排队任务，请稍后重试或切换模型。`;
                onLog(`\n🛑 连续 ${consecutiveErrorSteps} 次 error_message 触发熔断，自动终止卡死进程\n`, 'stderr');
                try {
                  terminateProcessTree(child);
                } catch {}
              }
            } else if (stepType !== 'error_message') {
              consecutiveErrorSteps = 0;
            }
          }
        }
      } else if (obj.event === 'result' && obj.result) {
        stallGuard.recordStep(`[执行结束] ${obj.result.status || 'DONE'}`);
        if (typeof obj.result.response === 'string' && obj.result.response.trim()) {
          agyFinalResponse = obj.result.response.trim();
        } else if (obj.result.status === 'ERROR' && obj.result.error) {
          const errStr = String(obj.result.error);
          agyFinalResponse = /auth/i.test(errStr)
            ? `⚠️ **Antigravity CLI 鉴权失效或超时**（\`${errStr}\`）\n\n请在电脑终端运行一次 \`agy\` 完成重新授权（或检查本地代理网络），授权完成后重发即可。`
            : `⚠️ **执行出错**：${errStr}`;
        }
        const dur = typeof obj.result.duration_seconds === 'number' ? `${obj.result.duration_seconds.toFixed(1)}s` : '';
        const turns = obj.result.num_turns ? ` · ${obj.result.num_turns} 轮` : '';
        const toks = obj.result.usage?.total_tokens ? ` · ${obj.result.usage.total_tokens} tokens` : '';
        onLog(`\n✅ 执行结束 [${obj.result.status || 'DONE'}]${dur ? ` (${dur}${turns}${toks})` : ''}\n`, 'system');
      }
    };

    child.stdout.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      stdoutBuf += text;
      if (engine === 'agy') {
        agyLineBuf += text;
        const lines = agyLineBuf.split(/\r?\n/);
        agyLineBuf = lines.pop() || '';
        for (const l of lines) handleAgyJsonLine(l);
      } else {
        stallGuard.recordOutput(text, { stream: 'stdout', isMeaningfulProgress: true });
        onLog(text, 'stdout');
      }
    });

    child.stderr.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      stderrBuf += text;
      stallGuard.recordOutput(text, { stream: 'stderr', isMeaningfulProgress: false });
      onLog(text, 'stderr');
    });

    child.on('error', (err) => {
      stallGuard.dispose();
      activeRuns.delete(runId);
      if (codexOutFile && fs.existsSync(codexOutFile)) {
        try { fs.unlinkSync(codexOutFile); } catch {}
      }
      resolve({
        exitCode: 1,
        content: `启动 ${engine} 失败：${err.message}`,
        durationMs: Date.now() - startedAt,
        rawOutput: '',
      });
    });

    child.on('close', (code) => {
      const stallInfo = stallGuard.getState().triggered;
      stallGuard.dispose();
      activeRuns.delete(runId);
      if (engine === 'agy' && agyLineBuf.trim()) {
        handleAgyJsonLine(agyLineBuf);
      }
      const durationMs = Date.now() - startedAt;
      let finalContent = '';
      if (engine === 'agy') {
        finalContent = agyFinalResponse || agyTextBuf.trim();
      } else if (codexOutFile && fs.existsSync(codexOutFile)) {
        try {
          finalContent = fs.readFileSync(codexOutFile, 'utf8').trim();
          fs.unlinkSync(codexOutFile);
        } catch {}
      }
      const rawOutput = `${stdoutBuf}\n${stderrBuf}`;
      if (stallInfo) {
        return resolve({
          exitCode: STALL_EXIT_CODE,
          content: stallGuard.buildStallReport({
            capturedContent: finalContent,
            durationMs,
          }),
          durationMs,
          rawOutput,
          stallReason: stallInfo.reason,
        });
      }
      let fallbackOutput = stdoutBuf.trim() || stderrBuf.trim();
      if (engine === 'agy' && !finalContent && /^\s*\{"event"\s*:/.test(stdoutBuf)) {
        const stderrNote = stderrBuf.trim()
          ? `\n\n<details><summary>展开错误输出</summary>\n\n\`\`\`\n${stderrBuf.trim().slice(0, 1500)}\n\`\`\`\n</details>`
          : '';
        fallbackOutput = `⚠️ 执行异常中断（退出码 ${code ?? 'unknown'}，子进程可能被外部终止或超时），未产出最终回复。请查看右侧执行日志了解中断前的步骤。${stderrNote}`;
      }
      const cleaned = finalContent || fallbackOutput || `（${engine} 执行结束，退出码 ${code}，无输出）`;
      resolve({
        exitCode: code ?? 0,
        content: cleaned,
        durationMs,
        rawOutput,
      });
    });
  });
}

app.post('/api/chat/stream', async (req, res) => {
  const {
    threadKey,
    targetType,
    targetId,
    engineOverride,
    model,
    modelOverride,
    message = '',
    attachments = [],
    autonomy = 'medium',
    includeContext = true,
  } = req.body || {};
  const requestedModel = String(modelOverride ?? model ?? '').trim() || undefined;

  const safeAttachments = Array.isArray(attachments) ? attachments : [];
  if (!String(message).trim() && safeAttachments.length === 0) {
    return res.status(400).json({ error: '消息和附件不能同时为空' });
  }
  const userMessageText = String(message).trim() || '请查看我发送的附件并进行分析处理。';
  const attachmentBlock = formatAttachmentsForPrompt(safeAttachments);
  const fullUserMessage = `${userMessageText}${attachmentBlock}`;
  const imagePaths = safeAttachments.filter((a) => a?.isImage && a?.path).map((a) => a.path);

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const sendEvent = (event, data) => {
    if (!res.writableEnded) {
      try {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      } catch {
        // client disconnected (e.g. browser refresh); keep CLI running to save result
      }
    }
  };

  const runId = `run_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  sendEvent('run_started', { runId });

  // Case 1: Native Codex session resume (with automatic fork fallback if locked by Codex desktop!)
  if (targetType === 'codex') {
    const forks = loadCodexForks();
    const effectiveSessionId = forks[targetId] || targetId;
    const session = readCodexSession(targetId);
    const sessionCwd = session?.meta?.cwd || REPO_ROOT;
    sendEvent('bot_start', {
      botId: `codex:${targetId}`,
      botName: 'Codex (原会话续聊)',
      botRole: sessionCwd,
      engine: 'codex',
    });

    let result = await runCliAgent({
      runId,
      engine: 'codex',
      prompt: fullUserMessage,
      autonomy,
      cwd: sessionCwd,
      codexResumeId: effectiveSessionId,
      imagePaths,
      onLog: (text, stream) => sendEvent('log', { botId: targetId, botName: 'Codex', stream, text }),
    });

    // If Codex Desktop currently holds the write lock on this thread, seamlessly fork it!
    if (result.exitCode !== 0 && /already has an active writer|thread-store conflict/i.test(result.rawOutput || result.content)) {
      sendEvent('log', {
        botId: targetId,
        botName: 'Codex',
        stream: 'system',
        text: `\n⚠ 原会话正在被 Codex 客户端占用写锁，自动切换为 codex exec fork 保留完整上下文继续执行…\n`,
      });
      result = await runCliAgent({
        runId,
        engine: 'codex',
        prompt: fullUserMessage,
        autonomy,
        cwd: sessionCwd,
        codexForkId: effectiveSessionId,
        imagePaths,
        onLog: (text, stream) => sendEvent('log', { botId: targetId, botName: 'Codex', stream, text }),
      });
      const idMatch = (result.rawOutput || '').match(/session id:\s*([0-9a-f-]{36})/i);
      if (idMatch && idMatch[1]) {
        const updatedForks = loadCodexForks();
        updatedForks[targetId] = idMatch[1];
        saveCodexForks(updatedForks);
      }
    }

    const replyEntry = {
      id: `msg_${Date.now()}_codex`,
      role: 'assistant',
      botId: `codex:${targetId}`,
      botName: 'Codex',
      botRole: path.basename(sessionCwd),
      engine: 'codex',
      content: result.content,
      exitCode: result.exitCode,
      durationMs: result.durationMs,
      createdAt: new Date().toISOString(),
    };
    sendEvent('bot_done', replyEntry);
    sendEvent('done', { runId });
    return res.end();
  }

  // Case 2: Antigravity GUI session continuation via agy (or engineOverride)!
  if (targetType === 'antigravity') {
    const session = readAntigravitySession(targetId);
    const recentTurns = (session?.messages || []).slice(-10);
    const transcriptSummary = recentTurns
      .map((m) => `【${m.role === 'user' ? '用户' : 'Antigravity'}】:\n${m.content.slice(0, 1500)}`)
      .join('\n\n---\n\n');

    const key = `antigravity:${targetId}`;
    const history = loadHistory();
    if (!history[key]) history[key] = [];
    history[key].push({
      id: `msg_${Date.now()}_u`,
      role: 'user',
      content: userMessageText,
      attachments: safeAttachments,
      createdAt: new Date().toISOString(),
    });
    saveHistory(history);

    const engine = engineOverride && engineOverride !== 'auto' ? engineOverride : 'agy';
    sendEvent('bot_start', {
      botId: key,
      botName: engine === 'agy' ? 'Antigravity (续聊)' : `${engine.toUpperCase()} (接力)`,
      botRole: '桌面端对话接力',
      engine,
    });

    const prompt = [
      `你正在通过多端工作台接力继续一条 Antigravity 桌面端历史对话（对话 ID: ${targetId}）。`,
      transcriptSummary ? `以下是该对话最近的上下文记录：\n\n${transcriptSummary}` : '',
      `用户最新指令（请直接承接上下文回答或执行）：\n${fullUserMessage}`,
    ]
      .filter(Boolean)
      .join('\n\n====================\n\n');

    const result = await runCliAgent({
      runId,
      engine,
      prompt,
      autonomy,
      cwd: REPO_ROOT,
      model: requestedModel,
      imagePaths,
      onLog: (text, stream) => sendEvent('log', { botId: key, botName: engine, stream, text }),
    });

    const replyEntry = {
      id: `msg_${Date.now()}_agy_cont`,
      role: 'assistant',
      botId: key,
      botName: engine === 'agy' ? 'Antigravity' : engine.toUpperCase(),
      botRole: '工作台续聊',
      engine,
      content: result.content,
      exitCode: result.exitCode,
      durationMs: result.durationMs,
      createdAt: new Date().toISOString(),
    };

    const latestHistory = loadHistory();
    if (!latestHistory[key]) latestHistory[key] = [];
    latestHistory[key].push(replyEntry);
    saveHistory(latestHistory);

    sendEvent('bot_done', replyEntry);
    sendEvent('done', { runId });
    return res.end();
  }

  // Case 3: Built-in Bots & Multi-Agent Group Channels
  const allBots = listBots();
  const botMap = new Map(allBots.map((b) => [b.id, b]));
  let targetBots = [];
  let channelName = '';

  if (targetType === 'channel') {
    const ch = CHANNELS.find((c) => c.id === targetId) || CHANNELS[0];
    channelName = ch.name;
    const msgLower = String(message).toLowerCase();
    const mentioned = allBots.filter(
      (b) =>
        msgLower.includes(`@${b.handle.toLowerCase()}`) ||
        msgLower.includes(`@${b.id.toLowerCase()}`) ||
        msgLower.includes(`@${b.name.toLowerCase()}`)
    );
    if (msgLower.includes('@all') || msgLower.includes('@全体') || mentioned.length === 0) {
      targetBots = ch.members.map((id) => botMap.get(id)).filter(Boolean);
    } else {
      targetBots = mentioned;
    }
  } else {
    const bot = botMap.get(targetId) || allBots[0];
    if (bot) targetBots = [bot];
  }

  const key = threadKey || `${targetType}:${targetId}`;
  const history = loadHistory();
  if (!history[key]) history[key] = [];
  const priorThreadTurns = [...history[key]];
  const userMsgId = `msg_${Date.now()}_u_${Math.random().toString(36).slice(2, 5)}`;
  history[key].push({
    id: userMsgId,
    role: 'user',
    content: userMessageText,
    attachments: safeAttachments,
    createdAt: new Date().toISOString(),
  });
  saveHistory(history);

  const plannedRuns = targetBots.map((bot) => {
    const engine = engineOverride && engineOverride !== 'auto' ? engineOverride : bot.defaultEngine || 'agy';
    const botRunId = targetBots.length === 1 ? runId : `${runId}_${bot.id}`;
    runPersistenceStore.upsertRun({
      runId: botRunId,
      parentRunId: runId,
      kind: 'chat',
      status: 'queued',
      botId: bot.id,
      botName: bot.name,
      threadKey: key,
      targetType: targetType === 'channel' ? 'channel' : 'bot',
      targetId: targetId || bot.id,
      channelName,
      engine,
      model: requestedModel || '',
      autonomy,
      includeContext,
      message: userMessageText,
      userMsgId,
      attachments: safeAttachments,
      resumeAttempts: 0,
    });
    return { bot, engine, botRunId };
  });

  const priorReplies = [];
  for (const { bot, engine, botRunId } of plannedRuns) {
    if (isRunCancelled(botRunId, runId)) {
      runPersistenceStore.removeRun(botRunId);
      continue;
    }

    sendEvent('bot_start', {
      botId: bot.id,
      botName: bot.name,
      botRole: bot.role,
      engine,
    });

    const botModel = requestedModel || bot.defaultModel || DEFAULT_AGY_MODEL;
    let queueOutcome;
    try {
      queueOutcome = await botExecutionQueue.enqueue(
        bot.id,
        async () => {
          if (isRunCancelled(botRunId, runId)) {
            runPersistenceStore.removeRun(botRunId);
            return { cancelled: true };
          }
          runPersistenceStore.markRunning(botRunId);

          const state = {
            runId: botRunId,
            botId: bot.id,
            botName: bot.name,
            engine,
            fromBot: null,
            startedAt: Date.now(),
            logs: [],
          };
          botRunStates.set(bot.id, state);

          const freshHist = loadHistory();
          const threadTurns = Array.isArray(freshHist[key]) ? freshHist[key] : priorThreadTurns;
          const selfIdx = threadTurns.findIndex((m) => m && m.id === userMsgId);
          const latestPriorTurns = selfIdx >= 0 ? threadTurns.slice(0, selfIdx) : priorThreadTurns;

          const fullPrompt = buildPromptForBot(bot, fullUserMessage, {
            isChannel: targetType === 'channel',
            channelName,
            priorReplies,
            recentThreadTurns: latestPriorTurns,
            includeContext,
          });

          try {
            const execResult = await runCliAgent({
              runId: botRunId,
              engine,
              prompt: fullPrompt,
              autonomy,
              cwd: REPO_ROOT,
              model: botModel,
              imagePaths,
              onLog: (text, stream) => {
                const st = botRunStates.get(bot.id);
                if (st && st.runId === botRunId) {
                  st.logs.push({ stream, text });
                  if (st.logs.length > 200) st.logs.shift();
                }
                sendEvent('log', { botId: bot.id, botName: bot.name, stream, text });
              },
            });
            return { result: execResult, latestPriorTurns };
          } finally {
            releaseBotRunState(botRunStates, bot.id, botRunId);
          }
        },
        {
          runId: botRunId,
          label: targetType === 'channel' ? `群聊 #${channelName}` : '单聊',
          fromBot: null,
          onQueued: (position) => {
            sendEvent('log', {
              botId: bot.id,
              botName: bot.name,
              stream: 'system',
              text: `⏳ @${bot.name} 当前有任务执行中，本条消息已进入串行队列（排队第 ${position} 位），待当前任务结束后自动开始…\n`,
            });
          },
          onCancel: () => {
            runPersistenceStore.removeRun(botRunId);
          },
        }
      ).promise;
    } catch (err) {
      runPersistenceStore.removeRun(botRunId);
      throw err;
    }

    if (!queueOutcome || queueOutcome.cancelled || isRunCancelled(botRunId, runId)) {
      runPersistenceStore.removeRun(botRunId);
      continue;
    }

    const { result, latestPriorTurns } = queueOutcome;

    const replyEntry = {
      id: `msg_${Date.now()}_${bot.id}`,
      role: 'assistant',
      botId: bot.id,
      botName: bot.name,
      botRole: bot.role,
      engine,
      content: result.content,
      exitCode: result.exitCode,
      durationMs: result.durationMs,
      createdAt: new Date().toISOString(),
    };
    priorReplies.push(replyEntry);

    const latestHistory = loadHistory();
    if (!latestHistory[key]) latestHistory[key] = [];
    latestHistory[key].push(replyEntry);
    saveHistory(latestHistory);

    try {
      scoreboardStore.recordTaskRun({
        runId: botRunId,
        botId: bot.id,
        prompt: fullUserMessage,
        source: targetType === 'channel' ? 'channel' : 'chat',
        fromBot: null,
        engine,
        finishedAt: replyEntry.createdAt,
        durationMs: result.durationMs,
        exitCode: result.exitCode,
      });
    } catch (err) {
      console.error('[scoreboard] failed to record chat run:', err);
    }

    sendEvent('bot_done', replyEntry);

    // Cross-Bot Auto-Dispatch! If in single-bot chat (e.g. 白游) and reply has [派单] mentioning @无限 / @鹿野,
    // automatically dispatch to their own chats and run them in parallel — carrying over user attachments!
    if (targetType === 'bot') {
      const dispatches = extractDispatchesFromReply(bot, result.content, allBots);
      if (dispatches.length > 0) {
        const dispatchChainId = `chain_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        const launched = dispatches.map((d) => {
          const dispatchAttachments = resolveDispatchAttachments({
            currentAttachments: safeAttachments,
            recentThreadTurns: latestPriorTurns,
            taskPrompt: d.taskPrompt,
            uploadsDir: UPLOADS_DIR,
          });
          return launchBackgroundBotTask({
            sourceBot: bot,
            targetBot: d.targetBot,
            taskPrompt: d.taskPrompt,
            attachments: dispatchAttachments,
            autonomy,
            includeContext,
            model: requestedModel,
            handoffDepth: 0,
            chainId: dispatchChainId,
          });
        });
        sendEvent('dispatched', { fromBot: bot.name, targets: launched });
      }
    }

    runPersistenceStore.removeRun(botRunId);

    if (bot.id === 'baiyou') {
      void handoffOrchestrator.drainQueue().catch((err) => {
        console.error('[handoff] queue drain failed:', err);
      });
    }
  }

  sendEvent('done', { runId });
  res.end();
});

function resumeChatTask(persistedRun, { maxResumeAttempts = DEFAULT_MAX_RESUME_ATTEMPTS } = {}) {
  const allBots = listBots();
  const bot = allBots.find((b) => b.id === persistedRun.botId);
  if (!bot) {
    runPersistenceStore.removeRun(persistedRun.runId);
    return Promise.resolve();
  }

  const runId = persistedRun.runId;
  const key = persistedRun.threadKey || `bot:${bot.id}`;
  const isChannel = persistedRun.targetType === 'channel';
  const channelName = persistedRun.channelName || '';
  const engine = persistedRun.engine || bot.defaultEngine || 'agy';
  const requestedModel = String(persistedRun.model || '').trim() || undefined;
  const botModel = requestedModel || bot.defaultModel || DEFAULT_AGY_MODEL;
  const autonomy = persistedRun.autonomy || 'medium';
  const includeContext = persistedRun.includeContext !== false;
  const safeAttachments = Array.isArray(persistedRun.attachments) ? persistedRun.attachments : [];
  const attachmentBlock = formatAttachmentsForPrompt(safeAttachments);
  const imagePaths = safeAttachments.filter((a) => a?.isImage && a?.path).map((a) => a.path);
  const resumePrefix = buildResumePromptPrefix({
    resumeAttempt: persistedRun.resumeAttempts || 1,
    maxResumeAttempts,
    previousStatus: persistedRun.previousStatus || 'running',
    interruptedAt: persistedRun.createdAt || null,
  });
  const effectiveUserMessage = `${resumePrefix}${String(persistedRun.message || '')}${attachmentBlock}`;

  const enqueued = botExecutionQueue.enqueue(
    bot.id,
    async () => {
      if (isRunCancelled(runId, persistedRun.parentRunId)) {
        runPersistenceStore.removeRun(runId);
        return;
      }

      runPersistenceStore.markRunning(runId);

      const state = {
        runId,
        botId: bot.id,
        botName: bot.name,
        engine,
        fromBot: '3847 重启续跑',
        startedAt: Date.now(),
        logs: [
          {
            stream: 'system',
            text: `🔄 3847 重启自动续跑（第 ${persistedRun.resumeAttempts || 1}/${maxResumeAttempts} 次），正在恢复执行…\n`,
          },
        ],
      };
      botRunStates.set(bot.id, state);

      const freshHist = loadHistory();
      const threadTurns = Array.isArray(freshHist[key]) ? freshHist[key] : [];
      const selfIdx = persistedRun.userMsgId
        ? threadTurns.findIndex((m) => m && m.id === persistedRun.userMsgId)
        : -1;
      const latestPriorTurns = selfIdx >= 0 ? threadTurns.slice(0, selfIdx) : threadTurns;

      const fullPrompt = buildPromptForBot(bot, effectiveUserMessage, {
        isChannel,
        channelName,
        priorReplies: [],
        recentThreadTurns: latestPriorTurns,
        includeContext,
      });

      let result;
      try {
        result = await runCliAgent({
          runId,
          engine,
          prompt: fullPrompt,
          autonomy,
          cwd: REPO_ROOT,
          model: botModel,
          imagePaths,
          onLog: (text, stream) => {
            const st = botRunStates.get(bot.id);
            if (st && st.runId === runId) {
              st.logs.push({ stream, text });
              if (st.logs.length > 200) st.logs.shift();
            }
          },
        });
      } finally {
        releaseBotRunState(botRunStates, bot.id, runId);
      }

      if (isRunCancelled(runId, persistedRun.parentRunId)) {
        runPersistenceStore.removeRun(runId);
        return;
      }

      const replyEntry = {
        id: `msg_${Date.now()}_${bot.id}`,
        role: 'assistant',
        botId: bot.id,
        botName: bot.name,
        botRole: bot.role,
        engine,
        content: result.content,
        exitCode: result.exitCode,
        durationMs: result.durationMs,
        createdAt: new Date().toISOString(),
      };

      const latestHistory = loadHistory();
      if (!latestHistory[key]) latestHistory[key] = [];
      latestHistory[key].push(replyEntry);
      saveHistory(latestHistory);

      try {
        scoreboardStore.recordTaskRun({
          runId,
          botId: bot.id,
          prompt: String(persistedRun.message || ''),
          source: 'resume',
          fromBot: '重启续跑',
          engine,
          startedAt: state.startedAt,
          finishedAt: replyEntry.createdAt,
          durationMs: result.durationMs,
          exitCode: result.exitCode,
        });
      } catch (err) {
        console.error('[scoreboard] failed to record resumed chat run:', err);
      }

      if (!isChannel) {
        const freshBots = listBots();
        const dispatches = extractDispatchesFromReply(bot, result.content, freshBots);
        if (dispatches.length > 0) {
          const dispatchChainId = `chain_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
          for (const d of dispatches) {
            const dispatchAttachments = resolveDispatchAttachments({
              currentAttachments: safeAttachments,
              recentThreadTurns: latestPriorTurns,
              taskPrompt: d.taskPrompt,
              uploadsDir: UPLOADS_DIR,
            });
            launchBackgroundBotTask({
              sourceBot: bot,
              targetBot: d.targetBot,
              taskPrompt: d.taskPrompt,
              attachments: dispatchAttachments,
              autonomy,
              includeContext,
              model: requestedModel,
              handoffDepth: 0,
              chainId: dispatchChainId,
            });
          }
        }
      }

      runPersistenceStore.removeRun(runId);

      if (bot.id === 'baiyou') {
        void handoffOrchestrator.drainQueue().catch((err) => {
          console.error('[handoff] queue drain failed after resume:', err);
        });
      }
    },
    {
      runId,
      label: isChannel ? `群聊 #${channelName}（重启续跑）` : '单聊（重启续跑）',
      fromBot: '重启续跑',
      onCancel: () => {
        runPersistenceStore.removeRun(runId);
      },
    }
  );

  return enqueued.promise.catch((err) => {
    console.error(`[recovery] resumed chat task failed for ${bot.id}:`, err);
    releaseBotRunState(botRunStates, bot.id, runId);
    runPersistenceStore.removeRun(runId);
  });
}

function resumeDispatchTask(persistedRun, { maxResumeAttempts = DEFAULT_MAX_RESUME_ATTEMPTS } = {}) {
  const allBots = listBots();
  const targetBot = allBots.find((b) => b.id === persistedRun.botId);
  if (!targetBot) {
    runPersistenceStore.removeRun(persistedRun.runId);
    return Promise.resolve();
  }
  const sourceBot =
    allBots.find((b) => b.id === persistedRun.sourceBotId) || {
      id: persistedRun.sourceBotId || 'baiyou',
      name: persistedRun.sourceBotName || '白游',
      defaultEngine: 'agy',
    };

  launchBackgroundBotTask({
    sourceBot,
    targetBot,
    taskPrompt: persistedRun.message || '',
    attachments: Array.isArray(persistedRun.attachments) ? persistedRun.attachments : [],
    autonomy: persistedRun.autonomy || 'medium',
    includeContext: persistedRun.includeContext !== false,
    model: persistedRun.model || undefined,
    handoffDepth: Number(persistedRun.chainHop || 0),
    chainId: persistedRun.chainId || undefined,
    resumeOptions: {
      runId: persistedRun.runId,
      dispatchMsgId: persistedRun.userMsgId || '',
      resumeAttempt: persistedRun.resumeAttempts || 1,
      maxResumeAttempts,
      previousStatus: persistedRun.previousStatus || 'running',
      interruptedAt: persistedRun.createdAt || null,
    },
  });
}

const startupRecoveryCoordinator = createStartupRecoveryCoordinator({
  runPersistenceStore,
  listBots,
  loadHistory,
  saveHistory,
  resumeChatTask,
  resumeDispatchTask,
  resumeHandoffCallback: (run, opts) => handoffOrchestrator.resumeCallbackItem(run, opts),
  handoffOrchestrator,
});

const LOCAL_IMAGE_ALLOWED_ROOTS = getDefaultAllowedImageRoots({
  repoRoot: REPO_ROOT,
});

// Read-only local image preview proxy for browser-blocked file:/// screenshot links
app.get('/api/local-image', (req, res) => {
  const rawPath = typeof req.query?.path === 'string' ? req.query.path : '';
  const resolved = resolveAllowedLocalImage(rawPath, {
    allowedRoots: LOCAL_IMAGE_ALLOWED_ROOTS,
  });
  if (!resolved.ok) {
    return res.status(resolved.status).json({ error: resolved.error });
  }
  res.setHeader('Content-Type', resolved.contentType);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, max-age=300');
  if (resolved.ext === '.svg') {
    res.setHeader('Content-Security-Policy', 'sandbox');
  }
  return res.sendFile(resolved.filePath);
});

// List generated report files across .data/reports and docs/reports (newest first)
app.get('/api/reports', (_req, res) => {
  try {
    const items = listReportFiles([
      { dir: DATA_REPORTS_DIR, source: 'data' },
      { dir: REPORTS_DIR, source: 'docs' },
    ]);
    return res.json({
      ok: true,
      updatedAt: new Date().toISOString(),
      total: items.length,
      items,
    });
  } catch (err) {
    console.error('[reports] failed to list report files:', err);
    return res.status(500).json({ error: '读取报告文件列表失败' });
  }
});

// Prevent unmatched /api/*, /reports/*, /uploads/*, /tts-cache/* requests from falling through to the SPA index.html fallback
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API route not found' });
});

app.use('/reports', (req, res) => {
  res.setHeader('X-Workbench-Report-Status', 'not-found');
  res.setHeader('Cache-Control', 'no-store');
  const wantsHtml =
    /\.html?$/i.test(req.path || '') ||
    String(req.headers.accept || '').toLowerCase().includes('text/html');
  if (wantsHtml) {
    return res.status(404).type('html').send(renderReportNotFoundHtml(req.originalUrl || `/reports${req.path || ''}`));
  }
  return res.status(404).json({ error: 'Report file not found', path: req.originalUrl || `/reports${req.path || ''}` });
});

app.use('/uploads', (req, res) => {
  res.status(404).json({ error: 'Upload file not found', path: req.originalUrl || `/uploads${req.path || ''}` });
});

app.use('/tts-cache', (req, res) => {
  res.status(404).json({ error: 'TTS cache file not found', path: req.originalUrl || `/tts-cache${req.path || ''}` });
});

if (fs.existsSync(DIST_DIR)) {
  app.use(express.static(DIST_DIR));
  app.get('/{*splat}', (_req, res) => {
    res.sendFile(path.join(DIST_DIR, 'index.html'));
  });
}

export {
  loadAntigravityTitleMap,
  resolveAntigravityTitle,
  listAntigravitySessions,
  readAntigravitySession,
};

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectRun) {
  app.listen(PORT, '0.0.0.0', () => {
    const urls = getNetworkUrls();
    console.log(`Multi-Agent Workbench API running on 0.0.0.0:${PORT}`);
    console.log(`  Local:     ${urls.local}`);
    if (urls.lan) console.log(`  LAN:       ${urls.lan}`);
    if (urls.tailscale) console.log(`  Tailscale: ${urls.tailscale}`);

    // Auto-resume interrupted tasks persisted prior to restart
    void startupRecoveryCoordinator
      .recoverOnStartup()
      .then((summary) => {
        lastRecoverySummary = {
          at: new Date().toISOString(),
          resumableCount: summary.resumableCount,
          exhaustedCount: summary.exhaustedCount,
          expiredCount: summary.expiredCount,
          cancelledCount: summary.cancelledCount,
          resumedRunIds: summary.resumedRunIds,
          exhaustedRunIds: summary.exhaustedRunIds,
        };
        if (summary.resumableCount > 0 || summary.exhaustedCount > 0 || summary.expiredCount > 0) {
          console.log(
            `[recovery] startup scan complete: resumed=${summary.resumableCount}, exhausted=${summary.exhaustedCount}, expired=${summary.expiredCount}, cancelled=${summary.cancelledCount}`
          );
        }
      })
      .catch((err) => {
        console.error('[recovery] startup auto-resume failed:', err);
      });
  });
}
