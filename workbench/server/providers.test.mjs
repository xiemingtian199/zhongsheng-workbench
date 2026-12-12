import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildOpenAiChatPayload,
  maskApiKey,
  normalizeMuseTaskResponse,
  parseOpenAiSseDelta,
  resolveApiProvider,
} from './providers.mjs';

test('providers: resolveApiProvider selects preferred, active, or first valid provider', () => {
  const cfg = {
    activeProviderId: 'p2',
    providers: [
      { id: 'p1', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-11111111', model: 'deepseek-chat' },
      { id: 'p2', name: 'Relay', baseUrl: 'https://relay.example.com/v1', apiKey: 'sk-22222222', model: 'gpt-4o' },
    ],
  };
  assert.equal(resolveApiProvider(cfg, 'p1')?.id, 'p1');
  assert.equal(resolveApiProvider(cfg, '')?.id, 'p2');
  assert.equal(maskApiKey('sk-1234567890abcd'), 'sk-1***abcd');
});

test('providers: parseOpenAiSseDelta extracts content and handles DONE', () => {
  const chunk = parseOpenAiSseDelta('data: {"choices":[{"delta":{"content":"你好"}}]}');
  assert.equal(chunk.done, false);
  assert.equal(chunk.text, '你好');
  const end = parseOpenAiSseDelta('data: [DONE]');
  assert.equal(end.done, true);
  assert.equal(end.text, '');
});

test('providers: buildOpenAiChatPayload constructs text payload cleanly', () => {
  const payload = buildOpenAiChatPayload({ model: 'deepseek-chat', prompt: '测试', imagePaths: [] });
  assert.equal(payload.model, 'deepseek-chat');
  assert.equal(payload.messages[0].content, '测试');
  assert.equal(payload.stream, true);
});

test('muse: normalizeMuseTaskResponse handles diverse relay/official video schemas', () => {
  const queued = normalizeMuseTaskResponse({ data: { task_id: 'task_abc', status: 'IN_PROGRESS' } });
  assert.equal(queued.taskId, 'task_abc');
  assert.equal(queued.status, 'processing');

  const done = normalizeMuseTaskResponse({
    data: {
      task_id: 'task_abc',
      status: 'SUCCESS',
      response: { resultUrls: ['https://cdn.example.com/out.mp4'] },
    },
  });
  assert.equal(done.status, 'completed');
  assert.equal(done.videoUrl, 'https://cdn.example.com/out.mp4');
});
