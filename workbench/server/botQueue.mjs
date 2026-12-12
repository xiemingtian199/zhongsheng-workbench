/**
 * Per-bot FIFO serial execution queue.
 * - Guarantees at most 1 active execution per botId at any moment.
 * - Different botIds execute completely in parallel without blocking each other.
 * - Provides runId-guarded release for botRunStates so a finished run can never
 *   accidentally delete a newer active run's state.
 */
export function releaseBotRunState(botRunStates, botId, runId) {
  if (!botRunStates || !botId) return false;
  const current = botRunStates.get(botId);
  if (!current) return false;
  if (runId && current.runId && current.runId !== runId) {
    return false;
  }
  botRunStates.delete(botId);
  return true;
}

export function createBotExecutionQueue({ now = () => Date.now(), onLifecycle = null } = {}) {
  const activeByBot = new Map(); // botId -> { runId, label, fromBot, startedAt }
  const queuesByBot = new Map(); // botId -> Array<{ runId, label, fromBot, enqueuedAt, runner, resolve, reject, onStart, onComplete, onCancel }>

  function emitLifecycle(event, payload) {
    if (typeof onLifecycle !== 'function') return;
    try {
      onLifecycle(event, payload);
    } catch {
      // ignore lifecycle hook failure
    }
  }

  function getOrCreateQueue(botId) {
    let list = queuesByBot.get(botId);
    if (!list) {
      list = [];
      queuesByBot.set(botId, list);
    }
    return list;
  }

  function startNext(botId) {
    if (activeByBot.has(botId)) return;
    const queue = queuesByBot.get(botId);
    if (!queue || queue.length === 0) {
      queuesByBot.delete(botId);
      return;
    }

    const entry = queue.shift();
    if (queue.length === 0) {
      queuesByBot.delete(botId);
    }

    const startedAt = now();
    activeByBot.set(botId, {
      runId: entry.runId || null,
      label: entry.label || '',
      fromBot: entry.fromBot || null,
      startedAt,
    });

    emitLifecycle('running', {
      botId,
      runId: entry.runId || null,
      label: entry.label || '',
      fromBot: entry.fromBot || null,
      startedAt,
    });

    if (typeof entry.onStart === 'function') {
      try {
        entry.onStart({ runId: entry.runId, botId, startedAt });
      } catch {
        // ignore hook failure
      }
    }

    let runPromise;
    try {
      runPromise = Promise.resolve(entry.runner());
    } catch (syncErr) {
      runPromise = Promise.reject(syncErr);
    }

    runPromise.then(
      (value) => {
        activeByBot.delete(botId);
        emitLifecycle('completed', {
          botId,
          runId: entry.runId || null,
          ok: true,
        });
        if (typeof entry.onComplete === 'function') {
          try {
            entry.onComplete({ runId: entry.runId, botId, ok: true, value });
          } catch {
            // ignore hook failure
          }
        }
        entry.resolve(value);
        startNext(botId);
      },
      (err) => {
        activeByBot.delete(botId);
        emitLifecycle('completed', {
          botId,
          runId: entry.runId || null,
          ok: false,
          error: err,
        });
        if (typeof entry.onComplete === 'function') {
          try {
            entry.onComplete({ runId: entry.runId, botId, ok: false, error: err });
          } catch {
            // ignore hook failure
          }
        }
        entry.reject(err);
        startNext(botId);
      }
    );
  }

  function enqueue(botId, runner, meta = {}) {
    if (!botId) {
      return {
        queued: false,
        position: 0,
        promise: Promise.resolve().then(() => runner()),
      };
    }

    let resolveFn;
    let rejectFn;
    const promise = new Promise((resolve, reject) => {
      resolveFn = resolve;
      rejectFn = reject;
    });

    const isBusyNow = activeByBot.has(botId);
    const queue = getOrCreateQueue(botId);
    const enqueuedAt = now();
    const entry = {
      runId: meta.runId || null,
      label: meta.label || '',
      fromBot: meta.fromBot || null,
      enqueuedAt,
      runner,
      resolve: resolveFn,
      reject: rejectFn,
      onStart: meta.onStart,
      onComplete: meta.onComplete,
      onCancel: meta.onCancel,
    };
    queue.push(entry);

    emitLifecycle('queued', {
      botId,
      runId: entry.runId,
      label: entry.label,
      fromBot: entry.fromBot,
      enqueuedAt,
      position: isBusyNow ? queue.length : 0,
    });

    if (isBusyNow) {
      const position = queue.length;
      if (typeof meta.onQueued === 'function') {
        try {
          meta.onQueued(position);
        } catch {
          // ignore hook failure
        }
      }
      return { queued: true, position, promise };
    }

    startNext(botId);
    return { queued: false, position: 0, promise };
  }

  /**
   * Remove matching queued (not yet started) entries from any bot queue.
   * Returns the list of cancelled runIds.
   */
  function cancelQueued(targetRunId) {
    if (!targetRunId) return [];
    const cancelledIds = [];
    for (const [botId, list] of queuesByBot.entries()) {
      const remaining = [];
      for (const entry of list) {
        const matches =
          entry.runId === targetRunId ||
          (typeof entry.runId === 'string' && entry.runId.startsWith(`${targetRunId}_`));
        if (matches) {
          cancelledIds.push(entry.runId);
          emitLifecycle('cancelled', { botId, runId: entry.runId });
          if (typeof entry.onCancel === 'function') {
            try {
              entry.onCancel({ runId: entry.runId, botId });
            } catch {
              // ignore hook failure
            }
          }
          entry.resolve({ cancelled: true, runId: entry.runId });
        } else {
          remaining.push(entry);
        }
      }
      if (remaining.length === 0) {
        queuesByBot.delete(botId);
      } else if (remaining.length !== list.length) {
        queuesByBot.set(botId, remaining);
      }
    }
    return cancelledIds;
  }

  function isBusy(botId) {
    return activeByBot.has(botId);
  }

  function getQueueLength(botId) {
    return queuesByBot.get(botId)?.length || 0;
  }

  function getQueuedCounts() {
    const out = {};
    for (const [botId, list] of queuesByBot.entries()) {
      if (list.length > 0) {
        out[botId] = list.length;
      }
    }
    return out;
  }

  function getQueueSummary() {
    const byBot = {};
    let totalQueued = 0;
    for (const [botId, list] of queuesByBot.entries()) {
      if (list.length === 0) continue;
      totalQueued += list.length;
      byBot[botId] = {
        count: list.length,
        items: list.map((item) => ({
          runId: item.runId,
          label: item.label,
          fromBot: item.fromBot,
          enqueuedAt: item.enqueuedAt,
        })),
      };
    }
    return { totalQueued, byBot };
  }

  return {
    enqueue,
    cancelQueued,
    isBusy,
    getQueueLength,
    getQueuedCounts,
    getQueueSummary,
  };
}
