import assert from "node:assert/strict";
import { test } from "node:test";
import { QueueFullError, TaskQueue } from "../queue/taskQueue.js";
import { quietLogger } from "./helpers.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("concurrency is respected and a wait list keeps priority then order", async () => {
  const q = new TaskQueue({ concurrency: 1, maxSize: 5, taskTimeoutMs: 5000, retentionMs: 1000,
                            cleanupIntervalMs: 60000, logger: quietLogger() });
  const order = [];
  let release;
  const gate = new Promise((r) => { release = r; });
  const a = q.submit({ label: "a", priority: 10, run: async () => { order.push("a"); await gate; return "a"; } });
  const b = q.submit({ label: "b", priority: 0, run: async () => { order.push("b"); return "b"; } });
  const c = q.submit({ label: "c", priority: 5, run: async () => { order.push("c"); return "c"; } });
  await sleep(20);
  assert.equal(q.running.size, 1);
  assert.deepEqual(q.pending.map((t) => t.label), ["c", "b"]);
  release();
  await Promise.all([a.promise, b.promise, c.promise]);
  assert.deepEqual(order, ["a", "c", "b"]);
  assert.equal(q.summary().completed, 3);
  await q.close();
});

test("the queue refuses work beyond maxSize", async () => {
  const q = new TaskQueue({ concurrency: 1, maxSize: 2, taskTimeoutMs: 5000, retentionMs: 1000,
                            cleanupIntervalMs: 60000, logger: quietLogger() });
  let release;
  const gate = new Promise((r) => { release = r; });
  const a = q.submit({ run: async () => { await gate; } });
  q.submit({ run: async () => {} });
  assert.throws(() => q.submit({ run: async () => {} }), (e) => e instanceof QueueFullError);
  release();
  await a.promise;
  await q.close();
});

test("a queued task can be cancelled; a running task is aborted", async () => {
  const q = new TaskQueue({ concurrency: 1, maxSize: 5, taskTimeoutMs: 5000, retentionMs: 1000,
                            cleanupIntervalMs: 60000, logger: quietLogger() });
  let release;
  const gate = new Promise((r) => { release = r; });
  const aborted = ({ signal }) => new Promise((_, reject) => {
    gate.then(() => reject(new Error("gate released")));
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
  const a = q.submit({ run: aborted });
  const b = q.submit({ run: async () => {} });
  assert.equal(q.cancel(b.id), true);
  await assert.rejects(() => b.promise, /cancelled/);
  assert.equal(q.view(b.id).status, "cancelled");
  assert.equal(q.cancel(a.id), true);
  await assert.rejects(() => a.promise, /cancelled/);
  assert.equal(q.view(a.id).status, "cancelled");
  assert.equal(q.summary().cancelled, 2, "queued and running cancellations are both counted");
  release();
  await q.close();
});

test("a task that exceeds its timeout fails", async () => {
  const q = new TaskQueue({ concurrency: 1, maxSize: 2, taskTimeoutMs: 80, retentionMs: 1000,
                            cleanupIntervalMs: 60000, logger: quietLogger() });
  const t = q.submit({ run: ({ signal }) => new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  }) });
  await assert.rejects(() => t.promise, /timed out/);
  assert.equal(q.view(t.id).status, "failed");
  await q.close();
});

test("progress and queue positions are visible", async () => {
  const q = new TaskQueue({ concurrency: 1, maxSize: 3, taskTimeoutMs: 5000, retentionMs: 1000,
                            cleanupIntervalMs: 60000, logger: quietLogger() });
  let release;
  const gate = new Promise((r) => { release = r; });
  const a = q.submit({ run: async () => { await gate; } });
  const b = q.submit({ run: async ({ progress }) => { progress("writing", 0.5, "half"); } });
  await sleep(10);
  assert.equal(q.view(b.id).queuePosition, 1);
  release();
  await a.promise;
  await b.promise;
  assert.equal(q.view(b.id).status, "completed");
  assert.equal(q.view(b.id).progress, 1);
  await q.close();
});

test("a task ignoring signal is hard-settled after grace, quarantined, and never disturbs later tasks", async () => {
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);
  const q = new TaskQueue({ concurrency: 1, maxSize: 10, taskTimeoutMs: 50, hardSettleGraceMs: 100,
                            retentionMs: 1000, cleanupIntervalMs: 60000, logger: quietLogger() });
  try {
    let resolveHungA = null;
    let rejectHungC = null;
    let ctxA = null;
    const quarantineCalls = [];
    const pageCloseOpts = [];

    const a = q.submit({ label: "hung-a", run: (ctx) => {
      ctxA = ctx;
      ctx.progress("rendering", 0.25, "before timeout");
      ctx.page = { close: (opts) => { pageCloseOpts.push(opts); return Promise.resolve(); } };
      ctx.quarantine(() => quarantineCalls.push("hook"));
      // Completely ignores ctx.signal and only settles when this test later triggers it manually.
      return new Promise((resolve) => { resolveHungA = resolve; });
    } });

    let bStartedAt = null;
    let releaseB = null;
    const gateB = new Promise((r) => { releaseB = r; });
    const b = q.submit({ label: "next-b", run: async () => {
      bStartedAt = Date.now();
      await gateB;
      return "b-done";
    } });

    await assert.rejects(() => a.promise, (e) => e.name === "TaskTimeoutError" && e.code === "timeout" && /timed out/.test(e.message));
    for (let i = 0; i < 100 && bStartedAt === null; i++) await sleep(5);
    assert.notEqual(bStartedAt, null, "queued task B starts while A's promise is still hung");
    assert.ok(bStartedAt - a.startedAt < 2000, `next task started within 2s (took ${bStartedAt - a.startedAt} ms)`);
    assert.equal(q.view(a.id).status, "failed", "terminal status stays failed for API/stats compatibility");
    assert.equal(q.view(a.id).error.code, "timeout");
    assert.equal(a.timedOut, true);
    assert.deepEqual(pageCloseOpts, [{ quarantine: true }], "attached ctx.page closed with quarantine option");
    assert.deepEqual(quarantineCalls, ["hook"]);
    assert.equal(q.running.get(b.id), b, "B occupies the running slot");
    assert.equal(q.running.has(a.id), false, "A removed from running map");

    ctxA.progress("stale", 0.99, "late progress");
    assert.equal(q.view(a.id).phase, "failed");
    assert.equal(q.view(a.id).progress, 0.25);
    assert.equal(q.view(a.id).message, "before timeout");

    // Plant an unrelated sentinel under A's old id to verify A's late finally cannot delete non-identical entries.
    const sentinel = { id: a.id, label: "sentinel" };
    q.running.set(a.id, sentinel);
    resolveHungA("late-result");
    await sleep(20);
    assert.equal(q.view(a.id).status, "failed");
    assert.equal(q.view(a.id).result, null);
    assert.equal(q.view(a.id).error.code, "timeout");
    assert.equal(q.running.get(a.id), sentinel, "late finally only deletes identity-matched running entry");
    assert.equal(q.running.get(b.id), b);
    q.running.delete(a.id);

    releaseB();
    assert.equal(await b.promise, "b-done");
    assert.equal(q.summary().completed, 1);
    assert.equal(q.summary().failed, 1);

    // Second hard-settled task rejects LATE after being removed -> must not trigger unhandledRejection.
    const c = q.submit({ label: "hung-c", run: () => new Promise((_, reject) => { rejectHungC = reject; }) });
    await assert.rejects(() => c.promise, (e) => e.code === "timeout");
    rejectHungC(new Error("late background failure"));
    await sleep(30);
    assert.deepEqual(unhandled, [], "no unhandledRejection from hung tasks settling late");
    await q.close();
  } finally {
    process.removeListener("unhandledRejection", onUnhandled);
  }
});

test("a timeout-aborted task that honours signal settles immediately without waiting for hard-settle grace", async () => {
  const q = new TaskQueue({ concurrency: 1, maxSize: 5, taskTimeoutMs: 50, hardSettleGraceMs: 10000,
                            retentionMs: 1000, cleanupIntervalMs: 60000, logger: quietLogger() });
  const t0 = Date.now();
  const t = q.submit({ run: ({ signal }) => new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  }) });
  await assert.rejects(() => t.promise, (e) => e.name === "TaskTimeoutError" && e.code === "timeout");
  assert.ok(Date.now() - t0 < 2000, "settled via soft abort without waiting for the 10s hard-settle grace");
  assert.equal(q.view(t.id).status, "failed");
  assert.equal(q.view(t.id).error.code, "timeout");
  assert.equal(q.running.size, 0);
  assert.equal(t.hardSettleTimer, null);
  await q.close();
});
