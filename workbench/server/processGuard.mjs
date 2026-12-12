import { spawn } from 'node:child_process';

export const STALL_EXIT_CODE = 124;

export const DEFAULT_AGY_IDLE_WAIT_TIMEOUT_MS = parsePositiveMs(
  process.env.WORKBENCH_AGY_IDLE_WAIT_TIMEOUT_MS,
  180_000 // 3 minutes after `root agent idle; waiting up to ... for N background task(s)`
);

export const DEFAULT_PROCESS_SILENCE_TIMEOUT_MS = parsePositiveMs(
  process.env.WORKBENCH_PROCESS_SILENCE_TIMEOUT_MS,
  600_000 // 10 minutes with zero stdout/stderr activity
);

export const DEFAULT_PROCESS_MAX_RUNTIME_MS = parsePositiveMs(
  process.env.WORKBENCH_PROCESS_MAX_RUNTIME_MS,
  2_100_000 // 35 minutes hard cap
);

export const NON_INTERACTIVE_ENV_DEFAULTS = Object.freeze({
  GIT_TERMINAL_PROMPT: '0',
  GCM_INTERACTIVE: 'never',
  GIT_ASKPASS: '',
  SSH_ASKPASS: '',
  SSH_ASKPASS_REQUIRE: 'never',
  GIT_PAGER: 'cat',
  PAGER: 'cat',
  CI: '1',
  NPM_CONFIG_YES: 'true',
  PIP_NO_INPUT: '1',
  DEBIAN_FRONTEND: 'noninteractive',
});

const AGY_IDLE_WAIT_RE = /root agent idle;\s*waiting up to\s+([^\r\n]+?)\s+for\s+(\d+)\s+background task/i;

function parsePositiveMs(rawValue, fallbackMs) {
  const num = Number(rawValue);
  if (Number.isFinite(num) && num > 0) return Math.floor(num);
  return fallbackMs;
}

export function applyNonInteractiveEnv(baseEnv = {}) {
  const nextEnv = { ...baseEnv };
  for (const [key, value] of Object.entries(NON_INTERACTIVE_ENV_DEFAULTS)) {
    if (nextEnv[key] === undefined) {
      nextEnv[key] = value;
    }
  }
  return nextEnv;
}

export function detectAgyBackgroundIdleWait(text) {
  const raw = String(text || '');
  if (!raw) return null;
  const match = raw.match(AGY_IDLE_WAIT_RE);
  if (!match) return null;
  return {
    waitBudget: String(match[1] || '').trim(),
    taskCount: Math.max(1, Number(match[2] || 1)),
    raw: match[0],
  };
}

export function terminateProcessTree(child, options = {}) {
  if (!child) return false;
  const platform = options.platform || process.platform;
  const spawnFn = options.spawnFn || spawn;
  const pid = Number(child.pid || 0);

  if (platform === 'win32' && pid > 0) {
    try {
      const killer = spawnFn('taskkill', ['/PID', String(pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
      killer?.on?.('error', () => {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
      });
      return true;
    } catch {
      // fall through to direct kill
    }
  }

  try {
    child.kill('SIGTERM');
  } catch {
    // ignore
  }
  if (typeof child.kill === 'function') {
    const forceTimer = setTimeout(() => {
      try {
        if (!child.killed && child.exitCode === null) {
          child.kill('SIGKILL');
        }
      } catch {
        // ignore
      }
    }, 1500);
    forceTimer.unref?.();
  }
  return true;
}

function formatMsShort(ms) {
  const sec = Math.max(1, Math.round(Number(ms || 0) / 1000));
  if (sec < 60) return `${sec} 秒`;
  const mins = Math.floor(sec / 60);
  const rem = sec % 60;
  return rem === 0 ? `${mins} 分钟` : `${mins} 分 ${rem} 秒`;
}

export function createProcessStallGuard({
  engine = 'agy',
  idleWaitTimeoutMs = DEFAULT_AGY_IDLE_WAIT_TIMEOUT_MS,
  silenceTimeoutMs = DEFAULT_PROCESS_SILENCE_TIMEOUT_MS,
  maxRuntimeMs = DEFAULT_PROCESS_MAX_RUNTIME_MS,
  onWarn,
  onStall,
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout,
  nowFn = Date.now,
} = {}) {
  const startedAt = nowFn();
  let disposed = false;
  let triggered = null;
  let idleWaitInfo = null;
  let lastStep = '';
  let lastActivityAt = startedAt;

  let idleWaitTimer = null;
  let silenceTimer = null;
  let maxRuntimeTimer = null;

  const clearTimer = (handle) => {
    if (handle !== null && handle !== undefined) {
      clearTimeoutFn(handle);
    }
    return null;
  };

  const clearAllTimers = () => {
    idleWaitTimer = clearTimer(idleWaitTimer);
    silenceTimer = clearTimer(silenceTimer);
    maxRuntimeTimer = clearTimer(maxRuntimeTimer);
  };

  const trigger = (reason, detail) => {
    if (disposed || triggered) return;
    clearAllTimers();
    triggered = {
      reason,
      code: STALL_EXIT_CODE,
      detail,
      lastStep,
      idleWaitInfo,
      elapsedMs: Math.max(0, nowFn() - startedAt),
      silentMs: Math.max(0, nowFn() - lastActivityAt),
    };
    onStall?.(triggered);
  };

  const armSilenceTimer = () => {
    silenceTimer = clearTimer(silenceTimer);
    if (disposed || triggered || !silenceTimeoutMs || silenceTimeoutMs <= 0) return;
    silenceTimer = setTimeoutFn(() => {
      trigger(
        'silence_timeout',
        `连续 ${formatMsShort(silenceTimeoutMs)} 无任何输出（静默挂起）`
      );
    }, silenceTimeoutMs);
    silenceTimer?.unref?.();
  };

  const armMaxRuntimeTimer = () => {
    maxRuntimeTimer = clearTimer(maxRuntimeTimer);
    if (disposed || triggered || !maxRuntimeMs || maxRuntimeMs <= 0) return;
    maxRuntimeTimer = setTimeoutFn(() => {
      trigger(
        'max_runtime_timeout',
        `单次执行超过最大硬超时上限（${formatMsShort(maxRuntimeMs)}）`
      );
    }, maxRuntimeMs);
    maxRuntimeTimer?.unref?.();
  };

  const armIdleWaitTimer = (info) => {
    if (disposed || triggered || !idleWaitTimeoutMs || idleWaitTimeoutMs <= 0) return;
    if (idleWaitTimer) return; // keep original deadline if agy repeats the idle banner
    idleWaitInfo = { ...info, detectedAt: nowFn() };
    onWarn?.(
      `\n⏳ 检测到 ${engine} 主代理已空闲并等待 ${info.taskCount} 个后台任务（原生上限 ${info.waitBudget}）；底座将在 ${formatMsShort(idleWaitTimeoutMs)} 无新进展后自动熔断清理进程树…\n`
    );
    idleWaitTimer = setTimeoutFn(() => {
      trigger(
        'agy_background_idle_timeout',
        `主代理已空闲并等待 ${info.taskCount} 个后台任务超过 ${formatMsShort(idleWaitTimeoutMs)} 无新进展（${info.raw}）`
      );
    }, idleWaitTimeoutMs);
    idleWaitTimer?.unref?.();
  };

  const clearIdleWaitIfActive = () => {
    if (!idleWaitTimer) return;
    idleWaitTimer = clearTimer(idleWaitTimer);
    idleWaitInfo = null;
    onWarn?.(`\n▶️ 检测到新的执行进展，已解除后台空闲等待熔断倒计时。\n`);
  };

  armSilenceTimer();
  armMaxRuntimeTimer();

  return {
    recordStep(stepLabel) {
      if (disposed || triggered) return;
      if (stepLabel) lastStep = String(stepLabel).trim();
      lastActivityAt = nowFn();
      clearIdleWaitIfActive();
      armSilenceTimer();
    },

    recordOutput(text, { stream = 'stdout', isMeaningfulProgress = false } = {}) {
      if (disposed || triggered) return;
      const str = String(text || '');
      if (!str) return;
      const idleHit = engine === 'agy' ? detectAgyBackgroundIdleWait(str) : null;
      if (idleHit) {
        armIdleWaitTimer(idleHit);
        return;
      }
      lastActivityAt = nowFn();
      if (isMeaningfulProgress || (engine !== 'agy' && stream === 'stdout')) {
        clearIdleWaitIfActive();
      }
      armSilenceTimer();
    },

    getState() {
      return {
        disposed,
        triggered,
        idleWaitActive: Boolean(idleWaitTimer),
        idleWaitInfo,
        lastStep,
      };
    },

    buildStallReport({ capturedContent = '', durationMs = 0 } = {}) {
      if (!triggered) return '';
      const durLabel = formatMsShort(durationMs || triggered.elapsedMs);
      const stepLine = triggered.lastStep ? `- **最后活跃步骤**：\`${triggered.lastStep}\`\n` : '';
      const trimmedCaptured = String(capturedContent || '').trim();
      const capturedBlock = trimmedCaptured
        ? `\n\n<details><summary>展开熔断前已捕获正文（请先核验目标操作是否已完成，避免重复提交/建单）</summary>\n\n${trimmedCaptured.slice(0, 3500)}\n\n</details>`
        : '';

      return [
        `⚠️ **底座防卡死超时熔断（退出码 ${STALL_EXIT_CODE}）**：已自动终止挂起的 \`${engine}\` 进程树，释放任务槽位并唤醒总控诊断。`,
        `- **熔断原因**：${triggered.detail}`,
        ...(stepLine ? [stepLine.trimEnd()] : []),
        `- **累计耗时**：${durLabel}`,
        `- **处置建议**：若下方已捕获完整交付正文，请先核验远端/产物状态避免重复执行；若确系工具或后台命令卡死，请收窄命令边界并限定显式超时后重派。`,
      ].join('\n') + capturedBlock;
    },

    dispose() {
      disposed = true;
      clearAllTimers();
    },
  };
}
