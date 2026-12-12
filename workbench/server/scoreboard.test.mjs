import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createScoreboardStore,
  extractTaskTitleFromPrompt,
  getScoreTier,
  SCOREBOARD_BASE_SCORE,
  SCOREBOARD_RECOVERY_BONUS,
} from './scoreboard.mjs';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-scoreboard-'));
}

test('scoreboardStore: initializes default 2026-12-09 incidents and computes scores/tiers', () => {
  const dir = makeTempDir();
  const filePath = path.join(dir, 'scoreboard.json');
  const store = createScoreboardStore({ filePath });

  const snapshot = store.buildSnapshot({
    bots: [
      { id: 'baiyou', name: '白游', role: '总控', group: '调度', avatar: '白' },
      { id: 'kali', name: '卡里', role: '业务', group: '审核', avatar: '卡' },
      { id: 'wuxian', name: '无限', role: '开发', group: '工程', avatar: '无' },
      { id: 'luye', name: '鹿野', role: '测试', group: '验收', avatar: '鹿' },
      { id: 'laojun', name: '老君', role: '架构', group: '平台', avatar: '老' },
    ],
  });

  assert.equal(fs.existsSync(filePath), true);
  assert.equal(snapshot.members.length, 4);
  assert.deepEqual(
    snapshot.members.map((m) => m.botId),
    ['kali', 'wuxian', 'luye', 'laojun']
  );

  const byId = Object.fromEntries(snapshot.members.map((m) => [m.botId, m]));
  assert.equal(byId.baiyou, undefined);
  assert.equal(byId.wuxian.score, SCOREBOARD_BASE_SCORE - 10);
  assert.equal(byId.wuxian.openIncidentCount, 1);
  assert.equal(byId.luye.score, SCOREBOARD_BASE_SCORE - 10);
  assert.equal(byId.luye.openIncidentCount, 1);
  assert.equal(byId.kali.score, SCOREBOARD_BASE_SCORE);
  assert.equal(byId.laojun.score, SCOREBOARD_BASE_SCORE);

  // Historical baiyou incidents remain compatible in storage but are excluded from snapshot output & summary
  assert.equal(snapshot.incidents.some((inc) => inc.botId === 'baiyou'), false);
  assert.equal(snapshot.summary.averageScore, 95);
  assert.equal(snapshot.summary.totalIncidents, 2);
  assert.equal(snapshot.summary.openIncidents, 2);

  assert.equal(getScoreTier(95), 'green');
  assert.equal(getScoreTier(90), 'green');
  assert.equal(getScoreTier(89), 'amber');
  assert.equal(getScoreTier(75), 'amber');
  assert.equal(getScoreTier(74), 'red');

  fs.rmSync(dir, { recursive: true, force: true });
});

test('scoreboardStore: adds incident, marks resolved (+2 recovery), and reopens cleanly', () => {
  const dir = makeTempDir();
  const filePath = path.join(dir, 'scoreboard.json');
  const store = createScoreboardStore({ filePath });

  const created = store.addIncident({
    botId: 'kali',
    severity: 'P1',
    title: '遗漏边缘运营场景',
    description: '未核对平台A预售商品库存规则',
    rootCause: '缺少预售类目检查项',
  });
  assert.equal(created.penalty, -5);
  assert.equal(created.status, 'open');

  let snap = store.buildSnapshot();
  let kali = snap.members.find((m) => m.botId === 'kali');
  assert.equal(kali.score, 95);
  assert.equal(kali.openIncidentCount, 1);

  const resolved = store.updateIncident(created.id, {
    status: 'resolved',
    reviewNote: '已补充预售核查清单至 MEMORY.md',
  });
  assert.equal(resolved.status, 'resolved');
  assert.equal(resolved.recoveryPoints, 2);

  snap = store.buildSnapshot();
  kali = snap.members.find((m) => m.botId === 'kali');
  assert.equal(kali.score, 97);
  assert.equal(kali.openIncidentCount, 0);

  const reopened = store.updateIncident(created.id, { status: 'open' });
  assert.equal(reopened.status, 'open');
  assert.equal(reopened.recoveryPoints, 0);

  snap = store.buildSnapshot();
  kali = snap.members.find((m) => m.botId === 'kali');
  assert.equal(kali.score, 95);

  fs.rmSync(dir, { recursive: true, force: true });
});

test('scoreboardStore: aggregates history.json and real-time taskRuns without double counting', () => {
  const dir = makeTempDir();
  const filePath = path.join(dir, 'scoreboard.json');
  const historyPath = path.join(dir, 'history.json');

  const finishIso = '2026-12-09T06:40:00.000Z';
  fs.writeFileSync(
    historyPath,
    JSON.stringify({
      'bot:laojun': [
        { role: 'user', content: '[派单 · 左侧得分看板]\n- 执行人：@老君', fromBot: '白游' },
        {
          id: 'msg_1',
          role: 'assistant',
          botId: 'laojun',
          engine: 'agy',
          durationMs: 120000,
          exitCode: 0,
          createdAt: finishIso,
        },
        { role: 'user', content: '改一下动态 Logo' },
        {
          id: 'msg_2',
          role: 'assistant',
          botId: 'laojun',
          engine: 'agy',
          durationMs: 60000,
          exitCode: 0,
          createdAt: '2026-12-09T06:20:00.000Z',
        },
      ],
    }),
    'utf8'
  );

  const store = createScoreboardStore({ filePath, historyFilePath: historyPath });

  // Duplicate of msg_1 should be deduped
  store.recordTaskRun({
    runId: 'run_dup',
    botId: 'laojun',
    prompt: '[派单 · 左侧得分看板]',
    source: 'dispatch',
    finishedAt: finishIso,
    durationMs: 120000,
    exitCode: 0,
  });

  // Distinct new task should be counted
  store.recordTaskRun({
    runId: 'run_new',
    botId: 'laojun',
    prompt: '优化语音播报队列',
    source: 'chat',
    finishedAt: '2026-12-09T07:00:00.000Z',
    durationMs: 30000,
    exitCode: 0,
  });

  // Baiyou tasks should be excluded from snapshot recentTasks & totalTasks
  store.recordTaskRun({
    runId: 'run_baiyou',
    botId: 'baiyou',
    prompt: '[派单 · 测试过滤]',
    source: 'dispatch',
    finishedAt: '2026-12-09T07:05:00.000Z',
    durationMs: 45000,
    exitCode: 0,
  });

  const snap = store.buildSnapshot();
  const laojun = snap.members.find((m) => m.botId === 'laojun');
  assert.equal(laojun.taskCount, 3);
  assert.equal(laojun.avgDurationMs, 70000);
  assert.equal(laojun.recentTasks[0].taskTitle, '优化语音播报队列');
  assert.equal(snap.recentTasks.some((t) => t.botId === 'baiyou'), false);
  assert.equal(snap.summary.totalTasks, 3);
  assert.equal(extractTaskTitleFromPrompt('【来自 白游】\n[派单 · 线上环境 视觉对齐]\n- 目标：对齐'), '线上环境 视觉对齐');

  fs.rmSync(dir, { recursive: true, force: true });
});
