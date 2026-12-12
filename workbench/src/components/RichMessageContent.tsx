import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Download,
  ExternalLink,
  Eye,
  FileCode2,
  GitPullRequest,
  Image as ImageIcon,
  Loader2,
  RefreshCw,
  Reply,
  X,
} from 'lucide-react';
import { classifyActionLink } from './actionLinks';
import {
  buildActionReplyMessage,
  collectAllPendingActions,
  extractActionNeededFromMessage,
  findPendingActionForMessages,
  makeActionItemId,
  splitMarkdownActionBlocks,
  summarizeAlertBody,
  type ActionAlertItem,
  type ActionMarkdownPart,
  type PendingActionInfo,
  type PendingActionItem,
} from './actionNeeded';
import {
  parseMessageDetails,
  shouldAutoCollapseLongMessage,
  type MessageSegment,
} from './parseMessageDetails';
import {
  extractReportLinks,
  isWorkbenchSpaFallbackHtml,
  normalizeDownloadableReportUrl,
  normalizeReportUrl,
  rewriteReportLinksInMarkdown,
  type DownloadableReportLink,
  type ReportLinkItem,
} from './reportLinks';
import {
  normalizeLocalImageUrl,
  rewriteLocalImageLinksInMarkdown,
} from './localImageLinks';

export { parseMessageDetails, shouldAutoCollapseLongMessage, type MessageSegment };
export {
  extractReportLinks,
  normalizeDownloadableReportUrl,
  normalizeReportUrl,
  rewriteReportLinksInMarkdown,
  type DownloadableReportLink,
  type ReportLinkItem,
};
export { classifyActionLink };
export {
  buildActionReplyMessage,
  collectAllPendingActions,
  extractActionNeededFromMessage,
  findPendingActionForMessages,
  makeActionItemId,
  splitMarkdownActionBlocks,
  summarizeAlertBody,
  type ActionAlertItem,
  type PendingActionInfo,
  type PendingActionItem,
};

export interface ActionCardReplyPayload {
  itemId: string;
  alertIndex: number;
  label: string;
  body: string;
  summary: string;
}

function extractNodeText(node: React.ReactNode): string {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractNodeText).join('');
  if (React.isValidElement<{ children?: React.ReactNode }>(node)) {
    return extractNodeText(node.props?.children);
  }
  return '';
}

function isDesktopAppEnv(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean(
    (window as unknown as { zhongshengDesktop?: { isDesktopApp?: boolean } }).zhongshengDesktop
      ?.isDesktopApp
  );
}

function isMobileAppWebViewEnv(): boolean {
  if (typeof window === 'undefined') return false;
  const win = window as unknown as {
    Capacitor?: { isNativePlatform?: () => boolean };
    AndroidBridge?: unknown;
    webkit?: { messageHandlers?: unknown };
  };
  if (win.Capacitor?.isNativePlatform?.()) return true;
  if (win.AndroidBridge) return true;
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  return /\bwv\b|; wv\)|zhongsheng|com\.shanxin\.zhongsheng/i.test(ua);
}

async function triggerLocalFileDownload(downloadUrl: string, filename: string): Promise<void> {
  if (typeof document === 'undefined') return;
  const triggerAnchor = (href: string) => {
    const a = document.createElement('a');
    a.href = href;
    a.download = filename;
    a.rel = 'noopener noreferrer';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  try {
    const res = await fetch(downloadUrl, { credentials: 'same-origin' });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    const isHtmlTarget = /\.html?$/i.test(filename);
    if (!isHtmlTarget && contentType.includes('text/html')) {
      throw new Error('Unexpected HTML fallback response');
    }
    const blob = await res.blob();
    const blobUrl = URL.createObjectURL(blob);
    triggerAnchor(blobUrl);
    window.setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
  } catch {
    // Fallback to direct same-origin download attribute (without target="_blank" to avoid hijacking desktop window)
    triggerAnchor(downloadUrl);
  }
}

function ReportPreviewCards({
  items,
  onPreview,
}: {
  items: ReportLinkItem[];
  onPreview: (item: ReportLinkItem) => void;
}) {
  if (items.length === 0) return null;
  return (
    <div className="md-report-cards" role="list">
      {items.map((item) => (
        <a
          key={item.url}
          href={item.url}
          target="_blank"
          rel="noopener noreferrer"
          className="md-report-card"
          role="listitem"
          title={`点击预览 ${item.filename}`}
          onClick={(e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
              return;
            }
            e.preventDefault();
            onPreview(item);
          }}
        >
          <span className="md-report-icon" aria-hidden="true">
            <FileCode2 className="h-4 w-4" />
          </span>
          <span className="md-report-meta">
            <span className="md-report-title-row">
              <span className="md-report-title">{item.title}</span>
              <span className="md-report-badge">{item.badge}</span>
            </span>
            <span className="md-report-path">{item.filename}</span>
          </span>
          <span className="md-report-action">
            <Eye className="h-3.5 w-3.5" />
            <span>页内预览</span>
          </span>
        </a>
      ))}
    </div>
  );
}

export function ReportPreviewModal({
  report,
  onClose,
}: {
  report: ReportLinkItem;
  onClose: () => void;
}) {
  const isDesktop = isDesktopAppEnv();
  const isMobileApp = isMobileAppWebViewEnv();
  const hideOpenInNewTab = isDesktop || isMobileApp;
  const [phase, setPhase] = useState<'loading' | 'ready' | 'error'>('loading');
  const [errorTitle, setErrorTitle] = useState<string>('');
  const [errorDetail, setErrorDetail] = useState<string>('');
  const [reloadNonce, setReloadNonce] = useState(0);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;
    setPhase('loading');
    setErrorTitle('');
    setErrorDetail('');

    void (async () => {
      try {
        const res = await fetch(report.url, {
          credentials: 'same-origin',
          cache: 'no-store',
          signal: controller.signal,
        });
        if (cancelled) return;
        if (!res.ok) {
          setErrorTitle(res.status === 404 ? '报告文件不存在 (404)' : `报告加载失败 (HTTP ${res.status})`);
          setErrorDetail(
            res.status === 404
              ? `未找到 ${report.filename}，该报告可能尚未生成或已被移除。`
              : `请求 ${report.url} 返回异常状态码 ${res.status}。`
          );
          setPhase('error');
          return;
        }
        const bodyText = await res.text();
        if (cancelled) return;
        if (isWorkbenchSpaFallbackHtml(bodyText)) {
          setErrorTitle('报告文件暂不可用');
          setErrorDetail(
            `服务端未命中 ${report.filename} 并回落到工作台首页，已自动拦截以防止页内套娃。`
          );
          setPhase('error');
          return;
        }
        setPhase('ready');
      } catch (err) {
        if (cancelled || (err instanceof DOMException && err.name === 'AbortError')) return;
        setErrorTitle('报告加载失败');
        setErrorDetail(err instanceof Error ? err.message : '网络请求异常，请稍后重试。');
        setPhase('error');
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [report.url, report.filename, reloadNonce]);

  if (typeof document === 'undefined') return null;

  const downloadHref = report.url.includes('?') ? `${report.url}&download=1` : `${report.url}?download=1`;

  return createPortal(
    <div
      className="md-image-lightbox md-report-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={report.title || report.filename}
      onClick={onClose}
    >
      <div
        className="md-image-lightbox-bar md-report-lightbox-bar"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="md-report-lightbox-left">
          <button
            type="button"
            className="md-image-lightbox-btn md-report-lightbox-back"
            onClick={onClose}
            title="返回对话 (Esc)"
          >
            <ArrowLeft className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="md-report-back-label-full">返回对话</span>
            <span className="md-report-back-label-short">返回</span>
          </button>
          <span className="md-image-lightbox-title md-report-lightbox-title" title={report.filename}>
            <FileCode2 className="h-4 w-4 shrink-0 md-report-title-icon" aria-hidden="true" />
            <span className="truncate">{report.title || report.filename}</span>
            <span className="md-report-badge md-report-lightbox-badge">{report.badge}</span>
          </span>
        </div>
        <div className="md-image-lightbox-actions">
          {hideOpenInNewTab ? (
            <button
              type="button"
              className="md-image-lightbox-btn"
              title={`下载 ${report.filename}`}
              onClick={() => void triggerLocalFileDownload(downloadHref, report.filename)}
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="md-report-action-text">下载</span>
            </button>
          ) : (
            <a
              href={report.url}
              target="_blank"
              rel="noopener noreferrer"
              className="md-image-lightbox-btn md-report-open-newtab"
              title="在新标签页打开"
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="md-report-action-text">新标签打开</span>
            </a>
          )}
          <button
            type="button"
            className="md-image-lightbox-btn md-image-lightbox-close"
            onClick={onClose}
            aria-label="关闭预览"
            title="关闭 (Esc)"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div
        className="md-image-lightbox-stage md-report-lightbox-stage"
        onClick={(e) => e.stopPropagation()}
      >
        {phase === 'loading' && (
          <div className="md-report-lightbox-state" role="status" aria-live="polite">
            <Loader2 className="h-6 w-6 animate-spin text-[var(--accent)]" aria-hidden="true" />
            <div className="md-image-lightbox-error-title">正在加载报告…</div>
            <div className="md-image-lightbox-error-desc">{report.filename}</div>
          </div>
        )}
        {phase === 'error' && (
          <div className="md-image-lightbox-error md-report-lightbox-error" role="alert">
            <AlertTriangle className="h-6 w-6 text-amber-400" aria-hidden="true" />
            <div className="md-image-lightbox-error-title">{errorTitle || '报告加载失败'}</div>
            <div className="md-image-lightbox-error-desc">{errorDetail}</div>
            <div className="md-report-lightbox-error-actions">
              <button
                type="button"
                className="md-image-lightbox-btn"
                onClick={() => setReloadNonce((n) => n + 1)}
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>重新加载</span>
              </button>
              <button
                type="button"
                className="md-image-lightbox-btn md-report-lightbox-back"
                onClick={onClose}
              >
                <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                <span>返回对话</span>
              </button>
            </div>
          </div>
        )}
        {phase === 'ready' && (
          <iframe
            key={`${report.url}:${reloadNonce}`}
            src={report.url}
            title={report.title || report.filename}
            className="md-report-lightbox-iframe"
            onLoad={(e) => {
              try {
                const win = e.currentTarget.contentWindow;
                win?.addEventListener('keydown', (ev) => {
                  if (ev.key === 'Escape') onClose();
                });
              } catch {
                // ignore cross-origin restrictions
              }
            }}
          />
        )}
      </div>
    </div>,
    document.body
  );
}

function ImageLightboxModal({
  src,
  title,
  onClose,
}: {
  src: string;
  title: string;
  onClose: () => void;
}) {
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    setLoadFailed(false);
  }, [src]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  if (typeof document === 'undefined') return null;

  return createPortal(
    <div
      className="md-image-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={title || '图片预览'}
      onClick={onClose}
    >
      <div className="md-image-lightbox-bar" onClick={(e) => e.stopPropagation()}>
        <span className="md-image-lightbox-title" title={title}>
          <ImageIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="truncate">{title || '图片预览'}</span>
        </span>
        <div className="md-image-lightbox-actions">
          <a
            href={src}
            target="_blank"
            rel="noopener noreferrer"
            className="md-image-lightbox-btn"
            title="在新标签页打开原图"
          >
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            <span>新标签打开</span>
          </a>
          <button
            type="button"
            className="md-image-lightbox-btn md-image-lightbox-close"
            onClick={onClose}
            aria-label="关闭预览"
            title="关闭 (Esc)"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="md-image-lightbox-stage" onClick={(e) => e.stopPropagation()}>
        {loadFailed ? (
          <div className="md-image-lightbox-error">
            <AlertTriangle className="h-6 w-6 text-amber-400" aria-hidden="true" />
            <div className="md-image-lightbox-error-title">图片暂时无法加载</div>
            <div className="md-image-lightbox-error-desc">
              可能是原文件已被清理，或工作台后端正在等待空闲重启以启用新预览接口。
            </div>
            <a
              href={src}
              target="_blank"
              rel="noopener noreferrer"
              className="md-image-lightbox-btn"
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              <span>尝试新标签页打开</span>
            </a>
          </div>
        ) : (
          <img
            src={src}
            alt={title}
            className="md-image-lightbox-img"
            onError={() => setLoadFailed(true)}
          />
        )}
      </div>
    </div>,
    document.body
  );
}

function MarkdownChunk({ content, inDetails = false }: { content: string; inDetails?: boolean }) {
  const [previewImage, setPreviewImage] = useState<{ src: string; title: string } | null>(null);
  const [previewReport, setPreviewReport] = useState<ReportLinkItem | null>(null);
  const { rewritten, reportItems } = useMemo(
    () => ({
      rewritten: rewriteLocalImageLinksInMarkdown(rewriteReportLinksInMarkdown(content)),
      reportItems: extractReportLinks(content),
    }),
    [content]
  );

  return (
    <>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ href, title, children, ...rest }) => {
            const normalizedReport = href ? normalizeReportUrl(href) : null;
            const normalizedDownload = !normalizedReport && href ? normalizeDownloadableReportUrl(href) : null;
            const normalizedImage =
              !normalizedReport && !normalizedDownload && href ? normalizeLocalImageUrl(href) : null;
            const safeHref = normalizedReport
              ? normalizedReport.url
              : normalizedDownload
              ? normalizedDownload.downloadUrl
              : normalizedImage
              ? normalizedImage.url
              : href;
            const openNewTab =
              Boolean(normalizedReport) ||
              Boolean(normalizedImage) ||
              (!normalizedDownload &&
                typeof safeHref === 'string' &&
                /^(?:https?:\/\/|\/(?:reports|uploads|avatars|api\/local-image)\b)/i.test(safeHref));
            const labelText = extractNodeText(children);
            const action = classifyActionLink({
              href: safeHref,
              title,
              text: labelText,
              inDetails,
              isReportLink: Boolean(normalizedReport || normalizedDownload),
            });

            if (action.isAction) {
              return (
                <a
                  {...rest}
                  href={safeHref}
                  title={action.tooltip}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="md-action-btn"
                  data-action-kind={action.kind}
                >
                  {action.kind === 'pr' && (
                    <GitPullRequest className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  )}
                  <span className="md-action-btn-label">{action.overrideLabel ?? children}</span>
                  <ExternalLink className="h-3.5 w-3.5 shrink-0 md-action-btn-ext" aria-hidden="true" />
                </a>
              );
            }

            if (normalizedReport && safeHref) {
              const displayTitle = labelText.trim() || normalizedReport.filename;
              return (
                <a
                  {...rest}
                  href={safeHref}
                  title={title || `点击预览 ${normalizedReport.filename}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(e) => {
                    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
                      return;
                    }
                    e.preventDefault();
                    setPreviewReport({
                      url: safeHref,
                      filename: normalizedReport.filename,
                      title: displayTitle,
                      badge: normalizedReport.badge,
                    });
                  }}
                >
                  {children}
                </a>
              );
            }

            if (normalizedDownload && safeHref) {
              return (
                <a
                  {...rest}
                  href={normalizedDownload.downloadUrl}
                  download={normalizedDownload.filename}
                  title={title || `点击下载 ${normalizedDownload.filename}`}
                  className="md-download-link"
                  onClick={(e) => {
                    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
                      return;
                    }
                    e.preventDefault();
                    void triggerLocalFileDownload(
                      normalizedDownload.downloadUrl,
                      normalizedDownload.filename
                    );
                  }}
                >
                  <Download className="md-image-link-icon" aria-hidden="true" />
                  <span>{children}</span>
                </a>
              );
            }

            if (normalizedImage && safeHref) {
              const displayTitle = labelText.trim() || normalizedImage.filename;
              return (
                <a
                  {...rest}
                  href={safeHref}
                  title={title || `点击预览图片：${normalizedImage.filename}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="md-image-link"
                  onClick={(e) => {
                    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
                      return;
                    }
                    e.preventDefault();
                    setPreviewImage({ src: safeHref, title: displayTitle });
                  }}
                >
                  <ImageIcon className="md-image-link-icon" aria-hidden="true" />
                  <span>{children}</span>
                </a>
              );
            }

            return (
              <a
                {...rest}
                href={safeHref}
                title={title}
                target={openNewTab ? '_blank' : undefined}
                rel={openNewTab ? 'noopener noreferrer' : undefined}
              >
                {children}
              </a>
            );
          },
          img: ({ src, alt, title, ...rest }) => {
            const normalized = src ? normalizeLocalImageUrl(src) : null;
            const safeSrc = normalized ? normalized.url : src;
            const label = alt || title || normalized?.filename || '图片';
            return (
              <img
                {...rest}
                src={safeSrc}
                alt={alt || ''}
                title={title || '点击放大查看'}
                className="md-inline-image"
                onClick={() => {
                  if (safeSrc) setPreviewImage({ src: safeSrc, title: label });
                }}
              />
            );
          },
        }}
      >
        {rewritten}
      </ReactMarkdown>
      <ReportPreviewCards items={reportItems} onPreview={setPreviewReport} />
      {previewReport && (
        <ReportPreviewModal report={previewReport} onClose={() => setPreviewReport(null)} />
      )}
      {previewImage && (
        <ImageLightboxModal
          src={previewImage.src}
          title={previewImage.title}
          onClose={() => setPreviewImage(null)}
        />
      )}
    </>
  );
}

function ActionAlertCard({
  label,
  body,
  isResolved = false,
  onReply,
}: {
  label: string;
  body: string;
  isResolved?: boolean;
  onReply?: () => void;
}) {
  const interactive = Boolean(onReply);

  const handleCardClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!onReply) return;
    // Allow clicking links inside alert body without hijacking navigation
    const target = e.target as HTMLElement | null;
    if (target?.closest('a, button')) return;
    onReply();
  };

  const handleCardKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!onReply) return;
    if (e.key === 'Enter' || e.key === ' ') {
      const target = e.target as HTMLElement | null;
      if (target?.closest('a, button')) return;
      e.preventDefault();
      onReply();
    }
  };

  return (
    <div
      className={`md-action-alert${interactive ? ' md-action-alert--interactive' : ''}${
        isResolved ? ' md-action-alert--resolved' : ''
      }`}
      role={interactive ? 'button' : 'alert'}
      tabIndex={interactive ? 0 : undefined}
      onClick={handleCardClick}
      onKeyDown={handleCardKeyDown}
      title={interactive ? (isResolved ? '点击向白游补充回复此确认项' : '点击单独回复白游此确认项') : undefined}
    >
      <div className="md-action-alert-header">
        <div className="md-action-alert-header-left">
          <span className="md-action-alert-icon" aria-hidden="true">
            {isResolved ? (
              <CheckCircle2 className="h-3.5 w-3.5" />
            ) : (
              <AlertTriangle className="h-3.5 w-3.5" />
            )}
          </span>
          <span className="md-action-alert-badge">{label}</span>
          {isResolved && <span className="md-action-alert-status">已处理</span>}
        </div>
        {onReply && (
          <button
            type="button"
            className="md-action-alert-reply-btn"
            onClick={(e) => {
              e.stopPropagation();
              onReply();
            }}
          >
            <Reply className="h-3 w-3" />
            <span>{isResolved ? '补充回复' : '单独回复'}</span>
          </button>
        )}
      </div>
      <div className="md-action-alert-body">
        <MarkdownChunk content={body} />
      </div>
    </div>
  );
}

type IndexedActionPart =
  | { type: 'markdown'; content: string }
  | (Extract<ActionMarkdownPart, { type: 'action' }> & { alertIndex: number });

function MarkdownSegment({
  content,
  inDetails = false,
  precomputedParts,
  threadKey,
  messageId,
  ackedActionIds,
  onReplyActionAlert,
}: {
  content: string;
  inDetails?: boolean;
  precomputedParts?: IndexedActionPart[];
  threadKey?: string;
  messageId?: string;
  ackedActionIds?: Set<string>;
  onReplyActionAlert?: (payload: ActionCardReplyPayload) => void;
}) {
  const parts = useMemo<IndexedActionPart[]>(() => {
    if (precomputedParts) return precomputedParts;
    if (inDetails) return [{ type: 'markdown', content }];
    let counter = 0;
    return splitMarkdownActionBlocks(content).map((p) =>
      p.type === 'action' ? { ...p, alertIndex: counter++ } : p
    );
  }, [content, inDetails, precomputedParts]);

  return (
    <>
      {parts.map((part, idx) => {
        if (part.type !== 'action') {
          return <MarkdownChunk key={`chunk_${idx}`} content={part.content} inDetails={inDetails} />;
        }
        const itemId =
          threadKey && messageId
            ? makeActionItemId(threadKey, messageId, part.alertIndex)
            : `alert:${part.alertIndex}`;
        const isResolved = Boolean(
          ackedActionIds &&
            (ackedActionIds.has(itemId) || (messageId ? ackedActionIds.has(messageId) : false))
        );
        return (
          <ActionAlertCard
            key={`act_${part.alertIndex}_${idx}`}
            label={part.label}
            body={part.body}
            isResolved={isResolved}
            onReply={
              onReplyActionAlert
                ? () =>
                    onReplyActionAlert({
                      itemId,
                      alertIndex: part.alertIndex,
                      label: part.label,
                      body: part.body,
                      summary: summarizeAlertBody(part.body),
                    })
                : undefined
            }
          />
        );
      })}
    </>
  );
}

function CollapsibleDetailsBlock({
  summary,
  body,
  defaultOpen,
}: {
  summary: string;
  body: string;
  defaultOpen: boolean;
}) {
  const [isOpen, setIsOpen] = useState(defaultOpen);

  return (
    <details open={isOpen} className="md-details">
      <summary
        className="md-details-summary"
        onClick={(e) => {
          e.preventDefault();
          setIsOpen((prev) => !prev);
        }}
      >
        <span className="md-details-chevron" aria-hidden="true">
          <ChevronRight className={`h-3.5 w-3.5 transition-transform duration-150 ${isOpen ? 'rotate-90' : ''}`} />
        </span>
        <span className="md-details-title">{summary}</span>
        <span className="md-details-hint">{isOpen ? '点击收起' : '点击展开'}</span>
      </summary>
      {isOpen && (
        <div className="md-details-body">
          {body ? (
            <SegmentedMarkdown content={body} inDetails />
          ) : (
            <p className="text-[12px] text-[var(--text-muted)]">（无详细内容）</p>
          )}
        </div>
      )}
    </details>
  );
}

function SegmentedMarkdown({ content, inDetails = false }: { content: string; inDetails?: boolean }) {
  const segments = useMemo(() => parseMessageDetails(content), [content]);

  return (
    <>
      {segments.map((seg, idx) =>
        seg.type === 'markdown' ? (
          <MarkdownSegment key={`md_${idx}`} content={seg.content} inDetails={inDetails} />
        ) : (
          <CollapsibleDetailsBlock
            key={`det_${idx}_${seg.summary}`}
            summary={seg.summary}
            body={seg.body}
            defaultOpen={seg.defaultOpen}
          />
        )
      )}
    </>
  );
}

const RichMessageContentInner = function RichMessageContent({
  content,
  enableLongCollapse = true,
  threadKey,
  messageId,
  ackedActionIds,
  onReplyActionAlert,
}: {
  content: string;
  enableLongCollapse?: boolean;
  threadKey?: string;
  messageId?: string;
  ackedActionIds?: Set<string>;
  onReplyActionAlert?: (payload: ActionCardReplyPayload) => void;
}) {
  const segments = useMemo(() => parseMessageDetails(content), [content]);

  // Pre-compute global alertIndex across all top-level markdown segments so itemId
  // stays 100% consistent with extractActionNeededFromMessage().
  const indexedSegmentParts = useMemo(() => {
    let counter = 0;
    return segments.map((seg) => {
      if (seg.type !== 'markdown') return null;
      return splitMarkdownActionBlocks(seg.content).map((part): IndexedActionPart =>
        part.type === 'action' ? { ...part, alertIndex: counter++ } : part
      );
    });
  }, [segments]);

  const metrics = useMemo(() => {
    const text = String(content ?? '');
    const lineCount = text ? text.split(/\r?\n/).length : 0;
    const charCount = text.length;
    const isLong = enableLongCollapse && shouldAutoCollapseLongMessage(text, segments);
    return { lineCount, charCount, isLong };
  }, [content, enableLongCollapse, segments]);

  const [expanded, setExpanded] = useState(false);

  const renderedBody = (
    <>
      {segments.map((seg, idx) =>
        seg.type === 'markdown' ? (
          <MarkdownSegment
            key={`md_${idx}`}
            content={seg.content}
            precomputedParts={indexedSegmentParts[idx] || undefined}
            threadKey={threadKey}
            messageId={messageId}
            ackedActionIds={ackedActionIds}
            onReplyActionAlert={onReplyActionAlert}
          />
        ) : (
          <CollapsibleDetailsBlock
            key={`det_${idx}_${seg.summary}`}
            summary={seg.summary}
            body={seg.body}
            defaultOpen={seg.defaultOpen}
          />
        )
      )}
    </>
  );

  if (!metrics.isLong) {
    return <>{renderedBody}</>;
  }

  return (
    <div className="md-long-wrapper">
      <div className={expanded ? 'md-long-expanded' : 'md-long-collapsed'}>
        {renderedBody}
        {!expanded && <div className="md-long-fade" aria-hidden="true" />}
      </div>
      <div className="md-long-footer">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="md-long-toggle"
        >
          {expanded ? (
            <>
              <ChevronUp className="h-3.5 w-3.5" />
              <span>收起长内容</span>
            </>
          ) : (
            <>
              <ChevronDown className="h-3.5 w-3.5" />
              <span>
                展开完整内容（共 {metrics.lineCount} 行 · {metrics.charCount} 字）
              </span>
            </>
          )}
        </button>
      </div>
    </div>
  );
};

export const RichMessageContent = React.memo(
  RichMessageContentInner,
  (prev, next) =>
    prev.content === next.content &&
    prev.enableLongCollapse === next.enableLongCollapse &&
    prev.threadKey === next.threadKey &&
    prev.messageId === next.messageId &&
    prev.ackedActionIds === next.ackedActionIds
);
