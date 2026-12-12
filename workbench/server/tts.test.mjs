import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  extractSpeakableText,
  planBotSpeech,
  splitSpeakableChunks,
} from './tts.mjs';

test('splitSpeakableChunks splits long text into short first sentence + balanced follow-up chunks', () => {
  const text =
    '已完成语音流式透传与首句先行改造。接下来播放第一句时，后端会并发预热剩余分句，确保切换到下一句时几乎零延迟，同时保留原有克隆音色与本地缓存命中逻辑。';
  const chunks = splitSpeakableChunks(text);
  assert.ok(chunks.length >= 2, `expected >= 2 chunks, got ${chunks.length}`);
  assert.equal(chunks[0], '已完成语音流式透传与首句先行改造。');
  assert.ok(chunks[0].length <= 52, `first chunk too long: ${chunks[0].length}`);
  assert.equal(chunks.join(''), text);
});

test('splitSpeakableChunks splits overly long single sentence at comma boundary', () => {
  const text =
    '当前现网启用的是硅基流动克隆音色，每次合成需要按参考音色自回归生成整段音频，且此前必须等整段下完并落盘后才返回给前端播放';
  const chunks = splitSpeakableChunks(text);
  assert.ok(chunks.length >= 2);
  assert.ok(chunks[0].endsWith('，'));
  assert.ok(chunks[0].length <= 46);
  assert.equal(chunks.join(''), text);
});

test('splitSpeakableChunks keeps short text as a single chunk', () => {
  const text = '收到，马上处理并同步给手机端。';
  const chunks = splitSpeakableChunks(text);
  assert.deepEqual(chunks, [text]);
});

test('planBotSpeech cleans markdown and reports cache status per chunk', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zszm-tts-test-'));
  try {
    const md =
      '**结论**：已完成改造。手机端待确认事项已同步至服务端并优化了卡片排版。<details><summary>展开详情</summary>不应朗读</details>';
    const spoken = extractSpeakableText(md);
    assert.ok(!spoken.includes('不应朗读'));

    const plan = planBotSpeech({
      bot: { id: 'laojun', name: '老君' },
      text: md,
      config: { provider: 'edge' },
      cacheDir: tmpDir,
    });
    assert.equal(plan.provider, 'edge');
    assert.ok(plan.chunks.length >= 1);
    assert.equal(plan.chunks[0].cached, false);
    assert.equal(plan.chunks[0].url, null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
