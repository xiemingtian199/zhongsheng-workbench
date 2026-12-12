import React, { useEffect, useRef, useState } from 'react';
import { Check, Film, KeyRound, Loader2, Play, Plus, Trash2, Upload, X } from 'lucide-react';

interface ProviderPreset {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  category: string;
}

interface ProviderItem {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  hasApiKey: boolean;
  apiKeyMask: string;
  temperature: number;
}

interface MuseConfig {
  baseUrl: string;
  hasApiKey: boolean;
  apiKeyMask: string;
  model: string;
  createPath: string;
  statusPath: string;
  defaultSeconds: number;
  defaultAspectRatio: string;
  defaultResolution: string;
}

export function ApiProvidersModal({
  open,
  onClose,
  cornerRadius,
  showToast,
}: {
  open: boolean;
  onClose: () => void;
  cornerRadius: number;
  showToast: (msg: string) => void;
}) {
  const [presets, setPresets] = useState<ProviderPreset[]>([]);
  const [providers, setProviders] = useState<ProviderItem[]>([]);
  const [activeId, setActiveId] = useState('');
  const [name, setName] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [model, setModel] = useState('');
  const [saving, setSaving] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);

  const load = async () => {
    try {
      const r = await fetch('/api/providers');
      if (!r.ok) return;
      const d = await r.json();
      setPresets(d.presets || []);
      setProviders(d.providers || []);
      setActiveId(d.activeProviderId || '');
    } catch {}
  };

  useEffect(() => {
    if (open) void load();
  }, [open]);

  if (!open) return null;

  const applyPreset = (p: ProviderPreset) => {
    setName(p.name);
    setBaseUrl(p.baseUrl);
    setModel(p.model);
  };

  const handleSave = async () => {
    if (!baseUrl.trim() || !apiKey.trim()) {
      showToast('请填写 Base URL 和 API Key');
      return;
    }
    setSaving(true);
    try {
      const r = await fetch('/api/providers', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          upsert: {
            name: name.trim() || '自定义 API',
            baseUrl: baseUrl.trim(),
            apiKey: apiKey.trim(),
            model: model.trim() || 'gpt-4o',
          },
        }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || '保存失败');
      setProviders(d.providers || []);
      setActiveId(d.activeProviderId || '');
      setName('');
      setBaseUrl('');
      setApiKey('');
      setModel('');
      showToast('已保存第三方 API / 中转站配置');
    } catch (e: any) {
      showToast(e?.message || '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const handleSetActive = async (id: string) => {
    const r = await fetch('/api/providers', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ activeProviderId: id }),
    });
    const d = await r.json();
    if (r.ok) {
      setProviders(d.providers || []);
      setActiveId(d.activeProviderId || '');
      showToast('已切换默认第三方 API 线路');
    }
  };

  const handleDelete = async (id: string) => {
    const r = await fetch('/api/providers', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deleteId: id }),
    });
    const d = await r.json();
    if (r.ok) {
      setProviders(d.providers || []);
      setActiveId(d.activeProviderId || '');
      showToast('已删除该 API 配置');
    }
  };

  const handleTest = async (id: string) => {
    setTestingId(id);
    try {
      const r = await fetch('/api/providers/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ providerId: id }),
      });
      const d = await r.json();
      if (d.ok) {
        showToast(`连通成功 (${((d.durationMs || 0) / 1000).toFixed(1)}s)：${String(d.reply || '').slice(0, 30)}`);
      } else {
        showToast(d.error || d.reply || '连通测试失败');
      }
    } catch (e: any) {
      showToast(e?.message || '测试异常');
    } finally {
      setTestingId(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-sm p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{ borderRadius: `${Math.min(cornerRadius + 4, 24)}px` }}
        className="w-full max-w-xl glass-modal p-5 space-y-4 max-h-[88vh] overflow-y-auto"
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-[var(--accent)]" />
            <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
              第三方 API 与中转站引擎配置
            </h2>
          </div>
          <button onClick={onClose} className="rounded-full p-1 text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)]">
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="text-[11.5px] text-[var(--text-muted)] leading-relaxed">
          除本机 Antigravity / Codex 订阅外，支持接入任意 OpenAI 兼容接口（DeepSeek、通义千问、智谱 GLM、Kimi、豆包、OpenAI、OpenRouter、Meta Muse 文本、One2API / NewAPI 各类中转站）。配置后在顶栏切到「API」即可使用。
        </p>

        {/* Quick presets */}
        <div className="space-y-1.5">
          <div className="text-[11.5px] font-medium text-[var(--text-secondary)]">一键填充常用模板</div>
          <div className="flex flex-wrap gap-1.5">
            {presets.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => applyPreset(p)}
                className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--text-primary)] transition"
              >
                {p.name}
              </button>
            ))}
          </div>
        </div>

        {/* Add form */}
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5 space-y-2.5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="线路名称（如：DeepSeek / 我的中转站）"
              className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-panel)] px-3 py-1.5 text-[12px] text-[var(--text-primary)] outline-none"
            />
            <input
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder="模型 ID（如：deepseek-chat / gpt-4o）"
              className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-panel)] px-3 py-1.5 text-[12px] text-[var(--text-primary)] outline-none"
            />
          </div>
          <input
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder="Base URL（如：https://api.deepseek.com/v1 或中转站 /v1 地址）"
            className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-panel)] px-3 py-1.5 text-[12px] text-[var(--text-primary)] outline-none"
          />
          <div className="flex items-center gap-2">
            <input
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder="粘贴 API Key（sk-...，仅保存在本机 .data 目录）"
              className="flex-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-panel)] px-3 py-1.5 text-[12px] text-[var(--text-primary)] outline-none"
            />
            <button
              type="button"
              disabled={saving}
              onClick={handleSave}
              className="accent-pill inline-flex items-center gap-1 rounded-lg px-3.5 py-1.5 text-[12px] font-medium whitespace-nowrap disabled:opacity-60"
            >
              <Plus className="h-3.5 w-3.5" />
              {saving ? '保存中…' : '添加线路'}
            </button>
          </div>
        </div>

        {/* Saved list */}
        <div className="space-y-1.5">
          <div className="text-[11.5px] font-medium text-[var(--text-secondary)]">
            已配置的第三方 API（{providers.length}）
          </div>
          {providers.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[var(--border-subtle)] p-4 text-center text-[11.5px] text-[var(--text-muted)]">
              暂未添加第三方 API 线路，可点上方模板快速填入。
            </div>
          ) : (
            providers.map((p) => {
              const isAct = p.id === activeId;
              return (
                <div
                  key={p.id}
                  className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 ${
                    isAct ? 'border-[var(--accent)] bg-[var(--accent-soft)]' : 'border-[var(--border-subtle)] bg-[var(--bg-surface)]'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[12.5px] font-semibold text-[var(--text-primary)] truncate">{p.name}</span>
                      <span className="rounded-full bg-[var(--bg-panel)] px-2 py-0.5 text-[10px] font-mono text-[var(--text-secondary)]">
                        {p.model}
                      </span>
                    </div>
                    <div className="text-[10.5px] text-[var(--text-muted)] truncate">
                      {p.baseUrl} · {p.apiKeyMask || '未填 Key'}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={testingId === p.id}
                      onClick={() => handleTest(p.id)}
                      className="rounded-lg border border-[var(--border-strong)] px-2 py-1 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    >
                      {testingId === p.id ? '测试中…' : '测连通'}
                    </button>
                    {!isAct && (
                      <button
                        type="button"
                        onClick={() => handleSetActive(p.id)}
                        className="rounded-lg border border-[var(--border-strong)] px-2 py-1 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      >
                        设为默认
                      </button>
                    )}
                    {isAct && (
                      <span className="inline-flex items-center gap-0.5 rounded-lg bg-[var(--accent)]/20 px-2 py-1 text-[10.5px] font-medium text-[var(--accent)]">
                        <Check className="h-3 w-3" />默认
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => handleDelete(p.id)}
                      className="rounded-lg p-1 text-[var(--text-muted)] hover:text-rose-400"
                      title="删除"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}

export function MuseVideoModal({
  open,
  onClose,
  cornerRadius,
  showToast,
}: {
  open: boolean;
  onClose: () => void;
  cornerRadius: number;
  showToast: (msg: string) => void;
}) {
  const [cfg, setCfg] = useState<MuseConfig>({
    baseUrl: '',
    hasApiKey: false,
    apiKeyMask: '',
    model: 'muse-video',
    createPath: '/videos',
    statusPath: '/videos/{id}',
    defaultSeconds: 5,
    defaultAspectRatio: '16:9',
    defaultResolution: '720p',
  });
  const [apiKeyDraft, setApiKeyDraft] = useState('');
  const [prompt, setPrompt] = useState('');
  const [seconds, setSeconds] = useState(5);
  const [aspectRatio, setAspectRatio] = useState('16:9');
  const [imageDataUrl, setImageDataUrl] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [taskId, setTaskId] = useState('');
  const [taskStatus, setTaskStatus] = useState('');
  const [videoUrl, setVideoUrl] = useState('');
  const pollTimerRef = useRef<number | null>(null);

  const stopPolling = () => {
    if (pollTimerRef.current) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  };

  useEffect(() => {
    if (!open) {
      stopPolling();
      return;
    }
    fetch('/api/muse/config')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.config) {
          setCfg(d.config);
          setSeconds(d.config.defaultSeconds || 5);
          setAspectRatio(d.config.defaultAspectRatio || '16:9');
        }
      })
      .catch(() => {});
    return () => stopPolling();
  }, [open]);

  if (!open) return null;

  const handleSaveConfig = async () => {
    const r = await fetch('/api/muse/config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        baseUrl: cfg.baseUrl,
        apiKey: apiKeyDraft.trim() || undefined,
        model: cfg.model,
        createPath: cfg.createPath,
        statusPath: cfg.statusPath,
        defaultSeconds: seconds,
        defaultAspectRatio: aspectRatio,
      }),
    });
    const d = await r.json();
    if (r.ok && d.config) {
      setCfg(d.config);
      setApiKeyDraft('');
      showToast('已保存 Muse 视频 API 配置');
    } else {
      showToast(d.error || '保存失败');
    }
  };

  const handleGenerate = async () => {
    if (!prompt.trim()) {
      showToast('请先输入视频画面与声音描述');
      return;
    }
    if (apiKeyDraft.trim()) {
      await handleSaveConfig();
    }
    stopPolling();
    setSubmitting(true);
    setVideoUrl('');
    setTaskStatus('正在提交 Muse 视频生成任务…');
    try {
      const r = await fetch('/api/muse/videos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: prompt.trim(),
          seconds,
          aspectRatio,
          resolution: cfg.defaultResolution || '720p',
          model: cfg.model,
          imageDataUrl: imageDataUrl || undefined,
        }),
      });
      const d = await r.json();
      if (!r.ok || !d.ok) throw new Error(d.error || '提交失败');
      const task = d.task;
      if (task.videoUrl) {
        setVideoUrl(task.videoUrl);
        setTaskStatus('生成完成');
        setSubmitting(false);
        return;
      }
      if (!task.taskId) throw new Error('接口未返回 task_id，请检查 Base URL 与路径配置');
      setTaskId(task.taskId);
      setTaskStatus(`排队渲染中（任务 ID：${task.taskId}）…`);
      pollTimerRef.current = window.setInterval(async () => {
        try {
          const pr = await fetch(`/api/muse/videos/${encodeURIComponent(task.taskId)}`);
          const pd = await pr.json();
          if (!pr.ok || !pd.ok) return;
          const pt = pd.task;
          if (pt.status === 'completed' && pt.videoUrl) {
            stopPolling();
            setVideoUrl(pt.videoUrl);
            setTaskStatus('生成完成！');
            setSubmitting(false);
            showToast('Muse 音画同步视频生成完成！');
          } else if (pt.status === 'failed') {
            stopPolling();
            setTaskStatus(`生成失败：${pt.error || '未知错误'}`);
            setSubmitting(false);
          } else {
            setTaskStatus(`渲染中（${pt.rawStatus || pt.status}）…`);
          }
        } catch {}
      }, 3500);
    } catch (e: any) {
      setTaskStatus(`出错：${e?.message || '提交失败'}`);
      setSubmitting(false);
      showToast(e?.message || 'Muse 视频提交失败');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-sm p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{ borderRadius: `${Math.min(cornerRadius + 4, 24)}px` }}
        className="w-full max-w-xl glass-modal p-5 space-y-4 max-h-[88vh] overflow-y-auto"
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Film className="h-4 w-4 text-[var(--accent)]" />
            <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
              Muse 视频生成工坊（原生音画同步）
            </h2>
          </div>
          <button onClick={onClose} className="rounded-full p-1 text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)]">
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Muse API Config */}
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 space-y-2">
          <div className="text-[11.5px] font-medium text-[var(--text-secondary)]">
            Muse 视频接口配置（兼容官方 / 聚合平台 / 中转站）
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <input
              value={cfg.baseUrl}
              onChange={(e) => setCfg((p) => ({ ...p, baseUrl: e.target.value }))}
              placeholder="Base URL（如 https://api.xxx.com/v1）"
              className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-panel)] px-2.5 py-1.5 text-[12px] text-[var(--text-primary)] outline-none"
            />
            <input
              value={cfg.model}
              onChange={(e) => setCfg((p) => ({ ...p, model: e.target.value }))}
              placeholder="模型名（如 muse-video / muse-video-20s）"
              className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-panel)] px-2.5 py-1.5 text-[12px] text-[var(--text-primary)] outline-none"
            />
          </div>
          <div className="flex items-center gap-2">
            <input
              type="password"
              value={apiKeyDraft}
              onChange={(e) => setApiKeyDraft(e.target.value)}
              placeholder={cfg.hasApiKey ? `已保存 (${cfg.apiKeyMask})，留空保持不变` : '粘贴 Muse / 中转站 API Key'}
              className="flex-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-panel)] px-2.5 py-1.5 text-[12px] text-[var(--text-primary)] outline-none"
            />
            <button
              type="button"
              onClick={handleSaveConfig}
              className="rounded-lg border border-[var(--border-strong)] px-3 py-1.5 text-[11.5px] text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]"
            >
              保存配置
            </button>
          </div>
        </div>

        {/* Prompt + Controls */}
        <div className="space-y-2.5">
          <textarea
            rows={3}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="输入画面与同步声音描述，例如：古风竹林细雨中，白衣少年执剑掠过水面，伴随清脆剑鸣与雨声…"
            className="w-full rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-3 text-[12.5px] text-[var(--text-primary)] outline-none resize-none"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <select
                value={seconds}
                onChange={(e) => setSeconds(Number(e.target.value))}
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11.5px] text-[var(--text-primary)]"
              >
                <option value={5}>5 秒</option>
                <option value={10}>10 秒</option>
                <option value={15}>15 秒</option>
                <option value={20}>20 秒</option>
              </select>
              <select
                value={aspectRatio}
                onChange={(e) => setAspectRatio(e.target.value)}
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11.5px] text-[var(--text-primary)]"
              >
                <option value="16:9">横屏 16:9</option>
                <option value="9:16">竖屏 9:16</option>
                <option value="1:1">方形 1:1</option>
              </select>
              <label className="cursor-pointer inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
                <Upload className="h-3 w-3" />
                {imageDataUrl ? '已选参考图' : '图生视频(可选)'}
                <input
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    const rd = new FileReader();
                    rd.onload = () => setImageDataUrl(String(rd.result || ''));
                    rd.readAsDataURL(f);
                  }}
                />
              </label>
              {imageDataUrl && (
                <button
                  type="button"
                  onClick={() => setImageDataUrl('')}
                  className="text-[11px] text-rose-400 hover:underline"
                >
                  清除图
                </button>
              )}
            </div>
            <button
              type="button"
              disabled={submitting}
              onClick={handleGenerate}
              className="accent-pill inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-[12px] font-medium disabled:opacity-60"
            >
              {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
              {submitting ? '生成中…' : '生成 Muse 视频'}
            </button>
          </div>
        </div>

        {taskStatus && (
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-[11.5px] text-[var(--text-secondary)]">
            {taskStatus}
            {taskId && <span className="ml-2 font-mono text-[10.5px] text-[var(--text-muted)]">({taskId})</span>}
          </div>
        )}

        {videoUrl && (
          <div className="space-y-2">
            <video src={videoUrl} controls autoPlay loop className="w-full rounded-xl border border-[var(--border-strong)] bg-black max-h-72" />
            <div className="flex justify-end">
              <a
                href={videoUrl}
                target="_blank"
                rel="noreferrer"
                className="text-[11.5px] text-[var(--accent)] hover:underline"
              >
                新窗口打开 / 下载 MP4 ↗
              </a>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
