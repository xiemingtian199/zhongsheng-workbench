import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const resolver = require('../server-resolver.cjs');

test('normalizeServerUrl normalizes host, port, and protocol safely', () => {
  assert.equal(resolver.normalizeServerUrl('10.0.0.2'), 'http://10.0.0.2:3847');
  assert.equal(resolver.normalizeServerUrl('10.0.0.2:3847/'), 'http://10.0.0.2:3847');
  assert.equal(resolver.normalizeServerUrl('http://192.168.1.100:3847/chat'), 'http://192.168.1.100:3847');
  assert.equal(resolver.normalizeServerUrl('https://demo.example.com:8443/'), 'https://demo.example.com:8443');
  assert.equal(resolver.normalizeServerUrl('ftp://10.0.0.1:21'), '');
  assert.equal(resolver.normalizeServerUrl('   '), '');
});

test('loadServerConfig and saveServerConfig persist mode and custom URLs', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zs-desktop-test-'));
  const cfgPath = path.join(tempDir, 'server-config.json');

  try {
    const initial = resolver.loadServerConfig(cfgPath);
    assert.equal(initial.mode, 'auto');
    assert.equal(initial.manualUrl, '');

    const saved = resolver.saveServerConfig(cfgPath, {
      mode: 'manual',
      manualUrl: '10.0.0.99:3847/',
    });
    assert.equal(saved.mode, 'manual');
    assert.equal(saved.manualUrl, 'http://10.0.0.99:3847');
    assert.deepEqual(saved.customUrls, ['http://10.0.0.99:3847']);

    const reloaded = resolver.loadServerConfig(cfgPath);
    assert.equal(reloaded.mode, 'manual');
    assert.equal(reloaded.manualUrl, 'http://10.0.0.99:3847');
    assert.deepEqual(reloaded.customUrls, ['http://10.0.0.99:3847']);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('resolveServerTarget falls back from local to LAN then EasyTier in auto mode', async () => {
  const probeCalls = [];
  const fakeProbe = async (url) => {
    probeCalls.push(url);
    if (url === 'http://10.0.0.2:3847') {
      return { ok: true, url, latencyMs: 18 };
    }
    return { ok: false, url, latencyMs: 5, error: 'ECONNREFUSED' };
  };

  const res = await resolver.resolveServerTarget({
    envUrl: '',
    config: { mode: 'auto', manualUrl: '', customUrls: [] },
    probeFn: fakeProbe,
  });

  assert.equal(res.ok, true);
  assert.equal(res.url, 'http://10.0.0.2:3847');
  assert.equal(res.source, 'auto');
  assert.equal(probeCalls[0], 'http://127.0.0.1:3847');
  assert.ok(probeCalls.includes('http://192.168.1.100:3847'));
  assert.ok(probeCalls.includes('http://10.0.0.2:3847'));
});

test('resolveServerTarget prefers LAN over EasyTier when both are reachable', async () => {
  const fakeProbe = async (url) => {
    if (url === 'http://127.0.0.1:3847') {
      return { ok: false, url, latencyMs: 2, error: 'ECONNREFUSED' };
    }
    return { ok: true, url, latencyMs: url.includes('192.168') ? 6 : 22 };
  };

  const res = await resolver.resolveServerTarget({
    envUrl: '',
    config: { mode: 'auto', manualUrl: '', customUrls: [] },
    probeFn: fakeProbe,
  });

  assert.equal(res.ok, true);
  assert.equal(res.url, 'http://192.168.1.100:3847');
});

test('resolveServerTarget honors manual mode and ZHONGSHENG_URL override', async () => {
  const fakeProbe = async (url) => ({ ok: true, url, latencyMs: 9 });

  const manualRes = await resolver.resolveServerTarget({
    envUrl: '',
    config: { mode: 'manual', manualUrl: 'http://10.0.0.2:3847', customUrls: [] },
    probeFn: fakeProbe,
  });
  assert.equal(manualRes.source, 'manual');
  assert.equal(manualRes.url, 'http://10.0.0.2:3847');

  const envRes = await resolver.resolveServerTarget({
    envUrl: 'http://100.64.0.2:3847',
    config: { mode: 'manual', manualUrl: 'http://10.0.0.2:3847', customUrls: [] },
    probeFn: fakeProbe,
  });
  assert.equal(envRes.source, 'env');
  assert.equal(envRes.url, 'http://100.64.0.2:3847');
});

test('live probe reaches local, LAN, and EasyTier endpoints on current host', { skip: process.env.LIVE_PROBE_TEST !== '1' }, async () => {
  for (const preset of resolver.PRESET_SERVERS) {
    const res = await resolver.probeServer(preset.url, 2000);
    assert.equal(res.ok, true, `${preset.label} (${preset.url}) should be reachable: ${res.error || ''}`);
  }
});
