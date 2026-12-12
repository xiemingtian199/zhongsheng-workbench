import React, { forwardRef, useImperativeHandle, useRef, useState } from 'react';
import { Loader2, Paperclip, Send, Square } from 'lucide-react';

export interface ChatComposerBarHandle {
  focus: () => void;
  insertMention: (handle: string) => void;
  setDraftPrefix: (prefix: string) => void;
  clear: () => void;
}

interface ChatComposerBarProps {
  cornerRadius: number;
  uploadingAttachment: boolean;
  hasPendingAttachments: boolean;
  isBusyHere: boolean;
  placeholder: string;
  onAttachClick: () => void;
  onPaste: (e: React.ClipboardEvent<HTMLTextAreaElement>) => void;
  onStop: () => void;
  onSubmit: (text: string) => void;
}

/**
 * Isolated composer input bar.
 * Uses an UNCONTROLLED <textarea> so keystrokes & Chinese IME composition never trigger
 * React re-renders or value-sync stalls; React state only tracks empty <-> non-empty for
 * the Send button.
 */
export const ChatComposerBar = React.memo(
  forwardRef<ChatComposerBarHandle, ChatComposerBarProps>(function ChatComposerBar(
    {
      cornerRadius,
      uploadingAttachment,
      hasPendingAttachments,
      isBusyHere,
      placeholder,
      onAttachClick,
      onPaste,
      onStop,
      onSubmit,
    },
    ref
  ) {
    const [hasText, setHasText] = useState(false);
    const textareaRef = useRef<HTMLTextAreaElement | null>(null);

    const syncHasText = (val: string) => {
      const next = val.trim().length > 0;
      setHasText((prev) => (prev === next ? prev : next));
    };

    useImperativeHandle(
      ref,
      () => ({
        focus: () => {
          textareaRef.current?.focus();
        },
        insertMention: (handle: string) => {
          const el = textareaRef.current;
          if (!el) return;
          const prev = el.value;
          const next = `${prev}${prev && !prev.endsWith(' ') ? ' ' : ''}@${handle} `;
          el.value = next;
          syncHasText(next);
          el.focus();
          el.setSelectionRange(next.length, next.length);
        },
        setDraftPrefix: (prefix: string) => {
          const cleanPrefix = prefix.trim();
          const el = textareaRef.current;
          if (!cleanPrefix || !el) return;
          const trimmed = el.value.trimStart();
          if (!trimmed.startsWith(cleanPrefix)) {
            const next = trimmed ? `${cleanPrefix} ${trimmed}` : `${cleanPrefix} `;
            el.value = next;
            syncHasText(next);
          }
          window.setTimeout(() => {
            const target = textareaRef.current;
            if (!target) return;
            target.focus();
            const len = target.value.length;
            target.setSelectionRange(len, len);
          }, 20);
        },
        clear: () => {
          const el = textareaRef.current;
          if (el) el.value = '';
          setHasText(false);
        },
      }),
      []
    );

    const canSend = hasText || hasPendingAttachments;

    const triggerSend = () => {
      const el = textareaRef.current;
      const trimmed = (el?.value || '').trim();
      if (!trimmed && !hasPendingAttachments) return;
      if (el) el.value = '';
      setHasText(false);
      onSubmit(trimmed);
    };

    return (
      <div className="flex items-end gap-2 p-2">
        <button
          type="button"
          disabled={uploadingAttachment}
          onClick={onAttachClick}
          style={{ borderRadius: `${Math.min(cornerRadius, 12)}px` }}
          className="flex h-9 w-9 shrink-0 items-center justify-center border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] transition-colors"
          title="上传图片或文件（也支持 Ctrl+V 粘贴截图 / 直接拖拽）"
        >
          {uploadingAttachment ? <Loader2 className="h-4 w-4 animate-spin" /> : <Paperclip className="h-4 w-4" />}
        </button>
        <textarea
          ref={textareaRef}
          rows={2}
          defaultValue=""
          onInput={(e) => syncHasText((e.currentTarget as HTMLTextAreaElement).value)}
          onPaste={onPaste}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
              e.preventDefault();
              triggerSend();
            }
          }}
          placeholder={placeholder}
          className="flex-1 resize-none bg-transparent px-2 py-1 text-[13.5px] text-[var(--text-primary)] placeholder-[var(--text-muted)] outline-none max-h-36"
        />
        <div className="flex items-center gap-1.5 shrink-0">
          {isBusyHere && (
            <button
              type="button"
              onClick={onStop}
              style={{ borderRadius: `${Math.min(cornerRadius, 12)}px` }}
              className="flex h-9 w-9 shrink-0 items-center justify-center bg-rose-500/20 border border-rose-500/40 text-rose-400 hover:bg-rose-500/30 transition-colors"
              title="停止当前执行"
            >
              <Square className="h-3.5 w-3.5 fill-current" />
            </button>
          )}
          {(!isBusyHere || canSend) && (
            <button
              type="button"
              onClick={triggerSend}
              disabled={!canSend}
              style={{ borderRadius: `${Math.min(cornerRadius, 12)}px` }}
              className="flex h-9 shrink-0 items-center justify-center gap-1 px-2.5 accent-pill disabled:opacity-35 disabled:cursor-not-allowed transition-opacity"
              title={isBusyHere ? '加入排队，等当前任务完成后自动发送（不会误杀正在跑的任务）' : '发送'}
            >
              <Send className="h-4 w-4" />
              {isBusyHere && <span className="text-[11px] font-medium whitespace-nowrap">排队发送</span>}
            </button>
          )}
        </div>
      </div>
    );
  })
);
