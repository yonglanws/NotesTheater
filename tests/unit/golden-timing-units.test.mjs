import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { SCRIPT_FORMAT, parseScript } from "../../scripts/lib/story-author/script.js";
import { StoryPlayerCore } from "../../src/story/player-core.js";

const vector = JSON.parse(
  fs.readFileSync(new URL("../../test-vectors/wait-and-delay-units.json", import.meta.url), "utf8"),
);

// Pure N seconds-to-seconds runtime duration model (AdvPlayerModel.calcDuration), speedRate = 1 at playbackSpeed = 10.
const core = Object.assign(Object.create(StoryPlayerCore.prototype), { shortCutIndex: -1, playbackSpeed: 10 });

const PAUSE_MIN_SEC = 0.01;
const PAUSE_MAX_SEC = 60; // script.js MAX_PAUSE

// Real author-script pause parser (scripts/lib/story-author/script.js parseScript): validates `pause` seconds
// with min 0.01 / max MAX_PAUSE(60) and compiles to engine `Delay { Duration }` in seconds (script.js:2480).
const parsePauseBeat = (raw) => {
  const res = parseScript({
    format: SCRIPT_FORMAT,
    base: "stories/1.json",
    language: "japanese",
    cast: { tomori: { model: "model_a", name: "Tomori" } },
    beats: [{ pause: raw }],
  });
  assert.ok(res.script && Array.isArray(res.script.beats), "parseScript returns parsed script object");
  const pauseErrors = res.errors.filter((e) => e.path === "/beats/0/pause");
  return { beat: res.script.beats[0], pauseErrors };
};

test("golden wait-and-delay-units: N declares all-seconds pause contract", () => {
  assert.equal(vector.nContracts.durationUnit, "seconds");
  assert.equal(vector.nContracts.nonNegativeRequired, true);
});

test("golden wait-and-delay-units: rawProbeInputs stay finite, non-negative and capped at MAX_PAUSE seconds", () => {
  for (const raw of vector.rawProbeInputs) {
    assert.equal(typeof raw, "number");
    const { beat, pauseErrors } = parsePauseBeat(raw);
    const inRange = raw >= PAUSE_MIN_SEC && raw <= PAUSE_MAX_SEC;
    if (inRange) {
      assert.deepEqual(pauseErrors, [], `in-range pause ${raw} should parse cleanly`);
      assert.equal(beat.pause, raw, "accepted pause keeps its seconds value (no *1000 ms drift)");
    } else {
      // Negative/zero/above-60s inputs are rejected at the author-script boundary and omitted from the parsed beat.
      assert.ok(pauseErrors.some((e) => e.code === "range"), `out-of-range pause ${raw} must raise range error`);
      assert.equal(beat.pause, undefined, `out-of-range pause ${raw} is omitted, never compiled`);
    }

    // Runtime defense in depth: calcDuration never yields NaN/Infinity or negative seconds for raw inputs.
    const runtimeSec = core.calcDuration(raw, 0);
    assert.ok(Number.isFinite(runtimeSec) && runtimeSec >= 0, `calcDuration(${raw}, 0) = ${runtimeSec} not finite >= 0`);
  }

  // Non-finite IEEE values: rejected by author parser as type errors; runtime calcDuration falls back to def = 0.
  for (const bad of [NaN, Infinity, -Infinity]) {
    const { beat, pauseErrors } = parsePauseBeat(bad);
    assert.ok(pauseErrors.some((e) => e.code === "type"), `non-finite pause ${bad} must raise type error`);
    assert.equal(beat.pause, undefined);
    assert.equal(core.calcDuration(bad, 0), 0);
  }

  // Upper-bound summary: author pause seconds are bounded by MAX_PAUSE = 60s (well below full-video
  // maxDurationSec <= 3600s and its maxFrames render cap); calcDuration itself is an uncapped linear seconds scaler.
  assert.ok(PAUSE_MAX_SEC < 3600);
});

test("golden wait-and-delay-units: aiContinuityScan seconds slope has no thousand-fold step cliff", () => {
  const { from, to, step } = vector.aiContinuityScan;
  const samples = [];
  for (let x = from; x <= to + 1e-12; x = Number((x + step).toFixed(10))) {
    const { beat, pauseErrors } = parsePauseBeat(x);
    assert.deepEqual(pauseErrors, [], `continuity sample ${x}s must be valid`);
    assert.ok(Number.isFinite(beat.pause) && beat.pause >= 0);
    assert.equal(beat.pause, x, "pause output is identical seconds");
    samples.push(beat.pause);
  }
  assert.ok(samples.length >= 30, "continuity scan collected dense samples");

  // N's function maps seconds -> seconds with slope 1 inside [PAUSE_MIN_SEC, MAX_PAUSE]. Adjacent delta for a
  // `step`-second input step is `step` seconds (0.5s), i.e. 500ms equivalent — well under S's maxAdjacentDeltaMs=2000ms
  // AND never a thousand-fold unit jump (a s/ms mix-up would jump by 500s per step here).
  for (let i = 1; i < samples.length; i++) {
    const deltaSec = Math.abs(samples[i] - samples[i - 1]);
    assert.ok(deltaSec <= step * 1 + 1e-9, `adjacent delta ${deltaSec}s exceeds ${step}s input step at index ${i}`);
    assert.ok(deltaSec * 1000 <= vector.aiContinuityScan.maxAdjacentDeltaMs, "ms-equivalent delta under bound");
  }
});
