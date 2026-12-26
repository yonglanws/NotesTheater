import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";

import { repairActingHygieneInvariants } from "../ai/officialLinter.js";
import { extractPromptMentionedModels, fallbackCastPlan } from "../ai/staged.js";
import { Sq8VectorStore } from "../rag/vectorIndex.js";
import { Live2DDrawing } from "../../src/live2d/drawing.js";

function translationX(x) {
  return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, 0, 1]);
}

function makeMatrixBatchDrawing(transforms) {
  const calls = { multiDraw: [], drawElements: 0, appliedWorlds: [] };
  let lastCounts = null;
  const multiDrawExt = {
    multiDrawElementsWEBGL(_mode, counts, _co, _type, _offsets, _oo, count) {
      lastCounts = counts;
      calls.multiDraw.push({ counts: Array.from(counts.slice(0, count)), count });
    },
  };
  const gl = {
    TRIANGLES: 4, UNSIGNED_SHORT: 0x1403, ARRAY_BUFFER: 0x8892, DYNAMIC_DRAW: 0x88e8,
    getExtension: (name) => (name === "WEBGL_multi_draw" ? multiDrawExt : null),
    enable: () => {}, disable: () => {}, blendFuncSeparate: () => {}, blendEquationSeparate: () => {},
    depthMask: () => {}, depthFunc: () => {}, cullFace: () => {}, colorMask: () => {},
    bindVertexArray: () => {}, bindBuffer: () => {}, bufferData: () => {}, bufferSubData: () => {},
    drawElements: () => { calls.drawElements++; },
  };
  const mat = { keywords: [], floats: {}, colors: {} };
  const prog = {
    apply: (sheets) => {
      const m = sheets[3] && sheets[3].unity_ObjectToWorld;
      calls.appliedWorlds.push(m ? m[12] : null);
    },
  };
  const state = {
    src: 1, dst: 0, srcA: 1, dstA: 0, op: 0, opA: 0, colMask: 15, zTest: 0, zWrite: 0, cull: 0,
    offsetFactor: 0, offsetUnits: 0, stencilFront: [0, 0, 0, 0], stencilBack: [0, 0, 0, 0],
  };
  const tex = { id: "tex0" };
  const drawing = Object.create(Live2DDrawing.prototype);
  drawing.gl = gl;
  drawing.lib = { program: () => prog, state: () => state };
  drawing.ch = {
    isShowing: true,
    renderers: transforms.map((transform, i) => ({
      index: i, enabled: true, sortingOrder: 0, material: mat, texture: tex, transform,
      lightingEnabled: 0, multiplyColor: [1, 1, 1, 1], screenColor: [0, 0, 0, 1], maskTile: null, maskTransform: null,
      meshes: [{ pos: new Float32Array(4), color: new Float32Array(4) }], front: 0,
    })),
    multiplyTexture: { texture: null, uv: { x: 0, y: 0, z: 1, w: 1 }, intensity: 0, amplitude: { x: 0, y: 0 }, frequency: 0 },
    rc: { opacity: 1 },
    rim: { enabled: false, threshold: 0, smoothness: 0, color: null },
    shadowIntensity: 0,
  };
  drawing.white = tex;
  drawing.textures = new Map([[tex, tex]]);
  drawing.slots = transforms.map((_t, i) => ({ base: i * 2, first: i * 6, count: 6, pos: null, color: null }));
  drawing.positions = new Float32Array(transforms.length * 4);
  drawing.colors = new Float32Array(transforms.length * 8);
  drawing.buf = { pos: {}, color: {} };
  drawing.indexType = gl.UNSIGNED_SHORT;
  drawing.indexSize = 2;
  drawing.last = { prog: null, state: null, vao: null };
  drawing.multiDraw = multiDrawExt;
  drawing._batch = null;
  drawing.batchCounts = new Int32Array(Math.max(1, transforms.length));
  drawing.batchOffsets = new Int32Array(Math.max(1, transforms.length));
  drawing._vao = () => ({});
  return { drawing, calls, lastCountsRef: () => lastCounts };
}

describe("MSST beta4 optimizations & fixes ported to ournotes-player", () => {
  test("Sq8VectorStore uses contiguous Int8Array slab across load, dot, prune, and save", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "on-sq8-contig-"));
    try {
      const store = new Sq8VectorStore({ cacheDir: tmpDir, model: "test-embed", dims: 4 });
      store.putBatch([
        { chunkHash: "h1", vector: [1, 0, 0, 0] },
        { chunkHash: "h2", vector: [0, 1, 0, 0] },
        { chunkHash: "h3", vector: [0, 0, 1, 0] },
      ]);
      assert.equal(store.save(), true);
      assert.equal(store._extraRows.length, 0);
      assert.equal(store._baseCount, 3);
      assert.ok(store._baseData instanceof Int8Array);
      assert.equal(store._baseData.length, 12);

      const reloaded = new Sq8VectorStore({ cacheDir: tmpDir, model: "test-embed", dims: 4 });
      assert.equal(reloaded.load(), true);
      assert.equal(reloaded.size, 3);
      assert.equal(reloaded._baseCount, 3);
      assert.equal(reloaded._extraRows.length, 0);

      const r1 = reloaded.get("h1");
      assert.ok(r1 && r1.q.buffer === reloaded._baseData.buffer);
      assert.ok(Math.abs(reloaded.dot("h2", new Float32Array([0, 1, 0, 0])) - 1) < 0.02);

      // Add a new row into _extraRows, then prune h1 and confirm compaction back into a single slab.
      reloaded.putBatch([{ chunkHash: "h4", vector: [0, 0, 0, 1] }]);
      assert.equal(reloaded._extraRows.length, 1);
      assert.equal(reloaded.prune(["h2", "h4"]), 2);
      assert.equal(reloaded.size, 2);
      assert.equal(reloaded._baseCount, 2);
      assert.equal(reloaded._extraRows.length, 0);
      assert.ok(Math.abs(reloaded.dot("h4", new Float32Array([0, 0, 0, 1])) - 1) < 0.02);
      assert.equal(reloaded.save(), true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("Live2DDrawing uses bufferSubData and batches identical-state drawables via WEBGL_multi_draw", () => {
    const calls = { bufferData: 0, bufferSubData: 0, multiDraw: [], drawElements: 0 };
    const multiDrawExt = {
      multiDrawElementsWEBGL(mode, counts, _co, type, offsets, _oo, count) {
        calls.multiDraw.push({
          mode,
          counts: Array.from(counts.slice(0, count)),
          type,
          offsets: Array.from(offsets.slice(0, count)),
          count,
        });
      },
    };
    const gl = {
      TRIANGLES: 4,
      UNSIGNED_SHORT: 0x1403,
      ARRAY_BUFFER: 0x8892,
      ELEMENT_ARRAY_BUFFER: 0x8893,
      DYNAMIC_DRAW: 0x88e8,
      STATIC_DRAW: 0x88e4,
      getExtension: (name) => (name === "WEBGL_multi_draw" ? multiDrawExt : null),
      enable: () => {},
      disable: () => {},
      blendFuncSeparate: () => {},
      blendEquationSeparate: () => {},
      depthMask: () => {},
      depthFunc: () => {},
      cullFace: () => {},
      colorMask: () => {},
      bindVertexArray: () => {},
      bindBuffer: () => {},
      bufferData: () => { calls.bufferData++; },
      bufferSubData: () => { calls.bufferSubData++; },
      drawElements: () => { calls.drawElements++; },
    };

    const tfA = { id: "A" };
    const tfB = { id: "B" };
    const matA = { keywords: [], floats: {}, colors: {} };
    const matB = { keywords: [], floats: {}, colors: { _Color: [1, 0, 0, 1] } };
    const prog = { apply: () => {} };
    const state = {
      src: 1,
      dst: 0,
      srcA: 1,
      dstA: 0,
      op: 0,
      opA: 0,
      colMask: 15,
      zTest: 0,
      zWrite: 0,
      cull: 0,
      offsetFactor: 0,
      offsetUnits: 0,
      stencilFront: [0, 0, 0, 0],
      stencilBack: [0, 0, 0, 0],
    };
    const tex = { id: "tex0" };
    const drawing = Object.create(Live2DDrawing.prototype);
    drawing.gl = gl;
    drawing.lib = { program: () => prog, state: () => state };
    drawing.ch = {
      isShowing: true,
      renderers: [
        { index: 0, enabled: true, material: matA, texture: tex, transform: tfA, lightingEnabled: 0, multiplyColor: [1, 1, 1, 1], screenColor: [0, 0, 0, 1], maskTile: null, maskTransform: null, meshes: [{ pos: new Float32Array(4), color: new Float32Array(4) }], front: 0 },
        { index: 1, enabled: true, material: matA, texture: tex, transform: tfA, lightingEnabled: 0, multiplyColor: [1, 1, 1, 1], screenColor: [0, 0, 0, 1], maskTile: null, maskTransform: null, meshes: [{ pos: new Float32Array(4), color: new Float32Array(4) }], front: 0 },
        // Different material instance MUST flush and draw separately even with same prog/state/transform.
        { index: 2, enabled: true, material: matB, texture: tex, transform: tfA, lightingEnabled: 0, multiplyColor: [1, 1, 1, 1], screenColor: [0, 0, 0, 1], maskTile: null, maskTransform: null, meshes: [{ pos: new Float32Array(4), color: new Float32Array(4) }], front: 0 },
        // Different object transform reference MUST flush and start a separate batch.
        { index: 3, enabled: true, material: matB, texture: tex, transform: tfB, lightingEnabled: 0, multiplyColor: [1, 1, 1, 1], screenColor: [0, 0, 0, 1], maskTile: null, maskTransform: null, meshes: [{ pos: new Float32Array(4), color: new Float32Array(4) }], front: 0 },
      ],
      multiplyTexture: { texture: null, uv: { x: 0, y: 0, z: 1, w: 1 }, intensity: 0, amplitude: { x: 0, y: 0 }, frequency: 0 },
      rc: { opacity: 1 },
      rim: { enabled: false, threshold: 0, smoothness: 0, color: null },
      shadowIntensity: 0,
    };
    drawing.white = tex;
    drawing.textures = new Map([[tex, tex]]);
    drawing.slots = [
      { base: 0, first: 0, count: 6, pos: null, color: null },
      { base: 2, first: 6, count: 9, pos: null, color: null },
      { base: 4, first: 15, count: 3, pos: null, color: null },
      { base: 6, first: 18, count: 12, pos: null, color: null },
    ];
    drawing.positions = new Float32Array(16);
    drawing.colors = new Float32Array(32);
    drawing.buf = { pos: {}, color: {} };
    drawing.indexType = gl.UNSIGNED_SHORT;
    drawing.indexSize = 2;
    drawing.last = { prog: null, state: null, vao: null };
    drawing.multiDraw = multiDrawExt;
    drawing._batch = null;
    drawing._vao = () => ({});

    const items = drawing.items([]);
    assert.equal(calls.bufferData, 0);
    assert.equal(calls.bufferSubData, 2);

    Live2DDrawing.drawItems(items, (_it, prev) => ({
      prev,
      globals: {},
      perObject: () => ({}),
    }));
    assert.equal(calls.multiDraw.length, 1);
    assert.deepEqual(calls.multiDraw[0].counts, [6, 9]);
    assert.deepEqual(calls.multiDraw[0].offsets, [0, 12]);
    assert.equal(calls.drawElements, 2);
  });

  test("Live2DDrawing batches equal matrix values across distinct Transform instances with preallocated Int32Array reuse", () => {
    const mat = translationX(3);
    const transforms = [0, 1, 2, 3].map((i) => ({ id: `t${i}`, localToWorld: () => mat }));
    const { drawing, calls, lastCountsRef } = makeMatrixBatchDrawing(transforms);
    const items = drawing.items([]);
    const frameOf = (_it, prev) => ({ prev, globals: {}, perObject: (t) => ({ unity_ObjectToWorld: t.localToWorld() }) });
    Live2DDrawing.drawItems(items, frameOf);
    assert.equal(calls.multiDraw.length, 1);
    assert.equal(calls.multiDraw[0].count, 4);
    assert.deepEqual(calls.multiDraw[0].counts, [6, 6, 6, 6]);
    assert.equal(calls.drawElements, 0);
    assert.equal(calls.appliedWorlds.length, 1, "merged batch applies per-object uniforms once");

    const firstCounts = lastCountsRef();
    assert.ok(firstCounts instanceof Int32Array);
    calls.multiDraw.length = 0;
    Live2DDrawing.drawItems(items, frameOf);
    assert.equal(calls.multiDraw.length, 1);
    assert.equal(calls.multiDraw[0].count, 4);
    assert.equal(lastCountsRef(), firstCounts, "multiDrawElementsWEBGL reuses the preallocated Int32Array instance");
  });

  test("Live2DDrawing keeps different matrix values (x=0 vs x=2) in separate batches", () => {
    const t0a = { localToWorld: () => translationX(0) };
    const t0b = { localToWorld: () => translationX(0) };
    const t2a = { localToWorld: () => translationX(2) };
    const t2b = { localToWorld: () => translationX(2) };
    const { drawing, calls } = makeMatrixBatchDrawing([t0a, t0b, t2a, t2b]);
    Live2DDrawing.drawItems(drawing.items([]), (_it, prev) => ({
      prev,
      globals: {},
      perObject: (t) => ({ unity_ObjectToWorld: t.localToWorld() }),
    }));
    assert.equal(calls.multiDraw.length, 2, "two matrix groups produce two multiDraw calls");
    assert.deepEqual(calls.multiDraw.map((c) => c.count), [2, 2]);
    assert.deepEqual(calls.appliedWorlds, [0, 2], "each batch applied its own unity_ObjectToWorld translation");

    // Two singleton groups with differing matrices never merge into a multiDraw of 2.
    const two = makeMatrixBatchDrawing([{ localToWorld: () => translationX(0) }, { localToWorld: () => translationX(2) }]);
    Live2DDrawing.drawItems(two.drawing.items([]), (_it, prev) => ({
      prev,
      globals: {},
      perObject: (t) => ({ unity_ObjectToWorld: t.localToWorld() }),
    }));
    assert.equal(two.calls.multiDraw.length, 0);
    assert.equal(two.calls.drawElements, 2);
    assert.deepEqual(two.calls.appliedWorlds, [0, 2]);
  });

  test("Live2DDrawing snapshots matrices so mutating a shared scratch Float32Array never corrupts batch keys", () => {
    const scratch = translationX(0);
    const shared = { localToWorld: () => scratch };
    const transforms = [{ ...shared }, { ...shared }, { ...shared }];
    const { drawing, calls } = makeMatrixBatchDrawing(transforms);
    const items = drawing.items([]);
    const xsBeforeDraw = [0, 5, 0];
    let idx = 0;
    Live2DDrawing.drawItems(items, (_it, prev) => {
      scratch[12] = xsBeforeDraw[idx++];
      return { prev, globals: {}, perObject: (t) => ({ unity_ObjectToWorld: t.localToWorld() }) };
    });
    assert.equal(calls.multiDraw.length, 0, "x=0 -> x=5 -> x=0 sequence must not merge across different matrix values");
    assert.equal(calls.drawElements, 3);
    assert.deepEqual(calls.appliedWorlds, [0, 5, 0]);

    // Without in-place mutation, all three share the same matrix and merge into one batch.
    scratch[12] = 0;
    calls.drawElements = 0;
    calls.appliedWorlds.length = 0;
    Live2DDrawing.drawItems(items, (_it, prev) => ({ prev, globals: {}, perObject: (t) => ({ unity_ObjectToWorld: t.localToWorld() }) }));
    assert.equal(calls.multiDraw.length, 1);
    assert.equal(calls.multiDraw[0].count, 3);
    assert.equal(calls.drawElements, 0);
  });

  test("extractPromptMentionedModels & fallbackCastPlan respect explicitly named characters in order", () => {
    const catalog = {
      models: [
        { id: "m_cat_1", key: "alpha", name: "高松灯", character: "高松灯", band: "MyGO!!!!!", costume: "casual_spring_01", actionsKnown: true },
        { id: "m_cat_2", key: "beta", name: "千早爱音", character: "千早爱音", band: "MyGO!!!!!", costume: "casual_spring_01", actionsKnown: true },
        { id: "m_cat_3", key: "gamma", name: "要乐奈", character: "要乐奈", band: "MyGO!!!!!", costume: "live_01", actionsKnown: true },
        { id: "m_cat_4", key: "delta", name: "长崎素世", character: "长崎素世", band: "MyGO!!!!!", costume: "casual_spring_01", actionsKnown: true },
      ],
    };
    const mentioned = extractPromptMentionedModels({
      prompt: "让长崎素世和要乐奈在排练室聊新曲",
      catalog,
      limit: 3,
    });
    assert.deepEqual(mentioned.map((m) => m.id), ["m_cat_4", "m_cat_3"]);

    const plan = fallbackCastPlan({
      catalog,
      request: { prompt: "让长崎素世和要乐奈在排练室聊新曲" },
      config: { story: { maxOnStage: 3 } },
    });
    assert.deepEqual(plan.cast.map((c) => c.model), ["m_cat_4", "m_cat_3"]);
  });

  test("repairActingHygieneInvariants breaks immediate back-to-back nod motions on the same character", () => {
    const doc = {
      title: "test",
      cast: { a: { model: "m_a", name: "A" }, b: { model: "m_b", name: "B" } },
      beats: [
        { scene: "s1", positions: { a: "left", b: "right" } },
        { say: "a", text: "嗯，我知道了。", motion: "mtn_nod01", expression: "exp_idle01" },
        { say: "a", text: "那就按这个计划走吧。", motion: "mtn_nod02", expression: "exp_idle01" },
        { say: "b", text: "我也赞成。", motion: "mtn_nod01", expression: "exp_idle01" },
        { say: "a", text: "嗯！", motion: "mtn_nod01", expression: "exp_smile01" },
      ],
    };
    const catalog = {
      models: [
        { id: "m_a", motions: ["mtn_nod01", "mtn_nod02", "mtn_idle01"], expressions: ["exp_idle01", "exp_smile01"] },
        { id: "m_b", motions: ["mtn_nod01", "mtn_idle01"], expressions: ["exp_idle01"] },
      ],
    };
    const res = repairActingHygieneInvariants(doc, { catalog });
    assert.ok(res.fixedCount >= 1);
    assert.equal(doc.beats[1].motion, "mtn_nod01");
    assert.equal(doc.beats[2].motion, "mtn_idle01");
    // Separated by speaker B -> untouched.
    assert.equal(doc.beats[3].motion, "mtn_nod01");
    assert.equal(doc.beats[4].motion, "mtn_nod01");
  });

  test("extractPromptMentionedModels excludes absent-only mentions, honors explicit outfit, and locks no-BGM", () => {
    const catalog = {
      models: [
        { id: "m_a_cas", key: "a", name: "高松灯", character: "高松灯", band: "MyGO!!!!!", costume: "casual_spring_01", actionsKnown: true },
        { id: "m_a_live", key: "a", name: "高松灯", character: "高松灯", band: "MyGO!!!!!", costume: "live_01", actionsKnown: true },
        { id: "m_b_cas", key: "b", name: "千早爱音", character: "千早爱音", band: "MyGO!!!!!", costume: "casual_spring_01", actionsKnown: true },
        { id: "m_c_cas", key: "c", name: "长崎素世", character: "长崎素世", band: "MyGO!!!!!", costume: "casual_spring_01", actionsKnown: true },
      ],
      stages: [],
      music: [{ cue: "bgm_01" }],
    };
    const mentioned = extractPromptMentionedModels({
      prompt: "高松灯和长崎素世聊起千早爱音，两人穿着演出服，不要背景音乐",
      catalog,
      limit: 3,
    });
    assert.deepEqual(mentioned.map((m) => m.id), ["m_a_live", "m_c_cas"]);

    const fallback = fallbackCastPlan({
      catalog,
      request: { prompt: "高松灯和长崎素世聊起千早爱音，不要背景音乐" },
      config: { story: { maxOnStage: 3 } },
    });
    assert.deepEqual(fallback.cast.map((c) => c.name), ["高松灯", "长崎素世"]);
    assert.equal(fallback.setting.music, "");
  });

  test("repairActingHygieneInvariants collapses zero-duration action->say expression flicker and duplicate motion", () => {
    const doc = {
      title: "test",
      cast: { a: { model: "m_a", name: "A" } },
      beats: [
        { scene: "s1", positions: { a: "center" } },
        { action: "a", motion: "mtn_nod01", expression: "exp_surprise01" },
        { say: "a", text: "原来如此。", motion: "mtn_nod02", expression: "exp_idle01" },
        { action: "a", motion: "mtn_smile01", expression: "exp_smile01", lookAt: "center" },
        { say: "a", text: "太好了。", motion: "mtn_smile01", expression: "exp_smile02" },
      ],
    };
    const catalog = {
      models: [{ id: "m_a", motions: ["mtn_nod01", "mtn_nod02", "mtn_smile01", "mtn_idle01"], expressions: ["exp_idle01", "exp_surprise01", "exp_smile01", "exp_smile02"] }],
    };
    const res = repairActingHygieneInvariants(doc, { catalog });
    assert.ok(res.fixedCount >= 3);
    // First empty colliding action beat removed completely.
    assert.equal(doc.beats[1].say, "a");
    // Second action beat kept because it carries `lookAt`, while duplicate motion & overwritten expression dropped.
    assert.equal(doc.beats[2].lookAt, "center");
    assert.equal(doc.beats[2].motion, undefined);
    assert.equal(doc.beats[2].expression, undefined);
  });

  test("repairActingHygieneInvariants closes dangling frame and postEffect behind fade-out transitions", () => {
    const doc = {
      cast: { a: { model: "m_a", name: "A" } },
      beats: [
        { scene: "s1", positions: { a: "center" } },
        { say: "a", text: "梦境", postEffect: "adv_effect_posteffect_reminiscence2", frame: "adv_frame_fog" },
        { fade: "out", fadeRule: "0005", fadeColor: "#FFFFFF" },
        { positions: { a: "left" } },
        { fade: "in", fadeRule: "0005", fadeColor: "#FFFFFF" },
        { say: "a", text: "醒来了" },
      ],
    };
    const res = repairActingHygieneInvariants(doc, { catalog: { models: [{ id: "m_a", motions: ["mtn_idle01"], expressions: ["exp_idle01"] }] } });
    assert.ok(res.fixes.some((f) => f.includes("closed dangling frame behind fade-out")));
    assert.ok(res.fixes.some((f) => f.includes("closed dangling postEffect behind fade-out")));
    const fadeOutIdx = doc.beats.findIndex((b) => b.fade === "out");
    const fadeInIdx = doc.beats.findIndex((b) => b.fade === "in");
    const between = doc.beats.slice(fadeOutIdx + 1, fadeInIdx);
    assert.ok(between.some((b) => b.frameStop === true), "frameStop inserted behind fade-out curtain");
    assert.ok(between.some((b) => b.postEffectStop === true), "postEffectStop inserted behind fade-out curtain");
  });

  test("repairActingHygieneInvariants aligns listener nod facing, breaks repeated nods, and skips sad override on shy apology", () => {
    const doc = {
      cast: { a: { model: "m_a", name: "A" }, b: { model: "m_b", name: "B" } },
      beats: [
        { scene: "s1", positions: { a: "left", b: "right" } },
        { say: "b", text: "哈哈别紧张", motion: "mtn_smile01", expression: "exp_smile02",
          actions: [{ at: 0, cast: "a", motion: "mtn_nod01_C", expression: "exp_idle01" }] },
        { say: "b", text: "快过来吧", motion: "mtn_kime01", expression: "exp_smile02",
          actions: [{ at: 0, cast: "a", motion: "mtn_nod01_C", expression: "exp_smile01" }] },
        { say: "a", text: "对、对不起！", motion: "mtn_nervous01", expression: "exp_shy01",
          actions: [{ at: 0, cast: "b", expression: "exp_smile02" }] },
      ],
    };
    const catalog = {
      models: [
        { id: "m_a", motions: ["mtn_nod01_C", "mtn_nod01_L", "mtn_idle01_L", "mtn_nervous01"], expressions: ["exp_idle01", "exp_smile01", "exp_shy01"] },
        { id: "m_b", motions: ["mtn_smile01", "mtn_kime01"], expressions: ["exp_idle01", "exp_smile02", "exp_sad01"] },
      ],
    };
    const res = repairActingHygieneInvariants(doc, { catalog });
    assert.equal(doc.beats[1].actions[0].motion, "mtn_nod01_L", "first listener nod aligns to left slot");
    assert.equal(doc.beats[2].actions[0].motion, "mtn_idle01_L", "repeated listener nod downgrades to slot idle");
    assert.equal(doc.beats[3].actions[0].expression, "exp_smile02", "shy apology does not force partner sad");
    assert.ok(res.fixes.some((f) => f.includes("broke repeated listener nod")));
  });

  test("GpuYuv420Converter.tryCreateShared flips Y for copyTexSubImage2D, matches RGB8 for alpha:false, and restores GL state", async () => {
    const { GpuYuv420Converter } = await import("../render/gpuYuv420.js");
    const calls = { copyTex: 0, texSubImage: 0, restoredVp: null, restoredFbo: null, srcTexFormats: [], pixelStores: [], copyErr: 0 };
    const prevFbo = { tag: "fbo" };
    const prevProg = { tag: "prog" };
    const prevVao = { tag: "vao" };
    const prevTex = { tag: "tex" };
    const prevPbo = { tag: "pbo" };
    const prevVp = new Int32Array([0, 0, 1300, 600]);
    const uniforms = {};
    const packState = { 42: 1, 43: 64, 44: 2, 45: 3 };
    let ctxAlpha = false;
    const gl = {
      VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, COMPILE_STATUS: 3, LINK_STATUS: 4,
      FRAMEBUFFER: 5, COLOR_ATTACHMENT0: 6, TEXTURE_2D: 7, FRAMEBUFFER_COMPLETE: 8,
      TEXTURE0: 9, NEAREST: 10, LINEAR: 11, CLAMP_TO_EDGE: 12,
      RGBA: 13, RGBA8: 14, UNSIGNED_BYTE: 15, ARRAY_BUFFER: 16, STATIC_DRAW: 17,
      PIXEL_PACK_BUFFER: 18, STREAM_READ: 19, FLOAT: 20, TRIANGLE_STRIP: 21,
      SYNC_GPU_COMMANDS_COMPLETE: 22, ALREADY_SIGNALED: 23, CONDITION_SATISFIED: 24, WAIT_FAILED: 25,
      SCISSOR_TEST: 26, BLEND: 27, DEPTH_TEST: 28, CULL_FACE: 29, STENCIL_TEST: 30,
      FRAMEBUFFER_BINDING: 31, VIEWPORT: 32, CURRENT_PROGRAM: 33, VERTEX_ARRAY_BINDING: 34,
      ACTIVE_TEXTURE: 35, TEXTURE_BINDING_2D: 36, PIXEL_PACK_BUFFER_BINDING: 37, COLOR_WRITEMASK: 38,
      ARRAY_BUFFER_BINDING: 39, RGB: 40, RGB8: 41,
      PACK_ALIGNMENT: 42, PACK_ROW_LENGTH: 43, PACK_SKIP_PIXELS: 44, PACK_SKIP_ROWS: 45, NO_ERROR: 0,
      getContextAttributes: () => ({ alpha: ctxAlpha }),
      createShader: () => ({}), shaderSource: () => {}, compileShader: () => {},
      getShaderParameter: () => true, deleteShader: () => {},
      createProgram: () => ({}), attachShader: () => {}, linkProgram: () => {},
      getProgramParameter: () => true, deleteProgram: () => {},
      getUniformLocation: (_p, name) => name,
      createVertexArray: () => ({}), bindVertexArray: () => {}, deleteVertexArray: () => {},
      createBuffer: () => ({}), bindBuffer: () => {}, bufferData: () => {}, deleteBuffer: () => {},
      enableVertexAttribArray: () => {}, vertexAttribPointer: () => {},
      createTexture: () => ({}), bindTexture: () => {}, texParameteri: () => {},
      texImage2D: (_t, _l, internal, _w, _h, _b, format) => {
        calls.srcTexFormats.push([internal, format]);
      },
      deleteTexture: () => {},
      createFramebuffer: () => ({}), bindFramebuffer: (_t, f) => { calls.restoredFbo = f; },
      framebufferTexture2D: () => {}, checkFramebufferStatus: () => 8, deleteFramebuffer: () => {},
      activeTexture: () => {},
      copyTexSubImage2D: () => { calls.copyTex++; calls.copyErr = 1282; },
      texSubImage2D: () => { calls.texSubImage++; },
      viewport: (x, y, w, h) => { calls.restoredVp = [x, y, w, h]; },
      useProgram: () => {},
      uniform1i: (k, v) => { uniforms[k] = v; },
      uniform1f: (k, v) => { uniforms[k] = v; },
      drawArrays: () => {},
      readPixels: () => {},
      pixelStorei: (pname, val) => {
        calls.pixelStores.push([pname, val]);
        packState[pname] = val;
      },
      getError: () => {
        const e = calls.copyErr;
        calls.copyErr = 0;
        return e;
      },
      fenceSync: () => ({}), flush: () => {}, finish: () => {}, deleteSync: () => {},
      clientWaitSync: () => 23,
      getBufferSubData: () => {},
      isEnabled: (cap) => cap === 27,
      enable: () => {}, disable: () => {}, colorMask: () => {},
      getParameter: (p) => {
        if (p === 31) return prevFbo;
        if (p === 32) return prevVp;
        if (p === 33) return prevProg;
        if (p === 34) return prevVao;
        if (p === 35) return 9;
        if (p === 36) return prevTex;
        if (p === 37) return prevPbo;
        if (p === 38) return [true, true, true, true];
        if (p === 39) return null;
        if (p in packState) return packState[p];
        return null;
      },
    };
    const warnings = [];
    const origWarn = console.warn;
    console.warn = (...args) => warnings.push(args.join(" "));
    try {
      const conv = GpuYuv420Converter.tryCreateShared(gl, 16, 16, { pboCount: 2, pixelFormat: "nv12" });
      assert.ok(conv && conv.isSharedContext === true && conv.pixelFormat === "nv12");
      assert.deepEqual(calls.srcTexFormats[0], [gl.RGB8, gl.RGB]);
      conv.convertSync(null);
      assert.equal(calls.copyTex, 1);
      assert.equal(calls.texSubImage, 0);
      assert.equal(uniforms.uFlipY, 1);
      assert.deepEqual(calls.restoredVp, [0, 0, 1300, 600]);
      assert.equal(calls.restoredFbo, prevFbo);
      assert.deepEqual(packState, { 42: 1, 43: 64, 44: 2, 45: 3 }, "PACK_* state must be restored");
      assert.ok(warnings.some((w) => w.includes("copyTexSubImage2D") && w.includes("1282")), "first copyTexSubImage2D GL error must warn");
      conv.dispose();

      ctxAlpha = true;
      calls.srcTexFormats.length = 0;
      const convAlpha = GpuYuv420Converter.tryCreateShared(gl, 16, 16, { pboCount: 2, pixelFormat: "nv12" });
      assert.ok(convAlpha);
      assert.deepEqual(calls.srcTexFormats[0], [gl.RGBA8, gl.RGBA]);
      convAlpha.dispose();
    } finally {
      console.warn = origWarn;
    }
  });
});

const makePollutedGpuYuvMock = ({ isSharedContext = true } = {}) => {
  const gl = {
    FRAMEBUFFER: 5, FRAMEBUFFER_BINDING: 31, PIXEL_PACK_BUFFER: 18, PIXEL_PACK_BUFFER_BINDING: 37,
    PACK_ALIGNMENT: 42, PACK_ROW_LENGTH: 43, PACK_SKIP_PIXELS: 44, PACK_SKIP_ROWS: 45,
    UNPACK_FLIP_Y_WEBGL: 46, TEXTURE_2D: 7, TEXTURE_BINDING_2D: 36, TEXTURE0: 9, TEXTURE1: 10,
    ACTIVE_TEXTURE: 35, VIEWPORT: 32, CURRENT_PROGRAM: 33, VERTEX_ARRAY_BINDING: 34,
    COLOR_WRITEMASK: 38, SCISSOR_TEST: 26, BLEND: 27, DEPTH_TEST: 28, CULL_FACE: 29, STENCIL_TEST: 30,
    RGBA: 13, UNSIGNED_BYTE: 15, TRIANGLE_STRIP: 21, SYNC_GPU_COMMANDS_COMPLETE: 22, NO_ERROR: 0,
  };
  const unitTex = new Map([[9, { tag: "unit0-tex" }], [10, { tag: "unit1-tex" }]]);
  const enabled = new Map([[26, true], [27, false], [28, true], [29, false], [30, true]]);
  const state = {
    [gl.FRAMEBUFFER_BINDING]: { tag: "caller-fbo" },
    [gl.PIXEL_PACK_BUFFER_BINDING]: { tag: "external-dummy-pbo" },
    [gl.PACK_ALIGNMENT]: 8,
    [gl.PACK_ROW_LENGTH]: 1234,
    [gl.PACK_SKIP_PIXELS]: 11,
    [gl.PACK_SKIP_ROWS]: 12,
    [gl.UNPACK_FLIP_Y_WEBGL]: true,
    [gl.VIEWPORT]: new Int32Array([3, 4, 640, 360]),
    [gl.CURRENT_PROGRAM]: { tag: "caller-prog" },
    [gl.VERTEX_ARRAY_BINDING]: { tag: "caller-vao" },
    [gl.ACTIVE_TEXTURE]: 10,
    [gl.COLOR_WRITEMASK]: [false, true, false, true],
  };
  let throwAt = null;
  let fenceSeq = 0;
  const createdFences = [];
  const deletedSyncs = [];
  const maybeThrow = (point) => {
    if (throwAt === point) throw new Error(`injected ${point} boom`);
  };

  gl.getParameter = (pname) => {
    if (pname === gl.TEXTURE_BINDING_2D) return unitTex.get(state[gl.ACTIVE_TEXTURE]) ?? null;
    return state[pname];
  };
  gl.pixelStorei = (pname, val) => { state[pname] = val; };
  gl.activeTexture = (unit) => { state[gl.ACTIVE_TEXTURE] = unit; };
  gl.bindTexture = (_target, tex) => { unitTex.set(state[gl.ACTIVE_TEXTURE], tex); };
  gl.bindFramebuffer = (_target, fbo) => { state[gl.FRAMEBUFFER_BINDING] = fbo; };
  gl.bindBuffer = (target, buf) => {
    if (target === gl.PIXEL_PACK_BUFFER) state[gl.PIXEL_PACK_BUFFER_BINDING] = buf;
  };
  gl.viewport = (x, y, w, h) => { state[gl.VIEWPORT] = new Int32Array([x, y, w, h]); };
  gl.useProgram = (p) => { state[gl.CURRENT_PROGRAM] = p; };
  gl.bindVertexArray = (v) => { state[gl.VERTEX_ARRAY_BINDING] = v; };
  gl.enable = (cap) => { enabled.set(cap, true); };
  gl.disable = (cap) => { enabled.set(cap, false); };
  gl.isEnabled = (cap) => !!enabled.get(cap);
  gl.colorMask = (r, g, b, a) => { state[gl.COLOR_WRITEMASK] = [r, g, b, a]; };
  gl.uniform1i = () => {};
  gl.uniform1f = () => {};
  gl.getError = () => 0;
  gl.copyTexSubImage2D = () => { maybeThrow("copyTexSubImage2D"); };
  gl.texSubImage2D = () => { maybeThrow("texSubImage2D"); };
  gl.drawArrays = () => { maybeThrow("drawArrays"); };
  gl.readPixels = () => { maybeThrow("readPixels"); };
  gl.fenceSync = () => {
    const sync = { tag: `fence-${++fenceSeq}` };
    createdFences.push(sync);
    return sync;
  };
  gl.flush = () => { maybeThrow("flush"); };
  gl.deleteSync = (s) => { deletedSyncs.push(s); };
  gl.clientWaitSync = () => gl.ALREADY_SIGNALED ?? 23;
  gl.ALREADY_SIGNALED = 23;
  gl.getBufferSubData = (_target, _offset, out) => {
    maybeThrow("getBufferSubData");
    out.fill(7);
  };

  return {
    gl, state, unitTex, enabled, createdFences, deletedSyncs,
    setThrowAt(v) { throwAt = v; },
    makeConverter(proto) {
      const c = Object.create(proto);
      c.gl = gl;
      c.isSharedContext = isSharedContext;
      c.srcTex = { tag: "src-tex" };
      c.fbo = { tag: "conv-fbo" };
      c.program = { tag: "conv-prog" };
      c.vao = { tag: "conv-vao" };
      c.packW = 4;
      c.packH = 6;
      c.width = 4;
      c.height = 4;
      c.i420Size = 24;
      c.uSource = "uSource";
      c.uWidth = "uWidth";
      c.uHeight = "uHeight";
      c.uInvW = "uInvW";
      c.uInvH = "uInvH";
      c.uFlipY = "uFlipY";
      c._checkedCopyError = true;
      c.disposed = false;
      c.pending = [];
      c.pbos = [{ tag: "ring-pbo-0" }, { tag: "ring-pbo-1" }];
      c.pboCount = 2;
      c.nextPbo = 0;
      return c;
    },
    assertCleanState() {
      assert.equal(state[gl.PIXEL_PACK_BUFFER_BINDING]?.tag, "external-dummy-pbo");
      assert.equal(state[gl.FRAMEBUFFER_BINDING]?.tag, "caller-fbo");
      assert.equal(state[gl.PACK_ALIGNMENT], 8);
      assert.equal(state[gl.PACK_ROW_LENGTH], 1234);
      assert.equal(state[gl.PACK_SKIP_PIXELS], 11);
      assert.equal(state[gl.PACK_SKIP_ROWS], 12);
      assert.equal(state[gl.UNPACK_FLIP_Y_WEBGL], true);
      assert.deepEqual(Array.from(state[gl.VIEWPORT]), [3, 4, 640, 360]);
      assert.equal(state[gl.CURRENT_PROGRAM]?.tag, "caller-prog");
      assert.equal(state[gl.VERTEX_ARRAY_BINDING]?.tag, "caller-vao");
      assert.equal(state[gl.ACTIVE_TEXTURE], 10);
      assert.equal(unitTex.get(9)?.tag, "unit0-tex");
      assert.equal(unitTex.get(10)?.tag, "unit1-tex");
      assert.deepEqual(state[gl.COLOR_WRITEMASK], [false, true, false, true]);
      assert.deepEqual([...enabled.entries()], [[26, true], [27, false], [28, true], [29, false], [30, true]]);
    },
  };
};

describe("GpuYuv420Converter try/finally state restoration and fence hygiene", () => {
  test("_renderSourceToPbo restores polluted GL state (incl. UNPACK_FLIP_Y_WEBGL, PBO, PACK_*) when draw/read/copy throws", async () => {
    const { GpuYuv420Converter } = await import("../render/gpuYuv420.js");
    for (const isSharedContext of [true, false]) {
      const points = isSharedContext
        ? ["drawArrays", "readPixels", "copyTexSubImage2D"]
        : ["drawArrays", "readPixels", "texSubImage2D"];
      for (const point of points) {
        const m = makePollutedGpuYuvMock({ isSharedContext });
        const conv = m.makeConverter(GpuYuv420Converter.prototype);
        m.setThrowAt(point);
        assert.throws(() => conv._renderSourceToPbo({}, conv.pbos[0]), new RegExp(`injected ${point} boom`));
        m.assertCleanState();
      }
      // Normal (non-throwing) call also leaves pre-call GL state untouched.
      const ok = makePollutedGpuYuvMock({ isSharedContext });
      const okConv = ok.makeConverter(GpuYuv420Converter.prototype);
      okConv._renderSourceToPbo({}, okConv.pbos[0]);
      ok.assertCleanState();
    }
  });

  test("enqueueAsync deletes unhanded fence on flush failure, never wedges slots, and ring recovers", async () => {
    const { GpuYuv420Converter } = await import("../render/gpuYuv420.js");
    const m = makePollutedGpuYuvMock({ isSharedContext: true });
    const conv = m.makeConverter(GpuYuv420Converter.prototype);

    m.setThrowAt("drawArrays");
    await assert.rejects(() => conv.enqueueAsync({}, 1), /injected drawArrays boom/);
    assert.equal(conv.pending.length, 0, "draw failure never pushes a half-built slot into pending");
    assert.equal(conv.nextPbo, 0, "draw failure rolls back nextPbo");
    assert.equal(m.createdFences.length, 0);
    m.assertCleanState();

    m.setThrowAt("flush");
    await assert.rejects(() => conv.enqueueAsync({}, 2), /injected flush boom/);
    assert.equal(m.createdFences.length, 1);
    assert.deepEqual(m.deletedSyncs, m.createdFences, "fence created before failed flush must be deleteSync'd");
    assert.equal(conv.pending.length, 0, "no slot stuck in pending after flush throw");
    assert.equal(conv.nextPbo, 0, "nextPbo rolled back after flush throw");
    m.assertCleanState();

    // Ring recovers and subsequent enqueues succeed cleanly.
    m.setThrowAt(null);
    const r1 = await conv.enqueueAsync({}, 3);
    assert.equal(r1, null);
    assert.equal(conv.pending.length, 1);
    const r2 = await conv.enqueueAsync({}, 4);
    assert.ok(r2 && r2.meta === 3);
    assert.equal(conv.pending.length, 1);
    const drained = await conv.drainAllAsync();
    assert.deepEqual(drained.map((d) => d.meta), [4]);
    assert.equal(conv.pending.length, 0);
    assert.equal(m.deletedSyncs.length, 3, "one leaked-flush fence + two normal fences cleaned up");
    m.assertCleanState();
  });

  test("_readSlot restores previous PBO binding on normal read and getBufferSubData failure", async () => {
    const { GpuYuv420Converter } = await import("../render/gpuYuv420.js");
    const m = makePollutedGpuYuvMock({ isSharedContext: true });
    const conv = m.makeConverter(GpuYuv420Converter.prototype);
    const externalPbo = m.state[m.gl.PIXEL_PACK_BUFFER_BINDING];
    conv._waitFence = async () => true;

    const slot = { pbo: { tag: "slot-pbo" }, sync: {}, meta: 42 };
    const res = await conv._readSlot(slot);
    assert.equal(res.meta, 42);
    assert.equal(res.data[0], 7);
    assert.equal(m.state[m.gl.PIXEL_PACK_BUFFER_BINDING], externalPbo);

    m.setThrowAt("getBufferSubData");
    await assert.rejects(() => conv._readSlot(slot), /injected getBufferSubData boom/);
    assert.equal(m.state[m.gl.PIXEL_PACK_BUFFER_BINDING], externalPbo, "PBO binding restored in finally after read throw");
  });
});
