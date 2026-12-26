// Runtime motion trace collection (pure JS, browser + Node safe, virtual clock only).
//
// Data contract (independent clean-room implementation of field naming shared with cross-repo tooling):
//   event object: {
//     seq: number,                 // 1-based strictly increasing per collector
//     t: number,                   // virtual clock seconds (loop.time via getTime), NEVER performance.now()/Date.now()
//     actorId: string,             // story character label (TargetName, or TargetName-index for multi-slot labels)
//     channel: 'body' | 'facial',
//     event: 'play' | 'end' | 'skip',
//     name: string,                // motion / expression name
//     storySnippetIndex: number|null, // core.lineIndex (0-based Talk line index), or null before the first Talk / unknown
//     reason?: string              // present only when non-empty (e.g. 'not found' for skip events)
//   }
//   collector.snapshot() -> { events: Event[], truncated: boolean, count: number } (count === events.length).
//
// Coverage note: body events come from Live2DCharacter._motionEvent ('start' -> 'play', 'end' -> 'end') plus
// '_charPlayMotion' missing-clip skip ('skip', reason 'not found'); facial events come from '_charPlayExpression'
// ('play' and missing-expression 'skip', reason 'not found') — expressions blend via parameters in this engine and have
// no separate 'end' callback, so facial 'end' is intentionally not synthesized.

export const MOTION_TRACE_DEFAULT_MAX_EVENTS = 20000;

export const createMotionTraceCollector = ({
  maxEvents = MOTION_TRACE_DEFAULT_MAX_EVENTS, getTime = null, getSnippetIndex = null,
} = {}) => {
  const rawCap = Number(maxEvents);
  const cap = Number.isFinite(rawCap) && rawCap > 0 ? Math.floor(rawCap) : MOTION_TRACE_DEFAULT_MAX_EVENTS;
  let events = [];
  let nextSeq = 0;
  let truncated = false;

  const push = ({ actorId = "", channel = "body", event = "play", name = "", reason = undefined } = {}) => {
    if (events.length >= cap) {
      truncated = true; // stop appending once full: bounded memory, keeps earliest sequence intact
      return false;
    }
    const rawT = typeof getTime === "function" ? Number(getTime()) : NaN;
    const rawIdx = typeof getSnippetIndex === "function" ? getSnippetIndex() : null;
    const kind = event === "start" ? "play" : (event === "end" || event === "skip" ? event : "play");
    const item = {
      seq: ++nextSeq,
      t: Number.isFinite(rawT) ? rawT : 0,
      actorId: actorId == null ? "" : String(actorId),
      channel: channel === "facial" ? "facial" : "body",
      event: kind,
      name: name == null ? "" : String(name),
      storySnippetIndex: typeof rawIdx === "number" && Number.isFinite(rawIdx) && rawIdx >= 0 ? Math.floor(rawIdx) : null,
    };
    if (reason !== undefined && reason !== null && reason !== "") item.reason = String(reason);
    events.push(item);
    return true;
  };

  return {
    push,
    get size() { return events.length; },
    get truncated() { return truncated; },
    snapshot() {
      return { events: events.map((e) => ({ ...e })), truncated, count: events.length };
    },
    reset() {
      events = [];
      nextSeq = 0;
      truncated = false;
    },
  };
};

// Attaches a motion trace collector to a story session (idempotent: returns the existing collector if already attached).
// On N's Live2DCharacter it subscribes via `ch.addMotionTraceListener` (an independent listener Set) and NEVER touches
// `ch.onMotion`. For foreign/site-engine characters without `addMotionTraceListener` it chains the existing `ch.onMotion`
// (calling the previous callback first) and wraps playExpression/playDefaultExpression, restoring them on detach.
export const attachMotionTrace = (session, { maxEvents = MOTION_TRACE_DEFAULT_MAX_EVENTS } = {}) => {
  if (!session || typeof session !== "object") throw new Error("attachMotionTrace: session is required");
  if (session._motionTraceHandle && session.motionTrace) return session.motionTrace;

  const collector = createMotionTraceCollector({
    maxEvents,
    getTime: () => Number(session.loop?.time),
    getSnippetIndex: () => (typeof session.core?.lineIndex === "number" ? session.core.lineIndex : null),
  });

  const cleanups = [];
  const actorLabelOf = (ch) => {
    try {
      const label = session.characters?.label?.(ch);
      if (label) return String(label);
    } catch { /* fall back to character name */ }
    return String(ch?.name || "");
  };

  for (const ch of session.characters?.values?.() || []) {
    if (!ch) continue;
    const actorId = actorLabelOf(ch);
    if (typeof ch.addMotionTraceListener === "function") {
      const listener = (entry) => { collector.push({ ...entry, actorId }); };
      ch.addMotionTraceListener(listener);
      cleanups.push(() => ch.removeMotionTraceListener?.(listener));
      continue;
    }

    // Fallback for characters from an external site-engine package without the listener fan-out.
    const prevOnMotion = ch.onMotion;
    const nextOnMotion = (type, detail) => {
      if (typeof prevOnMotion === "function") prevOnMotion(type, detail);
      collector.push({
        actorId, channel: "body", event: type === "start" ? "play" : "end", name: detail?.name ?? "",
      });
    };
    ch.onMotion = nextOnMotion;
    cleanups.push(() => { if (ch.onMotion === nextOnMotion) ch.onMotion = prevOnMotion; });

    const origPlayExpr = ch.playExpression;
    if (typeof origPlayExpr === "function") {
      const wrappedPlayExpr = function (name, ...rest) {
        const r = origPlayExpr.call(this, name, ...rest);
        if (name) collector.push({ actorId, channel: "facial", event: "play", name });
        return r;
      };
      ch.playExpression = wrappedPlayExpr;
      cleanups.push(() => { if (ch.playExpression === wrappedPlayExpr) ch.playExpression = origPlayExpr; });
    }
    const origPlayDefaultExpr = ch.playDefaultExpression;
    if (typeof origPlayDefaultExpr === "function") {
      const wrappedPlayDefault = function (...rest) {
        const r = origPlayDefaultExpr.call(this, ...rest);
        collector.push({ actorId, channel: "facial", event: "play", name: ch.defaultExpressionName || "" });
        return r;
      };
      ch.playDefaultExpression = wrappedPlayDefault;
      cleanups.push(() => { if (ch.playDefaultExpression === wrappedPlayDefault) ch.playDefaultExpression = origPlayDefaultExpr; });
    }
  }

  const detach = () => {
    while (cleanups.length) {
      const fn = cleanups.pop();
      try { fn(); } catch { /* ignore detach errors */ }
    }
  };
  session._motionTraceHandle = { collector, detach };
  session.motionTrace = collector;
  return collector;
};

// Detaches listeners (stops future recording) while keeping `session.motionTrace.snapshot()` readable.
export const detachMotionTrace = (session) => {
  const handle = session?._motionTraceHandle;
  if (!handle) return;
  try { handle.detach(); } catch { /* ignore */ }
  session._motionTraceHandle = null;
};
