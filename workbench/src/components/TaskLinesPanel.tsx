import React, { useMemo, useState } from 'react';
import {
  Archive,
  ChevronDown,
  ChevronRight,
  Clock,
  Filter,
  Plus,
  Reply,
  RotateCcw,
  Search,
  X,
} from 'lucide-react';
import { BotAvatar } from './BrandAvatars';
import type { BotInfo, ChatMessage, TaskLineItem, TaskLineStatus } from '../types';

const STATUS_META: Record<
  TaskLineStatus,
  { label: string; badgeClass: string; cardAccentClass: string }
> = {
  pending_decision: {
    label: '待拍板',
    badgeClass: 'bg-rose-500/20 text-rose-300 border-rose-500/45',
    cardAccentClass: 'border-rose-500/55 bg-rose-500/[0.08] hover:bg-rose-500/[0.13]',
  },
  rejected: {
    label: '已打回',
    badgeClass: 'bg-orange-500/20 text-orange-300 border-orange-500/45',
    cardAccentClass: 'border-orange-500/40 bg-orange-500/[0.06] hover:bg-orange-500/[0.11]',
  },
  verifying: {
    label: '验收中',
    badgeClass: 'bg-amber-500/18 text-amber-300 border-amber-500/40',
    cardAccentClass: 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)]',
  },
  developing: {
    label: '进行中',
    badgeClass: 'bg-sky-500/18 text-sky-300 border-sky-500/40',
    cardAccentClass: 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)]',
  },
  closed: {
    label: '已结案',
    badgeClass: 'bg-emerald-500/16 text-emerald-300 border-emerald-500/35',
    cardAccentClass: 'border-[var(--border-subtle)] bg-[var(--bg-surface)]/65 hover:bg-[var(--bg-surface-hover)]',
  },
};

export function matchMessageToTaskLine(msg: ChatMessage, taskLine: TaskLineItem): boolean {
  if (!msg || !taskLine) return false;
  if (taskLine.messageIds.includes(msg.id)) return true;

  const content = String(msg.content || '');
  if (!content) return false;

  const escapedId = taskLine.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const idRe = new RegExp(
    `(?:\\[${escapedId}(?:\\s*[·:：\\-\\]]|$)|(?:^|[\\s（(【\\[「"\`：:,，、/])${escapedId}(?=$|[\\s）)】\\]」"\`：:,，、。！!？?·\\-/]))`,
    'i'
  );
  if (idRe.test(content)) return true;

  return false;
}

function formatElapsed(createdAt: string, endAt?: string | null): string {
  const startMs = Date.parse(createdAt || '');
  if (!Number.isFinite(startMs)) return '';
  const endMs = endAt ? Date.parse(endAt) : Date.now();
  const diffSec = Math.max(0, Math.floor(((Number.isFinite(endMs) ? endMs : Date.now()) - startMs) / 1000));
  if (diffSec < 60) return '<1m';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) {
    const remMins = mins % 60;
    return remMins > 0 ? `${hours}h${remMins}m` : `${hours}h`;
  }
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days}d${remHours}h` : `${days}d`;
}

function formatShortClock(iso: string): string {
  try {
    const d = new Date(iso);
    const now = new Date();
    const sameDay =
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate();
    if (sameDay) {
      return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
    }
    return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  } catch {
    return '';
  }
}

interface TaskLinesPanelProps {
  items: TaskLineItem[];
  bots: BotInfo[];
  activeTaskLineId: string | null;
  cornerRadius: number;
  onSelectTaskLine: (taskLineId: string | null) => void;
  onReplyPendingTask: (item: TaskLineItem) => void;
  onCreateTaskLine: (payload: { title: string; ownerBotId: string | null }) => Promise<void>;
  onUpdateStatus: (id: string, status: TaskLineStatus) => Promise<void>;
}

export const TaskLinesPanel: React.FC<TaskLinesPanelProps> = ({
  items,
  bots,
  activeTaskLineId,
  cornerRadius,
  onSelectTaskLine,
  onReplyPendingTask,
  onCreateTaskLine,
  onUpdateStatus,
}) => {
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [archiveQuery, setArchiveQuery] = useState('');
  const [creating, setCreating] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newOwnerId, setNewOwnerId] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);

  const botMap = useMemo(() => {
    const map = new Map<string, BotInfo>();
    for (const b of bots) map.set(b.id, b);
    return map;
  }, [bots]);

  const { activeItems, closedItems, pendingCount } = useMemo(() => {
    const active: TaskLineItem[] = [];
    const closed: TaskLineItem[] = [];
    let pending = 0;
    for (const it of items) {
      if (it.status === 'closed') {
        closed.push(it);
      } else {
        if (it.status === 'pending_decision') pending += 1;
        active.push(it);
      }
    }
    return { activeItems: active, closedItems: closed, pendingCount: pending };
  }, [items]);

  const filteredClosedItems = useMemo(() => {
    const q = archiveQuery.trim().toLowerCase();
    if (!q) return closedItems;
    return closedItems.filter((it) => {
      const ownerName = (it.ownerBotId ? botMap.get(it.ownerBotId)?.name : it.ownerName) || '';
      return (
        it.id.toLowerCase().includes(q) ||
        it.title.toLowerCase().includes(q) ||
        ownerName.toLowerCase().includes(q)
      );
    });
  }, [closedItems, archiveQuery, botMap]);

  const handleSubmitCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newTitle.trim();
    if (!trimmed || submitting) return;
    setSubmitting(true);
    try {
      await onCreateTaskLine({
        title: trimmed,
        ownerBotId: newOwnerId || null,
      });
      setNewTitle('');
      setNewOwnerId('');
      setCreating(false);
    } finally {
      setSubmitting(false);
    }
  };

  const renderCard = (item: TaskLineItem) => {
    const isSelected = activeTaskLineId === item.id;
    const isPending = item.status === 'pending_decision';
    const isRejected = item.status === 'rejected';
    const isClosed = item.status === 'closed';
    const meta = STATUS_META[item.status] || STATUS_META.developing;
    const ownerBot = item.ownerBotId ? botMap.get(item.ownerBotId) || null : null;
    const elapsed = formatElapsed(item.createdAt, isClosed ? item.closedAt : null);
    const updatedClock = formatShortClock(item.updatedAt);

    return (
      <div
        key={item.id}
        role="button"
        tabIndex={0}
        onClick={() => onSelectTaskLine(isSelected ? null : item.id)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onSelectTaskLine(isSelected ? null : item.id);
          }
        }}
        style={{
          borderRadius: `${Math.min(cornerRadius, 12)}px`,
          ...(isSelected
            ? {
                boxShadow: isPending
                  ? 'inset 3px 0 0 #f43f5e, 0 0 0 1px rgba(244,63,94,0.45)'
                  : isRejected
                  ? 'inset 3px 0 0 #f97316, 0 0 0 1px rgba(249,115,22,0.45)'
                  : 'inset 3px 0 0 var(--accent), 0 0 0 1px var(--accent)',
              }
            : isPending
            ? { boxShadow: 'inset 3px 0 0 #f43f5e' }
            : isRejected
            ? { boxShadow: 'inset 3px 0 0 #f97316' }
            : {}),
        }}
        className={`group relative cursor-pointer border px-2.5 py-2 transition ${meta.cardAccentClass}`}
        title={item.lastMessagePreview || `${item.id} · ${item.title}`}
      >
        {/* Row 1: T-Code + Title + Status Pill */}
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1 flex items-center gap-1.5">
            <span
              className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[10.5px] font-bold leading-none ${
                isPending
                  ? 'bg-rose-500/25 text-rose-200'
                  : isSelected
                  ? 'accent-pill'
                  : 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
              }`}
            >
              {item.id}
            </span>
            <span className="truncate text-[12.5px] font-semibold text-[var(--text-primary)]">
              {item.title}
            </span>
          </div>
          <span
            className={`shrink-0 rounded-full border px-1.5 py-0.5 text-[10px] font-semibold leading-none ${meta.badgeClass}`}
          >
            {meta.label}
          </span>
        </div>

        {/* Row 2: Owner Avatar + Elapsed / Updated + Quick Action */}
        <div className="mt-2 flex items-center justify-between gap-2">
          <div className="min-w-0 flex items-center gap-1.5">
            {ownerBot ? (
              <>
                <BotAvatar
                  botId={ownerBot.id}
                  src={ownerBot.avatarImage}
                  fallback={ownerBot.avatar}
                  size={18}
                />
                <span className="truncate text-[11px] font-medium text-[var(--text-secondary)]">
                  {ownerBot.name}
                </span>
              </>
            ) : item.ownerName ? (
              <span className="truncate text-[11px] font-medium text-[var(--text-secondary)]">
                {item.ownerName}
              </span>
            ) : (
              <span className="text-[11px] text-[var(--text-muted)]">待分配</span>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <span className="inline-flex items-center gap-1 text-[10.5px] text-[var(--text-muted)] tabular-nums">
              <Clock className="h-3 w-3 opacity-70" />
              {elapsed}
              {updatedClock ? ` · ${updatedClock}` : ''}
            </span>

            {isPending && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onReplyPendingTask(item);
                }}
                className="inline-flex items-center gap-1 rounded-md bg-rose-500 px-2 py-0.5 text-[10.5px] font-semibold text-white hover:bg-rose-400 transition"
                title={`回复 ${item.id}`}
              >
                <Reply className="h-3 w-3" />
                回复
              </button>
            )}

            {!isClosed ? (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  void onUpdateStatus(item.id, 'closed');
                }}
                className="opacity-60 group-hover:opacity-100 rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-emerald-400 transition"
                title="归档结案"
              >
                <Archive className="h-3.5 w-3.5" />
              </button>
            ) : (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  void onUpdateStatus(item.id, 'developing');
                }}
                className="opacity-65 group-hover:opacity-100 rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-sky-400 transition"
                title="重新打开"
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="flex h-full flex-col gap-3">
      {/* Header Bar */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <span className="text-[12px] font-semibold text-[var(--text-primary)]">
            活跃 {activeItems.length}
          </span>
          {pendingCount > 0 && (
            <span className="rounded-full bg-rose-500/20 border border-rose-500/45 px-1.5 py-0.5 text-[10px] font-semibold text-rose-300 leading-none">
              待拍板 {pendingCount}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          {activeTaskLineId && (
            <button
              type="button"
              onClick={() => onSelectTaskLine(null)}
              className="inline-flex items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] transition"
            >
              <Filter className="h-3 w-3" />
              全部
            </button>
          )}
          <button
            type="button"
            onClick={() => setCreating((v) => !v)}
            className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] transition"
          >
            {creating ? <X className="h-3 w-3" /> : <Plus className="h-3 w-3" />}
            {creating ? '取消' : '新建'}
          </button>
        </div>
      </div>

      {/* Inline Manual Create Form */}
      {creating && (
        <form
          onSubmit={handleSubmitCreate}
          style={{ borderRadius: `${Math.min(cornerRadius, 12)}px` }}
          className="flex flex-col gap-2 border border-[var(--border-strong)] bg-[var(--bg-surface)] p-2.5"
        >
          <input
            type="text"
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
            placeholder="任务简称（自动分配 T 编号）"
            autoFocus
            className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-1.5 text-[12px] text-[var(--text-primary)] placeholder-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
          />
          <div className="flex items-center gap-1.5">
            <select
              value={newOwnerId}
              onChange={(e) => setNewOwnerId(e.target.value)}
              className="flex-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1 text-[11.5px] text-[var(--text-primary)] outline-none"
            >
              <option value="">责任人（可选）</option>
              {bots.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
            <button
              type="submit"
              disabled={!newTitle.trim() || submitting}
              className="rounded-md accent-pill px-3 py-1 text-[11.5px] font-semibold disabled:opacity-40 transition"
            >
              创建
            </button>
          </div>
        </form>
      )}

      {/* Active Task Lines */}
      <div className="space-y-2">
        {activeItems.length === 0 ? (
          <div
            style={{ borderRadius: `${Math.min(cornerRadius, 12)}px` }}
            className="border border-dashed border-[var(--border-subtle)] px-3 py-6 text-center text-[12px] text-[var(--text-muted)]"
          >
            暂无活跃任务线
          </div>
        ) : (
          activeItems.map(renderCard)
        )}
      </div>

      {/* Collapsible Closed Archive */}
      <div className="border-t border-[var(--border-subtle)] pt-2.5">
        <button
          type="button"
          onClick={() => setArchivedOpen((v) => !v)}
          className="flex w-full items-center justify-between text-[11.5px] font-semibold text-[var(--text-muted)] hover:text-[var(--text-primary)] transition"
        >
          <span className="inline-flex items-center gap-1">
            {archivedOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
            已结案归档
          </span>
          <span className="rounded-full bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10.5px] tabular-nums">
            {closedItems.length}
          </span>
        </button>

        {archivedOpen && (
          <div className="mt-2 space-y-2">
            {closedItems.length > 0 && (
              <div className="relative">
                <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                <input
                  type="text"
                  value={archiveQuery}
                  onChange={(e) => setArchiveQuery(e.target.value)}
                  placeholder="搜索编号 / 标题 / 负责人"
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] py-1 pl-7 pr-7 text-[11.5px] text-[var(--text-primary)] placeholder-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
                />
                {archiveQuery && (
                  <button
                    type="button"
                    onClick={() => setArchiveQuery('')}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    aria-label="清空搜索"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
            )}
            {filteredClosedItems.length === 0 ? (
              <div className="py-3 text-center text-[11.5px] text-[var(--text-muted)]">
                {archiveQuery.trim() ? '无匹配归档' : '暂无归档记录'}
              </div>
            ) : (
              filteredClosedItems.map(renderCard)
            )}
          </div>
        )}
      </div>
    </div>
  );
};
