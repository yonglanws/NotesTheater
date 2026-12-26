// Host-side 60 Hz voice lip-sync precompute with a file-metadata-keyed cache (path + mtimeMs + size).
// Computes once per unique TTS WAV via Rust computeLipSync({ path }), yields the event loop periodically so NAPI
// sync calls do not starve other tasks, and returns JSON-safe plain-array tracks keyed by beat and (for the page
// job config) by VoiceID/soundId.

import fs from "node:fs";
import { computeLipSync } from "../export/rustExporter.js";

const DEFAULT_CACHE_LIMIT = 512;
const defaultTrackCache = new Map();

const envelopeToTrackJson = (env) => {
  const rawValues = env?.values;
  const values = rawValues && typeof rawValues.length === "number"
    ? Array.from(rawValues, (v) => {
      const n = Number(v);
      return Number.isFinite(n) ? Math.round(n * 10000) / 10000 : 0;
    })
    : [];
  return {
    values,
    frameMs: Number(env?.frameMs) > 0 ? Number(env.frameMs) : 1000 / 60,
    releaseStep: Number.isFinite(Number(env?.releaseStep)) ? Number(env.releaseStep) : -1,
    durationMs: Number(env?.durationMs) || 0,
    audioDurationMs: Number(env?.audioDurationMs) || 0,
  };
};

// Map keyed by the same `beat` keys as `voices` Map. Never throws for individual file failures (those lines fall
// back to pseudo/coarse lip sync); throws only on external abort.
export const computeVoiceLipSyncTracks = async (voices, {
  signal = null, logger = null, yieldEvery = 10, compute = computeLipSync, cache = defaultTrackCache,
} = {}) => {
  const out = new Map();
  if (!voices || typeof voices[Symbol.iterator] !== "function" || !voices.size) return out;
  const stepYield = Math.max(1, Math.min(16, Math.round(yieldEvery) || 10));
  let count = 0;
  for (const [beat, audio] of voices) {
    if (signal?.aborted) throw signal.reason || new Error("aborted");
    const file = audio && typeof audio.file === "string" ? audio.file : "";
    count++;
    if (!file) continue;
    try {
      const st = fs.statSync(file);
      const key = `${file}\0${st.mtimeMs}\0${st.size}`;
      let track = cache.get(key);
      if (!track) {
        const env = await compute({ path: file });
        track = envelopeToTrackJson(env);
        if (cache.size >= DEFAULT_CACHE_LIMIT) {
          const oldest = cache.keys().next();
          if (!oldest.done) cache.delete(oldest.value);
        }
        cache.set(key, track);
      }
      if (track.values.length) out.set(beat, track);
    } catch (e) {
      if (signal?.aborted) throw signal.reason || e;
      logger?.warn?.(`lip-sync precompute failed for beat ${beat} (${e.message}); using fallback lip sync`);
    }
    if (count % stepYield === 0) await new Promise((r) => setImmediate(r));
  }
  return out;
};

// Convert a beat-keyed Map into a plain JSON object keyed by VoiceID/soundId for job config transport to the page.
export const lipSyncTracksBySoundId = (lipSyncTracks, baseSoundId = 900000) => {
  const out = {};
  if (!lipSyncTracks || typeof lipSyncTracks.forEach !== "function") return out;
  lipSyncTracks.forEach((track, beat) => {
    const n = Number(beat);
    if (Number.isFinite(n)) out[String(baseSoundId + n)] = track;
  });
  return out;
};
