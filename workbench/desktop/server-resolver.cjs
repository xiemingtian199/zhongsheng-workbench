const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const path = require('node:path');

const PRESET_SERVERS = [
  {
    id: 'local',
    label: '本机直连',
    url: 'http://127.0.0.1:3847',
  },
  {
    id: 'lan',
    label: '公司局域网',
    url: 'http://192.168.1.100:3847',
  },
  {
    id: 'easytier',
    label: 'EasyTier 跨网',
    url: 'http://10.0.0.2:3847',
  },
];

const DEFAULT_CONFIG = {
  mode: 'auto', // 'auto' | 'manual'
  manualUrl: '',
  customUrls: [],
};

function normalizeServerUrl(input) {
  if (typeof input !== 'string') return '';
  let raw = input.trim();
  if (!raw) return '';
  if (!raw.includes('://')) {
    raw = `http://${raw}`;
  }
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '';
    }
    // 若用户只填了纯主机/IP 且未指定端口，默认补上 3847
    if (!parsed.port && !raw.includes(':', parsed.protocol.length + 2)) {
      parsed.port = '3847';
    }
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return '';
  }
}

function getPresetByUrl(url) {
  const normalized = normalizeServerUrl(url);
  return PRESET_SERVERS.find((item) => item.url === normalized) || null;
}

function formatServerLabel(url) {
  const normalized = normalizeServerUrl(url);
  if (!normalized) return '未连接';
  const preset = getPresetByUrl(normalized);
  const host = normalized.replace(/^https?:\/\//i, '');
  return preset ? `${preset.label} (${host})` : host;
}

function loadServerConfig(configFile) {
  try {
    if (!fs.existsSync(configFile)) {
      return { ...DEFAULT_CONFIG };
    }
    const parsed = JSON.parse(fs.readFileSync(configFile, 'utf8'));
    if (!parsed || typeof parsed !== 'object') {
      return { ...DEFAULT_CONFIG };
    }
    const mode = parsed.mode === 'manual' ? 'manual' : 'auto';
    const manualUrl = normalizeServerUrl(parsed.manualUrl || '');
    const customUrls = Array.isArray(parsed.customUrls)
      ? Array.from(
          new Set(
            parsed.customUrls
              .map((u) => normalizeServerUrl(u))
              .filter((u) => u && !getPresetByUrl(u))
          )
        ).slice(0, 6)
      : [];
    return {
      mode: mode === 'manual' && manualUrl ? 'manual' : 'auto',
      manualUrl,
      customUrls,
    };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

function saveServerConfig(configFile, nextConfig) {
  const mode = nextConfig?.mode === 'manual' ? 'manual' : 'auto';
  const manualUrl = normalizeServerUrl(nextConfig?.manualUrl || '');
  const existing = loadServerConfig(configFile);
  const mergedCustom = [
    ...(manualUrl && !getPresetByUrl(manualUrl) ? [manualUrl] : []),
    ...(Array.isArray(nextConfig?.customUrls) ? nextConfig.customUrls : existing.customUrls),
  ]
    .map((u) => normalizeServerUrl(u))
    .filter((u) => u && !getPresetByUrl(u));

  const payload = {
    mode: mode === 'manual' && manualUrl ? 'manual' : 'auto',
    manualUrl,
    customUrls: Array.from(new Set(mergedCustom)).slice(0, 6),
  };

  fs.mkdirSync(path.dirname(configFile), { recursive: true });
  fs.writeFileSync(configFile, JSON.stringify(payload, null, 2), 'utf8');
  return payload;
}

function probeServer(baseUrl, timeoutMs = 1500) {
  const normalized = normalizeServerUrl(baseUrl);
  if (!normalized) {
    return Promise.resolve({ ok: false, url: '', latencyMs: 0, error: '地址格式无效' });
  }

  return new Promise((resolve) => {
    const startedAt = Date.now();
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    try {
      const target = new URL('/api/runs/status', normalized);
      const client = target.protocol === 'https:' ? https : http;
      const req = client.request(
        target,
        {
          method: 'GET',
          timeout: timeoutMs,
          headers: {
            Accept: 'application/json',
            'Cache-Control': 'no-cache',
          },
        },
        (res) => {
          const latencyMs = Date.now() - startedAt;
          res.resume();
          if (res.statusCode && res.statusCode >= 200 && res.statusCode < 400) {
            finish({ ok: true, url: normalized, latencyMs });
          } else {
            finish({
              ok: false,
              url: normalized,
              latencyMs,
              error: `HTTP ${res.statusCode || 'ERR'}`,
            });
          }
        }
      );

      req.on('timeout', () => {
        req.destroy();
        finish({
          ok: false,
          url: normalized,
          latencyMs: Date.now() - startedAt,
          error: '连接超时',
        });
      });

      req.on('error', (err) => {
        finish({
          ok: false,
          url: normalized,
          latencyMs: Date.now() - startedAt,
          error: err?.code || err?.message || '连接失败',
        });
      });

      req.end();
    } catch (err) {
      finish({
        ok: false,
        url: normalized,
        latencyMs: Date.now() - startedAt,
        error: err?.message || '请求异常',
      });
    }
  });
}

async function resolveServerTarget(options = {}) {
  const {
    envUrl = process.env.ZHONGSHENG_URL || '',
    config = DEFAULT_CONFIG,
    presets = PRESET_SERVERS,
    probeFn = probeServer,
  } = options;

  const normalizedEnv = normalizeServerUrl(envUrl);
  if (normalizedEnv) {
    const res = await probeFn(normalizedEnv, 2000);
    return {
      ok: res.ok,
      url: normalizedEnv,
      source: 'env',
      latencyMs: res.latencyMs,
      tried: [res],
    };
  }

  if (config?.mode === 'manual' && config.manualUrl) {
    const manual = normalizeServerUrl(config.manualUrl);
    if (manual) {
      const res = await probeFn(manual, 2200);
      return {
        ok: res.ok,
        url: manual,
        source: 'manual',
        latencyMs: res.latencyMs,
        tried: [res],
      };
    }
  }

  const tried = [];
  const localPreset = presets[0];
  if (localPreset) {
    const localRes = await probeFn(localPreset.url, 800);
    tried.push(localRes);
    if (localRes.ok) {
      return {
        ok: true,
        url: localRes.url,
        source: 'auto',
        latencyMs: localRes.latencyMs,
        tried,
      };
    }
  }

  // 远端候选（局域网 + EasyTier + 自定义地址）并行探测，按优先级择优返回
  const remoteUrls = Array.from(
    new Set([
      ...presets.slice(1).map((p) => p.url),
      ...(Array.isArray(config?.customUrls) ? config.customUrls : []),
    ])
  ).filter(Boolean);

  if (remoteUrls.length > 0) {
    const results = await Promise.all(remoteUrls.map((u) => probeFn(u, 2200)));
    tried.push(...results);
    const firstOk = results.find((r) => r.ok);
    if (firstOk) {
      return {
        ok: true,
        url: firstOk.url,
        source: 'auto',
        latencyMs: firstOk.latencyMs,
        tried,
      };
    }
  }

  const fallbackUrl =
    (config?.manualUrl && normalizeServerUrl(config.manualUrl)) ||
    presets[presets.length - 1]?.url ||
    'http://127.0.0.1:3847';

  return {
    ok: false,
    url: fallbackUrl,
    source: 'auto',
    latencyMs: 0,
    tried,
  };
}

module.exports = {
  PRESET_SERVERS,
  DEFAULT_CONFIG,
  normalizeServerUrl,
  getPresetByUrl,
  formatServerLabel,
  loadServerConfig,
  saveServerConfig,
  probeServer,
  resolveServerTarget,
};
