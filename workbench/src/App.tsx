import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  Bot,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  Copy,
  Cpu,
  Download,
  FileText,
  Film,
  Filter,
  GripVertical,
  Hash,
  KeyRound,
  Layers,
  ListTodo,
  Loader2,
  Menu,
  MessageSquare,
  Moon,
  Palette,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  RefreshCw,
  Reply,
  Save,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Square,
  Sun,
  Terminal,
  Trash2,
  Upload,
  Volume2,
  VolumeX,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { AntigravityLogo, AVATAR_CHOICES, BotAvatar, BrandLogo, CodexLogo, USER_AVATAR_SRC, USER_PROFILE } from './components/BrandAvatars';
import { ApiProvidersModal, MuseVideoModal } from './components/ApiAndMuseModals';
import { ChatComposerBar, type ChatComposerBarHandle } from './components/ChatComposerBar';
import { ReportPreviewModal, RichMessageContent, type ActionCardReplyPayload } from './components/RichMessageContent';
import type { ReportLinkItem } from './components/reportLinks';
import { ReportsPanel } from './components/ReportsPanel';
import {
  buildActionReplyMessage,
  collectAllPendingActions,
  collectAutoAckedActionIds,
  pruneAckedActionIds,
  summarizeAlertBody,
  type PendingActionItem,
} from './components/actionNeeded';
import { ScoreboardModal, ScoreboardSidebarCard } from './components/ScoreboardPanel';
import { matchMessageToTaskLine, TaskLinesPanel } from './components/TaskLinesPanel';
import type {
  BotInfo,
  ChannelInfo,
  ChatAttachment,
  ChatMessage,
  EngineId,
  ExternalSessionDetail,
  ExternalSessionItem,
  HealthInfo,
  LogEntry,
  ReportFileItem,
  ReportsSnapshot,
  RunningBotState,
  ScoreboardSeverity,
  ScoreboardSnapshot,
  TaskLineItem,
  TaskLinesSnapshot,
  TaskLineStatus,
  TtsConfig,
} from './types';

type Selection =
  | { type: 'channel'; id: string }
  | { type: 'bot'; id: string }
  | { type: 'antigravity'; id: string }
  | { type: 'codex'; id: string };

type RightTab = 'tasks' | 'reports' | 'terminal' | 'soul' | 'qa' | 'progress';
type ThemeMode = 'dark' | 'light';
type DensityMode = 'relaxed' | 'standard' | 'tight';

interface AccentPreset {
  id: string;
  label: string;
  hex: string;
}

const ACCENT_PRESETS: AccentPreset[] = [
  { id: 'blue', label: '蔚蓝', hex: '#2f8cff' },
  { id: 'emerald', label: '翡翠绿', hex: '#22c97a' },
  { id: 'amber', label: '琥珀金', hex: '#eab308' },
  { id: 'orange', label: '落日橙', hex: '#ff7a1a' },
  { id: 'crimson', label: '绯红', hex: '#f03e4d' },
  { id: 'orchid', label: '星云紫', hex: '#c84cf5' },
  { id: 'violet', label: '电光紫', hex: '#7d5cff' },
  { id: 'cyan', label: '青碧', hex: '#14c8dc' },
  { id: 'coral', label: '珊瑚红', hex: '#ff6b57' },
];

interface ChatBackdropPreset {
  src: string;
  className?: string;
}

// 按对话通道（bot:<id> / channel:<id>）独立配置常态聊天背景，未配置通道不显示
const CHAT_AMBIENT_BACKDROPS: Record<string, ChatBackdropPreset> = {
  'bot:laojun': {
    src: '/avatars/chat-ambient-bg.png',
  },
  'bot:baiyou': {
    src: '/avatars/chat-ambient-baiyou.jpg',
    className: 'chat-ambient-art--baiyou',
  },
};

function formatTime(iso: string) {
  try {
    const d = new Date(iso);
    return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

function shortFolder(cwd?: string) {
  if (!cwd) return '';
  const parts = cwd.replace(/\\/g, '/').split('/').filter(Boolean);
  return parts[parts.length - 1] || cwd;
}

const SIDEBAR_DEFAULT_WIDTH = 276;
const SIDEBAR_MIN_WIDTH = 240;
const SIDEBAR_MAX_WIDTH = 460;

function clampSidebarWidth(width: number): number {
  const viewportMax =
    typeof window !== 'undefined'
      ? Math.max(SIDEBAR_MIN_WIDTH, Math.floor(window.innerWidth * 0.45))
      : SIDEBAR_MAX_WIDTH;
  const maxAllowed = Math.min(SIDEBAR_MAX_WIDTH, viewportMax);
  return Math.round(Math.max(SIDEBAR_MIN_WIDTH, Math.min(maxAllowed, width)));
}

export default function App() {
  // ==================== THEME & APPEARANCE STATE ====================
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
    const saved = Number(localStorage.getItem('zszm_sidebar_width'));
    if (Number.isFinite(saved) && saved >= SIDEBAR_MIN_WIDTH) {
      return clampSidebarWidth(saved);
    }
    return SIDEBAR_DEFAULT_WIDTH;
  });
  const [isResizingSidebar, setIsResizingSidebar] = useState(false);
  const sidebarWidthRef = useRef(sidebarWidth);
  useEffect(() => {
    sidebarWidthRef.current = sidebarWidth;
  }, [sidebarWidth]);

  useEffect(() => {
    const handleWindowResize = () => {
      setSidebarWidth((cur) => clampSidebarWidth(cur));
    };
    window.addEventListener('resize', handleWindowResize);
    return () => window.removeEventListener('resize', handleWindowResize);
  }, []);

  const handleStartResizeSidebar = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = sidebarWidthRef.current;
    setIsResizingSidebar(true);
    const prevCursor = document.body.style.cursor;
    document.body.style.cursor = 'col-resize';

    const onPointerMove = (ev: PointerEvent) => {
      const next = clampSidebarWidth(startWidth + (ev.clientX - startX));
      setSidebarWidth(next);
    };

    const onPointerUp = () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      document.body.style.cursor = prevCursor;
      setIsResizingSidebar(false);
      localStorage.setItem('zszm_sidebar_width', String(sidebarWidthRef.current));
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
  };

  const handleResetSidebarWidth = () => {
    const resetWidth = clampSidebarWidth(SIDEBAR_DEFAULT_WIDTH);
    setSidebarWidth(resetWidth);
    localStorage.setItem('zszm_sidebar_width', String(resetWidth));
  };

  const sidebarScaleFactor = useMemo(
    () => Math.max(0, Math.min(1, (sidebarWidth - SIDEBAR_DEFAULT_WIDTH) / (SIDEBAR_MAX_WIDTH - SIDEBAR_DEFAULT_WIDTH))),
    [sidebarWidth]
  );

  const [themeMode, setThemeMode] = useState<ThemeMode>(() => {
    const saved = localStorage.getItem('zszm_theme');
    return saved === 'light' ? 'light' : 'dark';
  });
  const [accentId, setAccentId] = useState<string>(() => localStorage.getItem('zszm_accent') || 'coral');
  const [density, setDensity] = useState<DensityMode>(() => {
    const saved = localStorage.getItem('zszm_density');
    return saved === 'relaxed' || saved === 'tight' ? saved : 'standard';
  });
  const [cornerRadius, setCornerRadius] = useState<number>(() => {
    const saved = Number(localStorage.getItem('zszm_radius'));
    return [4, 8, 12, 16].includes(saved) ? saved : 12;
  });
  const [smoothAnim, setSmoothAnim] = useState<boolean>(() => localStorage.getItem('zszm_anim') !== '0');
  const [themeModalOpen, setThemeModalOpen] = useState(false);

  const currentAccent = useMemo(
    () => ACCENT_PRESETS.find((a) => a.id === accentId) || ACCENT_PRESETS[ACCENT_PRESETS.length - 1],
    [accentId]
  );

  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-theme', themeMode);
    root.style.setProperty('--accent', currentAccent.hex);
    root.style.setProperty('--radius-card', `${cornerRadius}px`);
    localStorage.setItem('zszm_theme', themeMode);
    localStorage.setItem('zszm_accent', currentAccent.id);
    localStorage.setItem('zszm_density', density);
    localStorage.setItem('zszm_radius', String(cornerRadius));
    localStorage.setItem('zszm_anim', smoothAnim ? '1' : '0');
  }, [themeMode, currentAccent, density, cornerRadius, smoothAnim]);

  // ==================== WORKSPACE STATE ====================
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [bots, setBots] = useState<BotInfo[]>([]);
  const [customBotOrder, setCustomBotOrder] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem('zszm_bot_order');
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.map(String) : [];
    } catch {
      return [];
    }
  });
  const [draggingBotId, setDraggingBotId] = useState<string | null>(null);
  const botCardRefs = useRef<Record<string, HTMLDivElement | null>>({});

  const orderedBots = useMemo(() => {
    if (!customBotOrder.length) return bots;
    const rank = new Map(customBotOrder.map((id, idx) => [id, idx]));
    return [...bots].sort((a, b) => {
      const ra = rank.has(a.id) ? (rank.get(a.id) as number) : 1000 + bots.indexOf(a);
      const rb = rank.has(b.id) ? (rank.get(b.id) as number) : 1000 + bots.indexOf(b);
      return ra - rb;
    });
  }, [bots, customBotOrder]);

  const orderedBotsRef = useRef<BotInfo[]>(orderedBots);
  useEffect(() => {
    orderedBotsRef.current = orderedBots;
  }, [orderedBots]);

  const persistBotOrder = (nextOrder: string[]) => {
    setCustomBotOrder(nextOrder);
    try {
      localStorage.setItem('zszm_bot_order', JSON.stringify(nextOrder));
    } catch {}
    fetch('/api/bots/order', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ order: nextOrder }),
    }).catch(() => {});
  };

  const handleBotDragStart = (e: React.PointerEvent, botId: string) => {
    e.preventDefault();
    e.stopPropagation();
    const initialIds = orderedBotsRef.current.map((b) => b.id);
    let currentOrder = [...initialIds];
    setCustomBotOrder(currentOrder);
    setDraggingBotId(botId);

    const onMove = (ev: PointerEvent) => {
      ev.preventDefault();
      const y = ev.clientY;
      const fromIdx = currentOrder.indexOf(botId);
      if (fromIdx < 0) return;
      let targetIdx = fromIdx;
      for (let i = 0; i < currentOrder.length; i++) {
        const id = currentOrder[i];
        const el = botCardRefs.current[id];
        if (!el) continue;
        const rect = el.getBoundingClientRect();
        const mid = rect.top + rect.height / 2;
        if (i < fromIdx && y < mid) {
          targetIdx = i;
          break;
        }
        if (i > fromIdx && y > mid) {
          targetIdx = i;
        }
      }
      if (targetIdx !== fromIdx) {
        const next = [...currentOrder];
        next.splice(fromIdx, 1);
        next.splice(targetIdx, 0, botId);
        currentOrder = next;
        setCustomBotOrder(next);
      }
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      setDraggingBotId(null);
      persistBotOrder(currentOrder);
    };

    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };
  const [channels, setChannels] = useState<ChannelInfo[]>([]);
  const [history, setHistory] = useState<Record<string, ChatMessage[]>>({});
  const [docs, setDocs] = useState({
    qaChecklist: '',
    progress: '',
    handoff: '',
    latestGuiSync: '',
  });

  const [agySessions, setAgySessions] = useState<ExternalSessionItem[]>([]);
  const [codexSessions, setCodexSessions] = useState<ExternalSessionItem[]>([]);
  const [extDetail, setExtDetail] = useState<ExternalSessionDetail | null>(null);
  const [loadingExt, setLoadingExt] = useState(false);

  const [selection, setSelection] = useState<Selection>({ type: 'bot', id: 'baiyou' });
  const [engineOverride, setEngineOverride] = useState<'auto' | EngineId>('auto');
  const [autonomy, setAutonomy] = useState<'readonly' | 'low' | 'medium'>(() => {
    const saved = localStorage.getItem('zszm_autonomy');
    return saved === 'readonly' || saved === 'low' || saved === 'medium' ? saved : 'medium';
  });
  const [includeContext, setIncludeContext] = useState(true);

  const [pendingAttachments, setPendingAttachments] = useState<ChatAttachment[]>([]);
  const [queuedMessages, setQueuedMessages] = useState<
    Record<string, Array<{ id: string; text: string; attachments: ChatAttachment[]; replyActionIds?: string[] }>>
  >({});
  const [uploadingAttachment, setUploadingAttachment] = useState(false);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [threadRuns, setThreadRuns] = useState<
    Record<string, { runId: string | null; runningBot: { botId: string; botName: string; engine: EngineId } | null }>
  >({});
  const [bgRunningBots, setBgRunningBots] = useState<Record<string, RunningBotState>>({});
  const [watchdogActive, setWatchdogActive] = useState(false);
  const [logs, setLogs] = useState<LogEntry[]>([]);

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [rightOpen, setRightOpen] = useState(() => (typeof window !== 'undefined' ? window.innerWidth >= 1120 : true));
  const [rightTab, setRightTab] = useState<RightTab>('tasks');
  const [taskLines, setTaskLines] = useState<TaskLineItem[]>([]);
  const [activeTaskLineId, setActiveTaskLineId] = useState<string | null>(null);
  const [reportFiles, setReportFiles] = useState<ReportFileItem[]>([]);
  const [reportsLoading, setReportsLoading] = useState(false);
  const [reportsUnavailable, setReportsUnavailable] = useState(false);
  const [isRefreshingAll, setIsRefreshingAll] = useState(false);
  const refreshingAllRef = useRef(false);
  const [previewReport, setPreviewReport] = useState<ReportLinkItem | null>(null);
  const [soulSubTab, setSoulSubTab] = useState<'SOUL.md' | 'MEMORY.md' | 'KNOWLEDGE'>('SOUL.md');
  const [editorDraft, setEditorDraft] = useState('');
  const [savingFile, setSavingFile] = useState(false);
  const [uploadingKnowledge, setUploadingKnowledge] = useState(false);
  const [confirmDeleteBot, setConfirmDeleteBot] = useState<BotInfo | null>(null);
  const [previewImage, setPreviewImage] = useState<{ url: string; name: string } | null>(null);
  const [previewZoom, setPreviewZoom] = useState(1);
  const [toast, setToast] = useState<string | null>(null);
  const [ackedActionIds, setAckedActionIds] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem('zszm_acked_action_ids');
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  });
  const [highlightedMsgId, setHighlightedMsgId] = useState<string | null>(null);
  const highlightTimerRef = useRef<number | null>(null);
  const [replyingAction, setReplyingAction] = useState<PendingActionItem | null>(null);
  const [actionBannerExpanded, setActionBannerExpanded] = useState(true);
  const pendingJumpMsgIdRef = useRef<string | null>(null);
  const composerBarRef = useRef<ChatComposerBarHandle | null>(null);
  const pendingLogsBufferRef = useRef<LogEntry[]>([]);
  const logFlushTimerRef = useRef<number | null>(null);

  const enqueueLogEntry = useCallback((entry: LogEntry) => {
    pendingLogsBufferRef.current.push(entry);
    if (logFlushTimerRef.current !== null) return;
    logFlushTimerRef.current = window.setTimeout(() => {
      logFlushTimerRef.current = null;
      const batch = pendingLogsBufferRef.current;
      if (batch.length === 0) return;
      pendingLogsBufferRef.current = [];
      setLogs((prev) => {
        const merged = prev.length + batch.length > 320 ? [...prev.slice(-(300 - Math.min(batch.length, 300))), ...batch.slice(-300)] : [...prev, ...batch];
        return merged;
      });
    }, 200);
  }, []);

  useEffect(() => {
    return () => {
      if (logFlushTimerRef.current !== null) {
        window.clearTimeout(logFlushTimerRef.current);
        logFlushTimerRef.current = null;
      }
    };
  }, []);

  const [mobileAccessModal, setMobileAccessModal] = useState(false);
  const [voiceModalOpen, setVoiceModalOpen] = useState(false);
  const [apiModalOpen, setApiModalOpen] = useState(false);
  const [museModalOpen, setMuseModalOpen] = useState(false);
  const [scoreboard, setScoreboard] = useState<ScoreboardSnapshot | null>(null);
  const [scoreboardModalOpen, setScoreboardModalOpen] = useState(false);
  const [scoreboardModalBotId, setScoreboardModalBotId] = useState<string | 'all'>('all');
  const [ttsConfig, setTtsConfig] = useState<TtsConfig>({
    provider: 'edge',
    hasSiliconflowKey: false,
    siliconflowKeyMask: '',
    siliconflowBaseUrl: 'https://api.siliconflow.cn/v1',
    siliconflowModel: 'FunAudioLLM/CosyVoice2-0.5B',
    hasFishKey: false,
    fishKeyMask: '',
    autoSpeak: false,
  });
  const [sfKeyDraft, setSfKeyDraft] = useState('');
  const [fishKeyDraft, setFishKeyDraft] = useState('');
  const [syncingVoices, setSyncingVoices] = useState(false);
  const [uploadingVoiceBotId, setUploadingVoiceBotId] = useState<string | null>(null);
  const [speakingMsgId, setSpeakingMsgId] = useState<string | null>(null);
  const [loadingSpeakMsgId, setLoadingSpeakMsgId] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const ttsAbortRef = useRef<AbortController | null>(null);
  const speakSeqRef = useRef(0);
  const ttsConfigRef = useRef<TtsConfig>(ttsConfig);
  useEffect(() => {
    ttsConfigRef.current = ttsConfig;
  }, [ttsConfig]);

  const [newBotModal, setNewBotModal] = useState(false);
  const [newBotForm, setNewBotForm] = useState({
    name: '',
    role: '',
    group: '渠道客户 / 垂类裂变',
    defaultEngine: 'agy' as EngineId,
    avatarImage: '/avatars/explorer.svg',
    soul: '',
  });

  const chatEndRef = useRef<HTMLDivElement>(null);
  const logEndRef = useRef<HTMLDivElement>(null);
  const fileUploadRef = useRef<HTMLInputElement>(null);
  const chatAttachmentRef = useRef<HTMLInputElement>(null);
  const abortMapRef = useRef<Record<string, AbortController>>({});

  useEffect(() => {
    if (!previewImage) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPreviewImage(null);
      } else if (e.key === '+' || e.key === '=') {
        setPreviewZoom((z) => Math.min(4, Number((z + 0.25).toFixed(2))));
      } else if (e.key === '-') {
        setPreviewZoom((z) => Math.max(0.5, Number((z - 0.25).toFixed(2))));
      } else if (e.key === '0') {
        setPreviewZoom(1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [previewImage]);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 2600);
  };

  const safeParseJson = async <T = any>(res: Response): Promise<T | null> => {
    if (!res.ok) return null;
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (!ct.includes('application/json')) return null;
    try {
      return (await res.json()) as T;
    } catch {
      return null;
    }
  };

  const safeFetchJson = async <T = any>(url: string, init?: RequestInit): Promise<T | null> => {
    try {
      const res = await fetch(url, { cache: 'no-store', ...init });
      return await safeParseJson<T>(res);
    } catch {
      return null;
    }
  };

  const fetchScoreboard = async () => {
    const data = await safeFetchJson<ScoreboardSnapshot>('/api/scoreboard');
    if (data?.members) setScoreboard(data);
  };

  const fetchTaskLines = async () => {
    const data = await safeFetchJson<TaskLinesSnapshot>('/api/task-lines');
    if (data && Array.isArray(data.items)) {
      setTaskLines(data.items);
    }
  };

  const fetchReports = useCallback(async () => {
    setReportsLoading(true);
    try {
      const data = await safeFetchJson<ReportsSnapshot>('/api/reports');
      if (data && Array.isArray(data.items)) {
        setReportFiles(data.items);
        setReportsUnavailable(false);
      } else {
        setReportsUnavailable(true);
      }
    } catch {
      setReportsUnavailable(true);
    } finally {
      setReportsLoading(false);
    }
  }, []);

  const handleCreateTaskLine = async (payload: { title: string; ownerBotId: string | null }) => {
    try {
      const res = await fetch('/api/task-lines', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await safeParseJson<TaskLinesSnapshot & { error?: string; item?: TaskLineItem }>(res);
      if (!data) {
        showToast('后端待空闲重启后生效');
        return;
      }
      if (Array.isArray(data.items)) {
        setTaskLines(data.items);
      }
      if (data.item) {
        showToast(`已新建任务线 ${data.item.id}`);
      }
    } catch {
      showToast('创建任务线失败');
    }
  };

  const handleUpdateTaskLineStatus = async (id: string, status: TaskLineStatus) => {
    try {
      const res = await fetch(`/api/task-lines/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status }),
      });
      const data = await safeParseJson<TaskLinesSnapshot & { error?: string }>(res);
      if (!data) {
        showToast('后端待空闲重启后生效');
        return;
      }
      if (Array.isArray(data.items)) {
        setTaskLines(data.items);
      }
      if (status === 'closed' && activeTaskLineId === id) {
        setActiveTaskLineId(null);
      }
      showToast(status === 'closed' ? `${id} 已归档结案` : `${id} 已重新打开`);
    } catch {
      showToast('更新任务线状态失败');
    }
  };

  const handleOpenScoreboard = (botId: string | 'all') => {
    setScoreboardModalBotId(botId);
    setScoreboardModalOpen(true);
    setMobileMenuOpen(false);
    void fetchScoreboard();
  };

  const handleCreateScoreboardIncident = async (payload: {
    botId: string;
    date: string;
    severity: ScoreboardSeverity;
    title: string;
    description: string;
    rootCause: string;
  }) => {
    const res = await fetch('/api/scoreboard/incidents', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (!ct.includes('application/json')) {
      throw new Error('得分看板后端接口待重启生效，请待任务空闲后重启 3847');
    }
    const data = await res.json();
    if (!res.ok || !data?.ok) {
      throw new Error(data?.error || '登记错题失败');
    }
    if (data.members) setScoreboard(data);
    showToast('已入账新错题');
  };

  const handleUpdateScoreboardIncident = async (
    id: string,
    payload: { status?: 'open' | 'resolved'; reviewNote?: string }
  ) => {
    const res = await fetch(`/api/scoreboard/incidents/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (!ct.includes('application/json')) {
      throw new Error('得分看板后端接口待重启生效，请待任务空闲后重启 3847');
    }
    const data = await res.json();
    if (!res.ok || !data?.ok) {
      throw new Error(data?.error || '更新错题状态失败');
    }
    if (data.members) setScoreboard(data);
    showToast(payload.status === 'resolved' ? '已标记复盘改正（+2 分）' : '已重开为待复盘');
  };

  const ackedBootSyncedRef = useRef(false);
  const ackedActionIdsRef = useRef<string[]>(ackedActionIds);
  useEffect(() => {
    ackedActionIdsRef.current = ackedActionIds;
  }, [ackedActionIds]);

  const pushAckedActionsToServer = async (ids: string[]): Promise<boolean> => {
    const clean = ids.filter(Boolean);
    if (clean.length === 0) return true;
    try {
      const res = await fetch('/api/acked-actions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ add: clean }),
      });
      if (res.ok) {
        void fetchTaskLines();
      }
      return res.ok;
    } catch {
      return false;
    }
  };

  const mergeRemoteAckedActions = (remoteIds: unknown): boolean => {
    if (!Array.isArray(remoteIds)) return false;
    const cleanRemote = remoteIds.filter((id): id is string => typeof id === 'string' && Boolean(id.trim()));
    if (!ackedBootSyncedRef.current) {
      const remoteSet = new Set(cleanRemote);
      const localOnly = ackedActionIdsRef.current.filter((id) => !remoteSet.has(id));
      if (localOnly.length === 0) {
        ackedBootSyncedRef.current = true;
      } else {
        void pushAckedActionsToServer(localOnly).then((ok) => {
          if (ok) ackedBootSyncedRef.current = true;
        });
      }
    }
    const currentSet = new Set(ackedActionIdsRef.current);
    const hasRemoteAddition = cleanRemote.some((id) => !currentSet.has(id));
    setAckedActionIds((prev) => {
      const prevSet = new Set(prev);
      let changed = false;
      const merged = [...prev];
      for (const id of cleanRemote) {
        if (!prevSet.has(id)) {
          prevSet.add(id);
          merged.push(id);
          changed = true;
        }
      }
      if (!changed) return prev;
      const next = merged.slice(-500);
      try {
        localStorage.setItem('zszm_acked_action_ids', JSON.stringify(next));
      } catch {
        // ignore storage quota errors
      }
      return next;
    });
    return hasRemoteAddition;
  };

  const fetchAll = async (): Promise<boolean> => {
    let workspaceOk = false;
    const workspaceTask = (async () => {
      try {
        const w = await safeFetchJson<any>('/api/workspace');
        if (!w) {
          showToast('无法连接本地后端服务（端口 3847）');
          return;
        }
        workspaceOk = true;
        setBots(w.bots || []);
        setChannels(w.channels || []);
        setHistory(w.history || {});
        setDocs(w.docs || { qaChecklist: '', progress: '', handoff: '', latestGuiSync: '' });
        if (Array.isArray(w.ackedActionIds)) {
          mergeRemoteAckedActions(w.ackedActionIds);
        }
      } catch {
        showToast('无法连接本地后端服务（端口 3847）');
      }
    })();

    const externalSessionsTask = (async () => {
      try {
        const e = await safeFetchJson<any>('/api/external-sessions');
        if (e) {
          setAgySessions(e.antigravity || []);
          setCodexSessions(e.codex || []);
        }
      } catch {
        // non-critical: keep workspace available
      }
    })();

    const healthTask = (async () => {
      try {
        const h = await safeFetchJson<HealthInfo>('/api/health');
        if (h) setHealth(h);
      } catch {
        // non-critical
      }
    })();

    const ttsConfigTask = (async () => {
      try {
        const td = await safeFetchJson<any>('/api/tts/config');
        if (td?.config) setTtsConfig(td.config);
      } catch {
        // non-critical
      }
    })();

    const scoreboardTask = (async () => {
      try {
        const sd = await safeFetchJson<ScoreboardSnapshot>('/api/scoreboard');
        if (sd?.members) setScoreboard(sd);
      } catch {
        // non-critical: backend may not have restarted yet
      }
    })();

    const taskLinesTask = (async () => {
      try {
        const td = await safeFetchJson<TaskLinesSnapshot>('/api/task-lines');
        if (td && Array.isArray(td.items)) setTaskLines(td.items);
      } catch {
        // non-critical: backend may not have restarted yet
      }
    })();

    const reportsTask = (async () => {
      try {
        await fetchReports();
      } catch {
        // non-critical: backend may not have restarted yet
      }
    })();

    await workspaceTask;
    await Promise.allSettled([
      externalSessionsTask,
      healthTask,
      ttsConfigTask,
      scoreboardTask,
      taskLinesTask,
      reportsTask,
    ]);
    return workspaceOk;
  };

  const handleManualRefresh = async () => {
    if (refreshingAllRef.current) return;
    refreshingAllRef.current = true;
    setIsRefreshingAll(true);
    const minSpin = new Promise((resolve) => setTimeout(resolve, 320));
    try {
      const runsTask = (async () => {
        const qs = historyVersionRef.current
          ? `?sinceVersion=${encodeURIComponent(historyVersionRef.current)}`
          : '';
        const data = await safeFetchJson<any>(`/api/runs/status${qs}`);
        if (!data) return;
        if (data.historyVersion) {
          historyVersionRef.current = String(data.historyVersion);
        }
        if (data.runningBots && typeof data.runningBots === 'object') {
          setBgRunningBots(data.runningBots);
        }
        setWatchdogActive(Boolean(data.watchdog?.active));
      })();

      const extDetailTask = (async () => {
        if (selection.type !== 'antigravity' && selection.type !== 'codex') return;
        const data = await safeFetchJson<ExternalSessionDetail>(
          `/api/external-sessions/${selection.type}/${encodeURIComponent(selection.id)}`
        );
        if (data) setExtDetail(data);
      })();

      const [workspaceOk] = await Promise.all([fetchAll(), runsTask, extDetailTask, minSpin]);
      if (workspaceOk) {
        showToast('已刷新会话与状态');
      }
    } finally {
      refreshingAllRef.current = false;
      setIsRefreshingAll(false);
    }
  };

  useEffect(() => {
    fetchAll();
  }, []);

  const threadRunsRef = useRef(threadRuns);
  useEffect(() => {
    threadRunsRef.current = threadRuns;
  }, [threadRuns]);

  const threadKeyRef = useRef(`${selection.type}:${selection.id}`);
  useEffect(() => {
    threadKeyRef.current = `${selection.type}:${selection.id}`;
  }, [selection.type, selection.id]);

  // Poll live background bot executions & sync history across all bots seamlessly
  const hasBgRunning = Object.keys(bgRunningBots).length > 0;
  const prevBgRunningCountRef = useRef(0);
  useEffect(() => {
    const curCount = Object.keys(bgRunningBots).length;
    if (curCount < prevBgRunningCountRef.current) {
      void fetchScoreboard();
      void fetchTaskLines();
    }
    prevBgRunningCountRef.current = curCount;
  }, [bgRunningBots]);
  const isWatchingLiveThread =
    (selection.type === 'bot' && selection.id === 'baiyou') ||
    (selection.type === 'channel' && selection.id === 'dev-qa-room');
  const historyVersionRef = useRef<string>('');
  const pollInFlightRef = useRef<boolean>(false);
  useEffect(() => {
    let active = true;
    const poll = async () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (pollInFlightRef.current) return;
      pollInFlightRef.current = true;
      try {
        const qs = historyVersionRef.current
          ? `?sinceVersion=${encodeURIComponent(historyVersionRef.current)}`
          : '';
        const r = await fetch(`/api/runs/status${qs}`);
        if (!r.ok || !active) return;
        const data = await r.json();
        if (data.historyVersion) {
          historyVersionRef.current = String(data.historyVersion);
        }
        const incomingRunning: Record<string, RunningBotState> = data.runningBots || {};
        setBgRunningBots((prev) => {
          const prevKeys = Object.keys(prev);
          const nextKeys = Object.keys(incomingRunning);
          if (prevKeys.length === nextKeys.length) {
            let same = true;
            for (const k of nextKeys) {
              const a = prev[k];
              const b = incomingRunning[k];
              if (
                !a ||
                !b ||
                a.runId !== b.runId ||
                a.botId !== b.botId ||
                a.engine !== b.engine ||
                a.fromBot !== b.fromBot ||
                a.startedAt !== b.startedAt
              ) {
                same = false;
                break;
              }
            }
            if (same) return prev;
          }
          return incomingRunning;
        });
        setWatchdogActive(Boolean(data.watchdog?.active));
        const ackedChanged = Array.isArray(data.ackedActionIds)
          ? mergeRemoteAckedActions(data.ackedActionIds)
          : false;
        if (data.history) {
          const incoming = data.history as Record<string, ChatMessage[]>;
          setHistory((prev) => {
            // Preserve in-flight optimistic local user messages across all foreground-running threads
            const activeKeys = Object.keys(threadRunsRef.current);
            if (activeKeys.length > 0) {
              let merged: Record<string, ChatMessage[]> | null = null;
              for (const k of activeKeys) {
                const prevList = prev[k] || [];
                const nextList = incoming[k] || [];
                const localPending = prevList.filter(
                  (m) =>
                    typeof m.id === 'string' &&
                    m.id.startsWith('local_') &&
                    !nextList.some((nm) => nm.role === 'user' && nm.content === m.content)
                );
                if (localPending.length > 0) {
                  if (!merged) merged = { ...incoming };
                  merged[k] = [...nextList, ...localPending];
                }
              }
              if (merged) return merged;
            }
            return incoming;
          });
          void fetchTaskLines();
        } else if (ackedChanged) {
          void fetchTaskLines();
        }
      } catch {
        // ignore transient errors
      } finally {
        pollInFlightRef.current = false;
      }
    };
    poll();
    const intervalMs = hasBgRunning || watchdogActive ? 1800 : isWatchingLiveThread ? 3500 : 8000;
    const timer = setInterval(poll, intervalMs);
    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible') {
        void poll();
      }
    };
    window.addEventListener('focus', handleVisibilityOrFocus);
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener('focus', handleVisibilityOrFocus);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
    };
  }, [hasBgRunning, watchdogActive, isWatchingLiveThread]);

  useEffect(() => {
    if (selection.type !== 'antigravity' && selection.type !== 'codex') {
      setExtDetail(null);
      return;
    }
    let cancelled = false;
    setLoadingExt(true);
    fetch(`/api/external-sessions/${selection.type}/${encodeURIComponent(selection.id)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled) setExtDetail(data);
      })
      .catch(() => {
        if (!cancelled) showToast('加载历史会话失败');
      })
      .finally(() => {
        if (!cancelled) setLoadingExt(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selection.type, selection.id]);

  const threadKey = `${selection.type}:${selection.id}`;
  const isExternal = selection.type === 'antigravity' || selection.type === 'codex';
  const rawMessages = isExternal ? extDetail?.messages || [] : history[threadKey] || [];
  const activeTaskLine = useMemo(
    () => (activeTaskLineId ? taskLines.find((t) => t.id === activeTaskLineId) || null : null),
    [activeTaskLineId, taskLines]
  );
  const pendingDecisionTaskCount = useMemo(
    () => taskLines.filter((t) => t.status === 'pending_decision').length,
    [taskLines]
  );
  const messages = useMemo(() => {
    if (!activeTaskLine || isExternal) return rawMessages;
    return rawMessages.filter((m) => matchMessageToTaskLine(m, activeTaskLine));
  }, [rawMessages, activeTaskLine, isExternal]);
  const [visibleMsgLimit, setVisibleMsgLimit] = useState<number>(40);
  useEffect(() => {
    setVisibleMsgLimit(40);
  }, [threadKey, activeTaskLineId]);
  const hiddenMsgCount = Math.max(0, messages.length - visibleMsgLimit);
  const visibleMessages = useMemo(
    () => (hiddenMsgCount > 0 ? messages.slice(hiddenMsgCount) : messages),
    [messages, hiddenMsgCount]
  );

  const handleSelectTaskLine = (taskLineId: string | null) => {
    setActiveTaskLineId(taskLineId);
    if (taskLineId && typeof window !== 'undefined' && window.innerWidth < 1280) {
      setRightOpen(false);
    }
  };

  const handleReplyPendingTask = (item: TaskLineItem) => {
    setActiveTaskLineId(item.id);
    if (!(selection.type === 'bot' && selection.id === 'baiyou')) {
      selectItem({ type: 'bot', id: 'baiyou' });
    }
    if (typeof window !== 'undefined' && window.innerWidth < 1280) {
      setRightOpen(false);
    }
    window.setTimeout(() => {
      composerBarRef.current?.setDraftPrefix(`[${item.id} · ${item.title}]`);
    }, 60);
  };

  const autoRepliedActionIds = useMemo(() => collectAutoAckedActionIds(history), [history]);

  const ackedActionSet = useMemo(() => {
    const set = new Set(ackedActionIds);
    for (const id of autoRepliedActionIds) set.add(id);
    return set;
  }, [ackedActionIds, autoRepliedActionIds]);

  const actionSourceLabels = useMemo(() => {
    const map: Record<string, string> = {};
    for (const b of bots) map[`bot:${b.id}`] = b.name;
    for (const c of channels) map[`channel:${c.id}`] = `#${c.name}`;
    return map;
  }, [bots, channels]);

  const allPendingActions = useMemo(
    () =>
      collectAllPendingActions(history, ackedActionSet, {
        sourceLabels: actionSourceLabels,
        precomputedAutoAcked: autoRepliedActionIds,
      }),
    [history, ackedActionSet, actionSourceLabels, autoRepliedActionIds]
  );

  const totalPendingActionCount = allPendingActions.length;

  // Prune stale acked IDs once history is loaded so localStorage stays clean
  useEffect(() => {
    if (Object.keys(history).length === 0 || ackedActionIds.length === 0) return;
    const pruned = pruneAckedActionIds(ackedActionIds, history);
    if (pruned.length !== ackedActionIds.length) {
      setAckedActionIds(pruned);
      try {
        localStorage.setItem('zszm_acked_action_ids', JSON.stringify(pruned));
      } catch {
        // ignore storage quota errors
      }
    }
  }, [history, ackedActionIds]);

  const acknowledgeActionIds = (ids: string[], opts?: { silent?: boolean }) => {
    const cleanIds = ids.filter(Boolean);
    if (cleanIds.length === 0) return;
    setAckedActionIds((prev) => {
      const existing = new Set(prev);
      let changed = false;
      const merged = [...prev];
      for (const id of cleanIds) {
        if (!existing.has(id)) {
          existing.add(id);
          merged.push(id);
          changed = true;
        }
      }
      if (!changed) return prev;
      const next = merged.slice(-500);
      try {
        localStorage.setItem('zszm_acked_action_ids', JSON.stringify(next));
      } catch {
        // ignore storage quota errors
      }
      return next;
    });
    void pushAckedActionsToServer(cleanIds);
    if (!opts?.silent) showToast('已确认该提醒');
  };

  const handleAcknowledgePendingItem = (item: PendingActionItem) => {
    acknowledgeActionIds([item.itemId, ...(item.mirrorItemIds || [])]);
    setReplyingAction((cur) => (cur?.itemId === item.itemId ? null : cur));
  };

  const handleAcknowledgeAllPending = () => {
    if (allPendingActions.length === 0) return;
    const ids: string[] = [];
    for (const item of allPendingActions) {
      ids.push(item.itemId, ...(item.mirrorItemIds || []));
    }
    acknowledgeActionIds(ids, { silent: true });
    setReplyingAction(null);
    showToast(`已全部确认（${allPendingActions.length} 项）`);
  };

  const handleJumpToActionMessage = (messageId: string) => {
    const el = document.getElementById(`msg-${messageId}`);
    if (el) {
      el.scrollIntoView({ behavior: smoothAnim ? 'smooth' : 'auto', block: 'center' });
      setHighlightedMsgId(messageId);
      if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = window.setTimeout(() => {
        setHighlightedMsgId((cur) => (cur === messageId ? null : cur));
      }, 3200);
    }
  };

  const handleJumpToPendingAction = (item: PendingActionItem) => {
    if (threadKey === item.sourceThreadKey) {
      handleJumpToActionMessage(item.messageId);
      return;
    }
    pendingJumpMsgIdRef.current = item.messageId;
    if (item.sourceThreadKey.startsWith('bot:')) {
      selectItem({ type: 'bot', id: item.sourceThreadKey.slice(4) });
    } else if (item.sourceThreadKey.startsWith('channel:')) {
      selectItem({ type: 'channel', id: item.sourceThreadKey.slice(8) });
    }
  };

  useEffect(() => {
    const targetMsgId = pendingJumpMsgIdRef.current;
    if (!targetMsgId) return;
    const timer = window.setTimeout(() => {
      const el = document.getElementById(`msg-${targetMsgId}`);
      if (el) {
        pendingJumpMsgIdRef.current = null;
        handleJumpToActionMessage(targetMsgId);
      }
    }, 80);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadKey, messages.length]);

  const handleStartReplyAction = (item: PendingActionItem) => {
    setReplyingAction(item);
    if (!(selection.type === 'bot' && selection.id === 'baiyou')) {
      selectItem({ type: 'bot', id: 'baiyou' });
    }
    window.setTimeout(() => {
      composerBarRef.current?.focus();
    }, 60);
  };

  const handleReplyFromMessageCard = (msg: ChatMessage, payload: ActionCardReplyPayload) => {
    const matched = allPendingActions.find((item) => item.itemId === payload.itemId);
    if (matched) {
      handleStartReplyAction(matched);
      return;
    }
    const sourceLabel =
      actionSourceLabels[threadKey] ||
      (threadKey.startsWith('channel:') ? '群聊' : msg.botName || '智能体');
    handleStartReplyAction({
      itemId: payload.itemId,
      sourceThreadKey: threadKey,
      sourceLabel,
      messageId: msg.id,
      alertIndex: payload.alertIndex,
      botName: msg.botName || sourceLabel,
      label: payload.label,
      body: payload.body,
      summary: payload.summary,
      createdAt: msg.createdAt,
    });
  };

  const activeChannel = useMemo(
    () => (selection.type === 'channel' ? channels.find((c) => c.id === selection.id) : null),
    [selection, channels]
  );

  const activeBot = useMemo(() => {
    if (selection.type === 'bot') return bots.find((b) => b.id === selection.id) || bots[0] || null;
    return bots[0] || null;
  }, [selection, bots]);

  useEffect(() => {
    if (activeBot && (soulSubTab === 'SOUL.md' || soulSubTab === 'MEMORY.md')) {
      setEditorDraft(soulSubTab === 'SOUL.md' ? activeBot.soul : activeBot.memory);
    }
  }, [activeBot?.id, soulSubTab, bots]);

  const currentThreadRun = threadRuns[threadKey] || null;
  const isRunningHere = Boolean(currentThreadRun);
  const activeRunIdHere = currentThreadRun?.runId || null;
  const runningBotHere = currentThreadRun?.runningBot || null;

  const fgRunningBotIds = useMemo(() => {
    const set = new Set<string>();
    for (const st of Object.values(threadRuns)) {
      if (st.runningBot?.botId) set.add(st.runningBot.botId);
    }
    return set;
  }, [threadRuns]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: smoothAnim ? 'smooth' : 'auto' });
  }, [messages.length, runningBotHere?.botId, smoothAnim]);

  useEffect(() => {
    if (!rightOpen || rightTab !== 'terminal') return;
    logEndRef.current?.scrollIntoView({ behavior: 'auto' });
  }, [logs.length, rightOpen, rightTab]);

  // Auto-send next queued message once the current foreground & background task finishes
  const isCurrentThreadBusy = isRunningHere || (selection.type === 'bot' && Boolean(bgRunningBots[selection.id]));
  const currentQueue = queuedMessages[threadKey] || [];
  useEffect(() => {
    if (isCurrentThreadBusy || currentQueue.length === 0) return;
    const [nextItem, ...rest] = currentQueue;
    setQueuedMessages((prev) => ({
      ...prev,
      [threadKey]: rest,
    }));
    handleSend(nextItem.text, nextItem.attachments, {
      bypassQueue: true,
      replyActionIds: nextItem.replyActionIds,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isCurrentThreadBusy, threadKey, currentQueue.length]);

  const groupedBots = useMemo(() => {
    const map = new Map<string, BotInfo[]>();
    for (const b of bots) {
      const g = b.group || '其他';
      if (!map.has(g)) map.set(g, []);
      map.get(g)!.push(b);
    }
    return Array.from(map.entries());
  }, [bots]);

  const selectItem = (next: Selection) => {
    setSelection(next);
    setMobileMenuOpen(false);
  };

  const uploadFilesToChat = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;
    setUploadingAttachment(true);
    try {
      const added: ChatAttachment[] = [];
      for (const file of files) {
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ''));
          reader.onerror = () => reject(new Error('读取文件失败'));
          reader.readAsDataURL(file);
        });
        const res = await fetch('/api/uploads', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            filename: file.name || `paste_${Date.now()}.png`,
            mime: file.type || '',
            dataBase64: dataUrl,
          }),
        });
        if (res.ok) {
          const data = await res.json();
          if (data.attachment) added.push(data.attachment);
        }
      }
      if (added.length > 0) {
        setPendingAttachments((prev) => [...prev, ...added]);
        showToast(`已添加 ${added.length} 个附件`);
      }
    } catch {
      showToast('附件上传失败，请重试');
    } finally {
      setUploadingAttachment(false);
    }
  };

  const handleComposerPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const files: File[] = [];
    for (const item of Array.from(items)) {
      if (item.kind === 'file') {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length > 0) {
      e.preventDefault();
      uploadFilesToChat(files);
    }
  };

  const handleStop = async (silent = false) => {
    const stopThreadKey = threadKey;
    const targetRunId =
      activeRunIdHere || (selection.type === 'bot' ? bgRunningBots[selection.id]?.runId : null);
    if (targetRunId) {
      await fetch('/api/chat/stop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ runId: targetRunId }),
      }).catch(() => {});
    }
    abortMapRef.current[stopThreadKey]?.abort();
    delete abortMapRef.current[stopThreadKey];
    setThreadRuns((prev) => {
      if (!prev[stopThreadKey]) return prev;
      const next = { ...prev };
      delete next[stopThreadKey];
      return next;
    });
    if (selection.type === 'bot' && bgRunningBots[selection.id]) {
      setBgRunningBots((prev) => {
        const next = { ...prev };
        delete next[selection.id];
        return next;
      });
    }
    if (!silent) showToast('已停止当前执行');
  };

  const handleSend = async (
    overrideText?: string,
    overrideAttachments?: ChatAttachment[],
    opts?: { forceInterrupt?: boolean; bypassQueue?: boolean; replyActionIds?: string[]; fromComposer?: boolean }
  ) => {
    const isComposerSend = Boolean(opts?.fromComposer);
    const rawText = (overrideText ?? '').trim();
    const attachmentsToSend =
      overrideAttachments ?? (isComposerSend ? pendingAttachments : []);
    if (!rawText && attachmentsToSend.length === 0) return;

    const reqThreadKey = threadKey;
    const reqSelection = selection;
    const reqIsExternal = isExternal;

    const activeReplyAction =
      isComposerSend && reqThreadKey === 'bot:baiyou' ? replyingAction : null;
    const text = activeReplyAction
      ? buildActionReplyMessage(activeReplyAction, rawText)
      : rawText;
    const replyActionIdsToAck = activeReplyAction
      ? [activeReplyAction.itemId, ...(activeReplyAction.mirrorItemIds || [])]
      : opts?.replyActionIds || [];

    const currentBgRun = reqSelection.type === 'bot' ? bgRunningBots[reqSelection.id] : null;
    const isBusyHere = Boolean(threadRuns[reqThreadKey]) || Boolean(currentBgRun);

    // Default behavior when bot is busy: queue safely without killing the active long-running task!
    if (isBusyHere && !opts?.forceInterrupt && !opts?.bypassQueue) {
      const qItem = {
        id: `q_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        text,
        attachments: attachmentsToSend,
        replyActionIds: replyActionIdsToAck.length > 0 ? replyActionIdsToAck : undefined,
      };
      setQueuedMessages((prev) => ({
        ...prev,
        [reqThreadKey]: [...(prev[reqThreadKey] || []), qItem],
      }));
      if (isComposerSend) {
        setPendingAttachments([]);
        if (activeReplyAction) setReplyingAction(null);
      }
      showToast('已加入排队，当前任务完成后将自动发送（不中断正在跑的任务）');
      return;
    }

    if (isBusyHere && opts?.forceInterrupt) {
      await handleStop(true);
      await new Promise((r) => setTimeout(r, 150));
      showToast('已手动打断当前任务并立即执行');
    }

    if (isComposerSend) {
      setPendingAttachments([]);
      if (activeReplyAction) setReplyingAction(null);
    }

    const displayContent = text || '请查看我发送的附件并进行分析处理。';
    const userMsg: ChatMessage = {
      id: `local_${Date.now()}`,
      role: 'user',
      content: displayContent,
      attachments: attachmentsToSend.length > 0 ? attachmentsToSend : undefined,
      createdAt: new Date().toISOString(),
    };

    if (reqIsExternal) {
      setExtDetail((prev) => (prev ? { ...prev, messages: [...prev.messages, userMsg] } : prev));
    } else {
      setHistory((prev) => ({
        ...prev,
        [reqThreadKey]: [...(prev[reqThreadKey] || []), userMsg],
      }));
    }

    setThreadRuns((prev) => ({
      ...prev,
      [reqThreadKey]: { runId: null, runningBot: null },
    }));
    if (window.innerWidth >= 1120) {
      setRightOpen(true);
      setRightTab((cur) => (cur === 'tasks' || cur === 'reports' ? cur : 'terminal'));
    }

    const ctrl = new AbortController();
    abortMapRef.current[reqThreadKey] = ctrl;

    try {
      const res = await fetch('/api/chat/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          threadKey: reqThreadKey,
          targetType: reqSelection.type,
          targetId: reqSelection.id,
          engineOverride,
          message: text,
          attachments: attachmentsToSend,
          autonomy,
          includeContext,
        }),
        signal: ctrl.signal,
      });

      if (!res.ok || !res.body) throw new Error(`请求失败 (${res.status})`);

      // Single-item reply accepted by server -> clear only this action item (and its dual-write mirrors)
      if (replyActionIdsToAck.length > 0) {
        acknowledgeActionIds(replyActionIdsToAck, { silent: true });
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';

      const processBlock = (block: string) => {
        const lines = block.split(/\r?\n/);
        let eventName = 'message';
        let dataStr = '';
        for (const l of lines) {
          if (l.startsWith('event:')) eventName = l.slice(6).trim();
          else if (l.startsWith('data:')) dataStr += l.slice(5).trim();
        }
        if (!dataStr) return;
        let payload: any;
        try {
          payload = JSON.parse(dataStr);
        } catch {
          return;
        }

        if (eventName === 'run_started') {
          setThreadRuns((prev) => ({
            ...prev,
            [reqThreadKey]: {
              runId: payload.runId,
              runningBot: prev[reqThreadKey]?.runningBot || null,
            },
          }));
        } else if (eventName === 'bot_start') {
          setThreadRuns((prev) => ({
            ...prev,
            [reqThreadKey]: {
              runId: prev[reqThreadKey]?.runId || null,
              runningBot: { botId: payload.botId, botName: payload.botName, engine: payload.engine },
            },
          }));
          setLogs((prev) => [
            ...prev,
            {
              id: `log_${Date.now()}_${Math.random()}`,
              botName: payload.botName,
              stream: 'system',
              text: `\n▶ 启动 ${payload.botName} (${payload.engine})\n`,
              ts: new Date().toLocaleTimeString('zh-CN'),
            },
          ]);
        } else if (eventName === 'log') {
          enqueueLogEntry({
            id: `log_${Date.now()}_${Math.random()}`,
            botName: payload.botName || 'CLI',
            stream: payload.stream || 'stdout',
            text: payload.text || '',
            ts: new Date().toLocaleTimeString('zh-CN'),
          });
        } else if (eventName === 'bot_done') {
          const msgObj = payload as ChatMessage;
          if (reqIsExternal) {
            if (threadKeyRef.current === reqThreadKey) {
              setExtDetail((prev) => (prev ? { ...prev, messages: [...prev.messages, msgObj] } : prev));
            }
          } else {
            setHistory((prev) => ({
              ...prev,
              [reqThreadKey]: [...(prev[reqThreadKey] || []), msgObj],
            }));
          }
          if (ttsConfigRef.current.autoSpeak && msgObj?.content && msgObj.role === 'assistant') {
            void handleSpeakMessage(msgObj);
          }
        } else if (eventName === 'dispatched') {
          const names = (payload.targets || []).map((t: any) => t.botName).join('、');
          if (names) {
            showToast(`已自动派单给 ${names}，点击左侧角色可实时查看执行进度`);
          }
          // Trigger immediate status refresh so sidebar cards light up immediately
          fetch('/api/runs/status')
            .then((r) => (r.ok ? r.json() : null))
            .then((d) => {
              if (d) {
                setBgRunningBots(d.runningBots || {});
                if (d.history) setHistory(d.history);
              }
            })
            .catch(() => {});
        } else if (eventName === 'done') {
          setThreadRuns((prev) => {
            if (!prev[reqThreadKey]) return prev;
            return {
              ...prev,
              [reqThreadKey]: { ...prev[reqThreadKey], runningBot: null },
            };
          });
        }
      };

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split('\n\n');
        buffer = parts.pop() || '';
        for (const p of parts) {
          if (p.trim()) processBlock(p);
        }
      }
    } catch (err: any) {
      if (err?.name !== 'AbortError') showToast(err?.message || '执行出错');
    } finally {
      setThreadRuns((prev) => {
        if (!prev[reqThreadKey]) return prev;
        const next = { ...prev };
        delete next[reqThreadKey];
        return next;
      });
      if (abortMapRef.current[reqThreadKey] === ctrl) {
        delete abortMapRef.current[reqThreadKey];
      }
    }
  };

  // Stable ref-backed callbacks so React.memo on ChatComposerBar is never invalidated by App re-renders
  const composerHandlersRef = useRef({
    handleComposerPaste,
    handleStop,
    handleSend,
  });
  composerHandlersRef.current = {
    handleComposerPaste,
    handleStop,
    handleSend,
  };
  const stableComposerAttach = useCallback(() => {
    chatAttachmentRef.current?.click();
  }, []);
  const stableComposerPaste = useCallback((e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    composerHandlersRef.current.handleComposerPaste(e);
  }, []);
  const stableComposerStop = useCallback(() => {
    void composerHandlersRef.current.handleStop(false);
  }, []);
  const stableComposerSubmit = useCallback((text: string) => {
    void composerHandlersRef.current.handleSend(text, undefined, { fromComposer: true });
  }, []);

  const handleClearThread = async () => {
    if (isExternal) {
      showToast('原会话记录保存在本地，仅可刷新查看');
      return;
    }
    await fetch(`/api/history/${encodeURIComponent(threadKey)}`, { method: 'DELETE' });
    setHistory((prev) => {
      const next = { ...prev };
      delete next[threadKey];
      return next;
    });
    showToast('已清空当前对话记录');
  };

  const handleSaveBotFile = async () => {
    if (!activeBot || (soulSubTab !== 'SOUL.md' && soulSubTab !== 'MEMORY.md')) return;
    setSavingFile(true);
    try {
      const res = await fetch(`/api/bots/${encodeURIComponent(activeBot.id)}/files`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ file: soulSubTab, content: editorDraft }),
      });
      if (res.ok) {
        const data = await res.json();
        setBots(data.bots || []);
        showToast(`已保存 ${activeBot.name} 的${soulSubTab === 'SOUL.md' ? '角色人设' : '历史记忆'}`);
      }
    } finally {
      setSavingFile(false);
    }
  };

  const stopSpeaking = () => {
    speakSeqRef.current += 1;
    if (ttsAbortRef.current) {
      try {
        ttsAbortRef.current.abort();
      } catch {}
      ttsAbortRef.current = null;
    }
    if (audioRef.current) {
      try {
        audioRef.current.onended = null;
        audioRef.current.onerror = null;
        audioRef.current.pause();
        audioRef.current.currentTime = 0;
        audioRef.current.src = '';
        audioRef.current.load();
      } catch {}
      audioRef.current = null;
    }
    setSpeakingMsgId(null);
    setLoadingSpeakMsgId(null);
  };

  const handleSpeakMessage = async (msg: { id: string; botId?: string; content: string }) => {
    if (speakingMsgId === msg.id || loadingSpeakMsgId === msg.id) {
      stopSpeaking();
      return;
    }
    stopSpeaking();
    const mySeq = ++speakSeqRef.current;
    const ac = new AbortController();
    ttsAbortRef.current = ac;
    setLoadingSpeakMsgId(msg.id);
    const botId = msg.botId || 'baiyou';

    const playAudioUrl = (url: string, { markPlayingOnCanPlay = false } = {}) =>
      new Promise<void>((resolve, reject) => {
        if (speakSeqRef.current !== mySeq || ac.signal.aborted) {
          resolve();
          return;
        }
        const audio = new Audio(url);
        audio.preload = 'auto';
        audioRef.current = audio;

        let settled = false;
        const finish = (err?: Error) => {
          if (settled) return;
          settled = true;
          audio.onended = null;
          audio.onerror = null;
          audio.onplaying = null;
          if (audioRef.current === audio) audioRef.current = null;
          if (err) reject(err);
          else resolve();
        };

        audio.onplaying = () => {
          if (speakSeqRef.current !== mySeq) return;
          if (markPlayingOnCanPlay) {
            setLoadingSpeakMsgId(null);
            setSpeakingMsgId(msg.id);
          }
        };
        audio.onended = () => finish();
        audio.onerror = () => finish(new Error('音频流播放中断'));

        const playPromise = audio.play();
        if (!markPlayingOnCanPlay) {
          setLoadingSpeakMsgId(null);
          setSpeakingMsgId(msg.id);
        }
        if (playPromise && typeof playPromise.then === 'function') {
          playPromise
            .then(() => {
              if (speakSeqRef.current !== mySeq || ac.signal.aborted) {
                try {
                  audio.pause();
                  audio.src = '';
                } catch {}
                finish();
              } else {
                setLoadingSpeakMsgId(null);
                setSpeakingMsgId(msg.id);
              }
            })
            .catch((err) => finish(err instanceof Error ? err : new Error('语音播放被浏览器拦截')));
        }
      });

    try {
      // Plan 1+2: split into first-sentence fast chunk + remaining chunks with streaming & concurrent prefetch
      let planChunks: Array<{ index: number; text: string; cached: boolean; url: string | null }> | null = null;
      try {
        const planRes = await fetch('/api/tts/plan', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ botId, text: msg.content }),
          signal: ac.signal,
        });
        const ct = (planRes.headers.get('content-type') || '').toLowerCase();
        if (planRes.ok && ct.includes('application/json')) {
          const planData = await planRes.json();
          if (Array.isArray(planData?.chunks) && planData.chunks.length > 0) {
            planChunks = planData.chunks;
          }
        } else if (planRes.status === 400 && ct.includes('application/json')) {
          const errData = await planRes.json().catch(() => ({}));
          throw new Error(errData?.error || '这条消息没有可朗读的文字内容');
        }
      } catch (planErr: any) {
        if (planErr?.name === 'AbortError' || speakSeqRef.current !== mySeq) return;
        if (planErr?.message && planErr.message.includes('没有可朗读')) throw planErr;
        // Backend may not have restarted yet: fallback to legacy /api/tts/speak
        planChunks = null;
      }

      if (speakSeqRef.current !== mySeq || ac.signal.aborted) return;

      if (planChunks && planChunks.length > 0) {
        const buildStreamUrl = (chunkText: string) =>
          `/api/tts/stream?botId=${encodeURIComponent(botId)}&text=${encodeURIComponent(chunkText)}&raw=1`;

        // Prefetch subsequent uncached chunks concurrently (max 2 in flight) while chunk 0 streams
        const prefetchedUrls = new Map<number, Promise<string | null>>();
        const schedulePrefetch = (startIdx: number) => {
          const targets = planChunks!.slice(startIdx).filter((c) => !c.cached && !c.url);
          if (targets.length === 0) return;
          const concurrency = 2;
          let cursor = 0;
          const resolvers = new Map<number, (url: string | null) => void>();
          for (const c of targets) {
            prefetchedUrls.set(
              c.index,
              new Promise<string | null>((resolve) => {
                resolvers.set(c.index, resolve);
              })
            );
          }
          const runWorker = async () => {
            while (cursor < targets.length && !ac.signal.aborted && speakSeqRef.current === mySeq) {
              const target = targets[cursor++];
              const resolve = resolvers.get(target.index);
              try {
                const r = await fetch('/api/tts/speak', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ botId, text: target.text, skipExtract: true }),
                  signal: ac.signal,
                });
                const d = await r.json().catch(() => null);
                resolve?.(r.ok && d?.url ? d.url : null);
              } catch {
                resolve?.(null);
              }
            }
            // Resolve any remaining skipped items cleanly
            for (const c of targets) {
              if (ac.signal.aborted || speakSeqRef.current !== mySeq) {
                resolvers.get(c.index)?.(null);
              }
            }
          };
          for (let w = 0; w < Math.min(concurrency, targets.length); w++) {
            void runWorker();
          }
        };

        if (planChunks.length > 1) {
          schedulePrefetch(1);
        }

        for (let i = 0; i < planChunks.length; i++) {
          if (speakSeqRef.current !== mySeq || ac.signal.aborted) break;
          const chunk = planChunks[i];
          let playUrl = chunk.url;
          if (!playUrl) {
            if (i === 0) {
              // Chunk 0: stream immediately from upstream for minimum time-to-first-audio
              playUrl = buildStreamUrl(chunk.text);
            } else {
              // Subsequent chunks: await prefetched cache URL if ready, else stream directly
              const prefetched = prefetchedUrls.get(chunk.index);
              const resolvedUrl = prefetched ? await prefetched : null;
              if (speakSeqRef.current !== mySeq || ac.signal.aborted) break;
              playUrl = resolvedUrl || buildStreamUrl(chunk.text);
            }
          }
          await playAudioUrl(playUrl, { markPlayingOnCanPlay: i === 0 });
        }

        if (speakSeqRef.current === mySeq) {
          setLoadingSpeakMsgId(null);
          setSpeakingMsgId((cur) => (cur === msg.id ? null : cur));
        }
        return;
      }

      // Legacy fallback when backend hasn't restarted yet
      const res = await fetch('/api/tts/speak', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ botId, text: msg.content }),
        signal: ac.signal,
      });
      const data = await res.json();
      if (speakSeqRef.current !== mySeq) return;
      if (!res.ok || !data?.url) {
        throw new Error(data?.error || '语音合成失败');
      }
      await playAudioUrl(data.url);
      if (speakSeqRef.current === mySeq) {
        setLoadingSpeakMsgId(null);
        setSpeakingMsgId((cur) => (cur === msg.id ? null : cur));
      }
    } catch (err: any) {
      if (err?.name === 'AbortError' || speakSeqRef.current !== mySeq) return;
      setLoadingSpeakMsgId(null);
      setSpeakingMsgId(null);
      showToast(err?.message || '语音播放失败');
    } finally {
      if (ttsAbortRef.current === ac) ttsAbortRef.current = null;
    }
  };

  const handleSaveTtsConfig = async (patch: Partial<TtsConfig> & { siliconflowApiKey?: string; fishApiKey?: string }) => {
    const res = await fetch('/api/tts/config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    const data = await res.json();
    if (res.ok && data?.config) {
      setTtsConfig(data.config);
      if (patch.siliconflowApiKey) setSfKeyDraft('');
      if (patch.fishApiKey) setFishKeyDraft('');
      return data.config as TtsConfig;
    }
    throw new Error(data?.error || '保存语音配置失败');
  };

  const handleSyncVoices = async () => {
    setSyncingVoices(true);
    try {
      if (sfKeyDraft.trim()) {
        await handleSaveTtsConfig({ siliconflowApiKey: sfKeyDraft.trim(), provider: 'siliconflow' });
      }
      const res = await fetch('/api/tts/sync-voices', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || '同步音色失败');
      if (data.bots) setBots(data.bots);
      if (data.config) setTtsConfig(data.config);
      const okCount = (data.results || []).filter((r: any) => r.ok).length;
      const failList = (data.results || []).filter((r: any) => !r.ok);
      if (failList.length > 0) {
        showToast(`已克隆 ${okCount} 个角色，失败：${failList[0].botName} (${failList[0].error})`);
      } else {
        showToast(`已成功克隆全部 ${okCount} 位角色音色，已切换为原声播报！`);
      }
    } catch (err: any) {
      showToast(err?.message || '同步原声克隆失败');
    } finally {
      setSyncingVoices(false);
    }
  };

  const handleUploadBotVoice = async (botId: string, file: File) => {
    setUploadingVoiceBotId(botId);
    try {
      const dataBase64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('读取音频失败'));
        reader.readAsDataURL(file);
      });
      const res = await fetch(`/api/bots/${encodeURIComponent(botId)}/voice`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename: file.name, dataBase64 }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || '上传参考干音失败');
      if (data.bots) setBots(data.bots);
      if (data.config) setTtsConfig(data.config);
      showToast('已更新参考干音（如已配硅基流动 Key，请再点一次「一键克隆」）');
    } catch (err: any) {
      showToast(err?.message || '上传失败');
    } finally {
      setUploadingVoiceBotId(null);
    }
  };

  const handleUpdateBotMeta = async (botId: string, patch: { defaultEngine?: EngineId; avatarImage?: string; name?: string; role?: string }) => {
    const res = await fetch(`/api/bots/${encodeURIComponent(botId)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    if (res.ok) {
      const data = await res.json();
      setBots(data.bots || []);
      if (patch.defaultEngine) showToast(`已切换默认引擎为：${patch.defaultEngine}`);
      else if (patch.avatarImage) showToast('已更换角色 Q 版头像');
      else showToast('已更新角色配置');
    }
  };

  const handleDeleteBot = async (bot: BotInfo) => {
    const res = await fetch(`/api/bots/${encodeURIComponent(bot.id)}`, { method: 'DELETE' });
    if (res.ok) {
      const data = await res.json();
      setBots(data.bots || []);
      if (selection.type === 'bot' && selection.id === bot.id) {
        setSelection({ type: 'channel', id: 'dev-qa-room' });
      }
      setConfirmDeleteBot(null);
      showToast(`已删除角色：${bot.name}`);
    }
  };

  const handleUploadKnowledge = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0 || !activeBot) return;
    setUploadingKnowledge(true);
    try {
      let uploaded = 0;
      for (const file of Array.from(files)) {
        const text = await file.text();
        const res = await fetch(`/api/bots/${encodeURIComponent(activeBot.id)}/knowledge`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ filename: file.name, content: text }),
        });
        if (res.ok) {
          const data = await res.json();
          setBots(data.bots || []);
          uploaded++;
        }
      }
      if (uploaded > 0) showToast(`已上传 ${uploaded} 份资料到 ${activeBot.name} 记忆库`);
    } finally {
      setUploadingKnowledge(false);
      e.target.value = '';
    }
  };

  const handleDeleteKnowledge = async (filename: string) => {
    if (!activeBot) return;
    const res = await fetch(
      `/api/bots/${encodeURIComponent(activeBot.id)}/knowledge/${encodeURIComponent(filename)}`,
      { method: 'DELETE' }
    );
    if (res.ok) {
      const data = await res.json();
      setBots(data.bots || []);
      showToast(`已移除资料：${filename}`);
    }
  };

  const handleToggleChecklistLine = async (docKey: 'qaChecklist' | 'progress', lineIdx: number) => {
    const raw = docs[docKey] || '';
    const lines = raw.split(/\r?\n/);
    const line = lines[lineIdx];
    if (!line) return;
    if (line.includes('- [ ] ')) lines[lineIdx] = line.replace('- [ ] ', '- [x] ');
    else if (line.includes('- [x] ')) lines[lineIdx] = line.replace('- [x] ', '- [ ] ');
    else return;
    const updated = lines.join('\n');
    setDocs((prev) => ({ ...prev, [docKey]: updated }));
    await fetch(`/api/docs/${docKey}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: updated }),
    });
  };

  const handleCreateBot = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newBotForm.name.trim()) return;
    const res = await fetch('/api/bots', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(newBotForm),
    });
    if (res.ok) {
      const data = await res.json();
      setBots(data.bots || []);
      selectItem({ type: 'bot', id: data.id });
      setNewBotModal(false);
      setNewBotForm({ name: '', role: '', group: '渠道客户 / 垂类裂变', defaultEngine: 'agy', avatarImage: '/avatars/explorer.svg', soul: '' });
      showToast(`已创建子 Agent：${newBotForm.name}`);
    }
  };

  const copyText = (text: string) => {
    navigator.clipboard?.writeText(text).then(() => showToast(`已复制：${text}`));
  };

  const insertMention = (handle: string) => {
    composerBarRef.current?.insertMention(handle);
  };

  const navPad = density === 'tight' ? 'py-1.5' : density === 'relaxed' ? 'py-2.5' : 'py-2';
  const msgSpace = density === 'tight' ? 'space-y-3.5' : density === 'relaxed' ? 'space-y-6' : 'space-y-5';

  const headerTitle =
    selection.type === 'channel'
      ? activeChannel?.name
      : selection.type === 'bot'
      ? activeBot?.name || (selection.id === 'baiyou' ? '白游' : selection.id)
      : extDetail?.meta.title || (selection.type === 'codex' ? 'Codex 会话' : 'Antigravity 对话');

  const headerSubtitle =
    selection.type === 'channel'
      ? activeChannel?.description
      : selection.type === 'bot'
      ? activeBot
        ? `${activeBot.role} · 默认引擎 ${activeBot.defaultEngine}`
        : '加载角色信息…'
      : selection.type === 'codex'
      ? `Codex 原生续聊 · ${extDetail?.meta.cwd || selection.id.slice(0, 8)}`
      : `Antigravity 桌面端原对话接力 · ${selection.id.slice(0, 8)}`;

  const renderSidebarContent = (scaleFactor: number) => {
    const s = Math.max(0, Math.min(1, scaleFactor));
    const brandLogoSize = Math.round(48 + s * 14);
    const brandTitleSize = 20 + s * 4;
    const sectionLabelSize = 10.5 + s * 1.5;
    const channelNameSize = 13 + s * 2;
    const botAvatarSize = Math.round(48 + s * 24);
    const botDotSize = Math.round(12 + s * 3);
    const botCardPad = Math.round(10 + s * 6);
    const botCardGap = Math.round(12 + s * 6);
    const botNameSize = 14 + s * 3;
    const botBadgeSize = 9.5 + s * 2;
    const botEngineSize = 10 + s * 1.5;
    const botRoleSize = 11.5 + s * 2;
    const extLogoSize = Math.round(30 + s * 8);
    const extTitleSize = 12 + s * 2;
    const extMetaSize = 10 + s * 1.5;
    const pillTextSize = 11 + s * 1.5;
    const footerPrimarySize = 12 + s * 1.5;
    const footerBtnSize = 11.5 + s * 1.5;

    return (
      <div className="flex h-full flex-col glass-sidebar">
        {/* Sidebar Top Status & Quick Refresh */}
        <div className="flex items-center justify-between gap-2 px-3.5 pt-[max(0.875rem,env(safe-area-inset-top))] pb-3.5 md:py-3.5 border-b border-[var(--border-subtle)]">
          <div className="flex items-center min-w-0" style={{ gap: `${12 + s * 4}px` }}>
            <BrandLogo size={brandLogoSize} />
            <span
              style={{ fontSize: `${brandTitleSize}px` }}
              className="font-bold tracking-wider leading-none text-[var(--text-primary)] whitespace-nowrap"
            >
              众生之门
            </span>
          </div>
          <div className="flex items-center gap-1.5 md:gap-1 shrink-0">
            <button
              type="button"
              onClick={handleManualRefresh}
              disabled={isRefreshingAll}
              aria-label="刷新会话与状态"
              aria-busy={isRefreshingAll}
              title="刷新会话与状态"
              className={`flex items-center justify-center min-h-[38px] min-w-[38px] md:min-h-0 md:min-w-0 rounded-lg p-2 md:p-1.5 touch-manipulation transition active:scale-95 active:bg-[var(--bg-surface-hover)] ${
                isRefreshingAll
                  ? 'text-[var(--accent)] bg-[var(--bg-surface-hover)]'
                  : 'text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]'
              }`}
            >
              <RefreshCw className={`h-4 w-4 md:h-3.5 md:w-3.5 ${isRefreshingAll ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={() => setMobileMenuOpen(false)}
              aria-label="关闭侧边栏"
              className="md:hidden flex items-center justify-center min-h-[38px] min-w-[38px] rounded-lg p-2 touch-manipulation text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] active:scale-95 active:bg-[var(--bg-surface-hover)] transition"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Engine Status Pills */}
        <div className="grid grid-cols-2 gap-1.5 px-3 py-2.5 border-b border-[var(--border-subtle)]">
          {[
            { key: 'agy', label: 'Antigravity', ok: health?.engines.agy.available },
            { key: 'codex', label: 'Codex', ok: health?.engines.codex?.available },
          ].map((e) => (
            <div
              key={e.key}
              className="flex items-center justify-center gap-1.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-2 py-1.5"
            >
              <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${e.ok ? 'bg-emerald-400' : 'bg-zinc-500'}`} />
              <span
                style={{ fontSize: `${pillTextSize}px` }}
                className="font-medium text-[var(--text-secondary)] truncate"
              >
                {e.label}
              </span>
            </div>
          ))}
        </div>

        {/* Scrollable Roster */}
        <div className="flex-1 overflow-y-auto px-2.5 py-3 space-y-4">
          {/* Channels */}
          <div>
            <div
              style={{ fontSize: `${sectionLabelSize}px` }}
              className="px-2 mb-1.5 font-semibold tracking-wider text-[var(--text-muted)]"
            >
              协作群聊
            </div>
            <div className="space-y-1">
              {channels.map((ch) => {
                const active = selection.type === 'channel' && selection.id === ch.id;
                const count = (history[`channel:${ch.id}`] || []).length;
                return (
                  <button
                    key={ch.id}
                    onClick={() => selectItem({ type: 'channel', id: ch.id })}
                    style={{ borderRadius: `${Math.min(cornerRadius, 12)}px` }}
                    className={`flex w-full items-center justify-between gap-1.5 px-2.5 ${navPad} text-left transition ${
                      active ? 'nav-item-active' : 'nav-item-idle'
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <Hash className="h-3.5 w-3.5 shrink-0 opacity-80" />
                      <span style={{ fontSize: `${channelNameSize}px` }} className="font-medium truncate">
                        {ch.name}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {count > 0 && (
                        <span
                          style={{ fontSize: `${10 + s * 1.5}px` }}
                          className="flex h-5 min-w-5 items-center justify-center rounded-full bg-[var(--bg-surface-hover)] px-1.5 font-mono text-[var(--text-secondary)]"
                        >
                          {count}
                        </span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Character Card Bots */}
          <div>
            <div className="px-2 mb-2 flex items-center justify-between">
              <span
                style={{ fontSize: `${sectionLabelSize}px` }}
                className="font-semibold tracking-wider text-[var(--text-muted)]"
              >
                核心角色 · 团队成员
              </span>
              <span
                style={{ fontSize: `${10 + s * 1.5}px` }}
                className="flex h-4 min-w-4 items-center justify-center rounded-full bg-[var(--bg-surface)] px-1.5 text-[var(--text-muted)]"
              >
                {bots.length}
              </span>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: `${8 + s * 4}px` }}>
              {orderedBots.map((bot) => {
                const active = selection.type === 'bot' && selection.id === bot.id;
                const bgState = bgRunningBots[bot.id];
                const isWorking = fgRunningBotIds.has(bot.id) || Boolean(bgState);
                const isBaiyouWithPending = bot.id === 'baiyou' && totalPendingActionCount > 0;
                const topPending = isBaiyouWithPending ? allPendingActions[0] : null;
                const isDragging = draggingBotId === bot.id;
                return (
                  <div
                    key={bot.id}
                    ref={(el) => {
                      botCardRefs.current[bot.id] = el;
                    }}
                    style={{
                      borderRadius: `${Math.max(cornerRadius, 12)}px`,
                    }}
                    className={`group flex w-full items-stretch transition-all ${
                      isDragging
                        ? 'scale-[1.02] ring-2 ring-[var(--accent)] shadow-lg z-20 opacity-95'
                        : ''
                    } ${
                      active
                        ? 'nav-item-active'
                        : isBaiyouWithPending
                        ? 'border border-rose-500/55 bg-rose-500/8 hover:bg-rose-500/14 hover:border-rose-400/75'
                        : 'border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] hover:border-[var(--border-strong)]'
                    }`}
                  >
                    <div
                      onPointerDown={(e) => handleBotDragStart(e, bot.id)}
                      title="按住拖动调整角色顺序（电脑/手机均支持）"
                      className="flex shrink-0 items-center justify-center pl-1.5 pr-0.5 text-[var(--text-muted)] opacity-55 hover:opacity-100 cursor-grab active:cursor-grabbing touch-none select-none"
                    >
                      <GripVertical className="h-3.5 w-3.5" />
                    </div>
                    <button
                      onClick={() => selectItem({ type: 'bot', id: bot.id })}
                      style={{
                        padding: `${botCardPad}px`,
                        paddingLeft: `${Math.max(4, botCardPad - 4)}px`,
                        gap: `${botCardGap}px`,
                      }}
                      className="flex min-w-0 flex-1 items-center text-left"
                    >
                    <div className="relative shrink-0">
                      <BotAvatar
                        src={bot.avatarImage}
                        workingSrc={bot.workingAvatarImage}
                        botId={bot.id}
                        fallback={bot.avatar}
                        size={botAvatarSize}
                        active={active}
                        working={isWorking}
                      />
                      {isBaiyouWithPending && (
                        <>
                          <span className="absolute -top-0.5 -right-0.5 h-3 w-3 rounded-full bg-rose-500 animate-ping opacity-75" />
                          <span
                            title={`共 ${totalPendingActionCount} 项待确认${topPending ? `：${topPending.summary}` : ''}`}
                            className="absolute -top-0.5 -right-0.5 h-3 w-3 rounded-full bg-rose-500 ring-2 ring-[var(--bg-panel)]"
                          />
                        </>
                      )}
                      {isWorking && (
                        <span
                          style={{ width: botDotSize, height: botDotSize }}
                          className="absolute -bottom-0.5 -right-0.5 rounded-full bg-amber-400 animate-ping opacity-75"
                        />
                      )}
                      <span
                        style={{ width: botDotSize, height: botDotSize }}
                        className={`absolute -bottom-0.5 -right-0.5 rounded-full ring-2 ring-[var(--bg-panel)] ${
                          isWorking ? 'bg-amber-400' : 'bg-emerald-400'
                        }`}
                      />
                    </div>
                    <div className="min-w-0 flex-1" style={{ display: 'flex', flexDirection: 'column', gap: `${4 + s * 2}px` }}>
                      <div className="flex items-center justify-between gap-1.5">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span
                            style={{ fontSize: `${botNameSize}px` }}
                            className="font-semibold text-[var(--text-primary)] truncate"
                          >
                            {bot.name}
                          </span>
                          {isBaiyouWithPending ? (
                            <span
                              style={{ fontSize: `${botBadgeSize}px` }}
                              className="sidebar-action-badge"
                              title={`全平台共 ${totalPendingActionCount} 项待确认`}
                            >
                              <span className="sidebar-action-dot" />
                              待确认 · {totalPendingActionCount}
                            </span>
                          ) : isWorking ? (
                            <span
                              style={{ fontSize: `${botBadgeSize}px` }}
                              className="shrink-0 inline-flex items-center gap-1 rounded-full bg-amber-500/20 border border-amber-400/40 px-1.5 py-0.5 font-medium text-amber-300"
                            >
                              <Loader2 className="h-2.5 w-2.5 animate-spin" />
                              执行中
                            </span>
                          ) : (
                            <span
                              className="shrink-0 rounded-full px-1.5 py-0.5 font-medium"
                              style={{
                                fontSize: `${botBadgeSize}px`,
                                background: 'color-mix(in srgb, var(--accent) 16%, transparent)',
                                color: 'var(--text-primary)',
                              }}
                            >
                              {bot.group}
                            </span>
                          )}
                        </div>
                        <span
                          style={{ fontSize: `${botEngineSize}px` }}
                          className="font-mono uppercase text-[var(--text-muted)] shrink-0"
                        >
                          {bot.defaultEngine}
                        </span>
                      </div>
                      <div
                        style={{ fontSize: `${botRoleSize}px` }}
                        className="text-[var(--text-secondary)] leading-snug line-clamp-2"
                      >
                        {bgState?.fromBot ? `正在执行来自 ${bgState.fromBot} 的派单…` : bot.role}
                      </div>
                    </div>
                  </button>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Team Scoreboard (between Core Bots and Antigravity Conversations) */}
          <ScoreboardSidebarCard
            scoreboard={scoreboard}
            bots={bots}
            cornerRadius={cornerRadius}
            scaleFactor={s}
            onOpenDetail={handleOpenScoreboard}
          />

          {/* Antigravity Conversations */}
          <div>
            <div className="px-2 mb-1.5 flex items-center justify-between">
              <span
                style={{ fontSize: `${sectionLabelSize}px` }}
                className="font-semibold tracking-wider text-[var(--text-muted)]"
              >
                Antigravity 桌面对话
              </span>
              <span
                style={{ fontSize: `${10 + s * 1.5}px` }}
                className="flex h-4 min-w-4 items-center justify-center rounded-full bg-[var(--bg-surface)] px-1 text-[var(--text-muted)]"
              >
                {agySessions.length}
              </span>
            </div>
            <div className="space-y-1">
              {agySessions.slice(0, 6).map((sItem) => {
                const active = selection.type === 'antigravity' && selection.id === sItem.id;
                return (
                  <button
                    key={sItem.id}
                    onClick={() => selectItem({ type: 'antigravity', id: sItem.id })}
                    style={{
                      borderRadius: `${Math.min(cornerRadius, 12)}px`,
                      gap: `${8 + s * 3}px`,
                      padding: `${6 + s * 2.5}px ${10 + s * 2}px`,
                    }}
                    className={`flex w-full items-start text-left transition ${
                      active ? 'nav-item-active' : 'nav-item-idle'
                    }`}
                  >
                    <AntigravityLogo size={extLogoSize} />
                    <div className="min-w-0 flex-1">
                      <div style={{ fontSize: `${extTitleSize}px` }} className="truncate">
                        {sItem.preview}
                      </div>
                      <div style={{ fontSize: `${extMetaSize}px` }} className="font-mono text-[var(--text-muted)]">
                        {sItem.id.slice(0, 8)} · {sItem.sizeKB}KB
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Codex Conversations */}
          <div>
            <div className="px-2 mb-1.5 flex items-center justify-between">
              <span
                style={{ fontSize: `${sectionLabelSize}px` }}
                className="font-semibold tracking-wider text-[var(--text-muted)]"
              >
                Codex 本地对话（续聊）
              </span>
              <span
                style={{ fontSize: `${10 + s * 1.5}px` }}
                className="flex h-4 min-w-4 items-center justify-center rounded-full bg-[var(--bg-surface)] px-1 text-[var(--text-muted)]"
              >
                {codexSessions.length}
              </span>
            </div>
            <div className="space-y-1">
              {codexSessions.slice(0, 6).map((sItem) => {
                const active = selection.type === 'codex' && selection.id === sItem.id;
                return (
                  <button
                    key={sItem.id}
                    onClick={() => selectItem({ type: 'codex', id: sItem.id })}
                    style={{
                      borderRadius: `${Math.min(cornerRadius, 12)}px`,
                      gap: `${8 + s * 3}px`,
                      padding: `${6 + s * 2.5}px ${10 + s * 2}px`,
                    }}
                    className={`flex w-full items-start text-left transition ${
                      active ? 'nav-item-active' : 'nav-item-idle'
                    }`}
                  >
                    <CodexLogo size={extLogoSize} />
                    <div className="min-w-0 flex-1">
                      <div style={{ fontSize: `${extTitleSize}px` }} className="truncate">
                        {sItem.preview}
                      </div>
                      <div
                        style={{ fontSize: `${extMetaSize}px` }}
                        className="font-mono text-[var(--text-muted)] truncate"
                      >
                        {shortFolder(sItem.cwd) || sItem.id.slice(0, 8)}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Bottom Actions */}
        <div className="border-t border-[var(--border-subtle)] p-2.5 space-y-1.5">
          <button
            onClick={() => setThemeModalOpen(true)}
            style={{ borderRadius: `${Math.min(cornerRadius, 12)}px`, fontSize: `${footerPrimarySize}px` }}
            className="flex w-full items-center justify-between px-3 py-2 font-medium nav-item-active transition"
          >
            <span className="flex items-center gap-2">
              <Palette className="h-3.5 w-3.5" />
              主题与外观
            </span>
            <span style={{ fontSize: `${11 + s * 1.5}px` }} className="flex items-center gap-1.5 opacity-85">
              <span
                className="h-2.5 w-2.5 rounded-full"
                style={{
                  background: currentAccent.hex,
                  boxShadow: `0 0 8px ${currentAccent.hex}`,
                }}
              />
              {themeMode === 'dark' ? '黑' : '白'} · {currentAccent.label}
            </span>
          </button>

          <div className="grid grid-cols-2 gap-1.5">
            <button
              onClick={() => setNewBotModal(true)}
              style={{ borderRadius: `${Math.min(cornerRadius, 12)}px`, fontSize: `${footerBtnSize}px` }}
              className="flex items-center justify-center gap-1 border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5 font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] transition"
            >
              <Plus className="h-3.5 w-3.5" />
              裂变子Agent
            </button>
            <button
              onClick={() => setMobileAccessModal(true)}
              style={{ borderRadius: `${Math.min(cornerRadius, 12)}px`, fontSize: `${footerBtnSize}px` }}
              className="flex items-center justify-center gap-1 border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5 font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] transition"
            >
              <Smartphone className="h-3.5 w-3.5" />
              手机访问
            </button>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="flex h-[100dvh] w-screen bg-[var(--bg-canvas)] text-[var(--text-primary)] select-none overflow-hidden">
      {/* Desktop Left Sidebar (Resizable) */}
      <aside
        style={{ width: `${sidebarWidth}px` }}
        className="relative hidden md:flex shrink-0 flex-col border-r border-[var(--border-subtle)]"
      >
        {renderSidebarContent(sidebarScaleFactor)}
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="拖动调整左侧栏宽度"
          title="拖动调整左侧栏宽度（双击恢复默认）"
          onPointerDown={handleStartResizeSidebar}
          onDoubleClick={handleResetSidebarWidth}
          className={`sidebar-resize-handle ${isResizingSidebar ? 'is-resizing' : ''}`}
        >
          <span className="sidebar-resize-pill" />
        </div>
      </aside>

      {/* Mobile Left Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 flex md:hidden">
          <div className="w-[282px] max-w-[85vw] h-full border-r border-[var(--border-strong)] bg-[var(--bg-panel)] shadow-2xl">
            {renderSidebarContent(0)}
          </div>
          <div className="flex-1 bg-black/60 backdrop-blur-xs" onClick={() => setMobileMenuOpen(false)} />
        </div>
      )}

      {/* ==================== CENTER MAIN WORKSPACE ==================== */}
      <main className="relative flex flex-1 flex-col min-w-0 glass-panel">
        {/* 按对话通道独立配置的常态聊天背景（玄离值守时自动淡出让位） */}
        {(() => {
          const activeBackdrop = CHAT_AMBIENT_BACKDROPS[`${selection.type}:${selection.id}`];
          if (!activeBackdrop) return null;
          return (
            <div
              aria-hidden="true"
              className={`chat-ambient-backdrop ${watchdogActive ? 'is-dimmed' : ''}`}
            >
              <img
                src={activeBackdrop.src}
                alt=""
                className={`chat-ambient-art ${activeBackdrop.className || ''}`.trim()}
                draggable={false}
              />
            </div>
          );
        })()}

        {/* 玄离（看门狗）值守朦胧背景：覆盖所有对话通道 */}
        <div
          aria-hidden="true"
          className={`xuanli-watchdog-backdrop ${watchdogActive ? 'is-active' : ''}`}
        >
          <img
            src="/avatars/xuanli-watchdog-bg.jpg"
            alt=""
            className="xuanli-watchdog-art"
            draggable={false}
          />
        </div>

        {/* Top Bar with 右上角「众生之门」 */}
        <header className="relative z-10 flex h-[56px] shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3 sm:px-5">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => {
                setRightOpen(false);
                setMobileMenuOpen(true);
              }}
              className="relative md:hidden flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-1 text-[var(--text-primary)]"
              aria-label="打开侧边栏"
            >
              <Menu className="h-4 w-4" />
              <BrandLogo size={28} className="rounded-lg" />
              {totalPendingActionCount > 0 && (
                <span className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-600 px-1 text-[9.5px] font-bold text-white ring-2 ring-[var(--bg-panel)]">
                  {totalPendingActionCount}
                </span>
              )}
            </button>
            <div className="hidden sm:flex shrink-0">
              {selection.type === 'bot' && activeBot ? (
                <BotAvatar
                  src={activeBot.avatarImage}
                  workingSrc={activeBot.workingAvatarImage}
                  botId={activeBot.id}
                  fallback={activeBot.avatar}
                  size={34}
                  active
                  working={fgRunningBotIds.has(activeBot.id) || Boolean(bgRunningBots[activeBot.id])}
                />
              ) : selection.type === 'antigravity' ? (
                <AntigravityLogo size={30} />
              ) : selection.type === 'codex' ? (
                <CodexLogo size={30} />
              ) : (
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-primary)]">
                  <Hash className="h-4 w-4" />
                </div>
              )}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="text-[14px] font-semibold text-[var(--text-primary)] truncate">{headerTitle}</h1>
                {runningBotHere && (
                  <span
                    className="hidden sm:inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] shrink-0"
                    style={{
                      background: 'color-mix(in srgb, var(--accent) 16%, transparent)',
                      border: '1px solid color-mix(in srgb, var(--accent) 42%, transparent)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    <Loader2 className="h-3 w-3 animate-spin" />
                    {runningBotHere.engine}
                  </span>
                )}
              </div>
              <p className="text-[11px] text-[var(--text-muted)] truncate">{headerSubtitle}</p>
            </div>
          </div>

          {/* Right-side Controls + 右上角「众生之门」 */}
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {selection.type !== 'codex' && (
              <div className="hidden lg:flex items-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5 text-[11.5px]">
                {(['auto', 'agy', 'codex', 'api'] as const).map((eng) => (
                  <button
                    key={eng}
                    onClick={() => setEngineOverride(eng)}
                    className={`rounded-full px-2.5 py-1 font-medium transition ${
                      engineOverride === eng
                        ? 'accent-pill'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {eng === 'auto' ? '自动' : eng === 'agy' ? 'Antigravity' : eng === 'codex' ? 'Codex' : 'API'}
                  </button>
                ))}
              </div>
            )}

            <select
              value={autonomy}
              onChange={(e) => {
                const v = e.target.value as 'readonly' | 'low' | 'medium';
                setAutonomy(v);
                localStorage.setItem('zszm_autonomy', v);
              }}
              title="执行权限级别"
              className="hidden xl:block rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11.5px] text-[var(--text-secondary)] outline-none"
            >
              <option value="medium">开发执行（可改码/测浏览器）</option>
              <option value="low">低风险改文件</option>
              <option value="readonly">只读分析</option>
            </select>

            {/* Third-Party & Relay API Settings Button */}
            <button
              onClick={() => setApiModalOpen(true)}
              title="第三方 API 与中转站引擎配置（DeepSeek / OpenAI / 通义 / 中转站）"
              className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] transition"
            >
              <KeyRound className="h-3.5 w-3.5" />
            </button>

            {/* Muse Video Studio Button */}
            <button
              onClick={() => setMuseModalOpen(true)}
              title="Muse 视频生成工坊（原生音画同步）"
              className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] transition"
            >
              <Film className="h-3.5 w-3.5" />
            </button>

            {/* Voice Broadcast & Cloning Settings Button */}
            <button
              onClick={() => setVoiceModalOpen(true)}
              title={ttsConfig.autoSpeak ? '语音播报设置（自动播报已开启）' : '语音朗读与角色原声克隆设置'}
              className={`rounded-full border p-1.5 transition ${
                ttsConfig.autoSpeak || speakingMsgId
                  ? 'accent-pill border-transparent'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]'
              }`}
            >
              {ttsConfig.autoSpeak || speakingMsgId ? (
                <Volume2 className="h-3.5 w-3.5" />
              ) : (
                <VolumeX className="h-3.5 w-3.5" />
              )}
            </button>

            {/* Quick Light/Dark Toggle */}
            <button
              onClick={() => {
                const next = themeMode === 'dark' ? 'light' : 'dark';
                setThemeMode(next);
                showToast(next === 'dark' ? '已切换为深色主题' : '已切换为浅色主题');
              }}
              title="一键切换黑白主题"
              className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] transition"
            >
              {themeMode === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
            </button>

            {/* Quick Theme Palette Button */}
            <button
              onClick={() => setThemeModalOpen(true)}
              title="主题颜色与外观设置"
              className="hidden sm:inline-flex rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] transition"
            >
              <Palette className="h-3.5 w-3.5" />
            </button>

            {!isExternal && (
              <button
                onClick={handleClearThread}
                title="清空当前对话"
                className="hidden sm:flex rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}

            <button
              onClick={() => {
                setRightOpen((v) => {
                  const next = !v;
                  if (next) setMobileMenuOpen(false);
                  return next;
                });
              }}
              title={rightOpen ? '收起右侧面板' : '展开右侧任务线面板'}
              className="relative rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition"
            >
              {rightOpen ? <PanelRightClose className="h-3.5 w-3.5" /> : <PanelRightOpen className="h-3.5 w-3.5" />}
              {pendingDecisionTaskCount > 0 && !rightOpen && (
                <span className="absolute -right-1 -top-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-rose-500 px-1 text-[9.5px] font-bold text-white leading-none">
                  {pendingDecisionTaskCount}
                </span>
              )}
            </button>
          </div>
        </header>

        {/* Top Sticky Red Action-Needed Panel (Unified under Baiyou) */}
        {selection.type === 'bot' && selection.id === 'baiyou' && allPendingActions.length > 0 && (
          allPendingActions.length === 1 ? (
            <div className="relative z-10 shrink-0 action-banner" role="alert">
              <button
                type="button"
                onClick={() => handleStartReplyAction(allPendingActions[0])}
                className="action-banner-main"
                title="点击单独回复白游此确认项"
              >
                <div className="action-banner-meta">
                  <span className="action-banner-tag">
                    <AlertTriangle className="h-3 w-3 shrink-0" />
                    {allPendingActions[0].label}
                  </span>
                  {allPendingActions[0].sourceThreadKey !== 'bot:baiyou' && (
                    <span className="action-banner-source">{allPendingActions[0].sourceLabel}</span>
                  )}
                </div>
                <span className="action-banner-text">
                  {summarizeAlertBody(allPendingActions[0].body, 140)}
                </span>
              </button>
              <div className="action-banner-actions">
                <button
                  type="button"
                  onClick={() => handleStartReplyAction(allPendingActions[0])}
                  className="action-banner-btn action-banner-btn--reply"
                >
                  <Reply className="h-3 w-3" />
                  <span>单独回复</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleJumpToPendingAction(allPendingActions[0])}
                  className="action-banner-btn action-banner-btn--jump"
                  title="定位到原始提醒消息"
                >
                  <ArrowDown className="h-3 w-3" />
                  <span>定位</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleAcknowledgePendingItem(allPendingActions[0])}
                  className="action-banner-btn action-banner-btn--ack"
                  title="标记为已确认并消除红点"
                >
                  <Check className="h-3 w-3" />
                  <span>已确认</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="relative z-10 shrink-0 action-banner-panel" role="alert">
              <div className="action-banner-panel-head">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="action-banner-tag">
                    <AlertTriangle className="h-3 w-3 shrink-0" />
                    待确认 · {allPendingActions.length} 项
                  </span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={handleAcknowledgeAllPending}
                    className="action-banner-btn action-banner-btn--ack"
                    title="将当前全部待确认项标记为已确认（电脑与手机同步）"
                  >
                    <Check className="h-3 w-3" />
                    <span>全部已确认</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setActionBannerExpanded((v) => !v)}
                    className="action-banner-btn action-banner-btn--ack"
                  >
                    {actionBannerExpanded ? (
                      <>
                        <ChevronUp className="h-3 w-3" />
                        <span>收起</span>
                      </>
                    ) : (
                      <>
                        <ChevronDown className="h-3 w-3" />
                        <span>展开</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
              {actionBannerExpanded && (
                <div className="action-banner-list">
                  {allPendingActions.map((item) => {
                    const isActiveReply = replyingAction?.itemId === item.itemId;
                    const displaySummary = summarizeAlertBody(item.body, 140);
                    return (
                      <div
                        key={item.itemId}
                        className={`action-banner-row${isActiveReply ? ' is-replying' : ''}`}
                      >
                        <button
                          type="button"
                          onClick={() => handleStartReplyAction(item)}
                          className="action-banner-main"
                          title={`点击单独回复：${displaySummary}`}
                        >
                          <div className="action-banner-meta">
                            <span className="action-banner-source">{item.sourceLabel}</span>
                            <span className="action-banner-row-label">{item.label}</span>
                          </div>
                          <span className="action-banner-text">{displaySummary}</span>
                        </button>
                        <div className="action-banner-actions">
                          <button
                            type="button"
                            onClick={() => handleStartReplyAction(item)}
                            className="action-banner-btn action-banner-btn--reply"
                          >
                            <Reply className="h-3 w-3" />
                            <span>单独回复</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleJumpToPendingAction(item)}
                            className="action-banner-btn action-banner-btn--jump"
                            title="定位到原始提醒消息"
                          >
                            <ArrowDown className="h-3 w-3" />
                            <span>定位</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleAcknowledgePendingItem(item)}
                            className="action-banner-btn action-banner-btn--ack"
                            title="标记为已确认并消除红点"
                          >
                            <Check className="h-3 w-3" />
                            <span>已确认</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )
        )}

        {/* Active Task Line Filter Bar */}
        {activeTaskLine && !isExternal && (
          <div className="relative z-10 shrink-0 flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)]/95 px-3.5 sm:px-6 py-2">
            <div className="min-w-0 flex items-center gap-2">
              <Filter className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--accent)' }} />
              <span className="shrink-0 rounded px-1.5 py-0.5 font-mono text-[10.5px] font-bold accent-pill leading-none">
                {activeTaskLine.id}
              </span>
              <span className="truncate text-[12.5px] font-semibold text-[var(--text-primary)]">
                {activeTaskLine.title}
              </span>
              <span className="shrink-0 text-[11px] text-[var(--text-muted)] tabular-nums">
                {messages.length} 条
              </span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {messages.length === 0 && !(selection.type === 'bot' && selection.id === 'baiyou') && (
                <button
                  type="button"
                  onClick={() => selectItem({ type: 'bot', id: 'baiyou' })}
                  className="rounded-full border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] transition"
                >
                  切到白游查看
                </button>
              )}
              {activeTaskLine.status === 'pending_decision' && (
                <button
                  type="button"
                  onClick={() => handleReplyPendingTask(activeTaskLine)}
                  className="inline-flex items-center gap-1 rounded-full bg-rose-500 px-2.5 py-0.5 text-[11px] font-semibold text-white hover:bg-rose-400 transition"
                >
                  <Reply className="h-3 w-3" />
                  回复
                </button>
              )}
              <button
                type="button"
                onClick={() => setActiveTaskLineId(null)}
                className="inline-flex items-center gap-1 rounded-full border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] transition"
              >
                <X className="h-3 w-3" />
                全部
              </button>
            </div>
          </div>
        )}

        {/* Conversation Stream */}
        <div className="relative z-10 flex-1 overflow-y-auto px-3.5 sm:px-6 py-5 select-text">
          <div className={`mx-auto max-w-3xl ${msgSpace}`}>
            {loadingExt && (
              <div className="flex items-center justify-center py-16 text-[var(--text-muted)] text-sm gap-2">
                <Loader2 className="h-4 w-4 animate-spin" />
                正在加载本地完整对话记录…
              </div>
            )}

            {!loadingExt && messages.length === 0 && !isExternal && activeTaskLine && (
              <div className="mt-8 surface-card p-5 text-center">
                <div className="text-[13.5px] font-semibold text-[var(--text-primary)] mb-2">
                  当前会话暂无 {activeTaskLine.id} 相关消息
                </div>
                <div className="flex items-center justify-center gap-2">
                  {!(selection.type === 'bot' && selection.id === 'baiyou') && (
                    <button
                      type="button"
                      onClick={() => selectItem({ type: 'bot', id: 'baiyou' })}
                      className="rounded-full accent-pill px-3.5 py-1.5 text-[12px] font-semibold transition"
                    >
                      去白游查看
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setActiveTaskLineId(null)}
                    className="rounded-full border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3.5 py-1.5 text-[12px] text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] transition"
                  >
                    显示全部对话
                  </button>
                </div>
              </div>
            )}

            {!loadingExt && messages.length === 0 && !isExternal && !activeTaskLine && (
              <div className="mt-8 sm:mt-12 surface-card p-6 sm:p-7">
                <div className="flex items-center gap-2 text-[var(--text-primary)] text-[15px] font-semibold mb-2">
                  <Sparkles className="h-4 w-4" style={{ color: 'var(--accent)' }} />
                  {selection.type === 'channel' ? `欢迎进入 #${activeChannel?.name}` : `与 ${activeBot?.name} 开始协作`}
                </div>
                <p className="text-[13px] text-[var(--text-secondary)] leading-relaxed mb-5">
                  {selection.type === 'channel'
                    ? '在群聊中可直接 @白游、@无限、@鹿野 或 @全体，系统会自动加载对应角色人设与专属资料库，依次调用本机订阅引擎完成拆解、开发与追毫实测闭环。'
                    : '单聊模式会加载当前角色人设、历史记忆与上传资料库，并将实时执行日志输出到右侧终端面板。'}
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <button
                    onClick={() =>
                      handleSend(
                        '请结合项目交接文档与进度看板，分别站在你们的角色视角汇报当前进度与下一步最值得先落地的动作。'
                      )
                    }
                    style={{ borderRadius: `${cornerRadius}px` }}
                    className="border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3 text-left text-[12.5px] hover:bg-[var(--bg-surface-hover)] transition"
                  >
                    <div className="font-semibold text-[var(--text-primary)] mb-0.5">对齐当前项目进度</div>
                    <div className="text-[11px] text-[var(--text-muted)]">读取交接文档与进度看板，多角色同步现状</div>
                  </button>
                  <button
                    onClick={() =>
                      handleSend(
                        '@白游 请拆解接下来的核心任务并给 @无限 和 @鹿野 明确分工；@无限 给出执行方案；@鹿野 列出真实浏览器测试与耗时排查要点。'
                      )
                    }
                    style={{ borderRadius: `${cornerRadius}px` }}
                    className="border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3 text-left text-[12.5px] hover:bg-[var(--bg-surface-hover)] transition"
                  >
                    <div className="font-semibold text-[var(--text-primary)] mb-0.5">演练三人协同作战</div>
                    <div className="text-[11px] text-[var(--text-muted)]">白游拆解派单 → 无限执行 → 鹿野追毫验收</div>
                  </button>
                </div>
              </div>
            )}

            {!loadingExt && hiddenMsgCount > 0 && (
              <div className="flex justify-center pb-2">
                <button
                  type="button"
                  onClick={() => setVisibleMsgLimit((n) => n + 50)}
                  className="rounded-full border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3.5 py-1 text-[11.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] transition"
                >
                  加载更早的 {Math.min(50, hiddenMsgCount)} 条消息（共折叠 {hiddenMsgCount} 条）
                </button>
              </div>
            )}

            {!loadingExt &&
              visibleMessages.map((m) => {
                if (m.role === 'user') {
                  const dispatchBot = m.fromBot
                    ? bots.find((b) => b.name === m.fromBot || b.id === m.fromBot)
                    : undefined;
                  const senderName = dispatchBot ? dispatchBot.name : USER_PROFILE.name;
                  const senderRole = dispatchBot ? dispatchBot.role : USER_PROFILE.role;
                  const speakerBotId = dispatchBot ? dispatchBot.id : 'dongdong';
                  return (
                    <div key={m.id} className="chat-msg-row flex items-start justify-end gap-2.5 sm:gap-3">
                      <div className="min-w-0 flex-1 flex flex-col items-end">
                        <div className="flex flex-wrap items-center justify-end gap-1.5 mb-1">
                          {m.content?.trim() && (
                            <button
                              type="button"
                              onClick={() =>
                                handleSpeakMessage({
                                  id: m.id,
                                  botId: speakerBotId,
                                  content: m.content,
                                })
                              }
                              title={speakingMsgId === m.id ? '停止朗读' : `用${senderName}的声音朗读`}
                              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] transition ${
                                speakingMsgId === m.id
                                  ? 'accent-pill border-transparent'
                                  : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]'
                              }`}
                            >
                              {loadingSpeakMsgId === m.id ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : speakingMsgId === m.id ? (
                                <Square className="h-2.5 w-2.5 fill-current" />
                              ) : (
                                <Volume2 className="h-3 w-3" />
                              )}
                              <span>
                                {loadingSpeakMsgId === m.id
                                  ? '合成中'
                                  : speakingMsgId === m.id
                                  ? '停止'
                                  : '朗读'}
                              </span>
                            </button>
                          )}
                          <span className="text-[10.5px] text-[var(--text-muted)]">{formatTime(m.createdAt)}</span>
                          {senderRole && <span className="text-[11px] text-[var(--text-muted)]">{senderRole}</span>}
                          <span className="text-[13px] font-semibold text-[var(--text-primary)]">{senderName}</span>
                        </div>
                        <div
                          style={{
                            borderRadius: `${cornerRadius + 4}px`,
                            background: 'color-mix(in srgb, var(--accent) 16%, var(--bg-surface))',
                            border: '1px solid color-mix(in srgb, var(--accent) 34%, var(--border-subtle))',
                          }}
                          className="max-w-[82%] sm:max-w-[78%] px-4 py-2.5 text-[13.5px] sm:text-[14px] leading-relaxed text-[var(--text-primary)] space-y-2"
                        >
                          {m.attachments && m.attachments.length > 0 && (
                            <div className="flex flex-wrap gap-2">
                              {m.attachments.map((att) =>
                                att.isImage ? (
                                  <button
                                    key={att.id}
                                    type="button"
                                    onClick={() => {
                                      setPreviewZoom(1);
                                      setPreviewImage({ url: att.url, name: att.name });
                                    }}
                                    title="点击放大预览"
                                    className="block cursor-zoom-in overflow-hidden rounded-lg border border-[var(--border-strong)] transition hover:opacity-90"
                                  >
                                    <img
                                      src={att.url}
                                      alt={att.name}
                                      className="max-h-44 max-w-[220px] object-cover"
                                    />
                                  </button>
                                ) : (
                                  <a
                                    key={att.id}
                                    href={att.url}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-panel)] px-2.5 py-1.5 text-[11.5px] text-[var(--text-primary)]"
                                  >
                                    <FileText className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--accent)' }} />
                                    <span className="max-w-[180px] truncate">{att.name}</span>
                                    <span className="text-[10px] text-[var(--text-muted)]">{att.sizeKB}KB</span>
                                  </a>
                                )
                              )}
                            </div>
                          )}
                          {m.fromBot && (
                            <div className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-panel)] border border-[var(--border-strong)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--text-secondary)]">
                              <Sparkles className="h-3 w-3" style={{ color: 'var(--accent)' }} />
                              来自 {m.fromBot} 的自动派单
                            </div>
                          )}
                          <div className="whitespace-pre-wrap break-words">{m.content}</div>
                        </div>
                      </div>
                      <div className="mt-0.5 shrink-0">
                        {dispatchBot ? (
                          <BotAvatar src={dispatchBot.avatarImage} fallback={dispatchBot.avatar} size={32} />
                        ) : (
                          <BotAvatar src={USER_AVATAR_SRC} fallback="东" size={32} />
                        )}
                      </div>
                    </div>
                  );
                }
                const botObj = bots.find((b) => b.id === m.botId);
                return (
                  <div key={m.id} id={`msg-${m.id}`} className="chat-msg-row flex items-start gap-2.5 sm:gap-3">
                    <div className="mt-0.5 shrink-0">
                      {botObj ? (
                        <BotAvatar src={botObj.avatarImage} fallback={botObj.avatar} size={32} />
                      ) : m.engine === 'codex' ? (
                        <CodexLogo size={30} />
                      ) : (
                        <AntigravityLogo size={30} />
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5 mb-1">
                        <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                          {m.botName || '智能体'}
                        </span>
                        {m.botRole && <span className="text-[11px] text-[var(--text-muted)]">{m.botRole}</span>}
                        {m.engine && (
                          <span className="rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-2 py-0.5 text-[10px] font-mono text-[var(--text-secondary)]">
                            {m.engine}
                          </span>
                        )}
                        {typeof m.durationMs === 'number' && (
                          <span className="text-[10.5px] font-mono text-[var(--text-muted)]">
                            {(m.durationMs / 1000).toFixed(1)}s
                          </span>
                        )}
                        <span className="text-[10.5px] text-[var(--text-muted)]">{formatTime(m.createdAt)}</span>
                        <button
                          type="button"
                          onClick={() => handleSpeakMessage(m)}
                          title={speakingMsgId === m.id ? '停止朗读' : '用该角色声音朗读结论摘要'}
                          className={`ml-auto inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] transition ${
                            speakingMsgId === m.id
                              ? 'accent-pill border-transparent'
                              : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]'
                          }`}
                        >
                          {loadingSpeakMsgId === m.id ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : speakingMsgId === m.id ? (
                            <Square className="h-2.5 w-2.5 fill-current" />
                          ) : (
                            <Volume2 className="h-3 w-3" />
                          )}
                          <span>
                            {loadingSpeakMsgId === m.id
                              ? '合成中'
                              : speakingMsgId === m.id
                              ? '停止'
                              : '朗读'}
                          </span>
                        </button>
                      </div>
                      <div
                        className={`surface-card px-4 py-3 md-prose overflow-x-auto ${
                          highlightedMsgId === m.id ? 'msg-jump-highlight' : ''
                        }`}
                      >
                        <RichMessageContent
                          content={m.content}
                          threadKey={!isExternal ? threadKey : undefined}
                          messageId={m.id}
                          ackedActionIds={ackedActionSet}
                          onReplyActionAlert={
                            !isExternal
                              ? (payload) => handleReplyFromMessageCard(m, payload)
                              : undefined
                          }
                        />
                      </div>
                    </div>
                  </div>
                );
              })}

            {(runningBotHere || (selection.type === 'bot' && bgRunningBots[selection.id])) && (() => {
              const cur =
                runningBotHere ||
                (selection.type === 'bot' && bgRunningBots[selection.id]
                  ? {
                      botName: bgRunningBots[selection.id].botName,
                      engine: bgRunningBots[selection.id].engine,
                      fromBot: bgRunningBots[selection.id].fromBot,
                    }
                  : null);
              if (!cur) return null;
              return (
                <div className="flex items-center gap-2.5 text-[var(--text-secondary)] text-[13px] pl-1">
                  <Loader2 className="h-4 w-4 animate-spin shrink-0" style={{ color: 'var(--accent)' }} />
                  <span>
                    <strong className="text-[var(--text-primary)]">{cur.botName}</strong> 正在通过{' '}
                    <code className="text-xs bg-[var(--bg-surface)] px-1.5 py-0.5 rounded border border-[var(--border-subtle)]">
                      {cur.engine}
                    </code>{' '}
                    {'fromBot' in cur && cur.fromBot ? `执行来自 ${cur.fromBot} 的派单…` : '执行中…'}
                  </span>
                </div>
              );
            })()}

            <div ref={chatEndRef} />
          </div>
        </div>

        {/* Bottom Composer (supports file upload, Ctrl+V screenshot paste, and drag-and-drop) */}
        <div
          className="relative z-10 shrink-0 px-3 sm:px-6 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:pb-5 pt-2"
          style={{ contain: 'layout paint style', isolation: 'isolate', transform: 'translateZ(0)' }}
        >
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDraggingFile(true);
            }}
            onDragLeave={() => setIsDraggingFile(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDraggingFile(false);
              if (e.dataTransfer.files?.length) uploadFilesToChat(e.dataTransfer.files);
            }}
            style={{
              borderRadius: `${cornerRadius + 4}px`,
              background: 'var(--bg-input)',
              borderColor: isDraggingFile ? 'var(--accent)' : undefined,
            }}
            className="mx-auto max-w-3xl border border-[var(--border-strong)] accent-ring-focus transition-colors"
          >
            <input
              ref={chatAttachmentRef}
              type="file"
              multiple
              onChange={(e) => {
                if (e.target.files?.length) uploadFilesToChat(e.target.files);
                e.target.value = '';
              }}
              className="hidden"
            />

            {selection.type === 'channel' && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3 py-1.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => insertMention('全体')}
                    className="rounded-full bg-[var(--bg-surface-hover)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--text-primary)]"
                  >
                    @全体
                  </button>
                  {bots.slice(0, 5).map((b) => (
                    <button
                      key={b.id}
                      type="button"
                      onClick={() => insertMention(b.handle)}
                      className="rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-2.5 py-0.5 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    >
                      @{b.handle}
                    </button>
                  ))}
                </div>
                <label className="hidden sm:flex items-center gap-1.5 text-[11px] text-[var(--text-muted)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeContext}
                    onChange={(e) => setIncludeContext(e.target.checked)}
                    style={{ accentColor: 'var(--accent)' }}
                  />
                  附带进度上下文
                </label>
              </div>
            )}

            {/* Replying to Single Pending Action Quote Strip */}
            {replyingAction && selection.type === 'bot' && selection.id === 'baiyou' && (
              <div className="action-reply-bar">
                <div className="action-reply-main">
                  <div className="action-reply-meta">
                    <span className="action-reply-tag">
                      <Reply className="h-3 w-3 shrink-0" />
                      单独回复
                    </span>
                    <span className="action-banner-source">{replyingAction.sourceLabel}</span>
                    <span className="action-reply-label">{replyingAction.label}</span>
                  </div>
                  <span
                    className="action-reply-summary"
                    title={summarizeAlertBody(replyingAction.body, 160)}
                  >
                    {summarizeAlertBody(replyingAction.body, 140)}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setReplyingAction(null)}
                  className="action-reply-cancel"
                  title="取消单独回复"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            {/* Queued Messages Strip (prevents accidental interruption of long tasks) */}
            {currentQueue.length > 0 && (
              <div className="border-b border-[var(--border-subtle)] px-3 py-2 space-y-1.5 bg-[var(--bg-surface)]/50">
                <div className="flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
                  <span>⏳ 待发队列（{currentQueue.length} 条，本轮完成后自动执行）</span>
                </div>
                {currentQueue.map((item) => (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-1.5 text-[11.5px]"
                  >
                    <span className="truncate text-[var(--text-primary)]">
                      {item.text || `[${item.attachments.length} 个附件]`}
                    </span>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          setQueuedMessages((prev) => ({
                            ...prev,
                            [threadKey]: (prev[threadKey] || []).filter((q) => q.id !== item.id),
                          }));
                          handleSend(item.text, item.attachments, {
                            forceInterrupt: true,
                            replyActionIds: item.replyActionIds,
                          });
                        }}
                        className="rounded-md bg-rose-500/15 border border-rose-500/35 px-2 py-0.5 text-[10.5px] text-rose-300 hover:bg-rose-500/25 transition"
                        title="强制停掉正在跑的任务并立刻发这条"
                      >
                        打断重跑
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setQueuedMessages((prev) => ({
                            ...prev,
                            [threadKey]: (prev[threadKey] || []).filter((q) => q.id !== item.id),
                          }))
                        }
                        className="rounded-full p-0.5 text-[var(--text-muted)] hover:text-rose-400"
                        title="取消排队"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Pending Attachments Preview Strip */}
            {pendingAttachments.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] px-3 py-2">
                {pendingAttachments.map((att) => (
                  <div
                    key={att.id}
                    className="group relative flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] p-1 pr-2"
                  >
                    {att.isImage ? (
                      <button
                        type="button"
                        onClick={() => {
                          setPreviewZoom(1);
                          setPreviewImage({ url: att.url, name: att.name });
                        }}
                        title="点击放大预览"
                        className="cursor-zoom-in shrink-0 rounded overflow-hidden"
                      >
                        <img src={att.url} alt={att.name} className="h-9 w-9 rounded object-cover" />
                      </button>
                    ) : (
                      <div className="flex h-9 w-9 items-center justify-center rounded bg-[var(--bg-panel)]">
                        <FileText className="h-4 w-4" style={{ color: 'var(--accent)' }} />
                      </div>
                    )}
                    <div className="max-w-[130px]">
                      <div className="text-[11px] text-[var(--text-primary)] truncate">{att.name}</div>
                      <div className="text-[9.5px] text-[var(--text-muted)]">{att.sizeKB} KB</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setPendingAttachments((prev) => prev.filter((x) => x.id !== att.id))}
                      className="ml-1 rounded-full p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-rose-400"
                      title="移除附件"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <ChatComposerBar
              ref={composerBarRef}
              cornerRadius={cornerRadius}
              uploadingAttachment={uploadingAttachment}
              hasPendingAttachments={pendingAttachments.length > 0}
              isBusyHere={isRunningHere || (selection.type === 'bot' && Boolean(bgRunningBots[selection.id]))}
              placeholder={
                replyingAction && selection.type === 'bot' && selection.id === 'baiyou'
                  ? `回复「${replyingAction.label}」给白游…`
                  : selection.type === 'codex'
                  ? '继续该 Codex 会话…'
                  : selection.type === 'antigravity'
                  ? '接力继续该 Antigravity 对话…'
                  : selection.type === 'channel'
                  ? `在 #${activeChannel?.name} 发消息（可 @白游 / @无限 / @鹿野）…`
                  : `给 ${activeBot?.name} 发消息…`
              }
              onAttachClick={stableComposerAttach}
              onPaste={stableComposerPaste}
              onStop={stableComposerStop}
              onSubmit={stableComposerSubmit}
            />
          </div>
        </div>
      </main>

      {/* ==================== RIGHT CONTEXT PANEL ==================== */}
      {rightOpen && (
        <>
          {/* Click-outside backdrop on mobile/tablet */}
          <div
            className="fixed inset-0 z-40 bg-black/60 backdrop-blur-xs xl:hidden"
            onClick={() => setRightOpen(false)}
          />
          <aside className="fixed inset-y-0 right-0 z-50 flex w-[320px] max-w-[88vw] xl:static xl:z-auto xl:w-[350px] shrink-0 flex-col border-l border-[var(--border-strong)] xl:border-[var(--border-subtle)] bg-[var(--bg-panel)] shadow-2xl xl:shadow-none">
            {/* Mobile Close Header */}
            <div className="flex xl:hidden items-center justify-between border-b border-[var(--border-subtle)] px-3.5 py-2.5">
              <span className="text-[12.5px] font-semibold text-[var(--text-primary)]">工作台辅助面板</span>
              <button
                onClick={() => setRightOpen(false)}
                className="inline-flex items-center gap-1 rounded-full border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11.5px] text-[var(--text-primary)]"
              >
                <X className="h-3.5 w-3.5" />
                关闭
              </button>
            </div>
            <div className="grid grid-cols-6 border-b border-[var(--border-subtle)] px-1 pt-2">
            {(
              [
                { id: 'tasks', label: '任务', icon: ListTodo },
                { id: 'reports', label: '报告', icon: FileText },
                { id: 'terminal', label: '终端', icon: Terminal },
                { id: 'soul', label: '人设', icon: Cpu },
                { id: 'qa', label: '验收', icon: ShieldCheck },
                { id: 'progress', label: '进度', icon: Layers },
              ] as const
            ).map(({ id, label, icon: Icon }) => {
              const active = rightTab === id;
              return (
                <button
                  key={id}
                  onClick={() => {
                    setRightTab(id);
                    if (id === 'reports') void fetchReports();
                  }}
                  style={
                    active
                      ? { borderColor: 'var(--accent)', color: 'var(--text-primary)' }
                      : { borderColor: 'transparent', color: 'var(--text-muted)' }
                  }
                  className="relative flex items-center justify-center gap-0.5 border-b-2 px-0.5 pb-2.5 pt-1.5 text-[10.5px] font-medium whitespace-nowrap transition"
                >
                  <Icon className="h-3 w-3 shrink-0" />
                  <span>{label}</span>
                  {id === 'tasks' && pendingDecisionTaskCount > 0 && (
                    <span className="ml-0.5 flex h-3.5 min-w-[14px] items-center justify-center rounded-full bg-rose-500 px-1 text-[9px] font-bold text-white leading-none">
                      {pendingDecisionTaskCount}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          <div className="flex-1 overflow-y-auto p-3.5 select-text">
            {rightTab === 'tasks' && (
              <TaskLinesPanel
                items={taskLines}
                bots={bots}
                activeTaskLineId={activeTaskLineId}
                cornerRadius={cornerRadius}
                onSelectTaskLine={handleSelectTaskLine}
                onReplyPendingTask={handleReplyPendingTask}
                onCreateTaskLine={handleCreateTaskLine}
                onUpdateStatus={handleUpdateTaskLineStatus}
              />
            )}
            {rightTab === 'reports' && (
              <ReportsPanel
                items={reportFiles}
                loading={reportsLoading}
                unavailable={reportsUnavailable}
                cornerRadius={cornerRadius}
                onRefresh={() => void fetchReports()}
                onPreviewReport={(item) =>
                  setPreviewReport({
                    url: item.url,
                    filename: item.filename,
                    title: item.title,
                    badge: item.format,
                  })
                }
              />
            )}
            {rightTab === 'terminal' && (
              <div className="flex h-full flex-col">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-[11px] font-medium text-[var(--text-muted)]">实时执行日志</span>
                  <button
                    onClick={() => setLogs([])}
                    className="text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  >
                    清屏
                  </button>
                </div>
                <div
                  style={{ borderRadius: `${cornerRadius}px`, background: 'var(--bg-terminal)' }}
                  className="flex-1 overflow-y-auto border border-[var(--border-subtle)] p-3 font-mono text-[11.5px] leading-relaxed"
                >
                  {(() => {
                    const activeBgLogs =
                      selection.type === 'bot' && bgRunningBots[selection.id]?.recentLogs?.length
                        ? bgRunningBots[selection.id].recentLogs.map((l, i) => ({
                            id: `bg_${i}`,
                            stream: l.stream,
                            text: l.text,
                          }))
                        : logs;
                    if (activeBgLogs.length === 0) {
                      return (
                        <div className="text-[var(--text-muted)]">
                          等待任务触发… 发送消息或派单后，底层 Antigravity / Codex 的实时命令行输出会显示在这里。
                        </div>
                      );
                    }
                    return activeBgLogs.map((l) => {
                      const isRealError =
                        l.stream === 'stderr' &&
                        /\b(ERROR|FATAL|Exception|thread\/resume failed|conflict)\b|Error:/i.test(l.text);
                      return (
                        <span
                          key={l.id}
                          className={
                            isRealError
                              ? 'text-rose-400 whitespace-pre-wrap break-all'
                              : l.stream === 'system'
                              ? 'text-emerald-400 whitespace-pre-wrap break-all'
                              : l.stream === 'stderr'
                              ? 'text-[var(--text-muted)] whitespace-pre-wrap break-all'
                              : 'text-[var(--text-primary)] whitespace-pre-wrap break-all'
                          }
                        >
                          {l.text}
                        </span>
                      );
                    });
                  })()}
                  <div ref={logEndRef} />
                </div>
              </div>
            )}

            {rightTab === 'soul' && activeBot && (
              <div className="flex h-full flex-col space-y-3">
                {/* Role Header: Q-Avatar + Engine Switcher + Delete */}
                <div className="surface-card p-3 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <BotAvatar
                        src={activeBot.avatarImage}
                        workingSrc={activeBot.workingAvatarImage}
                        botId={activeBot.id}
                        fallback={activeBot.avatar}
                        size={38}
                        active
                        working={fgRunningBotIds.has(activeBot.id) || Boolean(bgRunningBots[activeBot.id])}
                      />
                      <div className="min-w-0">
                        <div className="text-[13.5px] font-semibold text-[var(--text-primary)] truncate">
                          {activeBot.name}
                        </div>
                        <div className="text-[11px] text-[var(--text-muted)] truncate">{activeBot.role}</div>
                      </div>
                    </div>
                    <button
                      onClick={() => setConfirmDeleteBot(activeBot)}
                      title="删除该角色"
                      className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-1.5 text-rose-400 hover:bg-rose-500/20 transition shrink-0"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  {/* Quick Engine Switcher */}
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] text-[var(--text-secondary)]">默认执行引擎</span>
                    <select
                      value={activeBot.defaultEngine}
                      onChange={(e) => handleUpdateBotMeta(activeBot.id, { defaultEngine: e.target.value as EngineId })}
                      className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1 text-[11.5px] text-[var(--text-primary)] outline-none"
                    >
                      <option value="agy">Antigravity (agy)</option>
                      <option value="codex">Codex (OpenAI 订阅)</option>
                    </select>
                  </div>

                  {/* Quick Q-Avatar Picker */}
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] text-[var(--text-secondary)]">卡通形象</span>
                    <div className="flex items-center gap-1.5">
                      {AVATAR_CHOICES.map((av) => (
                        <button
                          key={av.id}
                          type="button"
                          onClick={() => handleUpdateBotMeta(activeBot.id, { avatarImage: av.src })}
                          title={av.label}
                          className="rounded-lg transition hover:scale-105"
                        >
                          <BotAvatar
                            src={av.src}
                            fallback={av.label[0]}
                            size={26}
                            active={activeBot.avatarImage === av.src}
                          />
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Sub-tabs: 人设 / 记忆 / 资料库 */}
                <div className="flex gap-1 rounded-full bg-[var(--bg-surface)] p-0.5 border border-[var(--border-subtle)]">
                  {(
                    [
                      { id: 'SOUL.md', label: '角色人设' },
                      { id: 'MEMORY.md', label: '历史记忆' },
                      { id: 'KNOWLEDGE', label: `资料库(${activeBot.knowledgeFiles?.length || 0})` },
                    ] as const
                  ).map((t) => (
                    <button
                      key={t.id}
                      onClick={() => setSoulSubTab(t.id)}
                      className={`flex-1 rounded-full py-1 text-[11px] transition ${
                        soulSubTab === t.id
                          ? 'accent-pill font-medium'
                          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>

                {soulSubTab === 'KNOWLEDGE' ? (
                  <div className="flex flex-1 flex-col space-y-2.5 overflow-hidden">
                    <input
                      ref={fileUploadRef}
                      type="file"
                      multiple
                      accept=".md,.txt,.csv,.json,.log,.tsv,.xml,.yaml,.yml"
                      onChange={handleUploadKnowledge}
                      className="hidden"
                    />
                    <button
                      type="button"
                      disabled={uploadingKnowledge}
                      onClick={() => fileUploadRef.current?.click()}
                      style={{ borderRadius: `${cornerRadius}px` }}
                      className="flex w-full items-center justify-center gap-2 border border-dashed border-[var(--border-strong)] bg-[var(--bg-surface)] py-3 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] transition"
                    >
                      {uploadingKnowledge ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Upload className="h-4 w-4" style={{ color: 'var(--accent)' }} />
                      )}
                      上传资料到该角色记忆库（支持多选）
                    </button>
                    <p className="text-[11px] text-[var(--text-muted)] leading-relaxed">
                      支持 `.md / .txt / .csv / .json / .log`（如客服记录、差评导出、运营工单），上传后该角色每次发言会自动读取这些一手资料。
                    </p>
                    <div className="flex-1 overflow-y-auto space-y-1.5">
                      {(activeBot.knowledgeFiles || []).length === 0 ? (
                        <div className="surface-card p-4 text-center text-[11.5px] text-[var(--text-muted)]">
                          暂无上传资料
                        </div>
                      ) : (
                        (activeBot.knowledgeFiles || []).map((kf) => (
                          <div
                            key={kf.name}
                            className="flex items-center justify-between gap-2 surface-card px-2.5 py-2"
                          >
                            <div className="min-w-0">
                              <div className="text-[12px] text-[var(--text-primary)] truncate">{kf.name}</div>
                              <div className="text-[10px] font-mono text-[var(--text-muted)]">{kf.sizeKB} KB</div>
                            </div>
                            <button
                              onClick={() => handleDeleteKnowledge(kf.name)}
                              title="移除该资料"
                              className="rounded-md p-1 text-[var(--text-muted)] hover:text-rose-400 transition"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                ) : (
                  <>
                    <textarea
                      value={editorDraft}
                      onChange={(e) => setEditorDraft(e.target.value)}
                      style={{ borderRadius: `${cornerRadius}px`, background: 'var(--bg-input)' }}
                      className="flex-1 w-full resize-none border border-[var(--border-subtle)] p-3 font-mono text-[12px] leading-relaxed text-[var(--text-primary)] outline-none"
                    />
                    <button
                      onClick={handleSaveBotFile}
                      disabled={savingFile}
                      className="inline-flex w-full items-center justify-center gap-1.5 rounded-full py-2 text-[12px] font-medium accent-pill disabled:opacity-50"
                    >
                      <Save className="h-3.5 w-3.5" />
                      保存{soulSubTab === 'SOUL.md' ? '角色人设' : '历史记忆'}
                    </button>
                  </>
                )}
              </div>
            )}

            {rightTab === 'qa' && (
              <div className="space-y-2">
                <div className="text-[12px] font-semibold text-[var(--text-primary)] flex items-center gap-1.5 mb-1">
                  <CheckSquare className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
                  交付前验收清单
                </div>
                <div className="space-y-1.5">
                  {(docs.qaChecklist || '').split(/\r?\n/).map((line, idx) => {
                    const isUnchecked = line.trim().startsWith('- [ ] ');
                    const isChecked = line.trim().startsWith('- [x] ');
                    if (isUnchecked || isChecked) {
                      const label = line.replace(/^.*- \[[ x]\] /, '');
                      return (
                        <button
                          key={idx}
                          onClick={() => handleToggleChecklistLine('qaChecklist', idx)}
                          className="flex w-full items-start gap-2 surface-card px-2.5 py-2 text-left hover:bg-[var(--bg-surface-hover)] transition"
                        >
                          <span
                            style={
                              isChecked
                                ? { background: 'var(--accent)', borderColor: 'var(--accent)', color: '#fff' }
                                : { borderColor: 'var(--border-strong)' }
                            }
                            className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border"
                          >
                            {isChecked && <Check className="h-3 w-3" />}
                          </span>
                          <span
                            className={`text-[12px] leading-snug ${
                              isChecked ? 'line-through text-[var(--text-muted)]' : 'text-[var(--text-primary)]'
                            }`}
                          >
                            {label}
                          </span>
                        </button>
                      );
                    }
                    if (line.startsWith('## ')) {
                      return (
                        <div key={idx} className="pt-2 text-[11.5px] font-semibold text-[var(--text-secondary)]">
                          {line.replace('## ', '')}
                        </div>
                      );
                    }
                    return null;
                  })}
                </div>
              </div>
            )}

            {rightTab === 'progress' && (
              <div className="space-y-3">
                <div className="text-[12px] font-semibold text-[var(--text-primary)] flex items-center gap-1.5">
                  <FileText className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
                  项目进度看板
                </div>
                <div className="space-y-1.5">
                  {(docs.progress || '').split(/\r?\n/).map((line, idx) => {
                    const isUnchecked = line.trim().startsWith('- [ ] ');
                    const isChecked = line.trim().startsWith('- [x] ');
                    if (!isUnchecked && !isChecked) return null;
                    const label = line.replace(/^.*- \[[ x]\] /, '').replace(/\*\*/g, '');
                    return (
                      <button
                        key={idx}
                        onClick={() => handleToggleChecklistLine('progress', idx)}
                        className="flex w-full items-start gap-2 surface-card px-2.5 py-2 text-left hover:bg-[var(--bg-surface-hover)] transition"
                      >
                        <span
                          style={
                            isChecked
                              ? { background: 'var(--accent)', borderColor: 'var(--accent)', color: '#fff' }
                              : { borderColor: 'var(--border-strong)' }
                          }
                          className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border"
                        >
                          {isChecked && <Check className="h-3 w-3" />}
                        </span>
                        <span
                          className={`text-[11.5px] leading-snug ${
                            isChecked ? 'text-[var(--text-muted)]' : 'text-[var(--text-primary)]'
                          }`}
                        >
                          {label}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </aside>
        </>
      )}

      {/* ==================== THEME & APPEARANCE MODAL (参考图同款风格) ==================== */}
      {themeModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-sm p-4"
          onClick={() => setThemeModalOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{ borderRadius: `${Math.max(cornerRadius, 14)}px` }}
            className="w-full max-w-lg glass-modal p-6 space-y-6"
          >
            <div className="flex items-start justify-between">
              <div>
                <h2 className="text-[20px] font-semibold tracking-tight text-[var(--text-primary)]">主题与外观</h2>
                <p className="text-[12.5px] text-[var(--text-secondary)] mt-0.5">
                  自定义「众生之门」工作台的黑白模式、发光强调色与布局质感
                </p>
              </div>
              <button
                onClick={() => setThemeModalOpen(false)}
                className="rounded-full p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Light / Dark Segmented Control */}
            <div>
              <div className="text-[12px] font-medium text-[var(--text-secondary)] mb-2">外观模式（黑 / 白）</div>
              <div className="inline-flex rounded-full border border-[var(--border-strong)] bg-[var(--bg-surface)] p-1">
                {(
                  [
                    { id: 'light', label: '浅色（白）', icon: Sun },
                    { id: 'dark', label: '深色（黑）', icon: Moon },
                  ] as const
                ).map(({ id, label, icon: Icon }) => (
                  <button
                    key={id}
                    onClick={() => {
                      setThemeMode(id);
                      showToast(`主题已更新：${label}`);
                    }}
                    className={`flex items-center gap-1.5 rounded-full px-5 py-1.5 text-[13px] font-medium transition ${
                      themeMode === id
                        ? 'accent-pill'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {/* 9 Luminous Accent Orbs */}
            <div>
              <div className="text-[12px] font-medium text-[var(--text-secondary)] mb-3">强调色（Accent Color）</div>
              <div className="flex flex-wrap items-start gap-3">
                {ACCENT_PRESETS.map((preset) => {
                  const selected = preset.id === currentAccent.id;
                  return (
                    <button
                      key={preset.id}
                      onClick={() => {
                        setAccentId(preset.id);
                        showToast(`强调色已切换为：${preset.label}`);
                      }}
                      className="flex flex-col items-center gap-1.5 group"
                      title={preset.label}
                    >
                      <span
                        className={`flex h-9 w-9 items-center justify-center rounded-full transition-transform ${
                          selected ? 'scale-110 ring-2 ring-white' : 'hover:scale-105'
                        }`}
                        style={{
                          background: `radial-gradient(circle at 35% 30%, color-mix(in srgb, ${preset.hex} 75%, white 35%), ${preset.hex})`,
                          boxShadow: selected
                            ? `0 0 22px ${preset.hex}, inset 0 1px 2px rgba(255,255,255,0.6)`
                            : `0 0 12px color-mix(in srgb, ${preset.hex} 45%, transparent)`,
                        }}
                      />
                      <span
                        className={`text-[10.5px] ${
                          selected ? 'text-[var(--text-primary)] font-semibold' : 'text-[var(--text-muted)]'
                        }`}
                      >
                        {selected ? preset.label : ''}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Density Slider */}
            <div>
              <div className="flex items-center justify-between text-[12px] font-medium text-[var(--text-secondary)] mb-2">
                <span>界面密度</span>
                <span style={{ color: 'var(--accent)' }}>
                  {density === 'relaxed' ? '宽松' : density === 'tight' ? '紧凑' : '标准'}
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={2}
                step={1}
                value={density === 'relaxed' ? 0 : density === 'standard' ? 1 : 2}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  setDensity(v === 0 ? 'relaxed' : v === 1 ? 'standard' : 'tight');
                }}
                className="w-full luminous-slider"
              />
              <div className="flex justify-between text-[11px] text-[var(--text-muted)] mt-1">
                <span>宽松</span>
                <span>标准</span>
                <span>紧凑</span>
              </div>
            </div>

            {/* Corner Radius Slider */}
            <div>
              <div className="flex items-center justify-between text-[12px] font-medium text-[var(--text-secondary)] mb-2">
                <span>圆角大小</span>
                <span style={{ color: 'var(--accent)' }}>{cornerRadius}px</span>
              </div>
              <input
                type="range"
                min={4}
                max={16}
                step={4}
                value={cornerRadius}
                onChange={(e) => setCornerRadius(Number(e.target.value))}
                className="w-full luminous-slider"
              />
              <div className="flex justify-between text-[11px] text-[var(--text-muted)] mt-1">
                <span>4</span>
                <span>8</span>
                <span>12</span>
                <span>16</span>
              </div>
            </div>

            {/* Smooth Animation Switch */}
            <div className="flex items-center justify-between pt-1">
              <div>
                <div className="text-[13px] font-medium text-[var(--text-primary)]">平滑过渡动效</div>
                <div className="text-[11.5px] text-[var(--text-muted)]">为界面元素与滚动启用柔和过渡动画</div>
              </div>
              <button
                type="button"
                onClick={() => setSmoothAnim((v) => !v)}
                className="relative h-6 w-11 rounded-full transition"
                style={{
                  background: smoothAnim ? 'var(--accent)' : 'var(--border-strong)',
                  boxShadow: smoothAnim ? '0 0 14px color-mix(in srgb, var(--accent) 55%, transparent)' : 'none',
                }}
              >
                <span
                  className={`block h-5 w-5 rounded-full bg-white shadow transition-transform ${
                    smoothAnim ? 'translate-x-5.5' : 'translate-x-0.5'
                  }`}
                />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==================== MOBILE ACCESS MODAL ==================== */}
      {mobileAccessModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-sm p-4"
          onClick={() => setMobileAccessModal(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{ borderRadius: `${Math.max(cornerRadius, 14)}px` }}
            className="w-full max-w-md glass-modal p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Smartphone className="h-4 w-4" style={{ color: 'var(--accent)' }} />
                <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">手机端直连访问地址</h2>
              </div>
              <button onClick={() => setMobileAccessModal(false)} className="text-[var(--text-muted)] hover:text-[var(--text-primary)]">
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-[12.5px] text-[var(--text-secondary)] leading-relaxed">
              手机浏览器打开后可点击「添加到主屏幕」作为全屏 App 使用，电脑与手机实时同步：
            </p>
            <div className="space-y-2.5">
              {health?.urls?.easytier && (
                <div className="surface-card p-3">
                  <div className="text-[11px] text-[var(--text-muted)] mb-1">外出直连（手机开启 EasyTier 阿里云组网）</div>
                  <div className="flex items-center justify-between gap-2">
                    <code className="text-[13px] font-mono truncate" style={{ color: 'var(--accent)' }}>
                      {health.urls.easytier}
                    </code>
                    <button
                      onClick={() => copyText(health.urls!.easytier!)}
                      className="inline-flex items-center gap-1 rounded-full px-3 py-1 text-[11px] accent-pill"
                    >
                      <Copy className="h-3 w-3" />
                      复制
                    </button>
                  </div>
                </div>
              )}
              {health?.urls?.lan && (
                <div className="surface-card p-3">
                  <div className="text-[11px] text-[var(--text-muted)] mb-1">同一 Wi-Fi 局域网（家里 / 公司）</div>
                  <div className="flex items-center justify-between gap-2">
                    <code className="text-[13px] text-[var(--text-primary)] font-mono truncate">{health.urls.lan}</code>
                    <button
                      onClick={() => copyText(health.urls!.lan!)}
                      className="inline-flex items-center gap-1 rounded-full border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] text-[var(--text-primary)]"
                    >
                      <Copy className="h-3 w-3" />
                      复制
                    </button>
                  </div>
                </div>
              )}
              {health?.urls?.tailscale && (
                <div className="surface-card p-3">
                  <div className="text-[11px] text-[var(--text-muted)] mb-1">备用私网（Tailscale）</div>
                  <div className="flex items-center justify-between gap-2">
                    <code className="text-[13px] text-[var(--text-secondary)] font-mono truncate">{health.urls.tailscale}</code>
                    <button
                      onClick={() => copyText(health.urls!.tailscale!)}
                      className="inline-flex items-center gap-1 rounded-full border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] text-[var(--text-primary)]"
                    >
                      <Copy className="h-3 w-3" />
                      复制
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ==================== CREATE SUB-AGENT MODAL ==================== */}
      {newBotModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-sm p-4"
          onClick={() => setNewBotModal(false)}
        >
          <form
            onSubmit={handleCreateBot}
            onClick={(e) => e.stopPropagation()}
            style={{ borderRadius: `${Math.max(cornerRadius, 14)}px` }}
            className="w-full max-w-md glass-modal p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">裂变新子 Agent</h2>
              <button type="button" onClick={() => setNewBotModal(false)} className="text-[var(--text-muted)] hover:text-[var(--text-primary)]">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="block text-[11.5px] text-[var(--text-secondary)] mb-1.5">选择 Q 版卡通形象</label>
                <div className="flex items-center gap-2.5">
                  {AVATAR_CHOICES.map((av) => (
                    <button
                      key={av.id}
                      type="button"
                      onClick={() => setNewBotForm((p) => ({ ...p, avatarImage: av.src }))}
                      className="flex flex-col items-center gap-1"
                    >
                      <BotAvatar
                        src={av.src}
                        fallback={av.label[0]}
                        size={44}
                        active={newBotForm.avatarImage === av.src}
                      />
                      <span className="text-[10.5px] text-[var(--text-muted)]">{av.label}</span>
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label className="block text-[11.5px] text-[var(--text-secondary)] mb-1">子 Agent 名称</label>
                <input
                  required
                  value={newBotForm.name}
                  onChange={(e) => setNewBotForm((p) => ({ ...p, name: e.target.value }))}
                  placeholder="例如：平台C垂类客户 / 抖音运营评审"
                  style={{ borderRadius: `${Math.min(cornerRadius, 10)}px`, background: 'var(--bg-input)' }}
                  className="w-full border border-[var(--border-subtle)] px-3 py-2 text-[13px] text-[var(--text-primary)] outline-none"
                />
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[11.5px] text-[var(--text-secondary)] mb-1">所属分组</label>
                  <input
                    value={newBotForm.group}
                    onChange={(e) => setNewBotForm((p) => ({ ...p, group: e.target.value }))}
                    style={{ borderRadius: `${Math.min(cornerRadius, 10)}px`, background: 'var(--bg-input)' }}
                    className="w-full border border-[var(--border-subtle)] px-3 py-2 text-[12.5px] text-[var(--text-primary)] outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11.5px] text-[var(--text-secondary)] mb-1">默认底层引擎</label>
                  <select
                    value={newBotForm.defaultEngine}
                    onChange={(e) => setNewBotForm((p) => ({ ...p, defaultEngine: e.target.value as EngineId }))}
                    style={{ borderRadius: `${Math.min(cornerRadius, 10)}px`, background: 'var(--bg-input)' }}
                    className="w-full border border-[var(--border-subtle)] px-3 py-2 text-[12.5px] text-[var(--text-primary)] outline-none"
                  >
                    <option value="agy">Antigravity (agy)</option>
                    <option value="codex">Codex (OpenAI 订阅)</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-[11.5px] text-[var(--text-secondary)] mb-1">一句话职责定位</label>
                <input
                  value={newBotForm.role}
                  onChange={(e) => setNewBotForm((p) => ({ ...p, role: e.target.value }))}
                  placeholder="例如：基于真实差评与客服语料挖掘产品痛点"
                  style={{ borderRadius: `${Math.min(cornerRadius, 10)}px`, background: 'var(--bg-input)' }}
                  className="w-full border border-[var(--border-subtle)] px-3 py-2 text-[13px] text-[var(--text-primary)] outline-none"
                />
              </div>
              <div>
                <label className="block text-[11.5px] text-[var(--text-secondary)] mb-1">角色人设原则（可选）</label>
                <textarea
                  rows={3}
                  value={newBotForm.soul}
                  onChange={(e) => setNewBotForm((p) => ({ ...p, soul: e.target.value }))}
                  placeholder="输入该角色的关注重点、真实用户画像、否决权或输出格式…"
                  style={{ borderRadius: `${Math.min(cornerRadius, 10)}px`, background: 'var(--bg-input)' }}
                  className="w-full resize-none border border-[var(--border-subtle)] px-3 py-2 text-[12.5px] text-[var(--text-primary)] outline-none"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setNewBotModal(false)}
                className="rounded-full border border-[var(--border-strong)] px-4 py-1.5 text-[12.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)]"
              >
                取消
              </button>
              <button type="submit" className="rounded-full px-5 py-1.5 text-[12.5px] font-medium accent-pill">
                创建并写入仓库
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ==================== CONFIRM DELETE BOT MODAL ==================== */}
      {confirmDeleteBot && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-sm p-4"
          onClick={() => setConfirmDeleteBot(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{ borderRadius: `${Math.max(cornerRadius, 14)}px` }}
            className="w-full max-w-sm glass-modal p-5 space-y-4"
          >
            <div className="flex items-center gap-3">
              <BotAvatar src={confirmDeleteBot.avatarImage} fallback={confirmDeleteBot.avatar} size={40} />
              <div>
                <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">确认删除角色？</h2>
                <p className="text-[12px] text-[var(--text-muted)]">
                  将永久删除「{confirmDeleteBot.name}」的人设、记忆与上传资料
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setConfirmDeleteBot(null)}
                className="rounded-full border border-[var(--border-strong)] px-4 py-1.5 text-[12.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)]"
              >
                取消
              </button>
              <button
                onClick={() => handleDeleteBot(confirmDeleteBot)}
                className="rounded-full bg-rose-500 px-4 py-1.5 text-[12.5px] font-medium text-white hover:bg-rose-400 transition"
              >
                确认删除
              </button>
            </div>
          </div>
        </div>
      )}

      <ApiProvidersModal
        open={apiModalOpen}
        onClose={() => setApiModalOpen(false)}
        cornerRadius={cornerRadius}
        showToast={showToast}
      />

      <MuseVideoModal
        open={museModalOpen}
        onClose={() => setMuseModalOpen(false)}
        cornerRadius={cornerRadius}
        showToast={showToast}
      />

      {/* Voice Broadcast & Cloning Settings Modal */}
      {voiceModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-sm p-4"
          onClick={() => setVoiceModalOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{ borderRadius: `${Math.min(cornerRadius + 4, 24)}px` }}
            className="w-full max-w-lg glass-modal p-5 space-y-4 max-h-[88vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Volume2 className="h-4 w-4 text-[var(--accent)]" />
                <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">角色语音朗读与原声克隆</h2>
              </div>
              <button
                onClick={() => setVoiceModalOpen(false)}
                className="rounded-full p-1 text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex items-center justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5">
              <div>
                <div className="text-[13px] font-medium text-[var(--text-primary)]">回复完成后自动语音播报</div>
                <div className="text-[11px] text-[var(--text-muted)]">仅朗读顶部结论摘要，自动跳过代码、路径和折叠详情</div>
              </div>
              <button
                type="button"
                onClick={() =>
                  handleSaveTtsConfig({ autoSpeak: !ttsConfig.autoSpeak })
                    .then((cfg) => showToast(cfg.autoSpeak ? '已开启自动语音播报' : '已关闭自动语音播报'))
                    .catch((e) => showToast(e.message))
                }
                className={`rounded-full px-3 py-1 text-[11.5px] font-medium transition ${
                  ttsConfig.autoSpeak ? 'accent-pill' : 'border border-[var(--border-strong)] text-[var(--text-secondary)]'
                }`}
              >
                {ttsConfig.autoSpeak ? '已开启' : '已关闭'}
              </button>
            </div>

            <div className="space-y-2">
              <div className="text-[12px] font-medium text-[var(--text-secondary)]">语音引擎</div>
              <div className="grid grid-cols-3 gap-2">
                {[
                  { id: 'siliconflow' as const, label: '硅基流动克隆', sub: '推荐 · 国内直连' },
                  { id: 'fish' as const, label: 'Fish Audio', sub: '海外原声库' },
                  { id: 'edge' as const, label: '微软免费声线', sub: '免 Key 兜底' },
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() =>
                      handleSaveTtsConfig({ provider: opt.id })
                        .then(() => showToast(`已切换语音引擎：${opt.label}`))
                        .catch((e) => showToast(e.message))
                    }
                    className={`rounded-xl border px-2.5 py-2 text-left transition ${
                      ttsConfig.provider === opt.id
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)]'
                    }`}
                  >
                    <div className="text-[12px] font-medium text-[var(--text-primary)]">{opt.label}</div>
                    <div className="text-[10.5px] text-[var(--text-muted)]">{opt.sub}</div>
                  </button>
                ))}
              </div>
            </div>

            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12.5px] font-medium text-[var(--text-primary)]">
                  硅基流动 CosyVoice2 API Key
                </span>
                <a
                  href="https://cloud.siliconflow.cn/account/ak"
                  target="_blank"
                  rel="noreferrer"
                  className="text-[11px] text-[var(--accent)] hover:underline"
                >
                  去获取 Key ↗
                </a>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="password"
                  value={sfKeyDraft}
                  onChange={(e) => setSfKeyDraft(e.target.value)}
                  placeholder={
                    ttsConfig.hasSiliconflowKey
                      ? `已保存 (${ttsConfig.siliconflowKeyMask})，留空保持不变`
                      : '粘贴 sk-... 开头的硅基流动 API Key'
                  }
                  className="flex-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-panel)] px-3 py-1.5 text-[12px] text-[var(--text-primary)] outline-none"
                />
                <button
                  type="button"
                  disabled={syncingVoices}
                  onClick={handleSyncVoices}
                  className="accent-pill rounded-lg px-3 py-1.5 text-[12px] font-medium whitespace-nowrap disabled:opacity-60"
                >
                  {syncingVoices ? '克隆中…' : '保存并一键克隆'}
                </button>
              </div>
              <p className="text-[11px] text-[var(--text-muted)] leading-relaxed">
                填好 Key 后点击「保存并一键克隆」，会自动把全员（含用户）的参考干音上传至你的硅基流动账号并激活真实音色克隆。
              </p>
            </div>

            <div className="space-y-2">
              <div className="text-[12px] font-medium text-[var(--text-secondary)]">全员参考干音状态（支持随时替换）</div>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <BotAvatar src={USER_AVATAR_SRC} fallback="东" size={28} />
                    <div className="min-w-0">
                      <div className="text-[12.5px] font-medium text-[var(--text-primary)] truncate">
                        {USER_PROFILE.name}
                      </div>
                      <div className="text-[10.5px] text-[var(--text-muted)] truncate">
                        {ttsConfig.userVoice?.siliconflowVoiceUri
                          ? '✅ 已完成云端原声克隆'
                          : ttsConfig.userVoice?.hasVoiceSample
                          ? '🎵 参考干音已就绪（待同步克隆）'
                          : '未上传参考干音（使用微软声线）'}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() =>
                        handleSpeakMessage({
                          id: 'preview_dongdong',
                          botId: 'dongdong',
                          content: '大家好，我是用户，今天也一起加油推进吧。',
                        })
                      }
                      className="rounded-lg border border-[var(--border-strong)] px-2 py-1 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]"
                    >
                      {loadingSpeakMsgId === 'preview_dongdong'
                        ? '取消'
                        : speakingMsgId === 'preview_dongdong'
                        ? '停止'
                        : '试听'}
                    </button>
                    <label className="cursor-pointer rounded-lg border border-[var(--border-strong)] px-2 py-1 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]">
                      {uploadingVoiceBotId === 'dongdong' ? '转码中…' : '换干音'}
                      <input
                        type="file"
                        accept="audio/*,.wav,.mp3,.m4a,.ogg"
                        className="hidden"
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) void handleUploadBotVoice('dongdong', f);
                          e.target.value = '';
                        }}
                      />
                    </label>
                  </div>
                </div>
                {bots.map((b) => (
                  <div
                    key={b.id}
                    className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <BotAvatar src={b.avatarImage} fallback={b.avatar} size={28} />
                      <div className="min-w-0">
                        <div className="text-[12.5px] font-medium text-[var(--text-primary)] truncate">{b.name}</div>
                        <div className="text-[10.5px] text-[var(--text-muted)] truncate">
                          {b.siliconflowVoiceUri
                            ? '✅ 已完成云端原声克隆'
                            : b.hasVoiceSample
                            ? '🎵 参考干音已就绪（待同步克隆）'
                            : '未上传参考干音（使用微软声线）'}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          handleSpeakMessage({
                            id: `preview_${b.id}`,
                            botId: b.id,
                            content: `你好，我是${b.name}，已就位，随时听候调遣。`,
                          })
                        }
                        className="rounded-lg border border-[var(--border-strong)] px-2 py-1 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]"
                      >
                        {loadingSpeakMsgId === `preview_${b.id}`
                          ? '取消'
                          : speakingMsgId === `preview_${b.id}`
                          ? '停止'
                          : '试听'}
                      </button>
                      <label className="cursor-pointer rounded-lg border border-[var(--border-strong)] px-2 py-1 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]">
                        {uploadingVoiceBotId === b.id ? '转码中…' : '换干音'}
                        <input
                          type="file"
                          accept="audio/*,.wav,.mp3,.m4a,.ogg"
                          className="hidden"
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) void handleUploadBotVoice(b.id, f);
                            e.target.value = '';
                          }}
                        />
                      </label>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Scoreboard & Incident Review Detail Modal */}
      <ScoreboardModal
        open={scoreboardModalOpen}
        initialBotId={scoreboardModalBotId}
        scoreboard={scoreboard}
        bots={bots}
        onClose={() => setScoreboardModalOpen(false)}
        onCreateIncident={handleCreateScoreboardIncident}
        onUpdateIncident={handleUpdateScoreboardIncident}
      />

      {/* In-App Image Lightbox Preview Modal (prevents Electron/PWA navigation trap) */}
      {previewImage && (
        <div
          className="fixed inset-0 z-[70] flex flex-col bg-black/85 backdrop-blur-sm"
          onClick={() => setPreviewImage(null)}
          onWheel={(e) => {
            if (Math.abs(e.deltaY) < 4) return;
            setPreviewZoom((z) => {
              const delta = e.deltaY < 0 ? 0.2 : -0.2;
              return Math.min(4, Math.max(0.5, Number((z + delta).toFixed(2))));
            });
          }}
        >
          <div
            className="flex items-center justify-between gap-3 px-4 py-3 bg-black/50 border-b border-white/10 shrink-0"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="min-w-0 truncate text-[13px] font-medium text-white/90">
              {previewImage.name}
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => setPreviewZoom((z) => Math.max(0.5, Number((z - 0.25).toFixed(2))))}
                className="inline-flex items-center justify-center rounded-lg border border-white/15 bg-white/10 p-1.5 text-white/90 hover:bg-white/20 transition"
                title="缩小 (-)"
              >
                <ZoomOut className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => setPreviewZoom(1)}
                className="rounded-lg border border-white/15 bg-white/10 px-2.5 py-1 text-[12px] font-medium text-white/90 hover:bg-white/20 transition tabular-nums"
                title="重置比例 (0)"
              >
                {Math.round(previewZoom * 100)}%
              </button>
              <button
                type="button"
                onClick={() => setPreviewZoom((z) => Math.min(4, Number((z + 0.25).toFixed(2))))}
                className="inline-flex items-center justify-center rounded-lg border border-white/15 bg-white/10 p-1.5 text-white/90 hover:bg-white/20 transition"
                title="放大 (+)"
              >
                <ZoomIn className="h-4 w-4" />
              </button>
              <a
                href={previewImage.url}
                download={previewImage.name}
                className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/10 px-2.5 py-1.5 text-[12px] font-medium text-white/90 hover:bg-white/20 transition"
                title="下载原图"
              >
                <Download className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">下载</span>
              </a>
              <button
                type="button"
                onClick={() => setPreviewImage(null)}
                className="inline-flex items-center gap-1 rounded-lg bg-rose-500/90 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-rose-500 transition"
                title="关闭预览 (Esc)"
              >
                <X className="h-4 w-4" />
                <span>关闭</span>
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-auto flex items-center justify-center p-4">
            <img
              src={previewImage.url}
              alt={previewImage.name}
              onClick={(e) => e.stopPropagation()}
              onDoubleClick={(e) => {
                e.stopPropagation();
                setPreviewZoom((z) => (z === 1 ? 2 : 1));
              }}
              style={{
                transform: `scale(${previewZoom})`,
                transformOrigin: 'center center',
              }}
              className="max-h-[82vh] max-w-[92vw] object-contain rounded-lg shadow-2xl transition-transform duration-150 select-none"
            />
          </div>
        </div>
      )}

      {previewReport && (
        <ReportPreviewModal report={previewReport} onClose={() => setPreviewReport(null)} />
      )}

      {/* Luminous Toast (matching reference image's "Theme updated" pill) */}
      {toast && (
        <div
          style={{ borderRadius: `${Math.min(cornerRadius, 14)}px` }}
          className="fixed bottom-5 right-5 z-[60] flex items-center gap-2 glass-modal px-4 py-2.5 text-[12.5px] font-medium text-[var(--text-primary)]"
        >
          <span
            className="h-2.5 w-2.5 rounded-sm shrink-0"
            style={{ background: 'var(--accent)', boxShadow: '0 0 10px var(--accent)' }}
          />
          {toast}
        </div>
      )}
    </div>
  );
}
