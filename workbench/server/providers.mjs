import fs from 'node:fs';
import path from 'node:path';

export const PROVIDER_PRESETS = [
  {
    id: 'openai',
    name: 'OpenAI 官方',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o',
    category: 'overseas',
  },
  {
    id: 'deepseek',
    name: 'DeepSeek 官方',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    category: 'domestic',
  },
  {
    id: 'siliconflow',
    name: '硅基流动 SiliconFlow',
    baseUrl: 'https://api.siliconflow.cn/v1',
    model: 'Qwen/Qwen2.5-72B-Instruct',
    category: 'domestic',
  },
  {
    id: 'dashscope',
    name: '阿里通义千问 DashScope',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-max',
    category: 'domestic',
  },
  {
    id: 'zhipu',
    name: '智谱 GLM',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'glm-4-plus',
    category: 'domestic',
  },
  {
    id: 'moonshot',
    name: 'Kimi (Moonshot)',
    baseUrl: 'https://api.moonshot.cn/v1',
    model: 'moonshot-v1-32k',
    category: 'domestic',
  },
  {
    id: 'volcengine',
    name: '火山方舟 / 豆包',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    model: 'doubao-1-5-pro-32k-250115',
    category: 'domestic',
  },
  {
    id: 'openrouter',
    name: 'OpenRouter 聚合',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'anthropic/claude-3.7-sonnet',
    category: 'overseas',
  },
  {
    id: 'muse-text',
    name: 'Meta Muse / 聚合接口',
    baseUrl: 'https://api.openrouter.ai/api/v1',
    model: 'muse-spark',
    category: 'overseas',
  },
  {
    id: 'custom-relay',
    name: '自定义中转站 (One2API / NewAPI)',
    baseUrl: 'https://your-relay-domain.com/v1',
    model: 'gpt-4o',
    category: 'relay',
  },
];

export const DEFAULT_PROVIDERS_CONFIG = {
  activeProviderId: '',
  providers: [],
};

export const DEFAULT_MUSE_CONFIG = {
  baseUrl: '',
  apiKey: '',
  model: 'muse-video',
  createPath: '/videos',
  statusPath: '/videos/{id}',
  defaultSeconds: 5,
  defaultAspectRatio: '16:9',
  defaultResolution: '720p',
};

export function maskApiKey(key) {
  const s = String(key || '').trim();
  if (!s) return '';
  if (s.length <= 8) return `${s.slice(0, 2)}***`;
  return `${s.slice(0, 4)}***${s.slice(-4)}`;
}

export function loadProvidersConfig(filePath) {
  try {
    if (fs.existsSync(filePath)) {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      return {
        activeProviderId: String(parsed?.activeProviderId || ''),
        providers: Array.isArray(parsed?.providers) ? parsed.providers : [],
      };
    }
  } catch {
    // ignore corrupt file
  }
  return { ...DEFAULT_PROVIDERS_CONFIG, providers: [] };
}

export function saveProvidersConfig(filePath, cfg) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(cfg, null, 2), 'utf8');
}

export function serializeProvidersConfig(cfg) {
  return {
    activeProviderId: cfg.activeProviderId || '',
    presets: PROVIDER_PRESETS,
    providers: (cfg.providers || []).map((p) => ({
      id: p.id,
      name: p.name,
      baseUrl: p.baseUrl,
      model: p.model,
      hasApiKey: Boolean(p.apiKey),
      apiKeyMask: maskApiKey(p.apiKey),
      temperature: typeof p.temperature === 'number' ? p.temperature : 0.7,
    })),
  };
}

export function resolveApiProvider(cfg, preferredId) {
  const list = Array.isArray(cfg?.providers) ? cfg.providers : [];
  if (list.length === 0) return null;
  if (preferredId) {
    const exact = list.find((p) => p.id === preferredId && p.apiKey && p.baseUrl);
    if (exact) return exact;
  }
  if (cfg?.activeProviderId) {
    const active = list.find((p) => p.id === cfg.activeProviderId && p.apiKey && p.baseUrl);
    if (active) return active;
  }
  return list.find((p) => p.apiKey && p.baseUrl) || null;
}

/**
 * Build OpenAI-compatible chat/completions payload, embedding local images as data URLs when present.
 */
export function buildOpenAiChatPayload({ model, prompt, imagePaths = [], temperature = 0.7, stream = true }) {
  const validImages = (imagePaths || []).filter((p) => p && fs.existsSync(p));
  let userContent;
  if (validImages.length > 0) {
    userContent = [{ type: 'text', text: String(prompt || '') }];
    for (const imgPath of validImages.slice(0, 6)) {
      const ext = path.extname(imgPath).slice(1).toLowerCase() || 'png';
      const mime = ext === 'jpg' ? 'image/jpeg' : `image/${ext}`;
      const b64 = fs.readFileSync(imgPath).toString('base64');
      userContent.push({
        type: 'image_url',
        image_url: { url: `data:${mime};base64,${b64}` },
      });
    }
  } else {
    userContent = String(prompt || '');
  }
  return {
    model: String(model || 'gpt-4o'),
    messages: [{ role: 'user', content: userContent }],
    temperature,
    stream,
  };
}

/**
 * Parse a single SSE line from an OpenAI-compatible streaming response.
 */
export function parseOpenAiSseDelta(rawLine) {
  const line = String(rawLine || '').trim();
  if (!line || !line.startsWith('data:')) return { done: false, text: '' };
  const payload = line.slice(5).trim();
  if (payload === '[DONE]') return { done: true, text: '' };
  try {
    const obj = JSON.parse(payload);
    const delta = obj?.choices?.[0]?.delta;
    const text = String(delta?.content || delta?.reasoning_content || '');
    return { done: false, text };
  } catch {
    return { done: false, text: '' };
  }
}

/**
 * Execute a bot turn against any OpenAI-compatible third-party API or relay station.
 */
export async function runOpenAiCompatAgent({ provider, prompt, imagePaths = [], modelOverride, onLog, signal }) {
  const startedAt = Date.now();
  if (!provider || !provider.baseUrl || !provider.apiKey) {
    return {
      exitCode: 1,
      content: '⚠️ 尚未配置第三方 API / 中转站凭据。请点击顶栏「API 设置」添加 Base URL、API Key 与模型名称后再试。',
      durationMs: 0,
      rawOutput: '',
    };
  }
  const base = String(provider.baseUrl).replace(/\/+$/, '');
  const endpoint = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;
  const model = String(modelOverride || provider.model || 'gpt-4o').trim();
  onLog?.(`🌐 正在调用第三方 API [${provider.name || provider.id}] · 模型: ${model}\n`, 'system');

  const body = buildOpenAiChatPayload({
    model,
    prompt,
    imagePaths,
    temperature: typeof provider.temperature === 'number' ? provider.temperature : 0.7,
    stream: true,
  });

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${provider.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal,
    });

    if (!res.ok) {
      const errTxt = await res.text().catch(() => '');
      return {
        exitCode: 1,
        content: `⚠️ **第三方 API 调用失败（HTTP ${res.status}）**：${errTxt.slice(0, 300) || res.statusText}`,
        durationMs: Date.now() - startedAt,
        rawOutput: errTxt,
      };
    }

    const contentType = String(res.headers.get('content-type') || '');
    if (!contentType.includes('text/event-stream') || !res.body) {
      const data = await res.json().catch(() => ({}));
      const text = String(data?.choices?.[0]?.message?.content || '').trim();
      if (text) onLog?.(text + '\n', 'stdout');
      return {
        exitCode: 0,
        content: text || '（第三方 API 返回为空）',
        durationMs: Date.now() - startedAt,
        rawOutput: JSON.stringify(data),
      };
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let lineBuf = '';
    let fullText = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      lineBuf += decoder.decode(value, { stream: true });
      const lines = lineBuf.split(/\r?\n/);
      lineBuf = lines.pop() || '';
      for (const l of lines) {
        const parsed = parseOpenAiSseDelta(l);
        if (parsed.text) {
          fullText += parsed.text;
          onLog?.(parsed.text, 'stdout');
        }
      }
    }
    if (lineBuf.trim()) {
      const parsed = parseOpenAiSseDelta(lineBuf);
      if (parsed.text) {
        fullText += parsed.text;
        onLog?.(parsed.text, 'stdout');
      }
    }
    onLog?.(`\n✅ 第三方 API 执行完成 (${((Date.now() - startedAt) / 1000).toFixed(1)}s)\n`, 'system');
    return {
      exitCode: 0,
      content: fullText.trim() || '（第三方 API 返回为空）',
      durationMs: Date.now() - startedAt,
      rawOutput: fullText,
    };
  } catch (err) {
    return {
      exitCode: 1,
      content: `⚠️ **第三方 API 请求异常**：${err instanceof Error ? err.message : String(err)}`,
      durationMs: Date.now() - startedAt,
      rawOutput: '',
    };
  }
}

// ==================== MUSE VIDEO GENERATION ====================

export function loadMuseConfig(filePath) {
  try {
    if (fs.existsSync(filePath)) {
      return { ...DEFAULT_MUSE_CONFIG, ...JSON.parse(fs.readFileSync(filePath, 'utf8')) };
    }
  } catch {
    // ignore
  }
  return { ...DEFAULT_MUSE_CONFIG };
}

export function saveMuseConfig(filePath, cfg) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(cfg, null, 2), 'utf8');
}

export function serializeMuseConfig(cfg) {
  return {
    baseUrl: cfg.baseUrl || '',
    hasApiKey: Boolean(cfg.apiKey),
    apiKeyMask: maskApiKey(cfg.apiKey),
    model: cfg.model || 'muse-video',
    createPath: cfg.createPath || '/videos',
    statusPath: cfg.statusPath || '/videos/{id}',
    defaultSeconds: Number(cfg.defaultSeconds || 5),
    defaultAspectRatio: cfg.defaultAspectRatio || '16:9',
    defaultResolution: cfg.defaultResolution || '720p',
  };
}

/**
 * Normalize diverse Muse Video / relay API responses into a unified shape.
 */
export function normalizeMuseTaskResponse(raw) {
  const root = raw?.data && typeof raw.data === 'object' ? raw.data : raw || {};
  const taskId = String(root.task_id || root.id || raw?.task_id || raw?.id || '').trim();
  const rawStatus = String(root.status || root.state || raw?.status || 'queued').toLowerCase();
  let status = 'processing';
  if (['success', 'succeeded', 'completed', 'done', 'finished'].includes(rawStatus)) status = 'completed';
  else if (['failed', 'error', 'cancelled', 'canceled'].includes(rawStatus)) status = 'failed';
  else if (['queued', 'pending', 'submitted'].includes(rawStatus)) status = 'queued';

  const urls = [];
  const pushUrl = (u) => {
    if (typeof u === 'string' && /^https?:\/\//i.test(u.trim()) && !urls.includes(u.trim())) {
      urls.push(u.trim());
    }
  };
  if (Array.isArray(root?.response?.resultUrls)) root.response.resultUrls.forEach(pushUrl);
  if (Array.isArray(root?.resultUrls)) root.resultUrls.forEach(pushUrl);
  if (Array.isArray(root?.output)) root.output.forEach((x) => pushUrl(typeof x === 'string' ? x : x?.url));
  pushUrl(root?.video_url);
  pushUrl(root?.url);
  pushUrl(root?.result?.url);
  pushUrl(root?.result?.video_url);
  pushUrl(raw?.video_url);
  pushUrl(raw?.url);

  if (urls.length > 0 && status !== 'failed') {
    status = 'completed';
  }

  return {
    taskId,
    status,
    rawStatus,
    videoUrl: urls[0] || '',
    videoUrls: urls,
    error: String(root.error || root.fail_reason || raw?.error?.message || raw?.message || '').trim(),
  };
}

export async function createMuseVideoTask({ config, prompt, seconds, aspectRatio, resolution, imageDataUrl, model }) {
  if (!config?.baseUrl || !config?.apiKey) {
    throw new Error('请先在 Muse 视频工坊中配置 API Base URL 与 API Key');
  }
  const base = String(config.baseUrl).replace(/\/+$/, '');
  const createPath = String(config.createPath || '/videos').startsWith('/')
    ? String(config.createPath || '/videos')
    : `/${config.createPath}`;
  const url = `${base}${createPath}`;

  const payload = {
    model: String(model || config.model || 'muse-video').trim(),
    prompt: String(prompt || '').trim(),
    seconds: Number(seconds || config.defaultSeconds || 5),
    aspect_ratio: String(aspectRatio || config.defaultAspectRatio || '16:9'),
    resolution: String(resolution || config.defaultResolution || '720p'),
  };
  if (imageDataUrl) {
    payload.image_url = imageDataUrl;
    payload.image = imageDataUrl;
  }

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error?.message || data?.message || `Muse 视频任务创建失败 (HTTP ${res.status})`);
  }
  return normalizeMuseTaskResponse(data);
}

export async function queryMuseVideoTask({ config, taskId }) {
  if (!config?.baseUrl || !config?.apiKey) {
    throw new Error('尚未配置 Muse 视频 API');
  }
  const base = String(config.baseUrl).replace(/\/+$/, '');
  const tpl = String(config.statusPath || '/videos/{id}');
  const resolvedPath = tpl.includes('{id}')
    ? tpl.replace('{id}', encodeURIComponent(taskId))
    : `${tpl.replace(/\/+$/, '')}/${encodeURIComponent(taskId)}`;
  const url = `${base}${resolvedPath.startsWith('/') ? resolvedPath : `/${resolvedPath}`}`;

  const res = await fetch(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error?.message || data?.message || `查询 Muse 视频进度失败 (HTTP ${res.status})`);
  }
  return normalizeMuseTaskResponse(data);
}
