import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildResumePromptPrefix,
  createRunPersistenceStore,
  createStartupRecoveryCoordinator,
  DEFAULT_MAX_RESUME_ATTEMPTS,
} from './runPersistence.mjs';
import {
  buildAgyCliInvocation,
  buildCodexExtraWriteDirFlags,
  DEFAULT_AGY_MODEL,
  DEFAULT_CODEX_EXTRA_WRITE_DIRS,
  extractDispatchBlocks,
  extractDispatchesFromReply,
  resolveAgyModel,
  resolveDispatchAttachments,
  shouldAgySkipPermissions,
} from './dispatch.mjs';
import {
  parseMessageDetails,
  shouldAutoCollapseLongMessage,
} from '../src/components/parseMessageDetails.ts';
import { extractSpeakableText } from './tts.mjs';
import {
  buildOrchestratorCallbackPrompt,
  compactReceiptForCallback,
  createHandoffOrchestrator,
  DEFAULT_MAX_HANDOFF_DEPTH,
  DEFAULT_TERMINAL_PASS_BONUS_HOPS,
  extractDispatchTaskTitle,
  hasTerminalPassMarker,
} from './handoff.mjs';
import {
  createBotExecutionQueue,
  releaseBotRunState,
} from './botQueue.mjs';
import {
  extractReportLinks,
  isWorkbenchSpaFallbackHtml,
  normalizeDownloadableReportUrl,
  normalizeReportUrl,
  rewriteReportLinksInMarkdown,
} from '../src/components/reportLinks.ts';

const BOTS = [
  { id: 'baiyou', name: '白游', handle: '白游' },
  { id: 'wuxian', name: '无限', handle: '无限' },
  { id: 'luye', name: '鹿野', handle: '鹿野' },
];

const BAIYOU = BOTS[0];

test('extractDispatchesFromReply: only matches assignee inside [派单] block and never truncates fenced block', () => {
  const reply = [
    '**结论**：已自动派单拉起 `@无限` 优先落地工作台改造。',
    '- **状态**：`@无限` 已接单；`@鹿野` 正在执行 线上环境 验收。',
    '- **下一步**：等 `@无限` 提测后安排 `@鹿野` 复核。',
    '',
    '<details>',
    '<summary>展开详情（派单正文与任务边界）</summary>',
    '',
    '```markdown',
    '[派单 · 工作台折叠详情渲染与派单引擎加固]',
    '- 执行人：@无限',
    '- 目标：完成三项零外部依赖改造：',
    '  1. 支持 `<details><summary>` 折叠渲染。',
    '  2. 超长回执默认折叠。',
    '  3. 收紧 `extractDispatchesFromReply` 匹配范围，仅提取 `[派单` 块内实际指定的执行人，完成后交由 @鹿野 复核。',
    '- 验收标准（DoD）：构建 0 报错。',
    '```',
    '',
    '</details>',
  ].join('\n');

  const result = extractDispatchesFromReply(BAIYOU, reply, BOTS);
  assert.equal(result.length, 1);
  assert.equal(result[0].targetBot.id, 'wuxian');
  assert.match(result[0].taskPrompt, /\[派单 · 工作台折叠详情渲染与派单引擎加固\]/);
  assert.match(result[0].taskPrompt, /验收标准（DoD）：构建 0 报错。/);
  assert.doesNotMatch(result[0].taskPrompt, /\*\*结论\*\*/);
});

test('extractDispatchesFromReply: splits multiple bare [派单] blocks cleanly without leaking trailing report', () => {
  const reply = [
    '**结论**：并行开跑。',
    '',
    '[派单 · 线上环境 线上验收]',
    '- 执行人：@鹿野',
    '- 目标：验收 线上环境。',
    '',
    '[派单 · 竞品库分片切换]',
    '- 执行人：@无限',
    '- 目标：改造写入分片。',
    '',
    '### 调度汇报',
    '- 当前分工：@鹿野 与 @无限 并行执行。',
  ].join('\n');

  const result = extractDispatchesFromReply(BAIYOU, reply, BOTS);
  assert.equal(result.length, 2);
  assert.deepEqual(
    result.map((r) => r.targetBot.id),
    ['wuxian', 'luye']
  );
  const wuxianTask = result.find((r) => r.targetBot.id === 'wuxian').taskPrompt;
  const luyeTask = result.find((r) => r.targetBot.id === 'luye').taskPrompt;

  assert.match(wuxianTask, /竞品库分片切换/);
  assert.doesNotMatch(wuxianTask, /线上环境 线上验收/);
  assert.doesNotMatch(wuxianTask, /调度汇报/);

  assert.match(luyeTask, /线上环境 线上验收/);
  assert.doesNotMatch(luyeTask, /竞品库分片切换/);
  assert.doesNotMatch(luyeTask, /调度汇报/);
});

test('extractDispatchesFromReply: supports adjacent heading fallback when block omits explicit assignee line', () => {
  const reply = [
    '### 盘点汇报',
    '正文提到了 @无限，但下面只给鹿野派单。',
    '',
    '#### 1. P0 · 立刻执行：`@鹿野` 线上验收',
    '',
    '```markdown',
    '[派单 · 线上环境 验收]',
    '- 目标：执行阶段 A 零费用核查。',
    '```',
  ].join('\n');

  const result = extractDispatchesFromReply(BAIYOU, reply, BOTS);
  assert.equal(result.length, 1);
  assert.equal(result[0].targetBot.id, 'luye');
});

test('extractDispatchesFromReply: ignores inline `[派单` mentions without an actual dispatch block', () => {
  const reply = '后续需要收紧 `[派单` 匹配逻辑，请 @无限 和 @鹿野 注意不要在普通汇报中误触发。';
  assert.equal(extractDispatchBlocks(reply).length, 0);
  assert.deepEqual(extractDispatchesFromReply(BAIYOU, reply, BOTS), []);
});

test('buildCodexExtraWriteDirFlags: adds extra dirs only in workspace-write mode when directory exists', () => {
  const extra = path.resolve(process.cwd(), '..');
  assert.deepEqual(buildCodexExtraWriteDirFlags({ sandboxMode: 'read-only', runCwd: process.cwd(), extraDirs: [extra], existsSync: () => true }), []);
  assert.deepEqual(buildCodexExtraWriteDirFlags({ sandboxMode: 'workspace-write', runCwd: process.cwd(), extraDirs: [extra], existsSync: (p) => p === extra }), ['--add-dir', extra]);
  assert.deepEqual(buildCodexExtraWriteDirFlags({ sandboxMode: 'workspace-write', runCwd: process.cwd(), extraDirs: [extra], existsSync: () => false }), []);
});

test('parseMessageDetails: preserves fenced code blocks containing <details> examples inside outer <details>', () => {
  const msg = [
    '**结论**：简报置顶。',
    '',
    '<details>',
    '<summary>展开详情（派单正文）</summary>',
    '',
    '```markdown',
    '支持 `<details><summary>示例</summary>内容</details>` 折叠渲染',
    '<details>',
    '<summary>代码块内示例不应拆分</summary>',
    'abc',
    '</details>',
    '```',
    '',
    '</details>',
  ].join('\n');

  const segments = parseMessageDetails(msg);
  assert.equal(segments.length, 2);
  assert.equal(segments[0].type, 'markdown');
  assert.equal(segments[1].type, 'details');
  assert.equal(segments[1].summary, '展开详情（派单正文）');
  assert.equal(segments[1].defaultOpen, false);
  assert.match(segments[1].body, /```markdown/);
  assert.match(segments[1].body, /代码块内示例不应拆分/);
  assert.equal(shouldAutoCollapseLongMessage(msg, segments), false);
});

test('parseMessageDetails: handles open attr, missing summary, XSS tags in summary, and unclosed tags', () => {
  const openMsg = '<details open><summary><img src=x onerror=alert(1)>完整报告</summary>\n\n- A\n- B\n</details>';
  const openSegs = parseMessageDetails(openMsg);
  assert.equal(openSegs.length, 1);
  assert.equal(openSegs[0].type, 'details');
  assert.equal(openSegs[0].defaultOpen, true);
  assert.equal(openSegs[0].summary, '完整报告');

  const noSummary = '<details>\n\n纯正文\n</details>';
  const noSummarySegs = parseMessageDetails(noSummary);
  assert.equal(noSummarySegs[0].type, 'details');
  assert.equal(noSummarySegs[0].summary, '展开详情');

  const unclosed = '前文\n<details><summary>未闭合</summary>\n内容被截断';
  const unclosedSegs = parseMessageDetails(unclosed);
  assert.equal(unclosedSegs.length, 1);
  assert.equal(unclosedSegs[0].type, 'markdown');
  assert.equal(unclosedSegs[0].content, unclosed);
});

test('shouldAutoCollapseLongMessage: collapses long non-details messages (>18 lines or >1200 chars)', () => {
  const shortMsg = '短消息\n第二行';
  assert.equal(shouldAutoCollapseLongMessage(shortMsg, parseMessageDetails(shortMsg)), false);

  const manyLines = Array.from({ length: 20 }, (_, i) => `第 ${i + 1} 行日志`).join('\n');
  assert.equal(shouldAutoCollapseLongMessage(manyLines, parseMessageDetails(manyLines)), true);

  const longSingleLine = '测'.repeat(1250);
  assert.equal(shouldAutoCollapseLongMessage(longSingleLine, parseMessageDetails(longSingleLine)), true);
});

test('shouldAgySkipPermissions: fails closed on readonly or omitted autonomy and enables for non-readonly tiers', () => {
  assert.equal(shouldAgySkipPermissions('readonly'), false);
  assert.equal(shouldAgySkipPermissions(' READONLY '), false);
  assert.equal(shouldAgySkipPermissions(undefined), false);
  assert.equal(shouldAgySkipPermissions(null), false);
  assert.equal(shouldAgySkipPermissions(''), false);
  assert.equal(shouldAgySkipPermissions('   '), false);

  assert.equal(shouldAgySkipPermissions('low'), true);
  assert.equal(shouldAgySkipPermissions('medium'), true);
  assert.equal(shouldAgySkipPermissions('high'), true);
});

test('buildAgyCliInvocation: passes prompt via stdin (--input-format text), toggles permissions by autonomy, and redacts prompt', () => {
  const secretPrompt = 'SENSITIVE_PROMPT_TEXT_12345_' + 'X'.repeat(60_000);
  const cwd = 'E:\\多agent';
  assert.equal(DEFAULT_AGY_MODEL, 'gemini-4-neon-medium');

  const readonlyInv = buildAgyCliInvocation({ prompt: secretPrompt, autonomy: 'readonly', runCwd: cwd, envModel: '', extraDirs: [] });
  assert.equal(readonlyInv.skipPermissions, false);
  assert.equal(readonlyInv.model, DEFAULT_AGY_MODEL);
  assert.equal(readonlyInv.useStdin, true);
  assert.equal(readonlyInv.stdinPayload, secretPrompt);
  assert.deepEqual(readonlyInv.args, ['--model', DEFAULT_AGY_MODEL, '--input-format', 'text', '--output-format', 'stream-json', '--print-timeout', '30m']);
  assert.equal(readonlyInv.args.join(' ').length < 300, true);
  assert.equal(readonlyInv.cmdLabel, `--model ${DEFAULT_AGY_MODEL} --input-format text --output-format stream-json --print-timeout 30m <stdin> (cwd: ${cwd})`);
  assert.doesNotMatch(readonlyInv.cmdLabel, /--dangerously-skip-permissions/);
  assert.doesNotMatch(readonlyInv.cmdLabel, /SENSITIVE_PROMPT_TEXT_12345/);

  const omittedInv = buildAgyCliInvocation({ prompt: secretPrompt, runCwd: cwd, envModel: '', extraDirs: [] });
  assert.equal(omittedInv.skipPermissions, false);
  assert.equal(omittedInv.model, DEFAULT_AGY_MODEL);
  assert.equal(omittedInv.useStdin, true);
  assert.deepEqual(omittedInv.args, ['--model', DEFAULT_AGY_MODEL, '--input-format', 'text', '--output-format', 'stream-json', '--print-timeout', '30m']);
  assert.doesNotMatch(omittedInv.cmdLabel, /--dangerously-skip-permissions/);

  for (const tier of ['low', 'medium']) {
    const inv = buildAgyCliInvocation({ prompt: secretPrompt, autonomy: tier, runCwd: cwd, envModel: '', extraDirs: [] });
    assert.equal(inv.skipPermissions, true);
    assert.equal(inv.model, DEFAULT_AGY_MODEL);
    assert.equal(inv.useStdin, true);
    assert.equal(inv.stdinPayload, secretPrompt);
    assert.deepEqual(inv.args, [
      '--dangerously-skip-permissions',
      '--mode',
      'accept-edits',
      '--model',
      DEFAULT_AGY_MODEL,
      '--input-format',
      'text',
      '--output-format',
      'stream-json',
      '--print-timeout',
      '30m',
    ]);
    assert.equal(
      inv.cmdLabel,
      `--dangerously-skip-permissions --mode accept-edits --model ${DEFAULT_AGY_MODEL} --input-format text --output-format stream-json --print-timeout 30m <stdin> (cwd: ${cwd})`
    );
    assert.doesNotMatch(inv.cmdLabel, /SENSITIVE_PROMPT_TEXT_12345/);
  }
});

test('resolveAgyModel & buildAgyCliInvocation: applies model priority (explicit > WORKBENCH_AGY_MODEL > DEFAULT_AGY_MODEL)', () => {
  const secretPrompt = 'PROMPT_SECRET_MODEL_TEST';
  const cwd = 'E:\\多agent';

  assert.equal(resolveAgyModel(undefined, ''), DEFAULT_AGY_MODEL);
  assert.equal(resolveAgyModel('   ', '   '), DEFAULT_AGY_MODEL);
  assert.equal(resolveAgyModel(undefined, 'gemini-4-neon-high'), 'gemini-4-neon-high');
  assert.equal(resolveAgyModel('  ', 'gemini-4-neon-high'), 'gemini-4-neon-high');
  assert.equal(resolveAgyModel('claude-4-sonnet', 'gemini-4-neon-high'), 'claude-4-sonnet');

  const prevEnv = process.env.WORKBENCH_AGY_MODEL;
  try {
    process.env.WORKBENCH_AGY_MODEL = 'gemini-4-neon-high';
    const envInv = buildAgyCliInvocation({ prompt: secretPrompt, autonomy: 'medium', runCwd: cwd, extraDirs: [] });
    assert.equal(envInv.model, 'gemini-4-neon-high');
    assert.equal(envInv.useStdin, true);
    assert.equal(envInv.stdinPayload, secretPrompt);
    assert.deepEqual(envInv.args, [
      '--dangerously-skip-permissions',
      '--mode',
      'accept-edits',
      '--model',
      'gemini-4-neon-high',
      '--input-format',
      'text',
      '--output-format',
      'stream-json',
      '--print-timeout',
      '30m',
    ]);
    assert.equal(
      envInv.cmdLabel,
      `--dangerously-skip-permissions --mode accept-edits --model gemini-4-neon-high --input-format text --output-format stream-json --print-timeout 30m <stdin> (cwd: ${cwd})`
    );
    assert.doesNotMatch(envInv.cmdLabel, /PROMPT_SECRET_MODEL_TEST/);

    const explicitInv = buildAgyCliInvocation({
      prompt: secretPrompt,
      autonomy: 'readonly',
      runCwd: cwd,
      model: 'gemini-4-neon-low',
      extraDirs: [],
    });
    assert.equal(explicitInv.model, 'gemini-4-neon-low');
    assert.equal(explicitInv.useStdin, true);
    assert.deepEqual(explicitInv.args, ['--model', 'gemini-4-neon-low', '--input-format', 'text', '--output-format', 'stream-json', '--print-timeout', '30m']);
    assert.equal(explicitInv.cmdLabel, `--model gemini-4-neon-low --input-format text --output-format stream-json --print-timeout 30m <stdin> (cwd: ${cwd})`);
    assert.doesNotMatch(explicitInv.cmdLabel, /PROMPT_SECRET_MODEL_TEST/);
  } finally {
    if (prevEnv === undefined) {
      delete process.env.WORKBENCH_AGY_MODEL;
    } else {
      process.env.WORKBENCH_AGY_MODEL = prevEnv;
    }
  }
});

test('resolveDispatchAttachments: forwards current attachments, inherits prior user turn images, and hydrates cited upload paths', () => {
  const uploadsDir = 'E:\\多agent\\workbench\\.data\\uploads';
  const img1 = {
    id: 'att_1',
    name: 'image1.png',
    url: '/uploads/1796721221529_t95g_image.png',
    path: `${uploadsDir}\\1796721221529_t95g_image.png`,
    mime: 'image/png',
    sizeKB: 120,
    isImage: true,
  };
  const img2 = {
    id: 'att_2',
    name: 'image2.png',
    url: '/uploads/1796721261149_3yp7_image.png',
    path: `${uploadsDir}\\1796721261149_3yp7_image.png`,
    mime: 'image/png',
    sizeKB: 140,
    isImage: true,
  };

  const direct = resolveDispatchAttachments({
    currentAttachments: [img1, img2],
    recentThreadTurns: [],
    taskPrompt: '[派单] 给 @无限 改造页面',
    uploadsDir,
    existsSync: () => true,
  });
  assert.equal(direct.length, 2);
  assert.equal(direct[0].path, img1.path);
  assert.equal(direct[1].path, img2.path);

  const inherited = resolveDispatchAttachments({
    currentAttachments: [],
    recentThreadTurns: [
      { role: 'user', content: '按这4张图改', attachments: [img1, img2] },
      { role: 'assistant', botName: '白游', content: '确认方案A吗？' },
    ],
    taskPrompt: '[派单] 按方案A执行',
    uploadsDir,
    existsSync: () => true,
  });
  assert.equal(inherited.length, 2);
  assert.equal(inherited[0].name, 'image1.png');

  const cited = resolveDispatchAttachments({
    currentAttachments: [img1],
    recentThreadTurns: [],
    taskPrompt: `[派单] 请对照 [截图1](file:///E:/多agent/workbench/.data/uploads/1796721221529_t95g_image.png) 和 ${uploadsDir}\\1796721301614_t5gk_image.png 核验`,
    uploadsDir,
    existsSync: () => true,
  });
  assert.equal(cited.length, 2);
  assert.equal(cited[0].id, 'att_1');
  assert.equal(cited[1].isImage, true);
  assert.equal(cited[1].name, 'image.png');
  assert.equal(cited[1].url, '/uploads/1796721301614_t5gk_image.png');
});

test('extractSpeakableText: skips <details>, code blocks, paths, and keeps concise spoken briefing', () => {
  const md = [
    '**结论**：已完成本地和 线上环境 同步改造，单测 12/12 全绿。',
    '',
    '- 涉及文件：`C:\\workspace\\your-project-repo\\src\\App.jsx` 与 [清单](file:///E:/多agent/docs/PROGRESS.md)',
    '',
    '```js',
    'console.log("should never be read aloud");',
    '```',
    '',
    '<details>',
    '<summary>展开详情（派单正文）</summary>',
    '这一大段折叠内容绝不应该被朗读出来。',
    '</details>',
  ].join('\n');

  const spoken = extractSpeakableText(md);
  assert.match(spoken, /结论：已完成本地和 线上环境 同步改造/);
  assert.doesNotMatch(spoken, /should never be read aloud/);
  assert.doesNotMatch(spoken, /绝不应该被朗读出来/);
  assert.doesNotMatch(spoken, /C:\\workspace/);
});

test('handoff orchestrator (Plan A): chains @无限 [提测] -> @白游 -> @鹿野 -> @白游 [PASS] and syncs receipts to bot:baiyou 1-on-1 chat', async () => {
  const bots = [
    { id: 'baiyou', name: '白游', handle: '白游', role: '总控', defaultEngine: 'agy' },
    { id: 'wuxian', name: '无限', handle: '无限', role: '开发', defaultEngine: 'codex' },
    { id: 'luye', name: '鹿野', handle: '鹿野', role: '测试', defaultEngine: 'agy' },
  ];
  const history = {
    'bot:baiyou': [{ id: 'u1', role: 'user', content: '请修复自动接力并验收' }],
    'channel:dev-qa-room': [],
  };
  const botRunStates = new Map();
  const launchedTasks = [];
  const baiyouPrompts = [];
  let clock = 1_700_000_000_000;

  let callIndex = 0;
  const orchestrator = createHandoffOrchestrator({
    maxDepth: DEFAULT_MAX_HANDOFF_DEPTH,
    listBots: () => bots,
    loadHistory: () => history,
    saveHistory: () => {},
    botRunStates,
    buildPromptForBot: (_bot, msg) => msg,
    runCliAgent: async ({ prompt }) => {
      baiyouPrompts.push(prompt);
      callIndex += 1;
      if (callIndex === 1) {
        return {
          exitCode: 0,
          durationMs: 1200,
          content: [
            '**结论**：已收到 @无限 提测单，自动转交 @鹿野 验收。',
            '',
            '[派单 · 验收自动接力改造]',
            '- 执行人：@鹿野',
            '- 目标：核验单测与 #多 Agent 协作群 自动流转。',
          ].join('\n'),
        };
      }
      return {
        exitCode: 0,
        durationMs: 900,
        content: '**终局简报**：@鹿野 已输出 `[验收 · PASS]`，全部通过，等待用户拍板是否推 PR。',
      };
    },
    launchBackgroundBotTask: (opts) => {
      launchedTasks.push(opts);
      return {
        botId: opts.targetBot.id,
        botName: opts.targetBot.name,
        runId: `bg_next_${launchedTasks.length}`,
        chainId: opts.chainId,
        handoffDepth: opts.handoffDepth,
      };
    },
    now: () => (clock += 1000),
  });

  // Hop 0 -> Hop 1: @无限 finishes with [提测]
  const hop1 = await orchestrator.handleTaskCompletion({
    runId: 'bg_wuxian_1',
    sourceBot: bots[1],
    result: { exitCode: 0, durationMs: 4200, content: '[提测] 已完成修复，请 @鹿野 验收。' },
    handoffDepth: 0,
    chainId: 'chain_happy_1',
  });

  assert.equal(hop1.status, 'dispatched');
  assert.equal(hop1.handoffDepth, 1);
  assert.equal(launchedTasks.length, 1);
  assert.equal(launchedTasks[0].targetBot.id, 'luye');
  assert.equal(launchedTasks[0].handoffDepth, 1);
  assert.equal(launchedTasks[0].chainId, 'chain_happy_1');
  assert.match(baiyouPrompts[0], new RegExp(`第 1/${DEFAULT_MAX_HANDOFF_DEPTH} 跳`));
  assert.match(baiyouPrompts[0], /\[提测\]/);
  assert.match(baiyouPrompts[0], /bot:baiyou/);
  assert.match(baiyouPrompts[0], /<details>/);

  // Hop 1 -> Hop 2: @鹿野 finishes with [验收 · PASS] -> @白游 summarizes and stops
  const hop2 = await orchestrator.handleTaskCompletion({
    runId: 'bg_luye_1',
    sourceBot: bots[2],
    result: { exitCode: 0, durationMs: 3100, content: '[验收 · PASS] 全链路验证通过。' },
    handoffDepth: 1,
    chainId: 'chain_happy_1',
  });

  assert.equal(hop2.status, 'completed_no_dispatch');
  assert.equal(hop2.handoffDepth, 2);
  assert.equal(launchedTasks.length, 1);

  // Verify both #多 Agent 协作群 AND 1-on-1 bot:baiyou chat received both synced callbacks
  assert.equal(history['bot:baiyou'].length, 3);
  assert.equal(history['bot:baiyou'][1].botId, 'baiyou');
  assert.match(history['bot:baiyou'][1].botRole, new RegExp(`@无限 完工回执同步（第 1/${DEFAULT_MAX_HANDOFF_DEPTH} 跳`));
  assert.match(history['bot:baiyou'][1].content, /已收到 @无限 提测单/);
  assert.match(history['bot:baiyou'][2].botRole, new RegExp(`@鹿野 完工回执同步（第 2/${DEFAULT_MAX_HANDOFF_DEPTH} 跳`));
  assert.match(history['bot:baiyou'][2].content, /终局简报/);
  assert.equal(history['channel:dev-qa-room'].length, 2);
  assert.match(history['channel:dev-qa-room'][0].botName, new RegExp(`白游 · 自动接力调度（第 1/${DEFAULT_MAX_HANDOFF_DEPTH} 跳）`));
  assert.match(history['channel:dev-qa-room'][1].botName, new RegExp(`白游 · 自动接力调度（第 2/${DEFAULT_MAX_HANDOFF_DEPTH} 跳）`));
  assert.equal(botRunStates.has('baiyou'), false);
});

test('handoff orchestrator: enforces maxDepth=3 circuit breaker and stops infinite FAIL/fix loops', async () => {
  const bots = [
    { id: 'baiyou', name: '白游', handle: '白游', role: '总控', defaultEngine: 'agy' },
    { id: 'wuxian', name: '无限', handle: '无限', role: '开发', defaultEngine: 'codex' },
    { id: 'luye', name: '鹿野', handle: '鹿野', role: '测试', defaultEngine: 'agy' },
  ];
  const history = { 'channel:dev-qa-room': [] };
  const botRunStates = new Map();
  const launchedTasks = [];
  let baiyouCalls = 0;
  let clock = 1_700_000_100_000;

  const orchestrator = createHandoffOrchestrator({
    maxDepth: 3,
    listBots: () => bots,
    loadHistory: () => history,
    saveHistory: () => {},
    botRunStates,
    buildPromptForBot: (_bot, msg) => msg,
    runCliAgent: async () => {
      baiyouCalls += 1;
      const nextTarget = baiyouCalls % 2 === 1 ? '@鹿野' : '@无限';
      return {
        exitCode: 0,
        durationMs: 500,
        content: `[派单 · 第${baiyouCalls}轮接力]\n- 执行人：${nextTarget}\n- 目标：继续处理。`,
      };
    },
    launchBackgroundBotTask: (opts) => {
      launchedTasks.push(opts);
      return { botId: opts.targetBot.id, handoffDepth: opts.handoffDepth, chainId: opts.chainId };
    },
    now: () => (clock += 1000),
  });

  // Depth 0 -> 1 -> 2 -> 3 succeed
  const r1 = await orchestrator.handleTaskCompletion({
    runId: 'r1',
    sourceBot: bots[1],
    result: { exitCode: 0, durationMs: 1000, content: '[提测] v1' },
    handoffDepth: 0,
    chainId: 'chain_loop',
  });
  const r2 = await orchestrator.handleTaskCompletion({
    runId: 'r2',
    sourceBot: bots[2],
    result: { exitCode: 0, durationMs: 1000, content: '[验收 · FAIL] bug 1' },
    handoffDepth: 1,
    chainId: 'chain_loop',
  });
  const r3 = await orchestrator.handleTaskCompletion({
    runId: 'r3',
    sourceBot: bots[1],
    result: { exitCode: 0, durationMs: 1000, content: '[提测] v2' },
    handoffDepth: 2,
    chainId: 'chain_loop',
  });
  // Depth 3 completion -> nextDepth = 4 > 3 -> CIRCUIT BREAKER!
  const r4 = await orchestrator.handleTaskCompletion({
    runId: 'r4',
    sourceBot: bots[2],
    result: { exitCode: 0, durationMs: 1000, content: '[验收 · FAIL] bug 2' },
    handoffDepth: 3,
    chainId: 'chain_loop',
  });

  assert.equal(r1.status, 'dispatched');
  assert.equal(r2.status, 'dispatched');
  assert.equal(r3.status, 'dispatched');
  assert.equal(r4.status, 'circuit_broken');
  assert.equal(baiyouCalls, 3);
  assert.equal(launchedTasks.length, 3);

  const lastWarRoomEntry = history['channel:dev-qa-room'].at(-1);
  assert.match(lastWarRoomEntry.botName, /自动接力熔断/);
  assert.match(lastWarRoomEntry.content, /3\/3 跳/);

  const lastDmEntry = history['bot:baiyou'].at(-1);
  assert.equal(lastDmEntry.botId, 'baiyou');
  assert.match(lastDmEntry.botRole, /卡点提醒 · 自动接力熔断（3\/3 跳）/);
  assert.match(lastDmEntry.content, /卡点提醒/);
  assert.match(lastDmEntry.content, /3\/3 跳/);
  assert.match(lastDmEntry.content, /@鹿野/);
});

test('handoff orchestrator: guards non-zero exit, self-loop, duplicate runId, cooldown, busy queue, and toggle', async () => {
  const bots = [
    { id: 'baiyou', name: '白游', handle: '白游', role: '总控', defaultEngine: 'agy' },
    { id: 'wuxian', name: '无限', handle: '无限', role: '开发', defaultEngine: 'codex' },
  ];
  const history = { 'channel:dev-qa-room': [] };
  const botRunStates = new Map();
  let baiyouCalls = 0;
  let clock = 1_700_000_200_000;

  const orchestrator = createHandoffOrchestrator({
    maxDepth: 3,
    cooldownMs: 10_000,
    listBots: () => bots,
    loadHistory: () => history,
    saveHistory: () => {},
    botRunStates,
    buildPromptForBot: (_bot, msg) => msg,
    runCliAgent: async () => {
      baiyouCalls += 1;
      return { exitCode: 0, durationMs: 300, content: '已收到回执，无需继续派单。' };
    },
    launchBackgroundBotTask: () => ({}),
    now: () => clock,
  });

  // 1. Non-zero exit wakes @白游 first for root-cause diagnosis instead of raw blocker alert
  const failExit = await orchestrator.handleTaskCompletion({
    runId: 'fail_1',
    sourceBot: bots[1],
    result: { exitCode: 1, durationMs: 100, content: 'CLI process crashed: ECONNRESET' },
    handoffDepth: 0,
    chainId: 'c1',
  });
  assert.equal(failExit.status, 'completed_no_dispatch');
  assert.equal(failExit.isErrorDiagnosis, true);
  assert.equal(baiyouCalls, 1);
  assert.equal(history['bot:baiyou'].length, 1);
  assert.match(history['bot:baiyou'][0].botRole, /@无限 异常诊断汇报（原退出码 1/);
  assert.doesNotMatch(history['bot:baiyou'][0].content, /⚠️ \*\*卡点提醒\*\*/);

  // Duplicate failed runId should not emit duplicate diagnosis callback
  const dupFailExit = await orchestrator.handleTaskCompletion({
    runId: 'fail_1',
    sourceBot: bots[1],
    result: { exitCode: 1, durationMs: 100, content: 'CLI process crashed: ECONNRESET' },
    handoffDepth: 0,
    chainId: 'c1',
  });
  assert.equal(dupFailExit.reason, 'duplicate_run');
  assert.equal(baiyouCalls, 1);
  assert.equal(history['bot:baiyou'].length, 1);

  // 2. Orchestrator self-completion is ignored
  const selfLoop = await orchestrator.handleTaskCompletion({
    runId: 'self_1',
    sourceBot: bots[0],
    result: { exitCode: 0, durationMs: 100, content: 'ok' },
    handoffDepth: 0,
    chainId: 'c1',
  });
  assert.equal(selfLoop.status, 'skipped');
  assert.equal(selfLoop.reason, 'orchestrator_self');

  // 3. Busy baiyou queues callback and drains once idle
  botRunStates.set('baiyou', { runId: 'chat_1', botId: 'baiyou' });
  const queued = await orchestrator.handleTaskCompletion({
    runId: 'ok_1',
    sourceBot: bots[1],
    result: { exitCode: 0, durationMs: 500, content: '[提测] queued' },
    handoffDepth: 0,
    chainId: 'c_queue',
  });
  assert.equal(queued.status, 'queued');
  assert.equal(orchestrator.getState().queueLength, 1);
  assert.equal(baiyouCalls, 1);

  // Duplicate runId is blocked
  const dupRun = await orchestrator.handleTaskCompletion({
    runId: 'ok_1',
    sourceBot: bots[1],
    result: { exitCode: 0, durationMs: 500, content: '[提测] dup' },
    handoffDepth: 0,
    chainId: 'c_queue',
  });
  assert.equal(dupRun.reason, 'duplicate_run');

  // Same (chainId, sourceBot, nextDepth) within cooldown is blocked
  const cooldownHit = await orchestrator.handleTaskCompletion({
    runId: 'ok_2',
    sourceBot: bots[1],
    result: { exitCode: 0, durationMs: 500, content: '[提测] rapid' },
    handoffDepth: 0,
    chainId: 'c_queue',
  });
  assert.equal(cooldownHit.reason, 'cooldown_active');

  // Release baiyou and drain queue
  botRunStates.delete('baiyou');
  const drained = await orchestrator.drainQueue();
  assert.equal(drained.length, 1);
  assert.equal(drained[0].status, 'completed_no_dispatch');
  assert.equal(baiyouCalls, 2);
  assert.equal(orchestrator.getState().queueLength, 0);

  // 4. Toggle off disables auto-handoff
  orchestrator.setEnabled(false);
  clock += 20_000;
  const disabledRes = await orchestrator.handleTaskCompletion({
    runId: 'ok_3',
    sourceBot: bots[1],
    result: { exitCode: 0, durationMs: 500, content: '[提测] disabled' },
    handoffDepth: 0,
    chainId: 'c_disabled',
  });
  assert.equal(disabledRes.status, 'disabled');
  assert.equal(baiyouCalls, 2);

  // 5. Callback prompt includes last-hop warning at depth === maxDepth
  const lastHopPrompt = buildOrchestratorCallbackPrompt({
    sourceBot: bots[1],
    orchestratorBot: bots[0],
    receiptContent: '[提测] final',
    durationMs: 1500,
    handoffDepth: 3,
    maxDepth: 3,
    chainId: 'c_warn',
  });
  assert.match(lastHopPrompt, /熔断提示/);
});

test('handoff orchestrator: extracts taskTitle into callback prompt and blocks same-bot self-loop re-dispatch', async () => {
  const bots = [
    { id: 'baiyou', name: '白游', handle: '白游', role: '总控', defaultEngine: 'agy' },
    { id: 'laojun', name: '老君', handle: '老君', role: '平台架构师', defaultEngine: 'agy' },
  ];
  const history = { 'bot:baiyou': [], 'channel:dev-qa-room': [] };
  const botRunStates = new Map();
  const launchedTasks = [];
  let capturedPrompt = '';
  let clock = 1_700_000_300_000;

  assert.equal(
    extractDispatchTaskTitle('【来自 白游 的自动派单】\n\n[派单 · 众生之门HTML报告托管]\n- 执行人：@老君'),
    '众生之门HTML报告托管'
  );

  const orchestrator = createHandoffOrchestrator({
    maxDepth: 3,
    listBots: () => bots,
    loadHistory: () => history,
    saveHistory: () => {},
    botRunStates,
    buildPromptForBot: (_bot, msg) => msg,
    runCliAgent: async ({ prompt }) => {
      capturedPrompt = prompt;
      return {
        exitCode: 0,
        durationMs: 400,
        content: [
          '**结论**：老君已完工。',
          '[派单 · 误复派同源角色]',
          '- 执行人：@老君',
          '- 目标：不应形成自环。',
        ].join('\n'),
      };
    },
    launchBackgroundBotTask: (opts) => {
      launchedTasks.push(opts);
      return { botId: opts.targetBot.id };
    },
    now: () => (clock += 1000),
  });

  const res = await orchestrator.handleTaskCompletion({
    runId: 'bg_laojun_1',
    sourceBot: bots[1],
    taskPrompt: '【来自 白游 的自动派单】\n\n[派单 · 众生之门HTML报告托管]\n- 执行人：@老君',
    result: { exitCode: 0, durationMs: 2500, content: '[派单回执] 已完成托管与卡片渲染。' },
    handoffDepth: 0,
    chainId: 'chain_laojun',
  });

  assert.match(capturedPrompt, /任务简称：众生之门HTML报告托管/);
  assert.match(capturedPrompt, /执行状态：已完成（exitCode 0）/);
  assert.equal(res.status, 'completed_no_dispatch');
  assert.deepEqual(res.skippedSelfLoop, ['老君']);
  assert.equal(launchedTasks.length, 0);
  assert.equal(history['bot:baiyou'].length, 1);
  assert.match(history['channel:dev-qa-room'].at(-1).botName, /防回环/);
});

test('reportLinks: normalizes /reports, /uploads, LAN/Tailscale URLs, and file:/// docs/reports paths into relative links and preview cards', () => {
  assert.deepEqual(normalizeReportUrl('/reports/canvas-3env-parity-report-20261208.html'), {
    url: '/reports/canvas-3env-parity-report-20261208.html',
    filename: 'canvas-3env-parity-report-20261208.html',
    badge: 'HTML 报告',
  });

  assert.deepEqual(normalizeReportUrl('http://100.64.0.2:3847/reports/canvas-3env-parity-report-20261208.html?v=2#top'), {
    url: '/reports/canvas-3env-parity-report-20261208.html?v=2#top',
    filename: 'canvas-3env-parity-report-20261208.html',
    badge: 'HTML 报告',
  });

  assert.deepEqual(normalizeReportUrl('file:///E:/多agent/docs/reports/canvas-3env-parity-report-20261208.html'), {
    url: '/reports/canvas-3env-parity-report-20261208.html',
    filename: 'canvas-3env-parity-report-20261208.html',
    badge: 'HTML 报告',
  });

  assert.deepEqual(normalizeReportUrl('E:\\多agent\\workbench\\.data\\uploads\\demo.html'), {
    url: '/uploads/demo.html',
    filename: 'demo.html',
    badge: '附件网页',
  });

  assert.deepEqual(normalizeReportUrl('E:\\多agent\\workbench\\.data\\reports\\local-fnos-p1-archive-fix-20261210.html'), {
    url: '/reports/local-fnos-p1-archive-fix-20261210.html',
    filename: 'local-fnos-p1-archive-fix-20261210.html',
    badge: 'HTML 报告',
  });

  // SPA fallback detection for iframe anti-recursion guard
  assert.equal(
    isWorkbenchSpaFallbackHtml('<!doctype html><html><head><title>众生之门 · 多 Agent 协作工作台</title><script type="module" src="/assets/index-Bt7yi7sS.js"></script></head><body><div id="root"></div></body></html>'),
    true
  );
  assert.equal(
    isWorkbenchSpaFallbackHtml('<!doctype html><html><head><title>本地与测试环境端缺陷根治结案报告</title></head><body><main><h1>结论</h1></main></body></html>'),
    false
  );

  // Reject path traversal & non-html files
  assert.equal(normalizeReportUrl('/reports/../secret.html'), null);
  assert.equal(normalizeReportUrl('file:///E:/多agent/docs/reports/notes.md'), null);

  const md = [
    '验收报告已生成：[三端差异核对报告](file:///E:/多agent/docs/reports/canvas-3env-parity-report-20261208.html)',
    '也可访问 `/uploads/preview.html`。',
    '```markdown',
    '[代码块内不改写](file:///E:/多agent/docs/reports/ignored.html)',
    '```',
  ].join('\n');

  const rewritten = rewriteReportLinksInMarkdown(md);
  assert.match(rewritten, /\[三端差异核对报告\]\(\/reports\/canvas-3env-parity-report-20261208\.html\)/);
  assert.match(rewritten, /\[代码块内不改写\]\(file:\/\/\/E:\/多agent\/docs\/reports\/ignored\.html\)/);

  const cards = extractReportLinks(md);
  assert.equal(cards.length, 2);
  assert.equal(cards[0].url, '/reports/canvas-3env-parity-report-20261208.html');
  assert.equal(cards[0].title, '三端差异核对报告');
  assert.equal(cards[0].badge, 'HTML 报告');
  assert.equal(cards[1].url, '/uploads/preview.html');
  assert.equal(cards[1].badge, '附件网页');
});

test('reportLinks: normalizes downloadable /reports documents (.md/.sql/.json/.csv/.txt) without affecting .html preview', () => {
  assert.deepEqual(normalizeDownloadableReportUrl('/reports/588-plan-b-and-ddl-request-20261210.md'), {
    url: '/reports/588-plan-b-and-ddl-request-20261210.md',
    downloadUrl: '/reports/588-plan-b-and-ddl-request-20261210.md?download=1',
    filename: '588-plan-b-and-ddl-request-20261210.md',
    ext: 'md',
  });

  assert.deepEqual(
    normalizeDownloadableReportUrl('file:///E:/多agent/docs/reports/ddl_patch.sql'),
    {
      url: '/reports/ddl_patch.sql',
      downloadUrl: '/reports/ddl_patch.sql?download=1',
      filename: 'ddl_patch.sql',
      ext: 'sql',
    }
  );

  assert.deepEqual(
    normalizeDownloadableReportUrl('http://100.64.0.2:3847/reports/export.csv?v=1'),
    {
      url: '/reports/export.csv?v=1',
      downloadUrl: '/reports/export.csv?v=1&download=1',
      filename: 'export.csv',
      ext: 'csv',
    }
  );

  // Must not intercept .html preview links or path traversal
  assert.equal(normalizeDownloadableReportUrl('/reports/demo.html'), null);
  assert.equal(normalizeDownloadableReportUrl('/reports/../secret.md'), null);
  assert.equal(normalizeDownloadableReportUrl('/reports/pic.png'), null);

  const md = [
    '[点击下载 588-plan-b-and-ddl-request-20261210.md](file:///E:/多agent/docs/reports/588-plan-b-and-ddl-request-20261210.md)',
    '[查看HTML报告](/reports/demo.html)',
  ].join('\n');
  const rewritten = rewriteReportLinksInMarkdown(md);
  assert.match(rewritten, /\[点击下载 588-plan-b-and-ddl-request-20261210\.md\]\(\/reports\/588-plan-b-and-ddl-request-20261210\.md\)/);
  assert.match(rewritten, /\[查看HTML报告\]\(\/reports\/demo\.html\)/);
  // extractReportLinks still only extracts .html preview cards
  assert.equal(extractReportLinks(md).length, 1);
  assert.equal(extractReportLinks(md)[0].url, '/reports/demo.html');
});

test('compactReceiptForCallback: keeps head conclusion, tail verdict, and report links from omitted middle', () => {
  const head = '**结论**：顶部核心简报，已完成全量排查。';
  const middleNoise = '中间详尽日志行。\n'.repeat(400);
  const middleLink = '详见报告：/reports/canvas-3env-parity-report-20261208.html 与 file:///E:/多agent/docs/reports/extra-audit.html\n';
  const tail = '**终局**：全部验证通过，等待白游裁决。';
  const hugeReceipt = `${head}\n${middleNoise}${middleLink}${middleNoise}${tail}`;

  const compacted = compactReceiptForCallback(hugeReceipt, 3600);
  assert.equal(compacted.length < 4000, true);
  assert.match(compacted, /顶部核心简报/);
  assert.match(compacted, /全部验证通过，等待白游裁决/);
  assert.match(compacted, /\/reports\/canvas-3env-parity-report-20261208\.html/);
  assert.match(compacted, /extra-audit\.html/);
  assert.match(compacted, /中间省略 \d+ 字/);
});

test('resolveDispatchAttachments: avoids false positives on ordinary "图" words while still forwarding explicit media references', () => {
  const uploadsDir = 'E:\\多agent\\workbench\\.data\\uploads';
  const staleCardImg = {
    id: 'att_old_card',
    name: 'member-card.png',
    url: '/uploads/1796781845462_7j8z_image.png',
    path: `${uploadsDir}\\1796781845462_7j8z_image.png`,
    mime: 'image/png',
    sizeKB: 180,
    isImage: true,
  };

  // User uploaded an image 2 turns ago, then switched to an unrelated topic
  const olderImageThread = [
    { role: 'user', content: '看看这张会员卡原图', attachments: [staleCardImg] },
    { role: 'assistant', botName: '白游', content: '收到，已安排设计。' },
    { role: 'user', content: '另外帮我优化工作台按钮样式' },
    { role: 'assistant', botName: '白游', content: '好的，准备派给老君。' },
  ];

  // False-positive guard: "外链图标 / 视图 / 企图 / 试图 / 布局图例" must NOT pull stale images
  for (const text of [
    '[派单] 将关键外链渲染为带按钮底色和外链图标的提醒按钮',
    '[派单] 优化列表视图与布局图例的展示间距',
    '[派单] 防止并发企图写入同一文件，避免试图覆盖运行态',
  ]) {
    const out = resolveDispatchAttachments({
      currentAttachments: [],
      recentThreadTurns: olderImageThread,
      taskPrompt: text,
      uploadsDir,
      existsSync: () => true,
    });
    assert.deepEqual(out, [], `should not inherit stale image for prompt: ${text}`);
  }

  // Positive match: explicit media terms ("参考图 / 原图 / 截图 / 色卡图 / screenshot / .png") MUST inherit
  for (const text of [
    '[派单] 请按上一轮参考图调整配色',
    '[派单] 对照老板发的原图逐项核对',
    '[派单] 根据报错截图排查接口问题',
    '[派单] 参考色卡图和配图样式完成改版',
    '[派单] Check screenshot and member-card.png before editing',
  ]) {
    const out = resolveDispatchAttachments({
      currentAttachments: [],
      recentThreadTurns: olderImageThread,
      taskPrompt: text,
      uploadsDir,
      existsSync: () => true,
    });
    assert.equal(out.length, 1, `should inherit image for prompt: ${text}`);
    assert.equal(out[0].path, staleCardImg.path);
  }

  // Explicit opt-out phrase must skip historical fallback even when the immediately previous turn had an image
  const prevTurnImageThread = [
    { role: 'user', content: '发了一张旧图', attachments: [staleCardImg] },
    { role: 'assistant', botName: '白游', content: '收到' },
  ];
  const optedOut = resolveDispatchAttachments({
    currentAttachments: [],
    recentThreadTurns: prevTurnImageThread,
    taskPrompt: '[派单] 修复排队逻辑（注：本单无需任何附件，请忽略系统可能自动透传的旧文件）',
    uploadsDir,
    existsSync: () => true,
  });
  assert.deepEqual(optedOut, []);
});

test('botExecutionQueue: serializes same-bot tasks FIFO, keeps different bots parallel, recovers from errors, and guards botRunStates deletion', async () => {
  const queue = createBotExecutionQueue();
  const botRunStates = new Map();
  const events = [];

  const defer = () => {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  };

  const t1 = defer();
  const t2 = defer();
  const t3 = defer();
  const otherBot = defer();

  const q1 = queue.enqueue(
    'laojun',
    async () => {
      events.push('laojun:1:start');
      botRunStates.set('laojun', { runId: 'run_1', botId: 'laojun' });
      await t1.promise;
      releaseBotRunState(botRunStates, 'laojun', 'run_1');
      events.push('laojun:1:end');
      return 'r1';
    },
    { runId: 'run_1', label: '单聊' }
  );

  // Second task for same bot must queue (position 1)
  const queuedPositions = [];
  const q2 = queue.enqueue(
    'laojun',
    async () => {
      events.push('laojun:2:start');
      botRunStates.set('laojun', { runId: 'run_2', botId: 'laojun' });
      // Stale release with wrong runId must NOT delete active run_2
      assert.equal(releaseBotRunState(botRunStates, 'laojun', 'run_1'), false);
      assert.equal(botRunStates.get('laojun')?.runId, 'run_2');
      await t2.promise;
      releaseBotRunState(botRunStates, 'laojun', 'run_2');
      events.push('laojun:2:end');
      throw new Error('simulated failure');
    },
    {
      runId: 'run_2',
      label: '自动派单',
      fromBot: '白游',
      onQueued: (pos) => queuedPositions.push(pos),
    }
  );

  // Third task for same bot must queue (position 2) and still run even if q2 rejects
  const q3 = queue.enqueue(
    'laojun',
    async () => {
      events.push('laojun:3:start');
      botRunStates.set('laojun', { runId: 'run_3', botId: 'laojun' });
      await t3.promise;
      releaseBotRunState(botRunStates, 'laojun', 'run_3');
      events.push('laojun:3:end');
      return 'r3';
    },
    {
      runId: 'run_3',
      label: '自动派单',
      fromBot: '白游',
      onQueued: (pos) => queuedPositions.push(pos),
    }
  );

  // Different bot must start immediately in parallel
  const qOther = queue.enqueue(
    'wuxian',
    async () => {
      events.push('wuxian:1:start');
      await otherBot.promise;
      events.push('wuxian:1:end');
      return 'w1';
    },
    { runId: 'run_w1', label: '自动派单' }
  );

  assert.equal(q1.queued, false);
  assert.equal(q2.queued, true);
  assert.equal(q2.position, 1);
  assert.equal(q3.queued, true);
  assert.equal(q3.position, 2);
  assert.deepEqual(queuedPositions, [1, 2]);
  assert.equal(qOther.queued, false);

  assert.deepEqual(queue.getQueuedCounts(), { laojun: 2 });
  assert.equal(queue.getQueueSummary().totalQueued, 2);
  assert.deepEqual(events, ['laojun:1:start', 'wuxian:1:start']);

  // Finish wuxian independently while laojun:1 is still running
  otherBot.resolve();
  assert.equal(await qOther.promise, 'w1');
  assert.deepEqual(events, ['laojun:1:start', 'wuxian:1:start', 'wuxian:1:end']);

  // Finish laojun:1 -> laojun:2 should start automatically
  t1.resolve();
  assert.equal(await q1.promise, 'r1');
  assert.deepEqual(queue.getQueuedCounts(), { laojun: 1 });
  assert.deepEqual(events, ['laojun:1:start', 'wuxian:1:start', 'wuxian:1:end', 'laojun:1:end', 'laojun:2:start']);

  // Reject laojun:2 -> queue must still advance to laojun:3
  t2.resolve();
  await assert.rejects(q2.promise, /simulated failure/);
  assert.deepEqual(queue.getQueuedCounts(), {});
  assert.deepEqual(events, [
    'laojun:1:start',
    'wuxian:1:start',
    'wuxian:1:end',
    'laojun:1:end',
    'laojun:2:start',
    'laojun:2:end',
    'laojun:3:start',
  ]);

  t3.resolve();
  assert.equal(await q3.promise, 'r3');
  assert.equal(queue.isBusy('laojun'), false);
  assert.equal(botRunStates.has('laojun'), false);
  assert.equal(queue.getQueueSummary().totalQueued, 0);
});

test('handoff orchestrator: non-zero exit wakes @白游 with error context & falls back only if @白游 fails', async () => {
  const bots = [
    { id: 'baiyou', name: '白游', handle: '白游', role: '总控', defaultEngine: 'agy' },
    { id: 'luye', name: '鹿野', handle: '鹿野', role: '测试', defaultEngine: 'agy' },
  ];
  const history = { 'channel:dev-qa-room': [], 'bot:baiyou': [] };
  const botRunStates = new Map();
  const capturedPrompts = [];
  const launchedTasks = [];
  let mode = 'diagnose_and_report';
  let clock = 1_700_000_500_000;

  const orchestrator = createHandoffOrchestrator({
    maxDepth: 3,
    cooldownMs: 10_000,
    listBots: () => bots,
    loadHistory: () => history,
    saveHistory: () => {},
    botRunStates,
    buildPromptForBot: (_bot, msg) => msg,
    runCliAgent: async ({ prompt }) => {
      capturedPrompts.push(prompt);
      if (mode === 'diagnose_and_report') {
        return {
          exitCode: 0,
          durationMs: 1200,
          content: '**问题原因**：鹿野全量验收耗时超过 15 分钟触发超时（exitCode 3）。\n**大致解决方案**：拆分为两段验证。\n**需用户决策**：请确认是否先验收核心下单页。',
        };
      }
      if (mode === 'diagnose_and_redispatch') {
        return {
          exitCode: 0,
          durationMs: 800,
          content:
            '已定位原因并缩小范围重派。\n\n<details><summary>展开详情</summary>\n\n[派单 · 仅验收核心下单页]\n- 执行人：@鹿野\n- 目标：仅验收下单页。\n\n</details>',
        };
      }
      return {
        exitCode: 1,
        durationMs: 400,
        content: 'agy upstream 503 service unavailable',
      };
    },
    launchBackgroundBotTask: (opts) => {
      launchedTasks.push(opts);
      return { botId: opts.targetBot.id, chainId: opts.chainId };
    },
    now: () => (clock += 1000),
  });

  // Case 1: Sub-agent timeout (exitCode 3) -> wakes @白游 with full context (role, chainId, exitCode, duration, tailLogs)
  const diagRes = await orchestrator.handleTaskCompletion({
    runId: 'luye_timeout_1',
    sourceBot: bots[1],
    result: { exitCode: 3, durationMs: 901_000, content: 'Process timed out after 15m' },
    tailLogs: [
      { stream: 'stdout', text: 'Checking page 3/5...\n' },
      { stream: 'stderr', text: 'TimeoutError: print-timeout reached\n' },
    ],
    taskPrompt: '[派单 · 全量回归验收]\n- 执行人：@鹿野',
    handoffDepth: 0,
    chainId: 'chain_timeout_1',
  });
  assert.equal(diagRes.status, 'completed_no_dispatch');
  assert.equal(diagRes.isErrorDiagnosis, true);
  assert.equal(capturedPrompts.length, 1);
  assert.match(capturedPrompts[0], /异常诊断回调/);
  assert.match(capturedPrompts[0], /@鹿野/);
  assert.match(capturedPrompts[0], /chain_timeout_1/);
  assert.match(capturedPrompts[0], /退出码：3/);
  assert.match(capturedPrompts[0], /15m01s/);
  assert.match(capturedPrompts[0], /TimeoutError: print-timeout reached/);
  assert.match(capturedPrompts[0], /问题原因/);
  assert.match(capturedPrompts[0], /大致解决方案/);
  assert.match(capturedPrompts[0], /需用户决策或协助项/);

  assert.equal(history['bot:baiyou'].length, 1);
  assert.match(history['bot:baiyou'][0].botRole, /@鹿野 异常诊断汇报（原退出码 3/);
  assert.match(history['bot:baiyou'][0].content, /问题原因/);
  assert.doesNotMatch(history['bot:baiyou'][0].content, /异常诊断降级告警/);
  assert.equal(history['channel:dev-qa-room'].length, 1);
  assert.match(history['channel:dev-qa-room'][0].botName, /白游 · 异常诊断调度/);

  // Case 2: @白游 diagnosis decides to re-dispatch narrower task to same bot (@鹿野) -> allowed (not blocked as self-loop)
  mode = 'diagnose_and_redispatch';
  const redispatchRes = await orchestrator.handleTaskCompletion({
    runId: 'luye_timeout_2',
    sourceBot: bots[1],
    result: { exitCode: 3, durationMs: 902_000, content: 'Timed out again' },
    handoffDepth: 0,
    chainId: 'chain_timeout_2',
  });
  assert.equal(redispatchRes.status, 'dispatched');
  assert.equal(redispatchRes.isErrorDiagnosis, true);
  assert.equal(launchedTasks.length, 1);
  assert.equal(launchedTasks[0].targetBot.id, 'luye');

  // Case 3: Waking @白游 itself fails -> falls back to readable system alert with exitCode, duration & tail logs
  mode = 'baiyou_fail';
  const fallbackRes = await orchestrator.handleTaskCompletion({
    runId: 'luye_crash_3',
    sourceBot: bots[1],
    result: { exitCode: 3, durationMs: 905_000, content: 'Timed out during browser capture' },
    tailLogs: [{ stream: 'stderr', text: 'Fatal: browser target closed\n' }],
    handoffDepth: 0,
    chainId: 'chain_timeout_3',
  });
  assert.equal(fallbackRes.status, 'callback_failed');
  assert.equal(fallbackRes.isErrorDiagnosis, true);
  assert.equal(fallbackRes.fallbackAlertSent, true);
  const lastDm = history['bot:baiyou'].at(-1);
  assert.match(lastDm.botRole, /卡点提醒 · @鹿野 异常退出（退出码 3 · 耗时 15m05s/);
  assert.match(lastDm.content, /异常诊断降级告警/);
  assert.match(lastDm.content, /退出码 `3`/);
  assert.match(lastDm.content, /15m05s/);
  assert.match(lastDm.content, /agy upstream 503/);
  assert.match(lastDm.content, /browser target closed/);
});

test('runPersistence + recovery: resumes running & queued tasks in order after restart and injects recovery prompt', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-resume-1-'));
  const runsFile = path.join(tmpDir, 'active-runs.json');
  let clock = 1_700_000_000_000;
  const now = () => (clock += 100);

  try {
    // Process #1: persist one running task and one queued task, then "crash/restart" without removing them
    const storeBeforeRestart = createRunPersistenceStore({ filePath: runsFile, now });
    storeBeforeRestart.upsertRun({
      runId: 'run_chat_1',
      kind: 'chat',
      status: 'queued',
      botId: 'wuxian',
      botName: '无限',
      threadKey: 'bot:wuxian',
      targetType: 'bot',
      targetId: 'wuxian',
      message: '请继续完善接口单测',
      createdAt: 1_700_000_001_000,
    });
    storeBeforeRestart.markRunning('run_chat_1');

    storeBeforeRestart.upsertRun({
      runId: 'run_chat_2',
      kind: 'chat',
      status: 'queued',
      botId: 'wuxian',
      botName: '无限',
      threadKey: 'bot:wuxian',
      targetType: 'bot',
      targetId: 'wuxian',
      message: '完成后顺便跑一下 lint',
      createdAt: 1_700_000_002_000,
    });

    assert.equal(storeBeforeRestart.listRuns().length, 2);

    // Process #2: fresh store & coordinator after restart
    const storeAfterRestart = createRunPersistenceStore({ filePath: runsFile, now });
    const history = { 'bot:wuxian': [] };
    const queue = createBotExecutionQueue({ now });
    const executed = [];

    const coordinator = createStartupRecoveryCoordinator({
      runPersistenceStore: storeAfterRestart,
      listBots: () => BOTS,
      loadHistory: () => history,
      saveHistory: (h) => Object.assign(history, h),
      resumeChatTask: (run, { maxResumeAttempts }) =>
        queue.enqueue(run.botId, async () => {
          storeAfterRestart.markRunning(run.runId);
          const promptWithPrefix = `${buildResumePromptPrefix({
            resumeAttempt: run.resumeAttempts,
            maxResumeAttempts,
            previousStatus: run.previousStatus,
            interruptedAt: run.createdAt,
          })}${run.message}`;
          executed.push({
            runId: run.runId,
            previousStatus: run.previousStatus,
            resumeAttempts: run.resumeAttempts,
            prompt: promptWithPrefix,
          });
          storeAfterRestart.removeRun(run.runId);
        }).promise,
      now,
    });

    const summary = await coordinator.recoverOnStartup();
    await summary.waitForAll();

    assert.equal(summary.resumableCount, 2);
    assert.deepEqual(summary.resumedRunIds, ['run_chat_1', 'run_chat_2']);
    assert.deepEqual(
      executed.map((e) => [e.runId, e.previousStatus, e.resumeAttempts]),
      [
        ['run_chat_1', 'running', 1],
        ['run_chat_2', 'queued', 1],
      ]
    );
    assert.match(executed[0].prompt, /服务重启自动续跑（第 1\/2 次恢复）/);
    assert.match(executed[0].prompt, /请先检查磁盘已有修改/);
    assert.match(executed[1].prompt, /此前处于「排队中」状态/);

    // Original thread received lightweight system resume notices
    assert.equal(history['bot:wuxian'].length, 2);
    assert.match(history['bot:wuxian'][0].content, /检测到 3847 服务重启/);
    assert.match(history['bot:wuxian'][0].content, /原状态：执行中/);
    assert.match(history['bot:wuxian'][1].content, /原状态：排队中/);

    // Persisted file is clean after resumed tasks complete
    assert.equal(storeAfterRestart.listRuns().length, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('runPersistence + recovery: completed, manually cancelled, and expired tasks do not resume on restart', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-resume-2-'));
  const runsFile = path.join(tmpDir, 'active-runs.json');
  const baseTime = 1_700_010_000_000;

  try {
    const store = createRunPersistenceStore({
      filePath: runsFile,
      now: () => baseTime,
      resumeWindowMs: 2 * 60 * 60 * 1000,
    });

    // 1. Completed task -> removed before restart
    store.upsertRun({
      runId: 'run_done',
      kind: 'chat',
      botId: 'wuxian',
      threadKey: 'bot:wuxian',
      message: '已完成任务',
      createdAt: baseTime - 5_000,
    });
    store.removeRun('run_done');

    // 2. Manually cancelled queued multi-bot run -> removed via cancelQueued + removeByRunOrParent
    const queue = createBotExecutionQueue({ now: () => baseTime });
    let releaseFirst;
    const firstGate = new Promise((resolve) => {
      releaseFirst = resolve;
    });
    const first = queue.enqueue('wuxian', async () => {
      await firstGate;
      return 'ok';
    }, { runId: 'run_blocker' });

    let cancelledQueuedRan = false;
    const second = queue.enqueue('wuxian', async () => {
      cancelledQueuedRan = true;
      return 'should-not-run';
    }, { runId: 'run_cancel_group_wuxian' });

    store.upsertRun({
      runId: 'run_cancel_group_wuxian',
      parentRunId: 'run_cancel_group',
      kind: 'chat',
      status: 'queued',
      botId: 'wuxian',
      threadKey: 'channel:dev-qa-room',
      message: '被人工取消的任务',
      createdAt: baseTime - 3_000,
    });

    const cancelledIds = queue.cancelQueued('run_cancel_group');
    assert.deepEqual(cancelledIds, ['run_cancel_group_wuxian']);
    const removed = store.removeByRunOrParent('run_cancel_group');
    assert.equal(removed.length, 1);
    const secondRes = await second.promise;
    assert.equal(secondRes.cancelled, true);
    releaseFirst();
    await first.promise;
    assert.equal(cancelledQueuedRan, false);

    // 3. Cancelled flag persisted on disk + 4. Expired task (> 2 hours)
    store.upsertRun({
      runId: 'run_cancelled_flag',
      kind: 'chat',
      botId: 'luye',
      threadKey: 'bot:luye',
      message: '已标记取消',
      cancelled: true,
      createdAt: baseTime - 1_000,
    });
    store.upsertRun({
      runId: 'run_expired_old',
      kind: 'chat',
      botId: 'luye',
      threadKey: 'bot:luye',
      message: '3小时前的旧任务',
      createdAt: baseTime - 3 * 60 * 60 * 1000,
    });

    // Simulate restart
    const restartedStore = createRunPersistenceStore({
      filePath: runsFile,
      now: () => baseTime,
      resumeWindowMs: 2 * 60 * 60 * 1000,
    });
    const history = {};
    const resumed = [];
    const coordinator = createStartupRecoveryCoordinator({
      runPersistenceStore: restartedStore,
      listBots: () => BOTS,
      loadHistory: () => history,
      saveHistory: (h) => Object.assign(history, h),
      resumeChatTask: (run) => resumed.push(run.runId),
      now: () => baseTime,
    });

    const summary = await coordinator.recoverOnStartup();
    await summary.waitForAll();

    assert.equal(summary.resumableCount, 0);
    assert.equal(summary.cancelledCount, 1);
    assert.equal(summary.expiredCount, 1);
    assert.deepEqual(resumed, []);
    assert.equal(restartedStore.listRuns().length, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('runPersistence + recovery: circuit-breaks tasks exceeding maxResumeAttempts and alerts @白游 via error diagnosis', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-resume-3-'));
  const runsFile = path.join(tmpDir, 'active-runs.json');
  let clock = 1_700_020_000_000;
  const now = () => (clock += 100);

  try {
    const store = createRunPersistenceStore({
      filePath: runsFile,
      now,
      maxResumeAttempts: DEFAULT_MAX_RESUME_ATTEMPTS,
    });

    // Sub-bot task already resumed 2/2 times and got interrupted again -> must circuit break & wake @白游
    store.upsertRun({
      runId: 'bg_looping_wuxian',
      kind: 'dispatch',
      status: 'running',
      botId: 'wuxian',
      botName: '无限',
      threadKey: 'bot:wuxian',
      sourceBotId: 'baiyou',
      sourceBotName: '白游',
      message: '[派单 · 修复顽固任务]\n- 执行人：@无限\n- 目标：修复崩溃。',
      chainId: 'chain_fuse_loop',
      chainHop: 0,
      resumeAttempts: 2,
      createdAt: clock - 10_000,
    });

    // Orchestrator self task also exhausted -> must write direct fallback alert without self-looping
    store.upsertRun({
      runId: 'run_looping_baiyou',
      kind: 'chat',
      status: 'running',
      botId: 'baiyou',
      botName: '白游',
      threadKey: 'bot:baiyou',
      message: '白游自身超限任务',
      resumeAttempts: 2,
      createdAt: clock - 8_000,
    });

    const history = { 'bot:baiyou': [], 'channel:dev-qa-room': [] };
    const botRunStates = new Map();
    const capturedPrompts = [];
    const orchestrator = createHandoffOrchestrator({
      listBots: () => BOTS,
      loadHistory: () => history,
      saveHistory: (h) => Object.assign(history, h),
      botRunStates,
      buildPromptForBot: (_bot, msg) => msg,
      runCliAgent: async ({ prompt }) => {
        capturedPrompts.push(prompt);
        return {
          exitCode: 0,
          durationMs: 1200,
          content: '**问题原因**：@无限 连续两次续跑均被重启打断，已触发熔断。\n**大致解决方案**：排查任务是否导致服务重启。\n**需用户决策**：请确认是否手工介入。',
        };
      },
      launchBackgroundBotTask: () => {
        throw new Error('should not dispatch on circuit break diagnosis');
      },
      now,
    });

    const restartedStore = createRunPersistenceStore({
      filePath: runsFile,
      now,
      maxResumeAttempts: DEFAULT_MAX_RESUME_ATTEMPTS,
    });
    const resumed = [];
    const coordinator = createStartupRecoveryCoordinator({
      runPersistenceStore: restartedStore,
      listBots: () => BOTS,
      loadHistory: () => history,
      saveHistory: (h) => Object.assign(history, h),
      resumeDispatchTask: (run) => resumed.push(run.runId),
      resumeChatTask: (run) => resumed.push(run.runId),
      handoffOrchestrator: orchestrator,
      now,
    });

    const summary = await coordinator.recoverOnStartup();
    await summary.waitForAll();

    assert.equal(summary.resumableCount, 0);
    assert.equal(summary.exhaustedCount, 2);
    assert.deepEqual(resumed, []);
    assert.equal(restartedStore.listRuns().length, 0);

    // @白游 was woken up for @无限's exhausted run
    assert.equal(capturedPrompts.length, 1);
    assert.match(capturedPrompts[0], /异常诊断回调/);
    assert.match(capturedPrompts[0], /重启自动续跑熔断/);
    assert.match(capturedPrompts[0], /chain_fuse_loop/);

    // Both @白游 diagnosis report and self-exhausted fallback alert were recorded
    assert.ok(history['bot:baiyou'].some((m) => /@无限 异常诊断汇报/.test(m.botRole)));
    assert.ok(history['bot:baiyou'].some((m) => /重启续跑熔断告警/.test(m.content)));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('runPersistence + recovery: preserves dispatch receipt, chainId/chainHop callback, and handoff_callback resume', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-resume-4-'));
  const runsFile = path.join(tmpDir, 'active-runs.json');
  let clock = 1_700_030_000_000;
  const now = () => (clock += 100);

  try {
    const store = createRunPersistenceStore({ filePath: runsFile, now });
    // Interrupted dispatch task at chainHop=1
    store.upsertRun({
      runId: 'bg_wuxian_chain1',
      kind: 'dispatch',
      status: 'running',
      botId: 'wuxian',
      botName: '无限',
      threadKey: 'bot:wuxian',
      sourceBotId: 'baiyou',
      sourceBotName: '白游',
      message: '[派单 · 修复 线上环境 接口]\n- 执行人：@无限\n- 目标：修复保存接口。',
      userMsgId: 'msg_orig_disp_1',
      chainId: 'chain_keep_99',
      chainHop: 1,
      resumeAttempts: 0,
      createdAt: clock - 5_000,
    });

    const history = {
      'bot:wuxian': [{ id: 'msg_orig_disp_1', role: 'user', fromBot: '白游', content: '[派单 · 修复 线上环境 接口]' }],
      'bot:baiyou': [],
      'channel:dev-qa-room': [],
    };
    const botRunStates = new Map();
    const queue = createBotExecutionQueue({ now });
    const launchedNext = [];
    const callbackPrompts = [];

    const restartedStore = createRunPersistenceStore({ filePath: runsFile, now });
    const orchestrator = createHandoffOrchestrator({
      listBots: () => BOTS,
      loadHistory: () => history,
      saveHistory: (h) => Object.assign(history, h),
      botRunStates,
      botExecutionQueue: queue,
      runPersistenceStore: restartedStore,
      buildPromptForBot: (_bot, msg) => msg,
      runCliAgent: async ({ prompt }) => {
        callbackPrompts.push(prompt);
        return {
          exitCode: 0,
          durationMs: 900,
          content: '**结论**：已收到提测，转交验收。\n\n[派单 · 验收 线上环境 接口]\n- 执行人：@鹿野\n- 目标：验收保存接口。',
        };
      },
      launchBackgroundBotTask: (task) => {
        launchedNext.push(task);
        return { botId: task.targetBot.id, chainId: task.chainId, handoffDepth: task.handoffDepth };
      },
      now,
    });

    const coordinator = createStartupRecoveryCoordinator({
      runPersistenceStore: restartedStore,
      listBots: () => BOTS,
      loadHistory: () => history,
      saveHistory: (h) => Object.assign(history, h),
      resumeDispatchTask: (run) =>
        queue.enqueue(run.botId, async () => {
          restartedStore.markRunning(run.runId);
          // Write completion receipt to target thread and war room (without duplicating original dispatch bubble)
          history['bot:wuxian'].push({
            id: `msg_${now()}_wuxian`,
            role: 'assistant',
            botId: 'wuxian',
            botName: '无限',
            content: '[提测] 已承接磁盘改动完成修复。',
          });
          history['channel:dev-qa-room'].push({
            id: `msg_${now()}_wr_receipt`,
            role: 'assistant',
            botId: 'wuxian',
            botName: '无限 · 派单回执',
            content: '[提测] 已承接磁盘改动完成修复。',
          });
          await orchestrator.handleTaskCompletion({
            runId: run.runId,
            sourceBot: BOTS[1],
            result: { exitCode: 0, content: '[提测] 已承接磁盘改动完成修复。', durationMs: 2500 },
            taskPrompt: run.message,
            handoffDepth: run.chainHop,
            chainId: run.chainId,
          });
          restartedStore.removeRun(run.runId);
        }).promise,
      resumeHandoffCallback: (run, opts) => orchestrator.resumeCallbackItem(run, opts),
      handoffOrchestrator: orchestrator,
      now,
    });

    const summary = await coordinator.recoverOnStartup();
    await summary.waitForAll();

    // 1. Original dispatch bubble was NOT duplicated; thread has orig + resume notice + receipt
    assert.equal(history['bot:wuxian'].filter((m) => m.role === 'user').length, 1);
    assert.ok(history['channel:dev-qa-room'].some((m) => m.botName === '无限 · 派单回执'));

    // 2. Callback to @白游 preserved chainId and incremented chainHop (1 -> 2/60)
    assert.equal(callbackPrompts.length, 1);
    assert.match(callbackPrompts[0], new RegExp(`第 2/${DEFAULT_MAX_HANDOFF_DEPTH} 跳`));
    assert.match(callbackPrompts[0], /chain_keep_99/);

    // 3. @白游 dispatched next hop to @鹿野 with preserved chainId & handoffDepth=2
    assert.equal(launchedNext.length, 1);
    assert.equal(launchedNext[0].targetBot.id, 'luye');
    assert.equal(launchedNext[0].chainId, 'chain_keep_99');
    assert.equal(launchedNext[0].handoffDepth, 2);

    // 4. Also verify interrupted handoff_callback resumes directly after restart
    restartedStore.upsertRun({
      runId: 'handoff_interrupted_1',
      kind: 'handoff_callback',
      status: 'running',
      botId: 'baiyou',
      botName: '白游',
      threadKey: 'bot:baiyou',
      sourceBotId: 'wuxian',
      sourceBotName: '无限',
      chainId: 'chain_cb_resume',
      chainHop: 2,
      handoffPayload: {
        sourceRunId: 'bg_src_2',
        sourceBot: BOTS[1],
        result: { exitCode: 0, content: '[提测] 二次修复完毕', durationMs: 1800 },
        tailLogs: [],
        taskTitle: '二次修复',
        isErrorDiagnosis: false,
        nextDepth: 2,
      },
      resumeAttempts: 0,
      createdAt: clock - 2_000,
    });

    const summary2 = await coordinator.recoverOnStartup();
    await summary2.waitForAll();
    assert.equal(summary2.resumableCount, 1);
    assert.equal(callbackPrompts.length, 2);
    assert.match(callbackPrompts[1], /服务重启自动续跑（第 1\/2 次恢复）/);
    assert.match(callbackPrompts[1], /chain_cb_resume/);
    assert.equal(launchedNext.length, 2);
    assert.equal(launchedNext[1].chainId, 'chain_cb_resume');
    assert.equal(restartedStore.listRuns().length, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('handoff orchestrator: default maxDepth=60 allows 60 hops and grants +1 terminal [验收 · PASS] report exemption without downstream dispatch', async () => {
  assert.equal(DEFAULT_MAX_HANDOFF_DEPTH, 60);
  assert.equal(DEFAULT_TERMINAL_PASS_BONUS_HOPS, 1);

  assert.equal(hasTerminalPassMarker('[验收 · PASS] 全链路核验通过'), true);
  assert.equal(hasTerminalPassMarker('[验收·PASS] 零报错'), true);
  assert.equal(hasTerminalPassMarker('[终局 · PASS] 已完成'), true);
  assert.equal(hasTerminalPassMarker('[验收 · FAIL] 仍有缺陷'), false);
  assert.equal(hasTerminalPassMarker('模板含 [验收 · PASS] 但结论为 [验收 · FAIL]'), false);
  assert.equal(hasTerminalPassMarker('普通回执不包含通过标记'), false);

  const bots = [
    { id: 'baiyou', name: '白游', handle: '白游', role: '总控', defaultEngine: 'agy' },
    { id: 'wuxian', name: '无限', handle: '无限', role: '开发', defaultEngine: 'codex' },
    { id: 'luye', name: '鹿野', handle: '鹿野', role: '测试', defaultEngine: 'agy' },
  ];
  const history = { 'channel:dev-qa-room': [], 'bot:baiyou': [] };
  const botRunStates = new Map();
  const launchedTasks = [];
  const capturedPrompts = [];
  let baiyouCalls = 0;
  let clock = 1_700_040_000_000;

  const orchestrator = createHandoffOrchestrator({
    listBots: () => bots,
    loadHistory: () => history,
    saveHistory: () => {},
    botRunStates,
    buildPromptForBot: (_bot, msg) => msg,
    runCliAgent: async ({ prompt }) => {
      capturedPrompts.push(prompt);
      baiyouCalls += 1;
      // Even if @白游 accidentally outputs a [派单] block on the terminal exemption hop, it must be blocked
      const nextTarget = baiyouCalls % 2 === 1 ? '@鹿野' : '@无限';
      return {
        exitCode: 0,
        durationMs: 600,
        content: [
          `**结论**：第 ${baiyouCalls} 轮裁决完成。`,
          '',
          `[派单 · 第${baiyouCalls}轮接力]`,
          `- 执行人：${nextTarget}`,
          '- 目标：继续推进。',
        ].join('\n'),
      };
    },
    launchBackgroundBotTask: (opts) => {
      launchedTasks.push(opts);
      return { botId: opts.targetBot.id, handoffDepth: opts.handoffDepth, chainId: opts.chainId };
    },
    now: () => (clock += 1000),
  });

  assert.equal(orchestrator.getState().maxDepth, 60);
  assert.equal(orchestrator.getState().terminalPassBonusHops, 1);

  // Hops 1..60 succeed normally under default maxDepth=60
  for (let hop = 0; hop < 60; hop += 1) {
    const isWuxian = hop % 2 === 0;
    const res = await orchestrator.handleTaskCompletion({
      runId: `hop60_${hop}`,
      sourceBot: isWuxian ? bots[1] : bots[2],
      result: { exitCode: 0, durationMs: 1000, content: isWuxian ? `[提测] v${hop}` : `[验收 · FAIL] bug ${hop}` },
      handoffDepth: hop,
      chainId: 'chain_depth60',
    });
    assert.equal(res.status, 'dispatched');
    assert.equal(res.handoffDepth, hop + 1);
  }
  assert.equal(baiyouCalls, 60);
  assert.equal(launchedTasks.length, 60);

  // Hop 61 with [验收 · FAIL] -> must circuit-break (no exemption)
  const failAt61 = await orchestrator.handleTaskCompletion({
    runId: 'hop61_fail',
    sourceBot: bots[2],
    result: { exitCode: 0, durationMs: 1000, content: '[验收 · FAIL] 第 61 跳仍未通过' },
    handoffDepth: 60,
    chainId: 'chain_depth60_fail',
  });
  assert.equal(failAt61.status, 'circuit_broken');
  assert.equal(failAt61.maxDepth, 60);
  assert.equal(baiyouCalls, 60);

  // Hop 61 with [验收 · PASS] -> granted +1 terminal exemption hop for @白游 report, downstream [派单] strictly suppressed
  const passAt61 = await orchestrator.handleTaskCompletion({
    runId: 'hop61_pass',
    sourceBot: bots[2],
    result: { exitCode: 0, durationMs: 1200, content: '[验收 · PASS] 全部缺陷已修复，核验通过！' },
    handoffDepth: 60,
    chainId: 'chain_depth60_pass',
  });
  assert.equal(passAt61.status, 'completed_no_dispatch');
  assert.equal(passAt61.terminalExemption, true);
  assert.equal(passAt61.handoffDepth, 61);
  assert.deepEqual(passAt61.suppressedDispatches, ['鹿野']);
  assert.equal(baiyouCalls, 61);
  assert.equal(launchedTasks.length, 60);
  assert.match(capturedPrompts.at(-1), /终局汇报豁免跳（第 61\/60 跳 \+1）/);
  assert.match(capturedPrompts.at(-1), /严禁派生任何下游/);
  assert.match(history['bot:baiyou'].at(-1).botRole, /终局验收通过汇报（豁免跳/);
  assert.match(history['channel:dev-qa-room'].at(-1).botName, /终局豁免防循环/);

  // Hop 62 even with [验收 · PASS] -> strictly circuit-broken (exemption is only +1 hop)
  const passAt62 = await orchestrator.handleTaskCompletion({
    runId: 'hop62_pass',
    sourceBot: bots[2],
    result: { exitCode: 0, durationMs: 1000, content: '[验收 · PASS] 超出豁免跳数' },
    handoffDepth: 61,
    chainId: 'chain_depth60_over',
  });
  assert.equal(passAt62.status, 'circuit_broken');
  assert.equal(baiyouCalls, 61);

  // Hop 61 with non-zero exitCode even if text contains [验收 · PASS] -> circuit-broken with fallback alert
  const errAt61 = await orchestrator.handleTaskCompletion({
    runId: 'hop61_err',
    sourceBot: bots[2],
    result: { exitCode: 1, durationMs: 1000, content: '[验收 · PASS] 但进程崩溃' },
    handoffDepth: 60,
    chainId: 'chain_depth60_err',
  });
  assert.equal(errAt61.status, 'circuit_broken');
  assert.equal(errAt61.isErrorDiagnosis, true);
  assert.equal(baiyouCalls, 61);
});
