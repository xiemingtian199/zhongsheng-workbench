import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createTaskLinesStore,
  detectPendingActionInText,
  normalizeTaskLineId,
} from './taskLines.mjs';

const SAMPLE_BOTS = [
  { id: 'baiyou', name: '白游', handle: '白游' },
  { id: 'wuxian', name: '无限', handle: '无限' },
  { id: 'luye', name: '鹿野', handle: '鹿野' },
  { id: 'zeyu', name: '泽宇', handle: '泽宇' },
  { id: 'xuhuai', name: '虚淮', handle: '虚淮' },
  { id: 'xiaohei', name: '小黑', handle: '小黑' },
  { id: 'laojun', name: '老君', handle: '老君' },
];

function createTempFile(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasklines-test-'));
  return path.join(dir, name);
}

test('normalizeTaskLineId normalizes T-codes properly', () => {
  assert.equal(normalizeTaskLineId('T1'), 'T01');
  assert.equal(normalizeTaskLineId('t03'), 'T03');
  assert.equal(normalizeTaskLineId('12'), 'T12');
  assert.equal(normalizeTaskLineId('abc'), null);
});

test('detectPendingActionInText distinguishes real confirmations from negations', () => {
  assert.equal(detectPendingActionInText('- **卡点**：无（无需用户操作）。'), null);
  assert.equal(detectPendingActionInText('[需用户确认] 暂无'), null);

  const hit = detectPendingActionInText('[需用户确认] 请拍板采用方案 A 还是方案 B');
  assert.ok(hit);
  assert.equal(hit.label, '需用户确认');
  assert.match(hit.summary, /方案 A/);
});

test('syncFromHistory auto-creates, transitions status, prioritizes pending_decision, and auto-archives on PASS closure', () => {
  const filePath = createTempFile('task-lines.json');
  const baseMs = Date.parse('2026-12-10T04:00:00.000Z');
  const store = createTaskLinesStore({ filePath, now: () => baseMs });

  const history = {
    'bot:baiyou': [
      {
        id: 'm1',
        role: 'assistant',
        botId: 'baiyou',
        createdAt: '2026-12-10T03:00:00.000Z',
        content:
          '`[T03 · 众生之门任务线看板]`\n\n**结论**：已编组（`T01 · 线上环境打包PR` `@无限` / `T02 · 维护资料终验` `@虚淮` / `T03 · 众生之门任务线看板` `@老君`）。\n\n[派单 · 开发「众生之门」右侧任务线看板]\n- 执行人：@老君\n- 目标：右侧任务线看板',
      },
      {
        id: 'm2',
        role: 'assistant',
        botId: 'baiyou',
        createdAt: '2026-12-10T03:10:00.000Z',
        content:
          '`[T01 · 线上环境打包PR]`\n\n[需用户确认] 请确认是否同步合并 PR #5526？',
      },
      {
        id: 'm3',
        role: 'assistant',
        botId: 'baiyou',
        createdAt: '2026-12-10T03:20:00.000Z',
        content:
          '`[T02 · 维护资料终验]`\n\n**结论**：维护资料性能终验已通过 `@虚淮` 双端真机 `[验收 · PASS]`，本项正式闭环交付。\n- 卡点：无（无需用户操作）。',
      },
    ],
    'bot:laojun': [
      {
        id: 'm4',
        role: 'user',
        fromBot: '白游',
        createdAt: '2026-12-10T03:01:00.000Z',
        content: '[派单 · 开发「众生之门」右侧任务线看板]\n- 执行人：@老君',
      },
    ],
  };

  const snap = store.syncFromHistory(history, SAMPLE_BOTS);
  assert.equal(snap.items.length, 3);

  // T01 should be pinned first because it is pending_decision
  assert.equal(snap.items[0].id, 'T01');
  assert.equal(snap.items[0].status, 'pending_decision');
  assert.equal(snap.items[0].ownerBotId, 'wuxian');

  const t03 = snap.items.find((i) => i.id === 'T03');
  assert.ok(t03);
  assert.equal(t03.status, 'developing');
  assert.equal(t03.ownerBotId, 'laojun');
  // Dispatch message in bot:laojun should merge into T03 instead of creating duplicate T04
  assert.ok(t03.messageIds.includes('m1'));
  assert.ok(t03.messageIds.includes('m4'));

  const t02 = snap.items.find((i) => i.id === 'T02');
  assert.ok(t02);
  assert.equal(t02.status, 'closed');
  assert.ok(t02.closedAt);

  // User replies to T01 -> clears pending_decision back to developing
  history['bot:baiyou'].push({
    id: 'm5',
    role: 'user',
    createdAt: '2026-12-10T03:25:00.000Z',
    content: '[T01 · 线上环境打包PR] 同意合并',
  });
  const snapAfterReply = store.syncFromHistory(history, SAMPLE_BOTS);
  const t01After = snapAfterReply.items.find((i) => i.id === 'T01');
  assert.equal(t01After.status, 'developing');
  assert.equal(t01After.pendingActionSummary, null);
});

test('manual create, archive, reopen and delete work with manual override precedence', () => {
  const filePath = createTempFile('task-lines-manual.json');
  const store = createTaskLinesStore({ filePath, now: () => Date.parse('2026-12-10T05:00:00.000Z') });

  const created = store.createManual({
    title: '人工兜底任务',
    ownerBotId: 'zeyu',
    bots: SAMPLE_BOTS,
  });
  assert.equal(created.item.id, 'T01');
  assert.equal(created.item.ownerName, '泽宇');

  const archived = store.update('T01', { status: 'closed' }, SAMPLE_BOTS);
  assert.equal(archived.item.status, 'closed');
  assert.ok(archived.item.closedAt);

  const reopened = store.update('T01', { status: 'verifying' }, SAMPLE_BOTS);
  assert.equal(reopened.item.status, 'verifying');
  assert.equal(reopened.item.closedAt, null);

  const removed = store.remove('T01');
  assert.equal(removed.deletedId, 'T01');
  assert.equal(store.list().items.length, 0);
});

test('dev dispatch mentioning QA words stays developing, verifying transitions back to developing on re-dispatch, FAIL sets rejected, and untagged closure auto-archives', () => {
  const filePath = createTempFile('task-lines-transitions.json');
  const baseMs = Date.parse('2026-12-10T06:00:00.000Z');
  const store = createTaskLinesStore({ filePath, now: () => baseMs });

  const history = {
    'bot:baiyou': [
      {
        id: 'h1',
        role: 'assistant',
        botId: 'baiyou',
        createdAt: '2026-12-10T05:00:00.000Z',
        content:
          '`[T01 · 线上环境打包PR]`\n\n[派单 · 推送线上环境分支并直接创建PR]\n- 执行人：@无限\n- 任务线：[T01 · 线上环境打包PR]\n- 目标：完成后提交 [提测] 并等待线上验收',
      },
      {
        id: 'h2',
        role: 'assistant',
        botId: 'baiyou',
        createdAt: '2026-12-10T05:05:00.000Z',
        content:
          '[派单 · 本地与测试环境运营总览默认区间排除今天(T-1)]\n- 执行人：@哪吒\n- 目标：完成后提测验收',
      },
      {
        id: 'h3',
        role: 'assistant',
        botId: 'baiyou',
        createdAt: '2026-12-10T05:10:00.000Z',
        content:
          '[派单 · 双端验收运营总览默认区间排除今天(T-1)]\n- 执行人：@泽宇\n- 目标：执行双端真机验收',
      },
      {
        id: 'h4',
        role: 'assistant',
        botId: 'baiyou',
        createdAt: '2026-12-10T05:15:00.000Z',
        content:
          '**结论**：已完成并结案——本地与测试环境端「运营总览默认区间排除今天（T-1）」改造已通过 `@泽宇` 双端真机、接口与单测全量验收（`[验收 · PASS]`），可直接正常使用。',
      },
      {
        id: 'h5',
        role: 'assistant',
        botId: 'baiyou',
        createdAt: '2026-12-10T05:20:00.000Z',
        content:
          '`[T03 · 维护资料性能]`\n\n[派单 · 终验双端维护资料性能]\n- 执行人：@虚淮\n- 任务线：[T03 · 维护资料性能]',
      },
      {
        id: 'h6',
        role: 'assistant',
        botId: 'baiyou',
        createdAt: '2026-12-10T05:25:00.000Z',
        content:
          '**结论**：已巡检 T01、T02、T03 当前状态，均正常推进。',
      },
    ],
    'bot:luye': [
      {
        id: 'h7',
        role: 'assistant',
        botId: 'luye',
        createdAt: '2026-12-10T05:02:00.000Z',
        content: '`[T01 · 线上环境打包PR]` 正在执行 线上环境 线上验收。',
      },
    ],
    'bot:wuxian': [
      {
        id: 'h8',
        role: 'user',
        fromBot: '白游',
        createdAt: '2026-12-10T05:03:00.000Z',
        content:
          '[派单 · 推送线上环境分支并直接创建PR]\n- 执行人：@无限\n- 任务线：[T01 · 线上环境打包PR]\n- 目标：立即推送分支并建PR，完成后回执验收',
      },
    ],
    'bot:xuhuai': [
      {
        id: 'h9',
        role: 'assistant',
        botId: 'xuhuai',
        createdAt: '2026-12-10T05:22:00.000Z',
        content: '`[T03 · 维护资料性能]`\n\n[验收 · FAIL] 测试环境冷开耗时超标，打回处理。',
      },
    ],
  };

  const botsWithNezha = [...SAMPLE_BOTS, { id: 'nezha', name: '哪吒', handle: '哪吒' }];
  const snap = store.syncFromHistory(history, botsWithNezha);

  const t01 = snap.items.find((i) => i.id === 'T01');
  assert.ok(t01);
  // T01 went developing -> verifying (luye) -> re-dispatched to wuxian -> must return to developing!
  assert.equal(t01.status, 'developing');
  assert.equal(t01.ownerBotId, 'wuxian');
  // Multi-line summary message h6 should NOT contaminate T01 updatedAt
  assert.equal(t01.updatedAt, '2026-12-10T05:03:00.000Z');

  const t02 = snap.items.find((i) => i.id === 'T02');
  assert.ok(t02);
  // T02 received untagged Baiyou closure h4 -> must auto-archive to closed!
  assert.equal(t02.status, 'closed');
  assert.ok(t02.closedAt);

  const t03 = snap.items.find((i) => i.id === 'T03');
  assert.ok(t03);
  // T03 received QA [验收 · FAIL] without follow-up dispatch -> must be rejected!
  assert.equal(t03.status, 'rejected');
  assert.equal(t03.ownerBotId, 'xuhuai');
});

test('contextual [回复确认项] without T-code clears pending_decision and auto-archives closed tasks', () => {
  const store = createTaskLinesStore({
    filePath: createTempFile('task-lines.json'),
  });

  const history = {
    'bot:baiyou': [
      {
        id: 'a1',
        role: 'assistant',
        botId: 'baiyou',
        content: `[派单 · 线上环境打包PR]
- 执行人：@无限
- 任务线：[T01 · 线上环境打包PR]`,
        createdAt: '2026-12-10T06:00:00.000Z',
      },
      {
        id: 'a2',
        role: 'assistant',
        botId: 'baiyou',
        content: `[派单 · 补齐测试环境库存]
- 执行人：@泽宇
- 任务线：[T05 · 补齐测试环境库存]`,
        createdAt: '2026-12-10T06:01:00.000Z',
      },
      {
        id: 'a3',
        role: 'assistant',
        botId: 'baiyou',
        content: `**结论**：\`[T05 · 补齐测试环境库存]\` 已**验收通过并结案**（\`[验收 · PASS]\`）。
- **下一步**：T05 结案；等待用户确认是否顺手派单修复本地 3210/jd/ 代理 404 问题。

[需用户确认] 请确认是否立即派修本地 3210/jd/ 代理 404 问题。`,
        createdAt: '2026-12-10T06:10:00.000Z',
      },
      {
        id: 'u1',
        role: 'user',
        content: `> [回复确认项 · 白游 · 需用户确认] 是否顺手派单修复本地 3210/jd/ 代理 404 问题。

修`,
        createdAt: '2026-12-10T06:11:00.000Z',
      },
      {
        id: 'a4',
        role: 'assistant',
        botId: 'baiyou',
        content: `**结论**：T01 打包 PR #5546 已合入 main。
- **下一步**：等 线上环境 侧完成部署后，我将立刻派 @鹿野 线上实测验收。

[需用户操作] 请通知 线上环境 侧拉取 main 最新代码发布上线（PR #5546）。`,
        createdAt: '2026-12-10T06:16:00.000Z',
      },
      {
        id: 'u2',
        role: 'user',
        content: `> [回复确认项 · 白游 · 需用户操作] 请通知 线上环境 侧拉取 main 最新代码发布上线（PR 5546）。

知道了`,
        createdAt: '2026-12-10T06:20:00.000Z',
      },
    ],
  };

  const snap = store.syncFromHistory(history, SAMPLE_BOTS);
  const t05 = snap.items.find((i) => i.id === 'T05');
  assert.ok(t05);
  assert.equal(t05.status, 'closed');
  assert.equal(t05.pendingActionLabel, null);

  const t01 = snap.items.find((i) => i.id === 'T01');
  assert.ok(t01);
  assert.equal(t01.status, 'developing');
  assert.equal(t01.ownerBotId, 'wuxian');
  assert.equal(t01.pendingActionLabel, null);
});

test('multi-T-code closure targets opening conclusion T-code and acked-actions suppresses pending_decision', () => {
  const taskLinesFile = createTempFile('task-lines.json');
  const ackedFile = path.join(path.dirname(taskLinesFile), 'acked-actions.json');
  fs.writeFileSync(ackedFile, JSON.stringify({ ids: ['bot:baiyou:m_ack:0'] }), 'utf8');

  const store = createTaskLinesStore({
    filePath: taskLinesFile,
    ackedActionsFilePath: ackedFile,
  });

  const history = {
    'bot:baiyou': [
      {
        id: 'm1',
        role: 'assistant',
        botId: 'baiyou',
        content: `[派单 · 修复本地3210京东代理404]
- 执行人：@泽宇
- 任务线：[T06 · 修复本地3210京东代理404]`,
        createdAt: '2026-12-10T06:12:00.000Z',
      },
      {
        id: 'm2',
        role: 'assistant',
        botId: 'baiyou',
        content: `[派单 · 底座防卡死]
- 执行人：@老君
- 任务线：[T07 · 底座防卡死]`,
        createdAt: '2026-12-10T06:16:00.000Z',
      },
      {
        id: 'm_ack',
        role: 'assistant',
        botId: 'baiyou',
        content: `\`T07\` 防卡死机制进展同步。
[需用户确认] 是否需要调整超时阈值？`,
        createdAt: '2026-12-10T06:18:00.000Z',
      },
      {
        id: 'm3',
        role: 'assistant',
        botId: 'baiyou',
        content: `**结论**：\`T06\`（本地 3210 京东代理 404 修复）已由 @泽宇 完成双端实测，**\`[验收 · PASS]\`，正式结案**。
- **状态**：@泽宇 完工后，@老君 此前部署的底座防卡死机制（\`T07\`）将自动重启生效。
- **下一步**：等 线上环境 侧完成部署后告知我，我立刻派 @鹿野 上线真机实测。`,
        createdAt: '2026-12-10T06:24:00.000Z',
      },
    ],
  };

  const snap = store.syncFromHistory(history, SAMPLE_BOTS);
  const t06 = snap.items.find((i) => i.id === 'T06');
  assert.ok(t06);
  assert.equal(t06.status, 'closed');
  assert.equal(t06.ownerBotId, 'zeyu');

  const t07 = snap.items.find((i) => i.id === 'T07');
  assert.ok(t07);
  assert.equal(t07.status, 'developing');
  assert.equal(t07.pendingActionLabel, null);
});

test('untagged handoff callbacks auto-attribute via recent sub-bot reply, dedup dm/wr mirrors, and auto-close one-shot/merged tasks', () => {
  const taskLinesFile = createTempFile('task-lines.json');
  const store = createTaskLinesStore({ filePath: taskLinesFile });

  const history = {
    'bot:baiyou': [
      {
        id: 'm0',
        role: 'assistant',
        botId: 'baiyou',
        content: '`[T01 · 线上环境打包PR]`\n\n[派单 · 线上环境打包PR]\n- 执行人：@无限',
        createdAt: '2026-12-10T07:00:00.000Z',
      },
      {
        id: 'm1',
        role: 'assistant',
        botId: 'baiyou',
        content: '[派单 · 切换鹿野与虚淮模型为Neon Medium]\n- 执行人：@老君',
        createdAt: '2026-12-10T07:12:00.000Z',
      },
      {
        id: 'msg_1001_dm_handoff_baiyou',
        role: 'assistant',
        botId: 'baiyou',
        content:
          '**结论**：`@鹿野` 与 `@虚淮` 的模型已全部切换为 Gemini 4 Neon (Medium) 并热生效。\n- **状态**：`@老君` 已完成配置修改与在线核验。',
        createdAt: '2026-12-10T07:15:16.000Z',
      },
      {
        id: 'm2',
        role: 'assistant',
        botId: 'baiyou',
        content: '[派单 · 只读排查线上环境素材工作室报错根因]\n- 执行人：@小黑',
        createdAt: '2026-12-10T07:40:00.000Z',
      },
      {
        id: 'msg_1002_dm_handoff_baiyou',
        role: 'assistant',
        botId: 'baiyou',
        content:
          '**结论**：`@小黑` 只读排查时触发熔断退出，**无需重跑**，该项已并入 `@无限` 正在执行的 线上环境 全量 Bug 集中根治单。\n- **需用户决策或协助**：无需用户操作。',
        createdAt: '2026-12-10T07:49:11.000Z',
      },
    ],
    'channel:dev-qa-room': [
      {
        id: 'msg_1001_wr_handoff_baiyou',
        role: 'assistant',
        botId: 'baiyou',
        content:
          '**结论**：`@鹿野` 与 `@虚淮` 的模型已全部切换为 Gemini 4 Neon (Medium) 并热生效。\n- **状态**：`@老君` 已完成配置修改与在线核验。',
        createdAt: '2026-12-10T07:15:16.000Z',
      },
      {
        id: 'msg_1002_wr_handoff_baiyou',
        role: 'assistant',
        botId: 'baiyou',
        content:
          '**结论**：`@小黑` 只读排查时触发熔断退出，**无需重跑**，该项已并入 `@无限` 正在执行的 线上环境 全量 Bug 集中根治单。\n- **需用户决策或协助**：无需用户操作。',
        createdAt: '2026-12-10T07:49:11.000Z',
      },
    ],
    'bot:laojun': [
      {
        id: 'm_laojun_reply',
        role: 'assistant',
        botId: 'laojun',
        content: '已完成 `@鹿野` 与 `@虚淮` 模型切换为 gemini-4-neon-medium。',
        createdAt: '2026-12-10T07:14:58.000Z',
      },
      {
        id: 'm_laojun_unrelated_dm',
        role: 'assistant',
        botId: 'laojun',
        content: '已修复前端刷新，确认 `T01` 后端已消红。',
        createdAt: '2026-12-10T08:20:00.000Z',
      },
    ],
    'bot:xiaohei': [
      {
        id: 'm_xiaohei_timeout',
        role: 'assistant',
        botId: 'xiaohei',
        content: '底座防卡死超时熔断（退出码 124）',
        createdAt: '2026-12-10T07:48:31.000Z',
      },
    ],
  };

  const snap = store.syncFromHistory(history, SAMPLE_BOTS);
  const t01 = snap.items.find((i) => i.id === 'T01');
  const t02 = snap.items.find((i) => i.id === 'T02');
  const t03 = snap.items.find((i) => i.id === 'T03');

  // T01 must stay owned by wuxian (not hijacked by bot:laojun platform DM)
  assert.equal(t01.status, 'developing');
  assert.equal(t01.ownerBotId, 'wuxian');

  // T02 (model switch by laojun) auto-closed on completion callback
  assert.equal(t02.status, 'closed');
  assert.equal(t02.ownerBotId, 'laojun');

  // T03 (read-only audit by xiaohei) auto-closed on merged callback, without false pending_decision
  assert.equal(t03.status, 'closed');
  assert.equal(t03.ownerBotId, 'xiaohei');
  assert.equal(t03.pendingActionSummary, null);
});

test('auto-closes QA PASS / one-shot report & check tasks, cascades predecessor dev line on PASS, and protects blocked or cross-env lines', () => {
  const filePath = createTempFile('task-lines-v5.json');
  const baseMs = Date.parse('2026-12-11T03:00:00.000Z');
  const store = createTaskLinesStore({ filePath, now: () => baseMs });

  const history = {
    'bot:baiyou': [
      {
        id: 'm1',
        role: 'assistant',
        botId: 'baiyou',
        createdAt: '2026-12-10T14:00:00.000Z',
        content:
          '`[T01 · 本地3210平台B接口走测试环境出口代理核查与修复]`\n[派单 · 本地3210平台B接口走测试环境出口代理核查与修复]\n- 执行人：@无限',
      },
      {
        id: 'm2',
        role: 'assistant',
        botId: 'baiyou',
        createdAt: '2026-12-10T14:05:00.000Z',
        content:
          '[派单 · 线上环境仓库平台B接口出口与代理配置纯只读核查]\n- 执行人：@小黑',
      },
      {
        id: 'msg_2001_dm_handoff_baiyou',
        role: 'assistant',
        botId: 'baiyou',
        createdAt: '2026-12-10T14:08:00.000Z',
        content:
          '**结论**：线上环境 代码侧核查已完成——线上环境 调平台B API 全部直连服务器自身公网出口 IP。\n- **状态**：`@小黑` 已完成 线上环境 仓库只读核查。',
      },
      {
        id: 'msg_2002_dm_handoff_baiyou',
        role: 'assistant',
        botId: 'baiyou',
        createdAt: '2026-12-10T14:15:00.000Z',
        content:
          '**结论**：`@无限` 已完成本地 `3210` 平台B接口改走测试环境出口代理并同步部署双端，但当前卡在测试环境最新公网 IP 未在平台B白名单内，暂缓派测，等白名单补录后立刻验收。',
      },
      {
        id: 'm3',
        role: 'assistant',
        botId: 'baiyou',
        createdAt: '2026-12-10T14:20:00.000Z',
        content:
          '[派单 · 根治商品档案页active-link-counts死循环风暴及双端同步]\n- 执行人：@无限',
      },
      {
        id: 'm4',
        role: 'assistant',
        botId: 'baiyou',
        createdAt: '2026-12-10T14:28:00.000Z',
        content:
          '[派单 · 双端定向复测商品档案死循环根治及P2冗余请求清理]\n- 执行人：@泽宇',
      },
      {
        id: 'msg_2003_dm_handoff_baiyou',
        role: 'assistant',
        botId: 'baiyou',
        createdAt: '2026-12-10T14:35:00.000Z',
        content:
          '**结论**：已完成并放行（`[验收 · PASS]`）——本地 `3210` 与测试环境端的商品档案死循环及 P2 冗余请求全部双端真机复测通过。\n- **状态**：`@泽宇` 双端复测结案放行。',
      },
      {
        id: 'm5',
        role: 'assistant',
        botId: 'baiyou',
        createdAt: '2026-12-11T01:28:00.000Z',
        content:
          '[派单 · 落地本地与测试环境双端复刻10分钟提速改造]\n- 执行人：@泽宇',
      },
      {
        id: 'msg_2004_dm_handoff_baiyou',
        role: 'assistant',
        botId: 'baiyou',
        createdAt: '2026-12-11T01:46:00.000Z',
        content:
          '**结论**：已完成并验收通过——本地与测试环境端的复刻提速改造已双端上线且零缺陷通过回归验收。\n- **状态**：`@泽宇` 已输出 `[验收 · PASS]`。',
      },
    ],
  };

  const snap = store.syncFromHistory(history, SAMPLE_BOTS);
  const t01 = snap.items.find((i) => i.id === 'T01');
  const t02 = snap.items.find((i) => i.id === 'T02');
  const t03 = snap.items.find((i) => i.id === 'T03');
  const t04 = snap.items.find((i) => i.id === 'T04');
  const t05 = snap.items.find((i) => i.id === 'T05');

  // T02 (线上环境 read-only audit) closed, without cross-env closing T01 (local 3210 blocked on whitelist)
  assert.equal(t02.status, 'closed');
  assert.notEqual(t01.status, 'closed');

  // T04 (QA retest PASS) closed AND cascade-closed predecessor dev fix T03
  assert.equal(t04.status, 'closed');
  assert.equal(t03.status, 'closed');

  // T05 ("已完成并验收通过" + [验收 · PASS]) auto-closed
  assert.equal(t05.status, 'closed');
});
