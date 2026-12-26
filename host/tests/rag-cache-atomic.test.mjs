import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import {
  RAG_DOMAIN, SQ8_CACHE_TAIL_MAGIC, SQ8_CACHE_TAIL_VERSION, SQ8_MAGIC, SQ8_VERSION,
  Sq8VectorStore, decodeSq8Binary, encodeSq8Binary, l2Normalize,
} from "../rag/vectorIndex.js";
import { quietLogger, tmpDir } from "./helpers.mjs";

const MODEL = "qwen3-embedding-8b";
const DIMS = 8;
const binPathOf = (store) => path.join(store.dir, "embed-cache.sq8.bin");
const jsonPathOf = (store) => path.join(store.dir, "embed-cache.index.json");
const baseBytesOf = (buf) => {
  const count = buf.readUInt32LE(8);
  const dims = buf.readUInt32LE(12);
  return 16 + count * 4 + count * dims;
};

const makeVectors = () => ({
  alpha: l2Normalize([1, 0, 0, 0, 0, 0, 0, 0]),
  beta: l2Normalize([0, 1, 0, 0, 0, 0, 0, 0]),
  gamma: l2Normalize([0, 0, 1, 0, 0, 0, 0, 0]),
  delta: l2Normalize([0.6, 0.8, 0, 0, 0, 0, 0, 0]),
});

test("Sq8VectorStore self-contained single-file cache round-trips generations, ignores stale .json, rejects corrupt tail", () => {
  const cacheDir = tmpDir("on-sq8-single-");
  try {
    const vecs = makeVectors();
    const genA = new Sq8VectorStore({ cacheDir, model: MODEL, dims: DIMS, logger: quietLogger() });
    genA.putBatch([
      { chunkHash: "a1", vector: vecs.alpha },
      { chunkHash: "a2", vector: vecs.beta },
    ]);
    assert.equal(genA.save(), true);
    assert.equal(fs.existsSync(binPathOf(genA)), true);
    assert.equal(fs.existsSync(jsonPathOf(genA)), false, "save never leaves embed-cache.index.json behind");

    // Save a legacy sidecar snapshot of gen A (simulating an old sidecar left behind after an interrupted cleanup),
    // then overwrite ONLY .bin with generation B via a fresh store.
    const staleJson = JSON.stringify({ schemaVersion: 1, domain: RAG_DOMAIN, model: MODEL, dims: DIMS, hashes: ["a1", "a2"] });
    fs.writeFileSync(jsonPathOf(genA), staleJson);

    const genB = new Sq8VectorStore({ cacheDir, model: MODEL, dims: DIMS, logger: quietLogger() });
    genB.putBatch([
      { chunkHash: "b1", vector: vecs.gamma },
      { chunkHash: "b2", vector: vecs.delta },
    ]);
    assert.equal(genB.save(), true, "save must succeed and delete stale sidecar");
    assert.equal(fs.existsSync(jsonPathOf(genB)), false);
    const genBBin = fs.readFileSync(binPathOf(genB));

    // Re-introduce a stale gen-A `.json` next to self-contained gen-B `.bin`: loader must ignore it completely.
    fs.writeFileSync(jsonPathOf(genB), staleJson);
    const loadedB = new Sq8VectorStore({ cacheDir, model: MODEL, dims: DIMS, logger: quietLogger() });
    assert.equal(loadedB.load(), true);
    assert.equal(loadedB.size, 2);
    assert.equal(loadedB.has("a1"), false, "stale gen-A hash from sidecar never leaks into gen-B");
    assert.ok(Math.abs(loadedB.dot("b1", vecs.gamma) - 1) < 0.02);
    assert.ok(Math.abs(loadedB.dot("b2", vecs.delta) - 1) < 0.02);
    assert.ok(Math.abs(loadedB.dot("b2", vecs.alpha) - 0.6) < 0.03);
    assert.equal(fs.existsSync(jsonPathOf(genB)), true, "load never needs to read sidecar (left untouched)");

    // Two generations saved cleanly back-to-back: reload maps every hash to its own vector.
    fs.rmSync(jsonPathOf(genB), { force: true });
    const loadedB2 = new Sq8VectorStore({ cacheDir, model: MODEL, dims: DIMS, logger: quietLogger() });
    assert.equal(loadedB2.load(), true);
    loadedB2.putBatch([{ chunkHash: "b3", vector: vecs.alpha }]);
    assert.equal(loadedB2.save(), true);
    const loadedB3 = new Sq8VectorStore({ cacheDir, model: MODEL, dims: DIMS, logger: quietLogger() });
    assert.equal(loadedB3.load(), true);
    for (const [hash, vec] of [["b1", vecs.gamma], ["b2", vecs.delta], ["b3", vecs.alpha]]) {
      assert.ok(Math.abs(loadedB3.dot(hash, vec) - 1) < 0.02, `${hash} maps to its own vector`);
    }

    // Base ONV1 header/version unchanged; base decoder ignores the appended tail.
    assert.equal(genBBin.toString("ascii", 0, 4), SQ8_MAGIC);
    assert.equal(SQ8_MAGIC, "ONV1");
    assert.equal(genBBin.readUInt16LE(4), 1);
    assert.equal(SQ8_VERSION, 1);
    assert.equal(SQ8_CACHE_TAIL_MAGIC, "ONXT");
    assert.equal(SQ8_CACHE_TAIL_VERSION, 2);
    const decodedBase = decodeSq8Binary(genBBin);
    assert.equal(decodedBase.count, 2);
    assert.equal(decodedBase.dims, DIMS);
    assert.equal(genBBin.toString("ascii", baseBytesOf(genBBin), baseBytesOf(genBBin) + 4), "ONXT");

    // Corrupt tail: tamper hash inside JSON without updating checksum, plus leave a valid stale `.json` sidecar present.
    // Loader must return false cleanly (rebuild path) and NEVER fall back to `.json` on a corrupt tail.
    const baseEnd = baseBytesOf(genBBin);
    const jsonLen = genBBin.readUInt32LE(baseEnd + 4);
    const tailJson = JSON.parse(genBBin.toString("utf8", baseEnd + 8, baseEnd + 8 + jsonLen));
    const writeTamperedTail = (mutatePayload, mutateHeader) => {
      const p = { ...tailJson, hashes: [...tailJson.hashes] };
      if (mutatePayload) mutatePayload(p);
      const jsonBuf = Buffer.from(JSON.stringify(p), "utf8");
      const head = Buffer.alloc(8);
      head.write("ONXT", 0, 4, "ascii");
      head.writeUInt32LE(jsonLen, 4); // stale length on purpose unless fixed below
      head.writeUInt32LE(jsonBuf.length, 4);
      if (mutateHeader) mutateHeader(head);
      const base = genBBin.subarray(0, baseEnd);
      fs.writeFileSync(binPathOf(genB), Buffer.concat([base, head, jsonBuf]));
    };

    writeTamperedTail((p) => { p.hashes[0] = "tampered-hash"; });
    fs.writeFileSync(jsonPathOf(genB), JSON.stringify({ domain: RAG_DOMAIN, model: MODEL, hashes: ["x", "y"] }));
    const corruptStore = new Sq8VectorStore({ cacheDir, model: MODEL, dims: DIMS, logger: quietLogger() });
    assert.equal(corruptStore.load(), false, "checksum mismatch on tampered tail rejects load cleanly");
    assert.equal(corruptStore.size, 0);

    writeTamperedTail(null, (head) => head.writeUInt32LE(999999, 4));
    assert.equal(corruptStore.load(), false, "tail byte length mismatch rejects load cleanly");

    writeTamperedTail(null, (head) => { head.write("XXXX", 0, 4, "ascii"); });
    assert.equal(corruptStore.load(), false, "bad tail magic rejects load cleanly");

    // Truncated file cutting into tail bytes also fails cleanly.
    fs.writeFileSync(binPathOf(genB), genBBin.subarray(0, baseEnd + 5));
    assert.equal(corruptStore.load(), false, "truncated tail rejects load cleanly");
  } finally {
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("Sq8VectorStore concurrent saves never collide on tmp names and leave a loadable single generation", async () => {
  const cacheDir = tmpDir("on-sq8-concurrent-");
  try {
    // Same-process rapid & Promise.all saves across many stores sharing the same target path.
    const stores = Array.from({ length: 40 }, (_, k) => {
      const s = new Sq8VectorStore({ cacheDir, model: MODEL, dims: DIMS, logger: quietLogger() });
      s.putBatch(Array.from({ length: 5 }, (_, i) => ({
        chunkHash: `w${k}_h${i}`,
        vector: l2Normalize([k + 1, i + 1, 1, 2, 3, 4, 5, 6]),
      })));
      return s;
    });
    const results = await Promise.all(stores.map(async (s) => {
      await new Promise((r) => setImmediate(r));
      return s.save();
    }));
    assert.ok(results.every(Boolean));
    const finalStore = new Sq8VectorStore({ cacheDir, model: MODEL, dims: DIMS, logger: quietLogger() });
    assert.equal(finalStore.load(), true);
    assert.equal(finalStore.size, 5, "loaded cache is one whole consistent generation");
    assert.equal(fs.existsSync(jsonPathOf(finalStore)), false);
    assert.deepEqual(fs.readdirSync(finalStore.dir).filter((f) => f.endsWith(".tmp")), [], "no leftover tmp files");

    // Cross-process concurrent saves hammering the same cache file via spawn.
    const storeDir = finalStore.dir;
    const moduleUrl = pathToFileURL(path.resolve(import.meta.dirname, "../rag/vectorIndex.js")).href;
    const workerCode = `
      import { Sq8VectorStore } from ${JSON.stringify(moduleUrl)};
      for (let iter = 0; iter < 4; iter++) {
        const s = new Sq8VectorStore({ cacheDir: ${JSON.stringify(cacheDir)}, model: ${JSON.stringify(MODEL)}, dims: ${DIMS} });
        s.putBatch([{ chunkHash: 'p' + process.pid + '_' + iter, vector: [1, 2, 3, 4, 5, 6, 7, 8] }]);
        s._dirty = true;
        if (!s.save()) throw new Error('save returned false');
      }
    `;
    const children = Array.from({ length: 3 }, () => new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ["--input-type=module", "-e", workerCode], { stdio: "pipe" });
      let err = "";
      child.stderr.on("data", (d) => { err += d; });
      child.on("error", reject);
      child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`child exited ${code}: ${err}`))));
    }));
    await Promise.all(children);
    const afterMulti = new Sq8VectorStore({ cacheDir, model: MODEL, dims: DIMS, logger: quietLogger() });
    assert.equal(afterMulti.load(), true, "post-multiprocess cache file is intact and self-contained");
    assert.ok(afterMulti.size > 0);
    assert.deepEqual(fs.readdirSync(storeDir).filter((f) => f.endsWith(".tmp")), []);
    assert.equal(fs.existsSync(jsonPathOf(afterMulti)), false);
  } finally {
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("Sq8VectorStore loads legacy dual-file cache and upgrades to self-contained single file on save", () => {
  const cacheDir = tmpDir("on-sq8-legacy-");
  try {
    const vecs = makeVectors();
    const probe = new Sq8VectorStore({ cacheDir, model: MODEL, dims: DIMS, logger: quietLogger() });
    const dir = probe.dir;
    fs.mkdirSync(dir, { recursive: true });
    // Legacy base-only ONV1 binary (no ONXT tail) + legacy index sidecar.
    const baseBin = encodeSq8Binary([vecs.alpha, vecs.beta], DIMS);
    fs.writeFileSync(path.join(dir, "embed-cache.sq8.bin"), baseBin);
    assert.equal(baseBytesOf(baseBin), baseBin.length);

    // Without sidecar a legacy tailless .bin cannot map hashes -> load returns false.
    assert.equal(new Sq8VectorStore({ cacheDir, model: MODEL, dims: DIMS, logger: quietLogger() }).load(), false);

    fs.writeFileSync(path.join(dir, "embed-cache.index.json"), JSON.stringify({
      schemaVersion: 1, domain: RAG_DOMAIN, model: MODEL, dims: DIMS, quant: "sq8_sym",
      chunkCount: 2, hashes: ["legacyA", "legacyB"],
    }));
    const legacy = new Sq8VectorStore({ cacheDir, model: MODEL, dims: DIMS, logger: quietLogger() });
    assert.equal(legacy.load(), true);
    assert.equal(legacy.size, 2);
    assert.ok(Math.abs(legacy.dot("legacyA", vecs.alpha) - 1) < 0.02);
    assert.ok(Math.abs(legacy.dot("legacyB", vecs.beta) - 1) < 0.02);

    // Next save upgrades to single-file and deletes the legacy sidecar.
    legacy.putBatch([{ chunkHash: "legacyC", vector: vecs.gamma }]);
    assert.equal(legacy.save(), true);
    assert.equal(fs.existsSync(path.join(dir, "embed-cache.index.json")), false);

    fs.rmSync(path.join(dir, "embed-cache.index.json"), { force: true });
    const upgraded = new Sq8VectorStore({ cacheDir, model: MODEL, dims: DIMS, logger: quietLogger() });
    assert.equal(upgraded.load(), true);
    assert.equal(upgraded.size, 3);
    assert.ok(Math.abs(upgraded.dot("legacyC", vecs.gamma) - 1) < 0.02);
    assert.ok(Math.abs(upgraded.dot("legacyA", vecs.alpha) - 1) < 0.02);
  } finally {
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});
