import React, { useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  Eye,
  FileCode2,
  FileText,
  Link2,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import type { ReportFileItem } from '../types';

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb >= 100 ? kb.toFixed(0) : kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(1)} MB`;
}

function formatReportTime(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const now = new Date();
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    const sameDay =
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate();
    if (sameDay) return `今天 ${hh}:${mm}`;
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    const isYesterday =
      d.getFullYear() === yesterday.getFullYear() &&
      d.getMonth() === yesterday.getMonth() &&
      d.getDate() === yesterday.getDate();
    if (isYesterday) return `昨天 ${hh}:${mm}`;
    const mo = String(d.getMonth() + 1).padStart(2, '0');
    const da = String(d.getDate()).padStart(2, '0');
    return `${mo}-${da} ${hh}:${mm}`;
  } catch {
    return '';
  }
}

function getFormatBadgeClass(format: string): string {
  switch (format.toUpperCase()) {
    case 'HTML':
      return 'bg-sky-500/18 text-sky-300 border-sky-500/35';
    case 'MD':
      return 'bg-emerald-500/16 text-emerald-300 border-emerald-500/35';
    case 'PDF':
      return 'bg-rose-500/18 text-rose-300 border-rose-500/35';
    default:
      return 'bg-zinc-500/18 text-[var(--text-secondary)] border-[var(--border-strong)]';
  }
}

async function copyTextSafe(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fallback below
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

interface ReportsPanelProps {
  items: ReportFileItem[];
  loading: boolean;
  unavailable?: boolean;
  cornerRadius: number;
  onRefresh: () => void;
  onPreviewReport: (item: ReportFileItem) => void;
}

export const ReportsPanel: React.FC<ReportsPanelProps> = ({
  items,
  loading,
  unavailable = false,
  cornerRadius,
  onRefresh,
  onPreviewReport,
}) => {
  const [query, setQuery] = useState('');
  const [formatFilter, setFormatFilter] = useState<'ALL' | 'HTML' | 'MD' | 'OTHER'>('ALL');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((item) => {
      if (formatFilter === 'HTML' && item.format !== 'HTML') return false;
      if (formatFilter === 'MD' && item.format !== 'MD') return false;
      if (formatFilter === 'OTHER' && (item.format === 'HTML' || item.format === 'MD')) return false;
      if (!q) return true;
      return (
        item.title.toLowerCase().includes(q) ||
        item.filename.toLowerCase().includes(q) ||
        item.format.toLowerCase().includes(q)
      );
    });
  }, [items, query, formatFilter]);

  const counts = useMemo(() => {
    let html = 0;
    let md = 0;
    let other = 0;
    for (const item of items) {
      if (item.format === 'HTML') html += 1;
      else if (item.format === 'MD') md += 1;
      else other += 1;
    }
    return { all: items.length, html, md, other };
  }, [items]);

  const handleCopy = async (key: string, text: string) => {
    const ok = await copyTextSafe(text);
    if (!ok) return;
    setCopiedKey(key);
    window.setTimeout(() => {
      setCopiedKey((cur) => (cur === key ? null : cur));
    }, 1600);
  };

  return (
    <div className="flex h-full flex-col gap-2.5">
      {/* Top Search & Refresh Bar */}
      <div className="flex items-center gap-1.5">
        <div
          style={{ borderRadius: `${Math.min(cornerRadius, 10)}px` }}
          className="relative flex flex-1 items-center border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 focus-within:border-[var(--accent)]"
        >
          <Search className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索报告标题或文件名…"
            className="ml-1.5 w-full bg-transparent text-[11.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="ml-1 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              title="清除搜索"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
        <button
          type="button"
          onClick={onRefresh}
          disabled={loading}
          title="刷新报告列表"
          style={{ borderRadius: `${Math.min(cornerRadius, 10)}px` }}
          className="flex h-[30px] w-[30px] shrink-0 items-center justify-center border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {/* Format Filter Pills */}
      <div className="flex items-center justify-between gap-1">
        <div className="flex items-center gap-1">
          {(
            [
              { id: 'ALL', label: '全部', count: counts.all },
              { id: 'HTML', label: 'HTML', count: counts.html },
              { id: 'MD', label: 'MD', count: counts.md },
              ...(counts.other > 0 ? [{ id: 'OTHER' as const, label: '其他', count: counts.other }] : []),
            ] as const
          ).map((tab) => {
            const active = formatFilter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFormatFilter(tab.id)}
                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-medium transition ${
                  active
                    ? 'bg-[var(--accent)]/18 text-[var(--accent)] border border-[var(--accent)]/40'
                    : 'bg-[var(--bg-surface)] text-[var(--text-muted)] border border-[var(--border-subtle)] hover:text-[var(--text-primary)]'
                }`}
              >
                <span>{tab.label}</span>
                <span className="opacity-75">{tab.count}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Report List */}
      <div className="flex-1 space-y-2 overflow-y-auto pr-0.5">
        {unavailable && items.length === 0 ? (
          <div
            style={{ borderRadius: `${cornerRadius}px` }}
            className="border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-center"
          >
            <div className="text-[12px] font-medium text-[var(--text-primary)]">报告列表接口待重载</div>
            <button
              type="button"
              onClick={onRefresh}
              className="mt-2.5 inline-flex items-center gap-1 rounded-full border border-[var(--border-strong)] px-3 py-1 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              <RefreshCw className="h-3 w-3" />
              重试加载
            </button>
          </div>
        ) : filteredItems.length === 0 ? (
          <div
            style={{ borderRadius: `${cornerRadius}px` }}
            className="border border-dashed border-[var(--border-subtle)] p-5 text-center text-[11.5px] text-[var(--text-muted)]"
          >
            {items.length === 0 ? '暂无报告文件' : '未找到匹配的报告'}
          </div>
        ) : (
          filteredItems.map((item) => {
            const openHref = item.isHtml ? item.url : item.inlineUrl;
            const fullUrl =
              typeof window !== 'undefined' ? `${window.location.origin}${item.url}` : item.url;
            const linkCopied = copiedKey === `url:${item.id}`;
            const pathCopied = copiedKey === `path:${item.id}`;

            return (
              <div
                key={item.id}
                style={{ borderRadius: `${Math.min(cornerRadius, 12)}px` }}
                className="group border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5 transition hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-hover)]"
              >
                {/* Clickable Main Area */}
                <button
                  type="button"
                  onClick={() => {
                    if (item.isHtml) {
                      onPreviewReport(item);
                    } else {
                      window.open(openHref, '_blank', 'noopener,noreferrer');
                    }
                  }}
                  className="block w-full text-left"
                  title={item.isHtml ? `点击预览：${item.title}` : `新标签打开：${item.filename}`}
                >
                  <div className="flex items-start gap-1.5">
                    <span
                      className={`mt-0.5 inline-flex shrink-0 items-center rounded border px-1.5 py-[1px] text-[9.5px] font-semibold tracking-wide ${getFormatBadgeClass(
                        item.format
                      )}`}
                    >
                      {item.format}
                    </span>
                    <span className="line-clamp-2 flex-1 text-[12px] font-medium leading-snug text-[var(--text-primary)] group-hover:text-[var(--accent)] transition-colors">
                      {item.title}
                    </span>
                  </div>

                  <div className="mt-1.5 flex items-center gap-1.5 text-[10.5px] text-[var(--text-muted)]">
                    <span className="shrink-0">{formatReportTime(item.updatedAt)}</span>
                    <span className="opacity-40">·</span>
                    <span className="shrink-0">{formatBytes(item.sizeBytes)}</span>
                    <span className="opacity-40">·</span>
                    <span className="truncate font-mono text-[10px]" title={item.filename}>
                      {item.filename}
                    </span>
                  </div>
                </button>

                {/* Compact Action Row */}
                <div className="mt-2 flex items-center justify-between gap-1 border-t border-[var(--border-subtle)]/70 pt-1.5">
                  <div className="flex items-center gap-1">
                    {item.isHtml ? (
                      <button
                        type="button"
                        onClick={() => onPreviewReport(item)}
                        className="inline-flex items-center gap-1 rounded-md bg-[var(--accent)]/12 px-2 py-0.5 text-[10.5px] font-medium text-[var(--accent)] transition hover:bg-[var(--accent)]/22"
                        title="弹窗内嵌预览"
                      >
                        <Eye className="h-3 w-3" />
                        预览
                      </button>
                    ) : (
                      <a
                        href={item.downloadUrl}
                        download={item.filename}
                        className="inline-flex items-center gap-1 rounded-md bg-[var(--accent)]/12 px-2 py-0.5 text-[10.5px] font-medium text-[var(--accent)] transition hover:bg-[var(--accent)]/22"
                        title={`下载 ${item.filename}`}
                      >
                        <Download className="h-3 w-3" />
                        下载
                      </a>
                    )}
                    <a
                      href={openHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] px-2 py-0.5 text-[10.5px] text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                      title="在新标签页打开"
                    >
                      <ExternalLink className="h-3 w-3" />
                      新标签
                    </a>
                  </div>

                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => void handleCopy(`url:${item.id}`, fullUrl)}
                      className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-transparent text-[var(--text-muted)] transition hover:border-[var(--border-subtle)] hover:bg-[var(--bg-panel)] hover:text-[var(--text-primary)]"
                      title={linkCopied ? '已复制链接' : '复制访问链接'}
                    >
                      {linkCopied ? (
                        <Check className="h-3 w-3 text-emerald-400" />
                      ) : (
                        <Link2 className="h-3 w-3" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleCopy(`path:${item.id}`, item.localPath)}
                      className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-transparent text-[var(--text-muted)] transition hover:border-[var(--border-subtle)] hover:bg-[var(--bg-panel)] hover:text-[var(--text-primary)]"
                      title={pathCopied ? '已复制本地路径' : `复制本地路径：${item.localPath}`}
                    >
                      {pathCopied ? (
                        <Check className="h-3 w-3 text-emerald-400" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                    </button>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};

// Keep icon imports clean if extended later
export { FileCode2, FileText };
