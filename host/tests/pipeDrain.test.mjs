import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { RustFramesPipeSession, runRustRemux, waitForPipeDrain, resetRustExporterCache } from "../export/rustExporter.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const withDeadline = (promise, ms = 1000) => Promise.race([
  promise,
  sleep(ms).then(() => { throw new Error(`test assertion did not settle within ${ms} ms`); }),
]);

const makeFakeStdin = (writeResult = false) => {
  const stdin = new EventEmitter();
  stdin.destroyed = false;
  stdin.closed = false;
  stdin.writableEnded = false;
  stdin.writes = [];
  stdin.endCbs = [];
  stdin.write = (buf) => { stdin.writes.push(buf); return writeResult; };
  stdin.end = (cb) => { stdin.writableEnded = true; if (cb) stdin.endCbs.push(cb); };
  return stdin;
};

const makeFakeChild = (stdin) => {
  const child = new EventEmitter();
  child.stdin = stdin;
  child.stderr = new EventEmitter();
  child.exitCode = null;
  child.signalCode = null;
  child.killedWith = [];
  child.kill = (sig) => {
    child.killedWith.push(sig);
    return true;
  };
  return child;
};

test("waitForPipeDrain resolves on drain and cleans up every listener", async () => {
  const stdin = makeFakeStdin(false);
  const child = makeFakeChild(stdin);
  const ac = new AbortController();
  const p = waitForPipeDrain(stdin, child, ac.signal);
  assert.equal(stdin.listenerCount("drain"), 1);
  stdin.emit("drain");
  await withDeadline(p);
  assert.equal(stdin.listenerCount("drain"), 0);
  assert.equal(stdin.listenerCount("error"), 0);
  assert.equal(stdin.listenerCount("close"), 0);
  assert.equal(child.listenerCount("close"), 0);
  assert.equal(child.listenerCount("error"), 0);
});

test("pipe drain race: child close while write() returned false rejects promptly instead of hanging", async () => {
  const stdin = makeFakeStdin(false);
  const child = makeFakeChild(stdin);
  assert.equal(stdin.write(Buffer.from("x")), false);
  const p = waitForPipeDrain(stdin, child, null);
  const assertion = assert.rejects(p, /before stdin drain/);
  child.exitCode = 1;
  child.emit("close", 1, null);
  await withDeadline(assertion);
  assert.equal(stdin.listenerCount("drain"), 0);
  assert.equal(child.listenerCount("close"), 0);

  // Already-exited child (close happened before the drain wait started) also rejects immediately.
  await assert.rejects(withDeadline(waitForPipeDrain(stdin, child, null)), /before stdin drain/);

  // External abort also rejects and removes listeners.
  const ac = new AbortController();
  const onAbort = assert.rejects(waitForPipeDrain(makeFakeStdin(false), makeFakeChild(stdin), ac.signal), /stop-now/);
  ac.abort(new Error("stop-now"));
  await withDeadline(onAbort);
});

test("RustFramesPipeSession write() drain rejects when CLI child closes without emitting drain", async () => {
  const stdin = makeFakeStdin(false);
  const child = makeFakeChild(stdin);
  const session = new RustFramesPipeSession({
    outputPath: path.join(os.tmpdir(), "unused-drain-test.mp4"),
    frameBytes: 16, napiMod: null, sessionId: null, child,
  });
  const writePromise = session.writeFrame(Buffer.alloc(16, 1));
  // Give write() a turn to enter the backpressured drain wait.
  await sleep(10);
  assert.equal(stdin.writes.length, 1);
  child.exitCode = 2;
  child.emit("close", 2, null);
  await withDeadline(assert.rejects(writePromise, /before stdin drain|closed before write/));
});

test("RustFramesPipeSession abort during backpressured drain or finish kills child and unblocks promises", async () => {
  // Case 1: abort while write() is stuck in drain.
  const stdin1 = makeFakeStdin(false);
  const child1 = makeFakeChild(stdin1);
  child1.kill = (sig) => {
    child1.killedWith.push(sig);
    queueMicrotask(() => { child1.exitCode = 137; child1.signalCode = "SIGKILL"; child1.emit("close", 137, "SIGKILL"); });
    return true;
  };
  const s1 = new RustFramesPipeSession({
    outputPath: path.join(os.tmpdir(), "unused-abort1.mp4"), frameBytes: 16, napiMod: null, sessionId: null, child: child1,
  });
  const w1 = s1.writeFrame(Buffer.alloc(16, 2));
  await sleep(5);
  await withDeadline(s1.abort(new Error("test abort")));
  assert.deepEqual(child1.killedWith, ["SIGKILL"]);
  await withDeadline(assert.rejects(w1));

  // Case 2: abort while finish() is waiting on stdin.end callback / child exit.
  const stdin2 = makeFakeStdin(true);
  const child2 = makeFakeChild(stdin2);
  child2.kill = (sig) => {
    child2.killedWith.push(sig);
    queueMicrotask(() => { child2.exitCode = 137; child2.signalCode = "SIGKILL"; child2.emit("close", 137, "SIGKILL"); });
    return true;
  };
  const s2 = new RustFramesPipeSession({
    outputPath: path.join(os.tmpdir(), "unused-abort2.mp4"), frameBytes: 16, napiMod: null, sessionId: null, child: child2,
  });
  await s2.writeFrame(Buffer.alloc(16, 3));
  const fin = s2.finish();
  await sleep(5);
  // stdin.end callback intentionally never fires; only killing the child via abort() can unblock finish().
  await withDeadline(s2.abort(new Error("finish timeout kill")));
  await withDeadline(assert.rejects(fin, (e) => /aborted|closed|exited|finish timeout kill/.test(e.message)));
});

test("runRustRemux CLI execFileAsync honours external signal via SIGKILL killSignal", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ournotes-remux-abort-"));
  const preload = path.join(dir, "preload.cjs");
  const code = [
    "const M=require('node:module');const P=require('node:path');",
    "const o=M._resolveFilename;",
    "M._resolveFilename=function(r,...a){if(P.basename(r)==='remux')return __filename;return o.call(this,r,...a);};",
    "setInterval(()=>{},1000);",
  ].join("\n");
  fs.writeFileSync(preload, code);
  const posixPreload = preload.split(path.sep).join("/");

  const prevExporter = process.env.OURNOTES_RUST_EXPORTER_PATH;
  const prevNapi = process.env.OURNOTES_USE_RUST_NAPI;
  const prevNodeOptions = process.env.NODE_OPTIONS;
  try {
    process.env.OURNOTES_RUST_EXPORTER_PATH = process.execPath;
    process.env.OURNOTES_USE_RUST_NAPI = "0";
    process.env.NODE_OPTIONS = `${prevNodeOptions ? `${prevNodeOptions} ` : ""}--require "${posixPreload}"`;
    resetRustExporterCache();

    const ac = new AbortController();
    let settled = false;
    const run = runRustRemux({
      videoPath: path.join(dir, "in.mp4"), outputPath: path.join(dir, "out.mp4"),
      frameCount: 10, fps: 30, signal: ac.signal,
    }).then((v) => { settled = true; return v; }, (e) => { settled = true; throw e; });
    // Negative control: child is genuinely hung before we abort.
    await sleep(200);
    assert.equal(settled, false, "fake remux CLI is still hung before abort");
    ac.abort(new Error("task timeout abort"));
    await withDeadline(assert.rejects(run, (e) => e.name === "AbortError" || e.code === "ABORT_ERR"), 3000);
  } finally {
    resetRustExporterCache();
    if (prevExporter === undefined) delete process.env.OURNOTES_RUST_EXPORTER_PATH;
    else process.env.OURNOTES_RUST_EXPORTER_PATH = prevExporter;
    if (prevNapi === undefined) delete process.env.OURNOTES_USE_RUST_NAPI;
    else process.env.OURNOTES_USE_RUST_NAPI = prevNapi;
    if (prevNodeOptions === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = prevNodeOptions;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
