import assert from "node:assert/strict";
import test from "node:test";
import { Live2DCharacter } from "../../src/live2d/character.js";
import { attachMotionTrace, createMotionTraceCollector, detachMotionTrace, MOTION_TRACE_DEFAULT_MAX_EVENTS }
  from "../../src/story/motionTrace.js";

const makeHarnessCharacter = ({ defaultMotion = "idle_default", defaultExpr = "exp_idle" } = {}) => {
  const ch = Object.create(Live2DCharacter.prototype);
  ch.clips = new Map([[defaultMotion, { name: defaultMotion }], ["m1", { name: "m1" }], ["m2", { name: "m2" }]]);
  ch.expressionIndex = new Map([[defaultExpr, 0], ["e1", 1]]);
  ch.showing = true;
  ch.pausing = false;
  ch.angle = { override: false, additive: false };
  ch.blink = { isBlinking: false };
  ch.isAutoEyeBlinking = true;
  ch.defaultMotionName = defaultMotion;
  ch.defaultExpressionName = defaultExpr;
  ch.ctl = { loopMotion: false, currentExpression: "", hasAppliedExpression: false };
  ch.expr = { fadeIn: 0, current: -1 };
  ch._traceListeners = new Set();
  ch.onMotion = null;
  ch._playAnimation = () => {};
  ch._resetExpressionParameters = () => {};
  return ch;
};

test("createMotionTraceCollector: monotonic seq, virtual clock t, snippet index, bounded cap and traceTruncated", () => {
  const times = [0.1, 0.2, 0.2, 0.5, 0.9];
  const snippets = [0, 1, 1, 2, 3];
  let i = 0;
  const c = createMotionTraceCollector({
    maxEvents: 3,
    getTime: () => times[Math.min(i, times.length - 1)],
    getSnippetIndex: () => snippets[Math.min(i, snippets.length - 1)],
  });
  assert.ok(MOTION_TRACE_DEFAULT_MAX_EVENTS >= 20000);

  for (let k = 0; k < 5; k++) {
    c.push({ actorId: "a", channel: k === 1 ? "facial" : "body", event: k === 2 ? "end" : "play", name: `m${k}` });
    i = k + 1;
  }
  const snap = c.snapshot();
  assert.equal(snap.events.length, 3, "array length capped at maxEvents");
  assert.equal(snap.count, 3);
  assert.equal(snap.truncated, true, "truncated flag set once cap exceeded");
  assert.deepEqual(snap.events.map((e) => e.seq), [1, 2, 3], "seq starts at 1 and strictly increases");
  assert.deepEqual(snap.events.map((e) => e.t), [0.1, 0.2, 0.2], "t equals injected virtual clock values exactly");
  assert.deepEqual(snap.events.map((e) => e.storySnippetIndex), [0, 1, 1]);
  assert.equal(snap.events[1].channel, "facial");

  // Missing/invalid clock and negative snippet index fall back cleanly without NaN/-1.
  const c2 = createMotionTraceCollector({ getTime: () => NaN, getSnippetIndex: () => -1 });
  c2.push({ actorId: "a", channel: "body", event: "skip", name: "gone", reason: "not found" });
  const ev = c2.snapshot().events[0];
  assert.equal(ev.t, 0);
  assert.equal(ev.storySnippetIndex, null);
  assert.equal(ev.reason, "not found");
  assert.equal(Object.hasOwn(ev, "reason"), true);
  c2.reset();
  assert.deepEqual(c2.snapshot(), { events: [], truncated: false, count: 0 });
});

test("Live2DCharacter fan-out records body/facial play/end/skip with virtual clock and keeps pre-existing onMotion", () => {
  const ch = makeHarnessCharacter();
  const loop = { time: 0 };
  const core = { lineIndex: -1 };
  const onMotionCalls = [];
  const originalOnMotion = (type, detail) => onMotionCalls.push([type, detail]);
  ch.onMotion = originalOnMotion; // business callback set BEFORE trace attachment

  const session = { loop, core, characters: { values: () => [ch], label: () => "tomori" } };
  const collector = attachMotionTrace(session);
  assert.equal(session.motionTrace, collector);
  assert.equal(attachMotionTrace(session), collector, "attachMotionTrace is idempotent");
  assert.equal(ch.onMotion, originalOnMotion, "native fan-out never replaces ch.onMotion reference");

  // Before first Talk line (lineIndex -1 -> storySnippetIndex null).
  loop.time = 0.1;
  ch.playMotion("m1", 0.1);
  ch.playMotion("missing_motion", 0.1);

  // During Talk line 0 (lineIndex 0 -> storySnippetIndex 0).
  loop.time = 1.25;
  core.lineIndex = 0;
  ch.playExpression("e1", 0.2);
  ch.playExpression("missing_expr", 0.2);

  // During Talk line 1 motion natural end.
  loop.time = 2.5;
  core.lineIndex = 1;
  ch._motionEvent("end", "m1");

  const snap = collector.snapshot();
  assert.equal(snap.truncated, false);
  assert.deepEqual(snap.events.map((e) => e.seq), [1, 2, 3, 4, 5]);
  assert.deepEqual(snap.events.map((e) => e.t), [0.1, 0.1, 1.25, 1.25, 2.5], "t equals virtual clock, not wall clock");
  for (let k = 1; k < snap.events.length; k++) assert.ok(snap.events[k].t >= snap.events[k - 1].t, "t non-decreasing");

  assert.deepEqual(snap.events.map((e) => [e.channel, e.event, e.name]), [
    ["body", "play", "m1"],
    ["body", "skip", "missing_motion"],
    ["facial", "play", "e1"],
    ["facial", "skip", "missing_expr"],
    ["body", "end", "m1"],
  ]);
  assert.deepEqual(snap.events.map((e) => e.storySnippetIndex), [null, null, 0, 0, 1]);
  assert.equal(snap.events[1].reason, "not found");
  assert.equal(snap.events[3].reason, "not found");
  assert.ok(snap.events.every((e) => e.actorId === "tomori"));

  // Original onMotion callback still fired for real body start/end (and not for skipped missing motions).
  assert.deepEqual(onMotionCalls, [
    ["start", { name: "m1", loop: false }],
    ["end", { name: "m1" }],
  ]);

  // A throwing diagnostic listener never breaks motion state machine or onMotion.
  ch.addMotionTraceListener(() => { throw new Error("rogue listener"); });
  loop.time = 3.0;
  assert.doesNotThrow(() => ch.playMotion("m2", 0.1));
  assert.equal(onMotionCalls.length, 3);

  // After detach, collector stops growing but snapshot remains readable (as after StorySession.dispose()).
  detachMotionTrace(session);
  const countAfterDetach = collector.snapshot().count;
  loop.time = 4.0;
  ch.playMotion("m1", 0.1);
  assert.equal(collector.snapshot().count, countAfterDetach);
});

test("attachMotionTrace fallback chains foreign onMotion (site engine) and restores it on detach", () => {
  const foreignCalls = [];
  const originalOnMotion = (type, detail) => foreignCalls.push([type, detail]);
  const origPlayExpr = function (name) { this.lastExpr = name; return "expr-ok"; };
  const foreignCh = {
    name: "prefab-name", defaultExpressionName: "exp_def", onMotion: originalOnMotion,
    playExpression: origPlayExpr,
    playDefaultExpression() { this.lastExpr = this.defaultExpressionName; return "def-ok"; },
  };
  const loop = { time: 0 };
  const session = { loop, core: { lineIndex: 3 }, characters: { values: () => [foreignCh], label: () => "actorX" } };
  const collector = attachMotionTrace(session);

  loop.time = 0.5;
  foreignCh.onMotion("start", { name: "bodyA" });
  loop.time = 0.75;
  assert.equal(foreignCh.playExpression("faceB"), "expr-ok", "wrapped playExpression preserves return value");
  assert.equal(foreignCh.lastExpr, "faceB", "original playExpression implementation still ran");
  assert.equal(foreignCh.playDefaultExpression(), "def-ok");

  const evs = collector.snapshot().events;
  assert.deepEqual(evs.map((e) => [e.actorId, e.channel, e.event, e.name, e.t, e.storySnippetIndex]), [
    ["actorX", "body", "play", "bodyA", 0.5, 3],
    ["actorX", "facial", "play", "faceB", 0.75, 3],
    ["actorX", "facial", "play", "exp_def", 0.75, 3],
  ]);
  assert.equal(foreignCalls.length, 1, "original onMotion callback invoked alongside trace recording");

  detachMotionTrace(session);
  assert.equal(foreignCh.onMotion, originalOnMotion, "detach restores exact original onMotion reference");
  assert.equal(foreignCh.playExpression, origPlayExpr, "detach restores original playExpression reference");
  foreignCh.onMotion("end", { name: "bodyA" });
  assert.equal(foreignCalls.length, 2, "original onMotion still live after detach");
  assert.equal(collector.snapshot().count, 3, "collector stopped recording after detach");
});
