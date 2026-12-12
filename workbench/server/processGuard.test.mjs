import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyNonInteractiveEnv,
  createProcessStallGuard,
  detectAgyBackgroundIdleWait,
  STALL_EXIT_CODE,
  terminateProcessTree,
} from './processGuard.mjs';
import { buildOrchestratorErrorDiagnosisPrompt } from './handoff.mjs';

function createFakeClock(start = 1_000_000) {
  let now = start;
  let nextId = 1;
  const timers = new Map();

  const setTimeoutFn = (fn, delay) => {
    const id = nextId++;
    timers.set(id, { id, fn, due: now + Math.max(0, Number(delay || 0)) });
    return {
      id,
      unref() {},
    };
  };

  const clearTimeoutFn = (handle) => {
    if (handle && typeof handle === 'object' && 'id' in handle) {
      timers.delete(handle.id);
    }
  };

  const advance = (ms) => {
    now += ms;
    while (true) {
      let dueTimer = null;
      for (const t of timers.values()) {
        if (t.due <= now && (!dueTimer || t.due < dueTimer.due)) {
          dueTimer = t;
        }
      }
      if (!dueTimer) break;
      timers.delete(dueTimer.id);
      dueTimer.fn();
    }
  };

  return {
    nowFn: () => now,
    setTimeoutFn,
    clearTimeoutFn,
    advance,
    activeTimerCount: () => timers.size,
  };
}

test('applyNonInteractiveEnv injects anti-prompt defaults without clobbering explicit values', () => {
  const env = applyNonInteractiveEnv({
    PATH: 'C:\\Windows\\System32',
    CI: 'false',
    GIT_TERMINAL_PROMPT: '1',
  });
  assert.equal(env.GIT_TERMINAL_PROMPT, '1');
  assert.equal(env.CI, 'false');
  assert.equal(env.GCM_INTERACTIVE, 'never');
  assert.equal(env.GIT_ASKPASS, '');
  assert.equal(env.SSH_ASKPASS_REQUIRE, 'never');
  assert.equal(env.GIT_PAGER, 'cat');
  assert.equal(env.NPM_CONFIG_YES, 'true');
  assert.equal(env.PIP_NO_INPUT, '1');
});

test('detectAgyBackgroundIdleWait parses agy idle wait stderr banner', () => {
  const hit = detectAgyBackgroundIdleWait('root agent idle; waiting up to 30m0s for 1 background task(s)');
  assert.ok(hit);
  assert.equal(hit.waitBudget, '30m0s');
  assert.equal(hit.taskCount, 1);

  assert.equal(detectAgyBackgroundIdleWait('normal log line'), null);
});

test('stallGuard triggers agy_background_idle_timeout and ignores duplicate idle banners', () => {
  const clock = createFakeClock();
  const warnings = [];
  const stalls = [];

  const guard = createProcessStallGuard({
    engine: 'agy',
    idleWaitTimeoutMs: 180_000,
    silenceTimeoutMs: 600_000,
    maxRuntimeMs: 2_100_000,
    onWarn: (m) => warnings.push(m),
    onStall: (info) => stalls.push(info),
    setTimeoutFn: clock.setTimeoutFn,
    clearTimeoutFn: clock.clearTimeoutFn,
    nowFn: clock.nowFn,
  });

  guard.recordStep('[步骤 #9] tool · run_command [RUNNING]');
  guard.recordOutput('root agent idle; waiting up to 30m0s for 1 background task(s)\n', {
    stream: 'stderr',
    isMeaningfulProgress: false,
  });
  assert.equal(guard.getState().idleWaitActive, true);
  assert.equal(warnings.length, 1);

  // Repeated idle banner after 120s must NOT reset the 180s deadline
  clock.advance(120_000);
  guard.recordOutput('root agent idle; waiting up to 28m0s for 1 background task(s)\n', {
    stream: 'stderr',
    isMeaningfulProgress: false,
  });
  assert.equal(stalls.length, 0);

  // 60s later (total 180s) -> triggers stall
  clock.advance(60_000);
  assert.equal(stalls.length, 1);
  assert.equal(stalls[0].reason, 'agy_background_idle_timeout');
  assert.equal(stalls[0].code, STALL_EXIT_CODE);
  assert.equal(stalls[0].lastStep, '[步骤 #9] tool · run_command [RUNNING]');

  const report = guard.buildStallReport({
    capturedContent: 'PR #5546 已创建完成',
    durationMs: 280_000,
  });
  assert.match(report, /退出码 124/);
  assert.match(report, /\[步骤 #9\] tool · run_command \[RUNNING\]/);
  assert.match(report, /PR #5546 已创建完成/);
  assert.equal(clock.activeTimerCount(), 0);
});

test('stallGuard cancels idle-wait timer when meaningful progress resumes', () => {
  const clock = createFakeClock();
  const warnings = [];
  const stalls = [];

  const guard = createProcessStallGuard({
    engine: 'agy',
    idleWaitTimeoutMs: 180_000,
    silenceTimeoutMs: 600_000,
    maxRuntimeMs: 2_100_000,
    onWarn: (m) => warnings.push(m),
    onStall: (info) => stalls.push(info),
    setTimeoutFn: clock.setTimeoutFn,
    clearTimeoutFn: clock.clearTimeoutFn,
    nowFn: clock.nowFn,
  });

  guard.recordOutput('root agent idle; waiting up to 30m0s for 1 background task(s)\n', { stream: 'stderr' });
  clock.advance(100_000);
  guard.recordStep('[步骤 #10] planner_response [DONE]');
  assert.equal(guard.getState().idleWaitActive, false);
  assert.equal(warnings.length, 2);

  clock.advance(200_000);
  assert.equal(stalls.length, 0);

  guard.dispose();
  assert.equal(clock.activeTimerCount(), 0);
});

test('stallGuard triggers silence_timeout when process emits nothing', () => {
  const clock = createFakeClock();
  const stalls = [];

  const guard = createProcessStallGuard({
    engine: 'codex',
    idleWaitTimeoutMs: 180_000,
    silenceTimeoutMs: 300_000,
    maxRuntimeMs: 1_800_000,
    onStall: (info) => stalls.push(info),
    setTimeoutFn: clock.setTimeoutFn,
    clearTimeoutFn: clock.clearTimeoutFn,
    nowFn: clock.nowFn,
  });

  clock.advance(299_000);
  assert.equal(stalls.length, 0);
  clock.advance(1_000);
  assert.equal(stalls.length, 1);
  assert.equal(stalls[0].reason, 'silence_timeout');
  assert.equal(stalls[0].code, 124);
});

test('stallGuard triggers max_runtime_timeout even if noisy output continues', () => {
  const clock = createFakeClock();
  const stalls = [];

  const guard = createProcessStallGuard({
    engine: 'agy',
    idleWaitTimeoutMs: 180_000,
    silenceTimeoutMs: 300_000,
    maxRuntimeMs: 500_000,
    onStall: (info) => stalls.push(info),
    setTimeoutFn: clock.setTimeoutFn,
    clearTimeoutFn: clock.clearTimeoutFn,
    nowFn: clock.nowFn,
  });

  for (let i = 0; i < 4; i++) {
    clock.advance(100_000);
    guard.recordOutput('heartbeat\n', { stream: 'stdout', isMeaningfulProgress: true });
  }
  assert.equal(stalls.length, 0);
  clock.advance(100_000);
  assert.equal(stalls.length, 1);
  assert.equal(stalls[0].reason, 'max_runtime_timeout');
});

test('terminateProcessTree invokes taskkill /PID /T /F on Windows', () => {
  const calls = [];
  const fakeChild = { pid: 52024, kill() {} };
  const ok = terminateProcessTree(fakeChild, {
    platform: 'win32',
    spawnFn: (cmd, args, opts) => {
      calls.push({ cmd, args, opts });
      return { on() {} };
    },
  });
  assert.equal(ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, 'taskkill');
  assert.deepEqual(calls[0].args, ['/PID', '52024', '/T', '/F']);
  assert.equal(calls[0].opts.windowsHide, true);
});

test('handoff exception prompt explains exitCode 124 as stall circuit breaker', () => {
  const prompt = buildOrchestratorErrorDiagnosisPrompt({
    sourceBot: { id: 'wuxian', name: '无限' },
    orchestratorBot: { id: 'baiyou', name: '白游' },
    receiptContent: '底座防卡死超时熔断',
    exitCode: STALL_EXIT_CODE,
    durationMs: 240_000,
    handoffDepth: 1,
    chainId: 'chain_test_124',
  });
  assert.match(prompt, /退出码：124（注：exitCode 124 表示底座防卡死超时熔断/);
});
