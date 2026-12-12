import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Award,
  CheckCircle2,
  ChevronRight,
  Clock,
  Plus,
  RotateCcw,
  X,
} from 'lucide-react';
import type {
  BotInfo,
  ScoreboardIncident,
  ScoreboardMemberSummary,
  ScoreboardSeverity,
  ScoreboardSnapshot,
  ScoreboardTier,
} from '../types';
import { BotAvatar } from './BrandAvatars';

const EXCLUDED_SCOREBOARD_BOT_IDS = new Set(['baiyou']);

function isScoredBot(botId: string | null | undefined): boolean {
  return Boolean(botId) && !EXCLUDED_SCOREBOARD_BOT_IDS.has(String(botId));
}

export function formatDurationCompact(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms) || ms <= 0) return '—';
  const sec = ms / 1000;
  if (sec < 60) return `${sec < 10 ? sec.toFixed(1) : Math.round(sec)}s`;
  const totalSec = Math.round(sec);
  const mins = Math.floor(totalSec / 60);
  const remSec = totalSec % 60;
  if (mins < 60) return remSec > 0 ? `${mins}m${remSec}s` : `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMin = mins % 60;
  return `${hrs}h${remMin}m`;
}

function formatDateTimeShort(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso).slice(0, 16);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${mi}`;
}

function tierBadgeClass(tier: ScoreboardTier): string {
  if (tier === 'green') {
    return 'bg-emerald-500/15 text-emerald-300 border-emerald-400/35';
  }
  if (tier === 'amber') {
    return 'bg-amber-500/15 text-amber-300 border-amber-400/35';
  }
  return 'bg-rose-500/15 text-rose-300 border-rose-400/35';
}

function tierBarClass(tier: ScoreboardTier): string {
  if (tier === 'green') return 'bg-emerald-400/80';
  if (tier === 'amber') return 'bg-amber-400/85';
  return 'bg-rose-400/85';
}

function severityBadgeClass(severity: ScoreboardSeverity): string {
  if (severity === 'P0') return 'bg-rose-500/18 text-rose-300 border-rose-400/40';
  if (severity === 'P1') return 'bg-amber-500/18 text-amber-300 border-amber-400/40';
  return 'bg-sky-500/18 text-sky-300 border-sky-400/40';
}

function sourceLabel(source: string): string {
  if (source === 'dispatch') return '派单';
  if (source === 'channel') return '群聊';
  if (source === 'resume') return '续跑';
  if (source === 'handoff') return '接力';
  return '单聊';
}

interface SidebarCardProps {
  scoreboard: ScoreboardSnapshot | null;
  bots: BotInfo[];
  cornerRadius: number;
  scaleFactor?: number;
  onOpenDetail: (botId: string | 'all') => void;
}

export const ScoreboardSidebarCard: React.FC<SidebarCardProps> = ({
  scoreboard,
  bots,
  cornerRadius,
  scaleFactor = 0,
  onOpenDetail,
}) => {
  const s = Math.max(0, Math.min(1, scaleFactor));
  const avatarSize = Math.round(24 + s * 12);
  const titleFontSize = 10.5 + s * 1.5;
  const nameFontSize = 12.5 + s * 2.5;
  const badgeFontSize = 10.5 + s * 2;
  const metaFontSize = 10 + s * 2;
  const barHeight = 2.5 + s * 1.5;
  const rowPadX = Math.round(8 + s * 4);
  const rowPadY = Math.round(6 + s * 3.5);
  const botMap = useMemo(() => {
    const map = new Map<string, BotInfo>();
    for (const b of bots) map.set(b.id, b);
    return map;
  }, [bots]);

  const members: ScoreboardMemberSummary[] = useMemo(() => {
    if (scoreboard?.members?.length) {
      return scoreboard.members.filter((m) => isScoredBot(m.botId));
    }
    return bots
      .filter((b) => isScoredBot(b.id))
      .map((b) => ({
        botId: b.id,
        name: b.name,
        role: b.role,
        group: b.group,
        avatar: b.avatar,
        avatarImage: b.avatarImage,
        score: 100,
        tier: 'green' as ScoreboardTier,
        taskCount: 0,
        avgDurationMs: null,
        lastDurationMs: null,
        incidentCount: 0,
        openIncidentCount: 0,
        recentTasks: [],
        incidents: [],
      }));
  }, [scoreboard, bots]);

  const openIncidents = useMemo(
    () => members.reduce((sum, m) => sum + (m.openIncidentCount || 0), 0),
    [members]
  );
  const avgScore = useMemo(() => {
    if (!members.length) return 100;
    return Math.round((members.reduce((sum, m) => sum + m.score, 0) / members.length) * 10) / 10;
  }, [members]);

  return (
    <div>
      <button
        type="button"
        onClick={() => onOpenDetail('all')}
        className="w-full px-2 mb-2 flex items-center justify-between group text-left"
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <Award
            className="text-amber-400/90 shrink-0"
            style={{ width: 14 + s * 2, height: 14 + s * 2 }}
          />
          <span
            style={{ fontSize: `${titleFontSize}px` }}
            className="font-semibold tracking-wider text-[var(--text-muted)] group-hover:text-[var(--text-primary)] transition-colors"
          >
            全员得分看板
          </span>
          {openIncidents > 0 && (
            <span
              style={{ fontSize: `${9 + s * 1.5}px` }}
              className="inline-flex items-center rounded-full bg-rose-500/20 border border-rose-400/35 px-1.5 py-0.5 font-semibold text-rose-300 tabular-nums"
            >
              {openIncidents} 待复盘
            </span>
          )}
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <span
            style={{ fontSize: `${metaFontSize}px` }}
            className="font-mono tabular-nums text-[var(--text-muted)]"
          >
            均 {avgScore}
          </span>
          <ChevronRight className="h-3.5 w-3.5 text-[var(--text-muted)] group-hover:translate-x-0.5 group-hover:text-[var(--text-primary)] transition-all" />
        </div>
      </button>

      <div
        style={{ borderRadius: `${Math.max(cornerRadius, 12)}px` }}
        className="border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5 space-y-1"
      >
        {members.map((m) => {
          const bot = botMap.get(m.botId);
          const pct = Math.max(8, Math.min(100, m.score));
          return (
            <button
              key={m.botId}
              type="button"
              onClick={() => onOpenDetail(m.botId)}
              style={{
                borderRadius: `${Math.max(cornerRadius - 4, 8)}px`,
                padding: `${rowPadY}px ${rowPadX}px`,
              }}
              className="group w-full text-left transition-all hover:bg-[var(--bg-surface-hover)] border border-transparent hover:border-[var(--border-subtle)]"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center min-w-0" style={{ gap: `${8 + s * 3}px` }}>
                  <BotAvatar
                    src={bot?.avatarImage || m.avatarImage}
                    botId={m.botId}
                    fallback={bot?.avatar || m.avatar}
                    size={avatarSize}
                  />
                  <span
                    style={{ fontSize: `${nameFontSize}px` }}
                    className="font-semibold text-[var(--text-primary)] truncate"
                  >
                    {bot?.name || m.name}
                  </span>
                  {m.openIncidentCount > 0 && (
                    <span
                      className="h-1.5 w-1.5 rounded-full bg-rose-400 shrink-0"
                      title={`${m.openIncidentCount} 项待复盘`}
                    />
                  )}
                </div>

                <span
                  style={{ fontSize: `${badgeFontSize}px` }}
                  className={`shrink-0 inline-flex items-center rounded-full border px-1.5 py-0.5 font-bold font-mono tabular-nums leading-none ${tierBadgeClass(
                    m.tier
                  )}`}
                >
                  {m.score}
                </span>
              </div>

              <div
                style={{ fontSize: `${metaFontSize}px` }}
                className="mt-1.5 flex items-center justify-between gap-2 font-mono tabular-nums text-[var(--text-muted)]"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <span>{m.taskCount}次</span>
                  <span>均 {formatDurationCompact(m.avgDurationMs)}</span>
                </div>
                <span
                  className={
                    m.openIncidentCount > 0
                      ? 'text-rose-300 font-semibold'
                      : m.incidentCount > 0
                      ? 'text-amber-300/90'
                      : 'text-[var(--text-muted)]'
                  }
                >
                  错 {m.incidentCount}
                </span>
              </div>

              <div
                style={{ height: `${barHeight}px` }}
                className="mt-1 w-full overflow-hidden rounded-full bg-[var(--bg-panel)]"
              >
                <div
                  className={`h-full rounded-full transition-all duration-300 ${tierBarClass(m.tier)}`}
                  style={{ width: `${pct}%` }}
                />
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
};

interface ModalProps {
  open: boolean;
  initialBotId: string | 'all';
  scoreboard: ScoreboardSnapshot | null;
  bots: BotInfo[];
  onClose: () => void;
  onCreateIncident: (payload: {
    botId: string;
    date: string;
    severity: ScoreboardSeverity;
    title: string;
    description: string;
    rootCause: string;
  }) => Promise<void>;
  onUpdateIncident: (
    id: string,
    payload: { status?: 'open' | 'resolved'; reviewNote?: string }
  ) => Promise<void>;
}

export const ScoreboardModal: React.FC<ModalProps> = ({
  open,
  initialBotId,
  scoreboard,
  bots,
  onClose,
  onCreateIncident,
  onUpdateIncident,
}) => {
  const eligibleBots = useMemo(() => bots.filter((b) => isScoredBot(b.id)), [bots]);
  const normalizedInitialBotId: string | 'all' =
    initialBotId !== 'all' && isScoredBot(initialBotId) ? initialBotId : 'all';

  const [selectedBotId, setSelectedBotId] = useState<string | 'all'>(normalizedInitialBotId);
  const [activeTab, setActiveTab] = useState<'incidents' | 'tasks'>('incidents');
  const [showAddForm, setShowAddForm] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  // Form fields for new incident
  const [formBotId, setFormBotId] = useState<string>(
    normalizedInitialBotId !== 'all'
      ? normalizedInitialBotId
      : eligibleBots[0]?.id || 'wuxian'
  );
  const [formSeverity, setFormSeverity] = useState<ScoreboardSeverity>('P1');
  const [formDate, setFormDate] = useState<string>(() => new Date().toISOString().slice(0, 10));
  const [formTitle, setFormTitle] = useState('');
  const [formDesc, setFormDesc] = useState('');
  const [formRootCause, setFormRootCause] = useState('');

  // Inline resolve editor state
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [resolveNote, setResolveNote] = useState('');

  React.useEffect(() => {
    if (open) {
      setSelectedBotId(normalizedInitialBotId);
      setFormBotId(
        normalizedInitialBotId !== 'all'
          ? normalizedInitialBotId
          : eligibleBots[0]?.id || 'wuxian'
      );
      setShowAddForm(false);
      setResolvingId(null);
      setErrorMsg('');
    }
  }, [open, normalizedInitialBotId, eligibleBots]);

  const botMap = useMemo(() => {
    const map = new Map<string, BotInfo>();
    for (const b of bots) map.set(b.id, b);
    return map;
  }, [bots]);

  const members: ScoreboardMemberSummary[] = useMemo(() => {
    if (scoreboard?.members?.length) {
      return scoreboard.members.filter((m) => isScoredBot(m.botId));
    }
    return eligibleBots.map((b) => ({
      botId: b.id,
      name: b.name,
      role: b.role,
      group: b.group,
      avatar: b.avatar,
      avatarImage: b.avatarImage,
      score: 100,
      tier: 'green' as ScoreboardTier,
      taskCount: 0,
      avgDurationMs: null,
      lastDurationMs: null,
      incidentCount: 0,
      openIncidentCount: 0,
      recentTasks: [],
      incidents: [],
    }));
  }, [scoreboard, eligibleBots]);

  if (!open) return null;

  const activeMember =
    selectedBotId === 'all' ? null : members.find((m) => m.botId === selectedBotId) || null;

  const allScoredIncidents: ScoreboardIncident[] = (scoreboard?.incidents || []).filter((inc) =>
    isScoredBot(inc.botId)
  );
  const allScoredTasks = (scoreboard?.recentTasks || []).filter((t) => isScoredBot(t.botId));

  const visibleIncidents: ScoreboardIncident[] = activeMember
    ? activeMember.incidents
    : allScoredIncidents;
  const visibleTasks = activeMember ? activeMember.recentTasks : allScoredTasks;

  const teamAvgScore =
    members.length > 0
      ? Math.round((members.reduce((sum, m) => sum + m.score, 0) / members.length) * 10) / 10
      : 100;
  const teamTotalTasks = members.reduce((sum, m) => sum + (m.taskCount || 0), 0);
  const teamTotalIncidents = allScoredIncidents.length;
  const teamOpenIncidents = allScoredIncidents.filter((i) => i.status !== 'resolved').length;

  const kpiScore = activeMember ? activeMember.score : teamAvgScore;
  const kpiTier: ScoreboardTier = activeMember
    ? activeMember.tier
    : kpiScore >= 90
    ? 'green'
    : kpiScore >= 75
    ? 'amber'
    : 'red';
  const kpiTasks = activeMember ? activeMember.taskCount : teamTotalTasks;
  const kpiAvgMs = activeMember
    ? activeMember.avgDurationMs
    : (() => {
        const allValid = visibleTasks
          .map((t) => t.durationMs)
          .filter((ms) => Number.isFinite(ms) && ms > 0);
        if (!allValid.length) return null;
        return Math.round(allValid.reduce((a, b) => a + b, 0) / allValid.length);
      })();
  const kpiIncidents = activeMember ? activeMember.incidentCount : teamTotalIncidents;
  const kpiOpenIncidents = activeMember ? activeMember.openIncidentCount : teamOpenIncidents;

  async function handleAddSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!formTitle.trim() && !formDesc.trim()) {
      setErrorMsg('请填写问题标题或描述');
      return;
    }
    setSubmitting(true);
    setErrorMsg('');
    try {
      await onCreateIncident({
        botId: formBotId,
        date: formDate,
        severity: formSeverity,
        title: formTitle.trim(),
        description: formDesc.trim(),
        rootCause: formRootCause.trim(),
      });
      setFormTitle('');
      setFormDesc('');
      setFormRootCause('');
      setShowAddForm(false);
    } catch (err: any) {
      setErrorMsg(err?.message || '登记失败');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleConfirmResolve(inc: ScoreboardIncident) {
    setSubmitting(true);
    setErrorMsg('');
    try {
      await onUpdateIncident(inc.id, {
        status: 'resolved',
        reviewNote: resolveNote.trim() || inc.reviewNote || '已完成根因复盘并改正',
      });
      setResolvingId(null);
      setResolveNote('');
    } catch (err: any) {
      setErrorMsg(err?.message || '更新失败');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleReopen(inc: ScoreboardIncident) {
    setSubmitting(true);
    setErrorMsg('');
    try {
      await onUpdateIncident(inc.id, { status: 'open' });
    } catch (err: any) {
      setErrorMsg(err?.message || '更新失败');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-sm p-3 sm:p-5"
      onClick={onClose}
    >
      <div
        className="relative flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-panel)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-3.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-amber-500/15 border border-amber-400/30 text-amber-300">
              <Award className="h-4 w-4" />
            </div>
            <h2 className="text-[15px] font-semibold text-[var(--text-primary)] truncate">
              工作看板 & 错题复盘台账
            </h2>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                setFormBotId(
                  selectedBotId !== 'all' && isScoredBot(selectedBotId)
                    ? selectedBotId
                    : members[0]?.botId || eligibleBots[0]?.id || 'wuxian'
                );
                setShowAddForm((v) => !v);
                setActiveTab('incidents');
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-[12px] font-medium text-white hover:opacity-90 transition"
            >
              <Plus className="h-3.5 w-3.5" />
              登记错题
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] transition"
              aria-label="关闭"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Member Selector Pills */}
        <div className="flex items-center gap-1.5 overflow-x-auto border-b border-[var(--border-subtle)] px-5 py-2.5">
          <button
            type="button"
            onClick={() => setSelectedBotId('all')}
            className={`shrink-0 inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[12px] font-medium border transition ${
              selectedBotId === 'all'
                ? 'border-[var(--accent)] bg-[var(--accent)]/18 text-[var(--text-primary)]'
                : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)]'
            }`}
          >
            全员
            <span className="font-mono text-[10.5px] opacity-80">{members.length}</span>
          </button>

          {members.map((m) => {
            const bot = botMap.get(m.botId);
            const isActive = selectedBotId === m.botId;
            return (
              <button
                key={m.botId}
                type="button"
                onClick={() => setSelectedBotId(m.botId)}
                className={`shrink-0 inline-flex items-center gap-1.5 rounded-full pl-1.5 pr-2.5 py-1 text-[12px] font-medium border transition ${
                  isActive
                    ? 'border-[var(--accent)] bg-[var(--accent)]/18 text-[var(--text-primary)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)]'
                }`}
              >
                <BotAvatar
                  src={bot?.avatarImage || m.avatarImage}
                  botId={m.botId}
                  fallback={bot?.avatar || m.avatar}
                  size={20}
                />
                <span>{bot?.name || m.name}</span>
                <span
                  className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold font-mono tabular-nums leading-none border ${tierBadgeClass(
                    m.tier
                  )}`}
                >
                  {m.score}
                </span>
              </button>
            );
          })}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {/* 4 KPI Tiles */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5">
              <div className="text-[10.5px] text-[var(--text-muted)]">
                {activeMember ? '实时得分' : '团队均分'}
              </div>
              <div className="mt-1 flex items-baseline gap-2">
                <span
                  className={`text-[22px] font-bold font-mono tabular-nums leading-none ${
                    kpiTier === 'green'
                      ? 'text-emerald-300'
                      : kpiTier === 'amber'
                      ? 'text-amber-300'
                      : 'text-rose-300'
                  }`}
                >
                  {kpiScore}
                </span>
                <span className="text-[11px] font-mono text-[var(--text-muted)]">/ 100</span>
              </div>
            </div>

            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5">
              <div className="text-[10.5px] text-[var(--text-muted)]">累计任务</div>
              <div className="mt-1 text-[22px] font-bold font-mono tabular-nums leading-none text-[var(--text-primary)]">
                {kpiTasks}
              </div>
            </div>

            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5">
              <div className="text-[10.5px] text-[var(--text-muted)]">平均耗时</div>
              <div className="mt-1 text-[22px] font-bold font-mono tabular-nums leading-none text-[var(--text-primary)]">
                {formatDurationCompact(kpiAvgMs)}
              </div>
            </div>

            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5">
              <div className="text-[10.5px] text-[var(--text-muted)]">错题 / 待复盘</div>
              <div className="mt-1 flex items-baseline gap-1.5 font-mono tabular-nums leading-none">
                <span className="text-[22px] font-bold text-[var(--text-primary)]">
                  {kpiIncidents}
                </span>
                <span className="text-[12px] text-[var(--text-muted)]">/</span>
                <span
                  className={`text-[18px] font-bold ${
                    kpiOpenIncidents > 0 ? 'text-rose-300' : 'text-emerald-300'
                  }`}
                >
                  {kpiOpenIncidents}
                </span>
              </div>
            </div>
          </div>

          {errorMsg && (
            <div className="rounded-xl border border-rose-400/40 bg-rose-500/15 px-3 py-2 text-[12px] text-rose-200">
              {errorMsg}
            </div>
          )}

          {/* Add Incident Form */}
          {showAddForm && (
            <form
              onSubmit={handleAddSubmit}
              className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-4 space-y-3"
            >
              <div className="flex items-center justify-between">
                <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                  新增错题记录
                </span>
                <button
                  type="button"
                  onClick={() => setShowAddForm(false)}
                  className="text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                >
                  取消
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <select
                  value={formBotId}
                  onChange={(e) => setFormBotId(e.target.value)}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-1.5 text-[12.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                >
                  {members.map((m) => (
                    <option key={m.botId} value={m.botId}>
                      {botMap.get(m.botId)?.name || m.name}
                    </option>
                  ))}
                </select>

                <select
                  value={formSeverity}
                  onChange={(e) => setFormSeverity(e.target.value as ScoreboardSeverity)}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-1.5 text-[12.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                >
                  <option value="P0">P0 · 严重 (-10)</option>
                  <option value="P1">P1 · 明显 (-5)</option>
                  <option value="P2">P2 · 轻微 (-2)</option>
                </select>

                <input
                  type="date"
                  value={formDate}
                  onChange={(e) => setFormDate(e.target.value)}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-1.5 text-[12.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                />
              </div>

              <input
                type="text"
                placeholder="问题标题"
                value={formTitle}
                onChange={(e) => setFormTitle(e.target.value)}
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 py-1.5 text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
              />

              <textarea
                rows={2}
                placeholder="问题描述"
                value={formDesc}
                onChange={(e) => setFormDesc(e.target.value)}
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 py-1.5 text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)] resize-none"
              />

              <input
                type="text"
                placeholder="根因分析（选填）"
                value={formRootCause}
                onChange={(e) => setFormRootCause(e.target.value)}
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 py-1.5 text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
              />

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={submitting}
                  className="rounded-lg bg-[var(--accent)] px-4 py-1.5 text-[12px] font-medium text-white hover:opacity-90 disabled:opacity-50"
                >
                  {submitting ? '提交中…' : '确认入账'}
                </button>
              </div>
            </form>
          )}

          {/* Section Switcher */}
          <div className="flex items-center gap-2 border-b border-[var(--border-subtle)] pb-2">
            <button
              type="button"
              onClick={() => setActiveTab('incidents')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12.5px] font-medium transition ${
                activeTab === 'incidents'
                  ? 'bg-[var(--bg-surface-hover)] text-[var(--text-primary)] border border-[var(--border-strong)]'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              <AlertTriangle className="h-3.5 w-3.5 text-amber-400" />
              错题与复盘台账
              <span className="rounded-full bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-mono tabular-nums">
                {visibleIncidents.length}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('tasks')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12.5px] font-medium transition ${
                activeTab === 'tasks'
                  ? 'bg-[var(--bg-surface-hover)] text-[var(--text-primary)] border border-[var(--border-strong)]'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Clock className="h-3.5 w-3.5 text-sky-400" />
              任务执行记录
              <span className="rounded-full bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-mono tabular-nums">
                {visibleTasks.length}
              </span>
            </button>
          </div>

          {/* Tab 1: Incidents */}
          {activeTab === 'incidents' && (
            <div className="space-y-2.5">
              {visibleIncidents.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[var(--border-subtle)] py-10 text-center text-[12.5px] text-[var(--text-muted)]">
                  暂无错题记录
                </div>
              ) : (
                visibleIncidents.map((inc) => {
                  const bot = botMap.get(inc.botId);
                  const isResolved = inc.status === 'resolved';
                  const isResolving = resolvingId === inc.id;
                  return (
                    <div
                      key={inc.id}
                      className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5 space-y-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className={`rounded-md border px-1.5 py-0.5 text-[10.5px] font-bold font-mono ${severityBadgeClass(
                              inc.severity
                            )}`}
                          >
                            {inc.severity}
                          </span>
                          <span className="rounded-md bg-rose-500/15 px-1.5 py-0.5 text-[10.5px] font-bold font-mono tabular-nums text-rose-300">
                            {inc.penalty}
                          </span>
                          {isResolved && inc.recoveryPoints > 0 && (
                            <span className="rounded-md bg-emerald-500/15 px-1.5 py-0.5 text-[10.5px] font-bold font-mono tabular-nums text-emerald-300">
                              +{inc.recoveryPoints}
                            </span>
                          )}
                          <div className="flex items-center gap-1.5">
                            <BotAvatar
                              src={bot?.avatarImage}
                              botId={inc.botId}
                              fallback={bot?.avatar || inc.botId.slice(0, 1)}
                              size={18}
                            />
                            <span className="text-[12px] font-semibold text-[var(--text-primary)]">
                              {bot?.name || inc.botId}
                            </span>
                          </div>
                          <span className="text-[11px] font-mono text-[var(--text-muted)]">
                            {inc.date}
                          </span>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <span
                            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-medium ${
                              isResolved
                                ? 'border-emerald-400/35 bg-emerald-500/15 text-emerald-300'
                                : 'border-rose-400/35 bg-rose-500/15 text-rose-300'
                            }`}
                          >
                            {isResolved ? (
                              <>
                                <CheckCircle2 className="h-3 w-3" />
                                已改正
                              </>
                            ) : (
                              '待复盘'
                            )}
                          </span>

                          {!isResolved ? (
                            <button
                              type="button"
                              onClick={() => {
                                setResolvingId(isResolving ? null : inc.id);
                                setResolveNote(inc.reviewNote || '');
                              }}
                              className="rounded-lg border border-emerald-400/40 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-medium text-emerald-200 hover:bg-emerald-500/25 transition"
                            >
                              标记已改正 (+2)
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={submitting}
                              onClick={() => handleReopen(inc)}
                              className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] px-2 py-1 text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] transition"
                            >
                              <RotateCcw className="h-3 w-3" />
                              重开
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                        {inc.title}
                      </div>
                      {inc.description && inc.description !== inc.title && (
                        <div className="text-[12px] leading-relaxed text-[var(--text-secondary)]">
                          {inc.description}
                        </div>
                      )}
                      {inc.rootCause && (
                        <div className="rounded-lg bg-[var(--bg-panel)]/70 px-2.5 py-1.5 text-[11.5px] text-[var(--text-secondary)]">
                          <span className="font-semibold text-[var(--text-muted)] mr-1.5">
                            根因
                          </span>
                          {inc.rootCause}
                        </div>
                      )}
                      {inc.reviewNote && (
                        <div className="rounded-lg border border-emerald-400/20 bg-emerald-500/8 px-2.5 py-1.5 text-[11.5px] text-emerald-200/90">
                          <span className="font-semibold text-emerald-300 mr-1.5">复盘结论</span>
                          {inc.reviewNote}
                        </div>
                      )}

                      {isResolving && (
                        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 pt-1">
                          <input
                            type="text"
                            placeholder="填写复盘结论（如：已写入 MEMORY.md 并补齐核查项）"
                            value={resolveNote}
                            onChange={(e) => setResolveNote(e.target.value)}
                            className="flex-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-panel)] px-3 py-1.5 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-emerald-400"
                          />
                          <div className="flex items-center gap-1.5 justify-end">
                            <button
                              type="button"
                              onClick={() => setResolvingId(null)}
                              className="rounded-lg px-2.5 py-1.5 text-[11.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                            >
                              取消
                            </button>
                            <button
                              type="button"
                              disabled={submitting}
                              onClick={() => handleConfirmResolve(inc)}
                              className="rounded-lg bg-emerald-500 px-3 py-1.5 text-[11.5px] font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
                            >
                              确认改正 +2
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          )}

          {/* Tab 2: Recent Task Runs */}
          {activeTab === 'tasks' && (
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
              {visibleTasks.length === 0 ? (
                <div className="py-10 text-center text-[12.5px] text-[var(--text-muted)]">
                  暂无任务执行记录
                </div>
              ) : (
                <div className="divide-y divide-[var(--border-subtle)]">
                  {visibleTasks.map((task) => {
                    const bot = botMap.get(task.botId);
                    const isOk = task.status === 'success';
                    return (
                      <div
                        key={task.id}
                        className="flex items-center justify-between gap-3 px-3.5 py-2.5 hover:bg-[var(--bg-surface-hover)] transition"
                      >
                        <div className="flex items-center gap-2.5 min-w-0 flex-1">
                          <span
                            className={`h-2 w-2 rounded-full shrink-0 ${
                              isOk ? 'bg-emerald-400' : 'bg-rose-400'
                            }`}
                          />
                          {selectedBotId === 'all' && (
                            <div className="flex items-center gap-1.5 shrink-0">
                              <BotAvatar
                                src={bot?.avatarImage}
                                botId={task.botId}
                                fallback={bot?.avatar || task.botId.slice(0, 1)}
                                size={20}
                              />
                              <span className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                                {bot?.name || task.botId}
                              </span>
                            </div>
                          )}
                          <span className="text-[12.5px] text-[var(--text-primary)] truncate">
                            {task.taskTitle}
                          </span>
                          <span className="shrink-0 rounded bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
                            {sourceLabel(task.source)}
                          </span>
                        </div>

                        <div className="flex items-center gap-3 shrink-0 font-mono text-[11px] tabular-nums">
                          <span className="text-[var(--text-primary)] font-semibold">
                            {formatDurationCompact(task.durationMs)}
                          </span>
                          <span className="text-[var(--text-muted)] hidden sm:inline">
                            {formatDateTimeShort(task.finishedAt)}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
