import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { computeLipSync } from "../export/rustExporter.js";
import { writeWav } from "../render/ffmpeg.js";
import { computeVoiceLipSyncTracks, lipSyncTracksBySoundId } from "../render/lipSyncTracks.js";
import { makePcmRmsAnalyzer, patchCharacter } from "../render/sitePatches.js";
import { createPrecomputedLipAnalyzer } from "../../src/live2d/precomputed-lipsync.js";
import { startVoiceLipSync, stopLipSyncAndCloseMouth } from "../../src/story/commands/talk.js";
import { tmpDir } from "./helpers.mjs";

// 0.5s silence -> 1.0s 0.4-amp 440Hz sine -> 0.5s silence at 48 kHz mono (2.0s total).
const makeVoiceWav = (file) => {
  const sr = 48000;
  const pcm = new Float32Array(sr * 2);
  for (let i = Math.floor(0.5 * sr); i < Math.floor(1.5 * sr); i++) {
    pcm[i] = Math.sin((2 * Math.PI * 440 * i) / sr) * 0.4;
  }
  writeWav(file, 1, sr, pcm);
  return file;
};

const trackJsonFromEnvelope = (env) => ({
  values: Array.from(env.values, (v) => Math.round(v * 10000) / 10000),
  frameMs: env.frameMs,
  releaseStep: env.releaseStep,
  durationMs: env.durationMs,
  audioDurationMs: env.audioDurationMs,
});

const makeCh = (motionSync = false) => ({
  isMotionSyncEnabled: motionSync,
  isLipSyncEnabled: false,
  analyzer: null,
  msSrc: null,
  mouth: -1,
  lipMode: null,
  setLipSyncPresentationMode(v) { this.lipMode = v; },
  setLipsAnalyzer(a) { this.analyzer = a; },
  setLipSyncEnabled(v) { this.isLipSyncEnabled = !!v; },
  setMotionSyncSource(src) { this.msSrc = src; },
  clearMotionSyncSource() { this.msSrc = null; },
  setMouthOpening(v) { this.mouth = v; },
  stopTimedPseudoLipSync() { this.pseudoStopped = true; },
  startTimedPseudoLipSync() { this.pseudoStarted = true; },
});

test("precomputed lip analyzer contract: isAvailable, getOpenInfo pure virtual-clock lookup, 0 out of range", async () => {
  const dir = tmpDir("ournotes-liptrack-unit-");
  const wav = makeVoiceWav(path.join(dir, "env.wav"));
  const env = await computeLipSync({ path: wav });
  assert.equal(env.frameMs > 0, true);
  const track = trackJsonFromEnvelope(env);

  let loopTime = 10;
  const startT = 10;
  const analyzer = createPrecomputedLipAnalyzer(track, () => loopTime - startT);
  assert.equal(analyzer.isAvailable, true);
  assert.equal(typeof analyzer.getOpenInfo, "function");

  loopTime = startT + 0.2; // t=0.2s: inside 0.5s leading silence
  assert.equal(analyzer.getOpenInfo().openY, 0);

  loopTime = startT + 1.0; // t=1.0s: 0.5s into the 1s sine segment
  const a = analyzer.getOpenInfo().openY;
  const b = analyzer.getOpenInfo().openY;
  assert.ok(a > 0.1, `expected openY > 0.1 in sine segment, got ${a}`);
  assert.ok(Object.is(a, b), "repeated same-time calls return Object.is-equal openY");

  loopTime = startT + 10; // far past end
  assert.equal(analyzer.getOpenInfo().openY, 0);
  loopTime = startT - 0.5; // negative voice time
  assert.equal(analyzer.getOpenInfo().openY, 0);
});

test("computeVoiceLipSyncTracks caches by file metadata, yields, and maps to soundId-keyed JSON", async () => {
  const dir = tmpDir("ournotes-liptrack-cache-");
  const wav1 = makeVoiceWav(path.join(dir, "v1.wav"));
  const wav2 = makeVoiceWav(path.join(dir, "v2.wav"));
  let computeCalls = 0;
  const countingCompute = async (input) => { computeCalls++; return computeLipSync(input); };
  const cache = new Map();
  const voices = new Map([[1, { file: wav1 }], [2, { file: wav2 }], [3, { file: wav1 }]]);
  const tracks = await computeVoiceLipSyncTracks(voices, { compute: countingCompute, cache, yieldEvery: 1 });
  assert.equal(computeCalls, 2, "same file path+mtime+size computed only once across beats");
  assert.equal(tracks.size, 3);
  assert.ok(tracks.get(1).values.length > 0);
  const bySound = lipSyncTracksBySoundId(tracks, 900000);
  assert.ok(Array.isArray(bySound["900001"].values));
  assert.deepEqual(bySound["900001"].values, bySound["900003"].values);
});

test("siteEngine:false startVoiceLipSync prefers MotionSync, uses track on p.ctx.loop clock, and IgnoreLipSync stays closed", async () => {
  const dir = tmpDir("ournotes-liptrack-talk-");
  const wav = makeVoiceWav(path.join(dir, "talk.wav"));
  const track = trackJsonFromEnvelope(await computeLipSync({ path: wav }));

  const loop = { time: 10 };
  const info = { id: 7, soundId: 900001, t0: 10 };
  const pcmSrc = { sampleRate: 48000, pull: () => new Float32Array(0) };
  const p = {
    ctx: { loop, audio: { pcmSource: () => pcmSrc }, data: {} },
    session: { lipSyncTracks: { "900001": track }, motionSyncVoices: new Map(), activeVoiceLipSync: new Map() },
    speedRate: () => 1,
  };

  // Precomputed track used when MotionSync disabled; virtual clock is loop.time - info.t0.
  const ch = makeCh(false);
  startVoiceLipSync(p, ch, info, false);
  assert.ok(ch.analyzer && ch.analyzer.isAvailable === true);
  loop.time = 10.2;
  assert.equal(ch.analyzer.getOpenInfo().openY, 0);
  loop.time = 11.0;
  assert.ok(ch.analyzer.getOpenInfo().openY > 0.1);

  // MotionSync has priority over precomputed track.
  const chMs = makeCh(true);
  startVoiceLipSync(p, chMs, info, false);
  assert.equal(chMs.msSrc, pcmSrc);
  assert.equal(chMs.analyzer, null, "MotionSync character never gets precomputed track analyzer attached");

  // IgnoreLipSync: no lip sync started and mouth closed.
  const chIgnore = makeCh(false);
  startVoiceLipSync(p, chIgnore, info, true);
  assert.equal(chIgnore.analyzer, null);
  assert.equal(chIgnore.isLipSyncEnabled, false);
  assert.equal(chIgnore.lipMode, 0);

  stopLipSyncAndCloseMouth(p, ch);
  assert.equal(ch.isLipSyncEnabled, false);
  assert.equal(ch.analyzer, null);
  assert.equal(ch.mouth, 0);
});

test("siteEngine:true non-MotionSync patch uses precomputed track instead of 40ms coarse RMS; MotionSync untouched", () => {
  const track = { values: [0, 0, 0, 0, 0, 0, 0.5, 0.7, 0.8], frameMs: 1000 / 60, releaseStep: 8 };
  let t = 0.2;
  const ch = makeCh(false);
  patchCharacter(ch, { siteEngine: true, crilips: null, getTalkLength: () => 10 });
  const src = {
    sampleRate: 48000, hasPcm: true,
    latest() { throw new Error("coarse RMS latest() must not be used when precomputed track exists"); },
    lipSyncTrack: track,
    trackTimeSec: () => t,
  };
  ch.setLipsAnalyzer(src);
  assert.ok(ch.analyzer && ch.analyzer.isAvailable === true, "track analyzer passed straight through to character");
  assert.equal(ch.analyzer.getOpenInfo().openY, 0);
  t = 7 * (1000 / 60) / 1000 + 0.002; // index 7
  assert.ok(Math.abs(ch.analyzer.getOpenInfo().openY - 0.7) < 1e-6);
  assert.equal(ch.pseudoStarted, undefined, "track analyzer does not trigger timed pseudo fallback");

  // makePcmRmsAnalyzer itself delegates cleanly when track attached, keeps RMS behavior otherwise.
  const direct = makePcmRmsAnalyzer({ ...src, latest: () => new Float32Array(10) });
  assert.ok(Math.abs(direct.getOpenInfo().openY - 0.7) < 1e-6);

  const chMs = makeCh(true);
  patchCharacter(chMs, { siteEngine: true, crilips: null });
  assert.equal(chMs._siteLipSyncPatched, undefined, "MotionSync-enabled character is not patched");
});
