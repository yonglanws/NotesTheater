import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import { test } from "node:test";
import { Browser, BrowserPool } from "../../scripts/lib/story-author/chrome.js";
import { quietLogger, tmpDir } from "./helpers.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const withDeadline = (promise, ms = 1500) => Promise.race([
  promise,
  sleep(ms).then(() => { throw new Error(`close() did not resolve within ${ms} ms`); }),
]);

const makeHangingProc = () => {
  const proc = new EventEmitter();
  proc.exitCode = null;
  proc.signalCode = null;
  // Deliberately omit `pid` so no real OS taskkill can ever target a real process id.
  proc.killCalls = [];
  proc.kill = (sig) => { proc.killCalls.push(sig || "SIGTERM"); return true; };
  return proc;
};

const makeExitedPromise = (proc) => new Promise((resolve) => {
  proc.once("exit", (code, signal) => resolve(code));
});

test("Browser.close escalates to SIGKILL and returns bounded when process never exits", async () => {
  const proc = makeHangingProc();
  const b = new Browser();
  b.proc = proc;
  b.exited = makeExitedPromise(proc);
  b.profile = tmpDir("ournotes-close-never-exit-");
  b.browserUrl = "";
  const warnings = [];
  const logger = { warn: (m) => warnings.push(m), info: () => {}, debug: () => {} };

  const t0 = Date.now();
  await withDeadline(b.close({ softTimeoutMs: 30, killTimeoutMs: 60, logger }));
  assert.ok(Date.now() - t0 < 1000, "close() resolved within bounded time");
  assert.ok(proc.killCalls.includes("SIGKILL"), "kill escalation sent SIGKILL");
  assert.ok(!proc.killCalls.includes("SIGTERM"), "second-stage kill skips redundant SIGTERM");
  assert.equal(fs.existsSync(b.profile), false, "profile dir still removed");
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /SIGKILL/);
});

test("Browser.close completes as soon as SIGKILL makes the process exit", async () => {
  const proc = makeHangingProc();
  const b = new Browser();
  b.proc = proc;
  b.exited = makeExitedPromise(proc);
  b.profile = tmpDir("ournotes-close-sigkill-exits-");
  b.browserUrl = "";
  proc.kill = (sig) => {
    proc.killCalls.push(sig);
    if (sig === "SIGKILL") {
      setTimeout(() => {
        proc.exitCode = 137;
        proc.signalCode = "SIGKILL";
        proc.emit("exit", 137, "SIGKILL");
      }, 15);
    }
    return true;
  };

  await withDeadline(b.close({ softTimeoutMs: 20, killTimeoutMs: 1000 }));
  assert.deepEqual(proc.killCalls, ["SIGKILL"]);
  assert.equal(fs.existsSync(b.profile), false);
});

test("BrowserPool._closeEntry uses bounded SIGKILL escalation and quarantine pages close cleanly", async () => {
  const pool = new BrowserPool({ closeSoftTimeoutMs: 30, killTimeoutMs: 60, logger: quietLogger() });
  try {
    const proc = makeHangingProc();
    const profile = tmpDir("ournotes-pool-close-hung-");
    const entry = {
      key: "k-hung", profile, proc, browserUrl: "", closed: false, quarantined: false,
      idleTimer: null, activeExits: new Set(), activeCount: 0, jobs: 0,
      exited: makeExitedPromise(proc),
    };
    pool._entries.set(entry.key, entry);
    await withDeadline(pool._closeEntry(entry));
    assert.ok(proc.killCalls.includes("SIGKILL"));
    assert.equal(entry.closed, true);
    assert.equal(pool._entries.has(entry.key), false);
    assert.equal(fs.existsSync(profile), false);

    // _closeEntry on an already-exited entry still removes a leftover profile dir.
    const leftover = tmpDir("ournotes-pool-closed-leftover-");
    const deadProc = makeHangingProc();
    deadProc.exitCode = 0;
    await pool._closeEntry({ key: "k-dead", profile: leftover, proc: deadProc, closed: true });
    assert.equal(fs.existsSync(leftover), false);
  } finally {
    await pool.close();
  }
});

test("BrowserPool cleans story-author-pool-* profile dir after an abnormal process exit", async () => {
  const pool = new BrowserPool({ logger: quietLogger() });
  const before = new Set(fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith("story-author-pool-")));
  try {
    // process.execPath rejects Chromium's --headless=new immediately -> real abnormal exit of spawned child.
    await assert.rejects(pool._launchEntry({
      key: "abnormal-exit-test", executable: process.execPath, gpu: false, width: 800, height: 600, extraArgs: [],
    }));
    let leaked = [];
    for (let i = 0; i < 40; i++) {
      await sleep(50);
      leaked = fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith("story-author-pool-") && !before.has(n));
      if (leaked.length === 0) break;
    }
    assert.deepEqual(leaked, [], "abnormal exit handler removed the pool profile directory");
  } finally {
    await pool.close();
  }
});
