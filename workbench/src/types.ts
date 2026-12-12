export type EngineId = 'agy' | 'droid' | 'codex' | 'api';

export interface BotKnowledgeFile {
  name: string;
  sizeKB: number;
  updatedAt: string;
}

export interface BotInfo {
  id: string;
  name: string;
  handle: string;
  role: string;
  group: string;
  defaultEngine: EngineId;
  avatar: string;
  avatarImage?: string;
  workingAvatarImage?: string;
  hasVoiceSample?: boolean;
  siliconflowVoiceUri?: string;
  fishVoiceId?: string;
  accent: 'emerald' | 'amber' | 'sky' | 'violet';
  pinned?: boolean;
  soul: string;
  memory: string;
  knowledgeFiles?: BotKnowledgeFile[];
}

export interface ChannelInfo {
  id: string;
  name: string;
  description: string;
  members: string[];
  pinned?: boolean;
}

export interface ChatAttachment {
  id: string;
  name: string;
  url: string;
  path: string;
  mime: string;
  sizeKB: number;
  isImage: boolean;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  fromBot?: string;
  botId?: string;
  botName?: string;
  botRole?: string;
  engine?: EngineId;
  content: string;
  attachments?: ChatAttachment[];
  exitCode?: number;
  durationMs?: number;
  createdAt: string;
}

export interface RunningBotState {
  runId: string;
  botId: string;
  botName: string;
  engine: EngineId;
  fromBot: string | null;
  startedAt: number;
  recentLogs: { stream: 'stdout' | 'stderr' | 'system'; text: string }[];
}

export interface LogEntry {
  id: string;
  botName: string;
  stream: 'stdout' | 'stderr' | 'system';
  text: string;
  ts: string;
}

export interface ExternalSessionItem {
  id: string;
  source: 'antigravity' | 'codex';
  cwd?: string;
  lastWrite: string;
  sizeKB: number;
  preview: string;
}

export interface ExternalSessionDetail {
  meta: {
    id: string;
    source: 'antigravity' | 'codex';
    cwd?: string;
    title: string;
    totalOriginalTurns: number;
  };
  messages: ChatMessage[];
}

export interface TtsConfig {
  provider: 'siliconflow' | 'fish' | 'edge';
  hasSiliconflowKey: boolean;
  siliconflowKeyMask: string;
  siliconflowBaseUrl: string;
  siliconflowModel: string;
  hasFishKey: boolean;
  fishKeyMask: string;
  autoSpeak: boolean;
  userVoice?: {
    id: string;
    name: string;
    hasVoiceSample?: boolean;
    siliconflowVoiceUri?: string;
  };
}

export interface HealthInfo {
  ok: boolean;
  repoRoot: string;
  urls?: {
    local: string;
    lan: string | null;
    easytier: string | null;
    tailscale: string | null;
  };
  engines: {
    agy: { available: boolean; path: string | null };
    droid: { available: boolean; path: string | null };
    codex: { available: boolean; path: string | null };
  };
}

export type ScoreboardSeverity = 'P0' | 'P1' | 'P2';
export type ScoreboardTier = 'green' | 'amber' | 'red';

export interface ScoreboardIncident {
  id: string;
  botId: string;
  date: string;
  severity: ScoreboardSeverity;
  penalty: number;
  title: string;
  description: string;
  rootCause: string;
  status: 'open' | 'resolved';
  recoveryPoints: number;
  reviewNote: string;
  createdAt: string;
  resolvedAt: string | null;
}

export interface ScoreboardTaskRun {
  id: string;
  runId: string | null;
  botId: string;
  taskTitle: string;
  source: string;
  fromBot: string | null;
  engine: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  exitCode: number;
  status: 'success' | 'failed';
}

export interface ScoreboardMemberSummary {
  botId: string;
  name: string;
  role: string;
  group: string;
  avatar: string;
  avatarImage?: string;
  score: number;
  tier: ScoreboardTier;
  taskCount: number;
  avgDurationMs: number | null;
  lastDurationMs: number | null;
  incidentCount: number;
  openIncidentCount: number;
  recentTasks: ScoreboardTaskRun[];
  incidents: ScoreboardIncident[];
}

export interface ScoreboardSnapshot {
  baseScore: number;
  updatedAt: string;
  rules: {
    baseScore: number;
    penalties: Record<ScoreboardSeverity, number>;
    recoveryBonus: number;
    praiseBonus: number;
  };
  summary: {
    averageScore: number;
    totalTasks: number;
    totalIncidents: number;
    openIncidents: number;
  };
  members: ScoreboardMemberSummary[];
  incidents: ScoreboardIncident[];
  recentTasks: ScoreboardTaskRun[];
}

export type TaskLineStatus = 'developing' | 'verifying' | 'rejected' | 'pending_decision' | 'closed';

export interface TaskLineItem {
  id: string;
  title: string;
  status: TaskLineStatus;
  ownerBotId: string | null;
  ownerName: string;
  sourceThreadKeys: string[];
  messageIds: string[];
  dispatchTitles: string[];
  pendingActionSummary: string | null;
  pendingActionLabel: string | null;
  manualStatus?: TaskLineStatus | null;
  manualUpdatedAt?: string | null;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  lastMessagePreview: string;
}

export interface TaskLinesSnapshot {
  ok?: boolean;
  updatedAt: string;
  items: TaskLineItem[];
}

export interface ReportFileItem {
  id: string;
  filename: string;
  relativePath: string;
  title: string;
  ext: string;
  format: string;
  previewable: boolean;
  isHtml: boolean;
  sizeBytes: number;
  updatedAt: string;
  mtimeMs: number;
  url: string;
  inlineUrl: string;
  downloadUrl: string;
  localPath: string;
  source: 'data' | 'docs' | string;
}

export interface ReportsSnapshot {
  ok?: boolean;
  updatedAt: string;
  total: number;
  items: ReportFileItem[];
}
