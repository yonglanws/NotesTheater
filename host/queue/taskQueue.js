// In-memory task queue for the whole backend: AI writing, TTS and rendering run inside one task, so the queue sees the
// complete pipeline. Priorities order the wait list; tasks of the same priority run first-in first-out.
import crypto from "node:crypto";

export class QueueFullError extends Error {
  constructor(message) { super(message); this.name = "QueueFullError"; this.code = "queue_full"; }
}
export class TaskCancelledError extends Error {
  constructor(message = "task cancelled") { super(message); this.name = "TaskCancelledError"; this.code = "cancelled"; }
}
export class TaskTimeoutError extends Error {
  constructor(message) { super(message); this.name = "TaskTimeoutError"; this.code = "timeout"; }
}

const id = () => `task-${Date.now().toString(36)}-${crypto.randomBytes(4).toString("hex")}`;
const now = () => Date.now();
const TERMINAL_STATUSES = new Set(["completed", "failed", "cancelled"]);

// Best-effort, fire-and-forget quarantine of a hung task's browser/page or user cleanup hook: never blocks settling.
const quarantineTarget = (target) => {
  if (!target) return;
  try {
    if (typeof target === "function") {
      Promise.resolve(target()).catch(() => {});
    } else if (typeof target.quarantine === "function") {
      Promise.resolve(target.quarantine()).catch(() => {});
    } else if (typeof target.close === "function") {
      Promise.resolve(target.close({ quarantine: true })).catch(() => {});
    }
  } catch { /* quarantine must never throw */ }
};

const formatDuration = (ms) => (ms >= 1000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms)} ms`);

export class TaskQueue {
  // hardSettleGraceMs: grace window after a soft timeout abort() before the queue force-settles a task that ignored
  // its signal. Default 30s; 0 disables the hard-settle fallback (not recommended with concurrency 1).
  constructor({ concurrency = 1, maxSize = 20, taskTimeoutMs = 3600000, retentionMs = 3600000,
                cleanupIntervalMs = 600000, hardSettleGraceMs = 30000, logger = console } = {}) {
    this.concurrency = Math.max(1, concurrency);
    this.maxSize = Math.max(1, maxSize);
    this.taskTimeoutMs = Math.max(10, taskTimeoutMs);
    this.hardSettleGraceMs = Math.max(0, Number(hardSettleGraceMs) || 0);
    this.retentionMs = Math.max(0, retentionMs);
    this.logger = logger;
    this.tasks = new Map();
    this.pending = [];
    this.running = new Map();
    this.stats = { enqueued: 0, completed: 0, failed: 0, cancelled: 0 };
    this._closed = false;
    this._cleanup = setInterval(() => this._prune(), Math.max(1000, cleanupIntervalMs));
    this._cleanup.unref?.();
  }

  // run: async (ctx) => result, ctx = {signal, progress(phase, value), task, quarantine(cleanupOrResource)}
  submit({ userId = "", priority = 0, label = "", run, taskTimeoutMs = null, hardSettleGraceMs = null }) {
    if (this._closed) throw new QueueFullError("the queue is closed");
    if (this.pending.length + this.running.size >= this.maxSize)
      throw new QueueFullError(`the queue is full (${this.maxSize}); try again later`);
    const effectiveTimeout = taskTimeoutMs == null ? this.taskTimeoutMs : Math.max(10, Number(taskTimeoutMs) || this.taskTimeoutMs);
    const effectiveGrace = hardSettleGraceMs == null ? this.hardSettleGraceMs : Math.max(0, Number(hardSettleGraceMs) || 0);
    const task = {
      id: id(), userId, priority, label, run, status: "queued", phase: "queued", progress: 0, message: "",
      createdAt: now(), startedAt: null, completedAt: null, result: null, error: null,
      cancelRequested: false, controller: null, promise: null, resolve: null, reject: null,
      taskTimeoutMs: effectiveTimeout, hardSettleGraceMs: effectiveGrace, timedOut: false, timeoutError: null,
      timer: null, hardSettleTimer: null, quarantineResources: [], quarantined: false, ctx: null,
    };
    task.promise = new Promise((resolve, reject) => { task.resolve = resolve; task.reject = reject; });
    // A caller that only polls must not produce unhandled rejections; awaiters still see the rejection.
    task.promise.catch(() => {});
    this.tasks.set(task.id, task);
    this.pending.push(task);
    this.stats.enqueued++;
    this.logger.info?.(`queued ${task.id}${label ? ` (${label})` : ""}, ${this.pending.length} waiting, ${this.running.size} running`);
    queueMicrotask(() => this._pump());
    return task;
  }

  // The task record as the API shows it; no functions.
  view(taskId) {
    const t = this.tasks.get(taskId);
    if (!t) return null;
    return {
      taskId: t.id, status: t.status, phase: t.phase, progress: t.progress, message: t.message,
      label: t.label, createdAt: t.createdAt, startedAt: t.startedAt, completedAt: t.completedAt,
      elapsedSeconds: t.startedAt ? Math.round(((t.completedAt || now()) - t.startedAt) / 100) / 10 : 0,
      queuePosition: t.status === "queued" ? this.pending.indexOf(t) + 1 : null,
      error: t.error ? { code: t.error.code || "error", message: t.error.message } : null,
      result: t.status === "completed" ? t.result : null,
    };
  }

  list({ status = null, limit = 100 } = {}) {
    let list = [...this.tasks.values()].sort((a, b) => b.createdAt - a.createdAt);
    if (status) list = list.filter((t) => t.status === status);
    return list.slice(0, limit).map((t) => this.view(t.id));
  }

  summary() {
    return {
      waiting: this.pending.length, running: this.running.size, concurrency: this.concurrency,
      maxSize: this.maxSize, ...this.stats,
      activeTaskIds: [...this.running.keys()], queuedTaskIds: this.pending.map((t) => t.id),
    };
  }

  cancel(taskId, reason = "cancelled by user") {
    const t = this.tasks.get(taskId);
    if (!t) return false;
    if (t.status === "queued") {
      this.pending = this.pending.filter((x) => x !== t);
      this._settle(t, "cancelled", null, new TaskCancelledError(reason));
      return true;
    }
    if (t.status === "running") {
      t.cancelRequested = true;
      t.controller?.abort(new TaskCancelledError(reason));
      return true;
    }
    return false;
  }

  async close() {
    this._closed = true;
    clearInterval(this._cleanup);
    for (const t of [...this.pending]) this.cancel(t.id, "server shutting down");
    for (const t of [...this.running.values()]) t.controller?.abort(new TaskCancelledError("server shutting down"));
    const waits = [...this.running.values()].map((t) => t.promise.catch(() => {}));
    await Promise.all(waits);
  }

  _pump() {
    if (this._closed) return;
    while (this.running.size < this.concurrency && this.pending.length) {
      this.pending.sort((a, b) => b.priority - a.priority || a.createdAt - b.createdAt);
      const task = this.pending.shift();
      if (!task || task.status !== "queued") continue;
      this._start(task);
    }
  }

  _start(task) {
    task.status = "running";
    task.phase = "starting";
    task.startedAt = now();
    task.controller = new AbortController();
    this.running.set(task.id, task);
    // Soft timeout first: abort(ctx.signal) and give the task hardSettleGraceMs to clean up and settle itself.
    // If it ignores the abort (hung CDP, uninterruptible IO), hardSettleTimer force-settles the queue slot.
    task.timer = setTimeout(() => {
      if (task.status !== "running") return;
      task.timedOut = true;
      task.timeoutError = new TaskTimeoutError(`task timed out after ${formatDuration(task.taskTimeoutMs)}`);
      task.controller?.abort(task.timeoutError);
      if (task.hardSettleGraceMs > 0) {
        task.hardSettleTimer = setTimeout(() => this._hardSettle(task), task.hardSettleGraceMs);
      }
    }, task.taskTimeoutMs);
    // Keep timeout timers referenced: a process whose only pending work is a task must still fire them. (The periodic
    // cleanup above is the one that may be unref'd, so an idle queue does not hold the process open.)

    const ctx = {
      signal: task.controller.signal,
      task,
      progress: (phase, progress = null, message = "") => {
        if (task.status !== "running") return;
        task.phase = String(phase || task.phase);
        if (Number.isFinite(progress)) task.progress = Math.max(0, Math.min(1, progress));
        if (message) task.message = String(message);
      },
      // Register a browser/page (with .close) or a cleanup callback to run if this task is hard-settled.
      quarantine: (resourceOrCleanup) => {
        if (!resourceOrCleanup) return;
        task.quarantineResources.push(resourceOrCleanup);
        if (task.quarantined) {
          const idx = task.quarantineResources.indexOf(resourceOrCleanup);
          if (idx !== -1) task.quarantineResources.splice(idx, 1);
          quarantineTarget(resourceOrCleanup);
        }
      },
    };
    task.ctx = ctx;
    const runPromise = (async () => {
      try {
        const result = await task.run(ctx);
        if (task.cancelRequested) throw new TaskCancelledError();
        if (task.timedOut && task.status !== "completed") {
          // Soft timeout already fired: a task that ignored abort and later resolves must not report success.
          this._settle(task, "failed", null, task.timeoutError || new TaskTimeoutError("task timed out"));
        } else {
          this._settle(task, "completed", result, null);
        }
        return result;
      } catch (e) {
        const err = task.cancelRequested
          ? (e instanceof TaskCancelledError ? e : new TaskCancelledError("task cancelled"))
          : (task.timedOut && !(e instanceof TaskCancelledError) ? (task.timeoutError || e) : e);
        if (err instanceof TaskCancelledError) {
          this._settle(task, "cancelled", null, err);
        } else {
          this._settle(task, "failed", null, err);
        }
        throw err;
      } finally {
        clearTimeout(task.timer);
        clearTimeout(task.hardSettleTimer);
        task.timer = null;
        task.hardSettleTimer = null;
        // Identity check: a hard-settled slot may already belong to another task, never delete someone else's entry.
        if (this.running.get(task.id) === task) this.running.delete(task.id);
        queueMicrotask(() => this._pump());
      }
    })();
    runPromise.catch(() => {});
    this.logger.info?.(`started ${task.id}${task.label ? ` (${task.label})` : ""}`);
  }

  _hardSettle(task) {
    if (task.status !== "running" || this.running.get(task.id) !== task) return;
    task.quarantined = true;
    for (const resource of task.quarantineResources.splice(0)) quarantineTarget(resource);
    // Also quarantine browser/page handles attached directly to the task context by callers.
    for (const key of ["browser", "page", "poolPage"]) {
      if (task.ctx && task.ctx[key]) quarantineTarget(task.ctx[key]);
    }
    this.logger.warn?.(`${tag(task)} exceeded hard settle grace (${task.hardSettleGraceMs} ms) after timeout; force-settling and releasing queue slot`);
    // Terminal status stays "failed" (API/stats/prune contract) with error.code === "timeout" (TaskTimeoutError).
    this._settle(task, "failed", null, task.timeoutError || new TaskTimeoutError("task timed out"));
    this._pump();
  }

  _settle(task, status, result, error) {
    if (TERMINAL_STATUSES.has(task.status)) return;
    task.status = status;
    task.completedAt = now();
    task.result = result || null;
    task.error = error || null;
    task.phase = status;
    if (status === "completed") task.progress = 1;
    clearTimeout(task.timer);
    clearTimeout(task.hardSettleTimer);
    task.timer = null;
    task.hardSettleTimer = null;
    // All terminal transitions go through here: a queued cancel and a timeout-aborted run must count too.
    if (TERMINAL_STATUSES.has(status)) this.stats[status]++;
    if (this.running.get(task.id) === task) this.running.delete(task.id);
    const resolve = task.resolve;
    const reject = task.reject;
    task.run = null;
    task.controller = null;
    task.ctx = null;
    task.resolve = null;
    task.reject = null;
    if (status === "completed") resolve?.(result);
    else reject?.(error || new Error(status));
    this.logger[status === "failed" ? "error" : "info"]?.(
      `${tag(task)} ${status}${error ? `: ${error.message}` : ""}`);
    if (this.tasks.size > Math.max(200, this.maxSize * 10)) this._prune();
    queueMicrotask(() => this._pump());
  }

  _prune() {
    const cutoff = now() - this.retentionMs;
    const maxHistory = Math.max(200, this.maxSize * 10);
    const terminal = [];
    for (const [taskId, t] of this.tasks) {
      if (TERMINAL_STATUSES.has(t.status)) {
        if (t.completedAt && t.completedAt < cutoff) {
          this.tasks.delete(taskId);
        } else {
          terminal.push(t);
        }
      }
    }
    if (terminal.length > maxHistory) {
      terminal.sort((a, b) => (a.completedAt || 0) - (b.completedAt || 0));
      const dropCount = terminal.length - maxHistory;
      for (let i = 0; i < dropCount; i++) this.tasks.delete(terminal[i].id);
    }
    if (this._closed) clearInterval(this._cleanup);
  }
}

const tag = (t) => `${t.id}${t.label ? ` (${t.label})` : ""}`;
