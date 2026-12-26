// Pure, zero-dependency lip-sync analyzer over a precomputed voice envelope (Rust ournotes-audio LipSyncEnvelope:
// { values, frameMs, releaseStep, durationMs, audioDurationMs }). Shared by the product engine (src/story) and the
// host's sitePatches wrapper in the render page. Pure function of virtual playback time: repeated calls at the same
// time return the identical openY (Object.is-equal), and out-of-range / negative times return openY 0.

export const createPrecomputedLipAnalyzer = (track, getTimeSec) => {
  const values = track && (Array.isArray(track.values) || ArrayBuffer.isView(track.values)) ? track.values : [];
  const len = values.length;
  const rawFrameMs = Number(track?.frameMs);
  const frameMs = Number.isFinite(rawFrameMs) && rawFrameMs > 0 ? rawFrameMs : 1000 / 60;
  const rawRelease = track?.releaseStep;
  const releaseStep = typeof rawRelease === "number" && Number.isFinite(rawRelease) && rawRelease >= 0
    ? Math.floor(rawRelease)
    : -1;
  return {
    isAvailable: true,
    getOpenInfo() {
      if (!len) return { openY: 0 };
      const t = Number(typeof getTimeSec === "function" ? getTimeSec() : NaN);
      if (!Number.isFinite(t) || t < 0) return { openY: 0 };
      const idx = Math.floor((t * 1000) / frameMs);
      if (idx < 0 || idx >= len || (releaseStep >= 0 && idx > releaseStep)) return { openY: 0 };
      const v = Number(values[idx]);
      if (!Number.isFinite(v) || v <= 0) return { openY: 0 };
      return { openY: v >= 1 ? 1 : v };
    },
  };
};
