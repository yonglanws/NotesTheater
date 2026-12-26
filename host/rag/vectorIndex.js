// Zero-dependency Our Notes `sq8_sym` binary vector codec and domain-isolated incremental `chunkHash` disk cache.
//
// Binary format (`vectors.sq8.bin` & `embed-cache.sq8.bin`):
//   Header (16 bytes LE):
//     0..4   ASCII "ONV1" (Our Notes Vector v1)
//     4..6   uint16 version = 1
//     6..8   uint16 quant_type = 2 (`sq8_sym`)
//     8..12  uint32 count (N)
//     12..16 uint32 dims  (D)
//   Scales (N * 4 bytes LE): float32 scale per row (`max_abs / 127.0`)
//   Matrix (N * D bytes):    int8 row-major quantized values in [-127, 127]
// `embed-cache.sq8.bin` additionally appends a self-contained tail right after the matrix (base `ONV1` layout
// and `decodeSq8Binary` stay unchanged and ignore trailing bytes):
//   Tail header (8 bytes): 0..4 ASCII "ONXT", 4..8 uint32 LE UTF-8 JSON byte length `L`
//   Tail JSON (`L` bytes):  { version: 2, model, dims, domain, hashes: string[], checksum: sha256hex }
import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";

export const RAG_DOMAIN = "ournotes";
export const SQ8_MAGIC = "ONV1";
export const SQ8_VERSION = 1;
export const SQ8_QUANT_TYPE = 2;
export const SQ8_CACHE_TAIL_MAGIC = "ONXT";
export const SQ8_CACHE_TAIL_VERSION = 2;
const HEADER_BYTES = 16;
const TAIL_HEADER_BYTES = 8;

export const modelSlugOf = (model) =>
  String(model || "qwen3-embedding-8b").trim().toLowerCase().replace(/[^a-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "") || "qwen3-embedding-8b";

export const cacheSubdirName = ({ domain = RAG_DOMAIN, model = "qwen3-embedding-8b", dims = 0 } = {}) => {
  const dom = String(domain || RAG_DOMAIN).trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "") || RAG_DOMAIN;
  const slug = modelSlugOf(model);
  return dims > 0 ? `${dom}-${slug}-${dims}d` : `${dom}-${slug}`;
};

export const l2Normalize = (vec) => {
  const out = vec instanceof Float32Array ? new Float32Array(vec.length) : Float32Array.from(vec);
  let sumSq = 0;
  for (let i = 0; i < out.length; i++) {
    const v = Number(vec[i]) || 0;
    out[i] = v;
    sumSq += v * v;
  }
  const norm = Math.sqrt(sumSq);
  if (norm > 1e-12) {
    const inv = 1 / norm;
    for (let i = 0; i < out.length; i++) out[i] *= inv;
  }
  return out;
};

export const quantizeSq8 = (vec) => {
  const dims = vec.length;
  let maxAbs = 0;
  for (let i = 0; i < dims; i++) {
    const a = Math.abs(vec[i]);
    if (a > maxAbs) maxAbs = a;
  }
  const scale = maxAbs > 1e-12 ? maxAbs / 127.0 : 1.0;
  const inv = 1.0 / scale;
  const q = new Int8Array(dims);
  for (let i = 0; i < dims; i++) {
    const r = Math.round(vec[i] * inv);
    q[i] = r > 127 ? 127 : r < -127 ? -127 : r;
  }
  return { scale, q };
};

export const dotSq8 = (queryF32, scale, dataInt8, rowOffset, dims) => {
  let acc = 0;
  for (let i = 0; i < dims; i++) {
    acc += queryF32[i] * dataInt8[rowOffset + i];
  }
  return acc * scale;
};

export const encodeSq8Binary = (vectors, dims) => {
  const count = vectors.length;
  const d = dims || (count ? vectors[0].length : 0);
  const scalesBytes = count * 4;
  const dataBytes = count * d;
  const buf = Buffer.allocUnsafe(HEADER_BYTES + scalesBytes + dataBytes);

  buf.write(SQ8_MAGIC, 0, 4, "ascii");
  buf.writeUInt16LE(SQ8_VERSION, 4);
  buf.writeUInt16LE(SQ8_QUANT_TYPE, 6);
  buf.writeUInt32LE(count, 8);
  buf.writeUInt32LE(d, 12);

  let dataPos = HEADER_BYTES + scalesBytes;
  for (let i = 0; i < count; i++) {
    const { scale, q } = quantizeSq8(vectors[i]);
    buf.writeFloatLE(scale, HEADER_BYTES + i * 4);
    for (let j = 0; j < d; j++) {
      buf.writeInt8(q[j], dataPos + j);
    }
    dataPos += d;
  }
  return buf;
};

export const encodeSq8Rows = ({ scales, data, count, dims }) => {
  const scalesBytes = count * 4;
  const dataBytes = count * dims;
  const buf = Buffer.allocUnsafe(HEADER_BYTES + scalesBytes + dataBytes);
  buf.write(SQ8_MAGIC, 0, 4, "ascii");
  buf.writeUInt16LE(SQ8_VERSION, 4);
  buf.writeUInt16LE(SQ8_QUANT_TYPE, 6);
  buf.writeUInt32LE(count, 8);
  buf.writeUInt32LE(dims, 12);

  for (let i = 0; i < count; i++) {
    buf.writeFloatLE(scales[i], HEADER_BYTES + i * 4);
  }
  const src = new Uint8Array(data.buffer, data.byteOffset, dataBytes);
  buf.set(src, HEADER_BYTES + scalesBytes);
  return buf;
};

export const decodeSq8Binary = (buf) => {
  if (!Buffer.isBuffer(buf) || buf.length < HEADER_BYTES) {
    throw new Error("sq8 binary too short");
  }
  const magic = buf.toString("ascii", 0, 4);
  if (magic !== SQ8_MAGIC) throw new Error(`invalid sq8 magic: ${magic}`);
  const version = buf.readUInt16LE(4);
  const quantType = buf.readUInt16LE(6);
  if (version !== SQ8_VERSION || quantType !== SQ8_QUANT_TYPE) {
    throw new Error(`unsupported sq8 header: version=${version}, quantType=${quantType}`);
  }
  const count = buf.readUInt32LE(8);
  const dims = buf.readUInt32LE(12);
  const expectedBytes = HEADER_BYTES + count * 4 + count * dims;
  if (buf.length < expectedBytes) {
    throw new Error(`truncated sq8 binary: got ${buf.length} bytes, expected ${expectedBytes}`);
  }

  const scales = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    scales[i] = buf.readFloatLE(HEADER_BYTES + i * 4);
  }
  const dataOffset = HEADER_BYTES + count * 4;
  const data = new Int8Array(count * dims);
  for (let i = 0; i < data.length; i++) {
    data[i] = buf.readInt8(dataOffset + i);
  }
  return { version, quantType, count, dims, scales, data };
};

const tailChecksumOf = ({ model, dims, domain, hashes }) =>
  createHash("sha256").update(`${model}\0${dims}\0${domain}\0${hashes.join("\n")}`, "utf8").digest("hex");

const encodeSq8CacheTail = ({ model, dims, domain, hashes }) => {
  const payload = { version: SQ8_CACHE_TAIL_VERSION, model, dims, domain, hashes: [...hashes] };
  payload.checksum = tailChecksumOf(payload);
  const json = Buffer.from(JSON.stringify(payload), "utf8");
  const head = Buffer.alloc(TAIL_HEADER_BYTES);
  head.write(SQ8_CACHE_TAIL_MAGIC, 0, 4, "ascii");
  head.writeUInt32LE(json.length, 4);
  return Buffer.concat([head, json]);
};

// Returns null when no tail bytes follow the base SQ8 matrix (legacy dual-file cache), or the validated tail object.
// Any present-but-malformed tail throws (never silently falls back to a mismatched `.json` sidecar).
export const decodeSq8CacheTail = (buf, baseEnd) => {
  if (buf.length === baseEnd) return null;
  if (buf.length < baseEnd + TAIL_HEADER_BYTES) throw new Error("truncated sq8 cache tail header");
  const magic = buf.toString("ascii", baseEnd, baseEnd + 4);
  if (magic !== SQ8_CACHE_TAIL_MAGIC) throw new Error(`invalid sq8 cache tail magic: ${magic}`);
  const jsonLen = buf.readUInt32LE(baseEnd + 4);
  if (jsonLen <= 0 || baseEnd + TAIL_HEADER_BYTES + jsonLen !== buf.length) {
    throw new Error("sq8 cache tail length mismatch");
  }
  let payload;
  try {
    payload = JSON.parse(buf.toString("utf8", baseEnd + TAIL_HEADER_BYTES, baseEnd + TAIL_HEADER_BYTES + jsonLen));
  } catch (e) {
    throw new Error(`invalid sq8 cache tail JSON: ${e.message}`, { cause: e });
  }
  if (!payload || typeof payload !== "object" || payload.version !== SQ8_CACHE_TAIL_VERSION) {
    throw new Error("unsupported sq8 cache tail version");
  }
  if (typeof payload.model !== "string" || !payload.model || typeof payload.domain !== "string" || !payload.domain) {
    throw new Error("invalid sq8 cache tail model/domain");
  }
  if (!Number.isInteger(payload.dims) || payload.dims <= 0 || !Array.isArray(payload.hashes)) {
    throw new Error("invalid sq8 cache tail dims/hashes");
  }
  if (typeof payload.checksum !== "string" || payload.checksum !== tailChecksumOf(payload)) {
    throw new Error("sq8 cache tail checksum mismatch");
  }
  return payload;
};

let atomicTmpSeq = 0;
const syncSleepBuf = new Int32Array(new SharedArrayBuffer(4));

const atomicWriteFile = (filePath, content) => {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  // Unique per process, millisecond, monotonic sequence and random suffix so concurrent saves never collide on tmp.
  atomicTmpSeq = (atomicTmpSeq + 1) >>> 0;
  const tmp = `${filePath}.${process.pid}.${Date.now()}.${atomicTmpSeq.toString(36)}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    fs.writeFileSync(tmp, content);
    // Windows transiently reports EPERM/EBUSY/EACCES when another process holds/renames the destination file.
    const delays = [30, 60, 120, 240];
    for (let attempt = 0; ; attempt++) {
      try {
        fs.renameSync(tmp, filePath);
        break;
      } catch (err) {
        const code = err?.code;
        if (attempt < delays.length && (code === "EPERM" || code === "EBUSY" || code === "EACCES")) {
          Atomics.wait(syncSleepBuf, 0, 0, delays[attempt]);
          continue;
        }
        throw err;
      }
    }
  } catch (err) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* ignore tmp cleanup failure */ }
    throw err;
  }
};

// Incremental `chunkHash`-keyed SQ8 disk cache isolated by `<domain>-<modelSlug>-<dims>d/`.
// Uses a contiguous Int8Array slab (`_baseData`) + Float32Array (`_scales`) for loaded rows to avoid
// per-row TypedArray heap fragmentation and copying during dense scoring and cache load/save.
export class Sq8VectorStore {
  constructor({ cacheDir, model = "qwen3-embedding-8b", dims = 0, domain = RAG_DOMAIN, logger = console } = {}) {
    this.cacheDir = String(cacheDir || "");
    this.model = String(model || "qwen3-embedding-8b");
    this.dims = Number(dims || 0);
    this.domain = String(domain || RAG_DOMAIN);
    this.logger = logger;
    this._hashes = [];
    this._hashToRow = new Map();
    this._scales = new Float32Array(0);
    this._scalesCount = 0;
    this._baseData = new Int8Array(0);
    this._baseCount = 0;
    this._extraRows = [];
    this._dirty = false;
  }

  _ensureScaleCapacity(needed) {
    if (needed <= this._scales.length) return;
    const nextCap = Math.max(64, needed, this._scales.length * 2);
    const next = new Float32Array(nextCap);
    if (this._scalesCount > 0) {
      next.set(this._scales.subarray(0, this._scalesCount));
    }
    this._scales = next;
  }

  _rowView(idx) {
    if (idx < this._baseCount) {
      const start = idx * this.dims;
      return this._baseData.subarray(start, start + this.dims);
    }
    return this._extraRows[idx - this._baseCount] || null;
  }

  get dir() {
    if (!this.cacheDir) return "";
    if (this.dims > 0) {
      return path.join(this.cacheDir, cacheSubdirName({ domain: this.domain, model: this.model, dims: this.dims }));
    }
    const baseSlug = cacheSubdirName({ domain: this.domain, model: this.model, dims: 0 });
    if (fs.existsSync(this.cacheDir)) {
      try {
        const prefix = `${baseSlug}-`;
        const candidates = fs
          .readdirSync(this.cacheDir)
          .map((name) => {
            if (!name.startsWith(prefix)) return null;
            const m = /^(\d+)d$/.exec(name.slice(prefix.length));
            return m ? { name, dims: Number(m[1]) } : null;
          })
          .filter(Boolean)
          .sort((a, b) => a.dims - b.dims);
        if (candidates.length > 0) {
          return path.join(this.cacheDir, candidates[candidates.length - 1].name);
        }
      } catch { /* ignore unreadable cache root */ }
    }
    return path.join(this.cacheDir, baseSlug);
  }

  get size() {
    return this._hashes.length;
  }

  stats() {
    return {
      size: this._hashes.length,
      dims: this.dims,
      model: this.model,
      domain: this.domain,
      dir: this.dir,
    };
  }

  prune(validHashes) {
    if (this._hashes.length === 0) return 0;
    const validSet = validHashes instanceof Set ? validHashes : new Set(validHashes || []);
    let staleCount = 0;
    let keepCount = 0;
    for (const h of this._hashes) {
      if (validSet.has(h)) keepCount += 1;
      else staleCount += 1;
    }
    if (staleCount === 0) return 0;

    const nextHashes = [];
    const nextMap = new Map();
    const nextScales = new Float32Array(keepCount);
    const nextData = new Int8Array(keepCount * this.dims);
    let outIdx = 0;
    for (let i = 0; i < this._hashes.length; i++) {
      const h = this._hashes[i];
      if (!validSet.has(h)) continue;
      const row = this._rowView(i);
      if (!row) continue;
      nextMap.set(h, outIdx);
      nextHashes.push(h);
      nextScales[outIdx] = this._scales[i];
      nextData.set(row, outIdx * this.dims);
      outIdx += 1;
    }
    this._hashes = nextHashes;
    this._hashToRow = nextMap;
    this._scales = nextScales.subarray(0, outIdx);
    this._scalesCount = outIdx;
    this._baseData = nextData.subarray(0, outIdx * this.dims);
    this._baseCount = outIdx;
    this._extraRows = [];
    this._dirty = true;
    return staleCount;
  }

  has(chunkHash) {
    return this._hashToRow.has(chunkHash);
  }

  get(chunkHash) {
    const idx = this._hashToRow.get(chunkHash);
    if (idx === undefined) return null;
    const q = this._rowView(idx);
    if (!q) return null;
    return { scale: this._scales[idx], q, dims: this.dims };
  }

  dot(chunkHash, queryF32) {
    const idx = this._hashToRow.get(chunkHash);
    if (idx === undefined || this.dims !== queryF32.length) return null;
    const scale = this._scales[idx];
    if (idx < this._baseCount) {
      return dotSq8(queryF32, scale, this._baseData, idx * this.dims, this.dims);
    }
    const q = this._extraRows[idx - this._baseCount];
    if (!q) return null;
    return dotSq8(queryF32, scale, q, 0, this.dims);
  }

  putBatch(entries) {
    let added = 0;
    for (const entry of entries || []) {
      if (!entry || !entry.chunkHash || !entry.vector?.length) continue;
      if (this._hashToRow.has(entry.chunkHash)) continue;
      if (!this.dims) this.dims = entry.vector.length;
      if (entry.vector.length !== this.dims) continue;
      const { scale, q } = quantizeSq8(entry.vector);
      const rowIdx = this._hashes.length;
      this._ensureScaleCapacity(rowIdx + 1);
      this._hashes.push(entry.chunkHash);
      this._hashToRow.set(entry.chunkHash, rowIdx);
      this._scales[rowIdx] = scale;
      this._scalesCount = rowIdx + 1;
      this._extraRows.push(q);
      this._dirty = true;
      added++;
    }
    return added;
  }

  load() {
    if (!this.dir) return false;
    const indexFile = path.join(this.dir, "embed-cache.index.json");
    const binFile = path.join(this.dir, "embed-cache.sq8.bin");
    if (!fs.existsSync(binFile)) return false;
    try {
      const binBuf = fs.readFileSync(binFile);
      const decoded = decodeSq8Binary(binBuf);
      if (this.dims > 0 && decoded.dims !== this.dims) return false;
      const baseEnd = HEADER_BYTES + decoded.count * 4 + decoded.count * decoded.dims;
      const tail = decodeSq8CacheTail(binBuf, baseEnd);

      let hashes;
      if (tail) {
        // Self-contained single-file generation: model/dims/domain/hashes come ONLY from the tail, never `.json`.
        if (tail.domain !== this.domain || tail.model !== this.model) return false;
        if (tail.dims !== decoded.dims || tail.hashes.length !== decoded.count) return false;
        hashes = tail.hashes;
      } else {
        // Legacy dual-file cache: still requires matching `embed-cache.index.json` for hash -> row mapping.
        if (!fs.existsSync(indexFile)) return false;
        const meta = JSON.parse(fs.readFileSync(indexFile, "utf8"));
        if (meta.domain && meta.domain !== this.domain) return false;
        if (meta.model !== this.model || !Array.isArray(meta.hashes)) return false;
        if (decoded.count !== meta.hashes.length) return false;
        hashes = meta.hashes;
      }
      this.dims = decoded.dims;
      this._hashes = [];
      this._hashToRow = new Map();
      this._extraRows = [];

      let hasDupOrEmpty = false;
      const seen = new Set();
      for (let i = 0; i < decoded.count; i++) {
        const hash = String(hashes[i] || "");
        if (!hash || seen.has(hash)) {
          hasDupOrEmpty = true;
          break;
        }
        seen.add(hash);
      }

      if (!hasDupOrEmpty) {
        // Fast path: keep the decoded slab contiguous with zero per-row slices.
        for (let i = 0; i < decoded.count; i++) {
          const hash = String(hashes[i]);
          this._hashToRow.set(hash, i);
          this._hashes.push(hash);
        }
        this._scales = decoded.scales;
        this._scalesCount = decoded.count;
        this._baseData = decoded.data;
        this._baseCount = decoded.count;
      } else {
        const nextScales = new Float32Array(decoded.count);
        const nextData = new Int8Array(decoded.count * decoded.dims);
        let outIdx = 0;
        for (let i = 0; i < decoded.count; i++) {
          const hash = String(hashes[i] || "");
          if (!hash || this._hashToRow.has(hash)) continue;
          this._hashToRow.set(hash, outIdx);
          this._hashes.push(hash);
          nextScales[outIdx] = decoded.scales[i];
          nextData.set(
            decoded.data.subarray(i * decoded.dims, (i + 1) * decoded.dims),
            outIdx * decoded.dims,
          );
          outIdx += 1;
        }
        this._scales = nextScales.subarray(0, outIdx);
        this._scalesCount = outIdx;
        this._baseData = nextData.subarray(0, outIdx * decoded.dims);
        this._baseCount = outIdx;
      }
      this._dirty = false;
      return true;
    } catch (e) {
      this.logger?.warn?.(`RAG sq8 cache load failed (${e.message}); rebuilding incrementally`);
      return false;
    }
  }

  save() {
    if (!this._dirty || !this.dir || !this.dims) return false;
    const count = this._hashes.length;
    if (count === 0 && !fs.existsSync(this.dir)) return false;
    const scales = this._scales.subarray(0, count);
    let flat;
    if (this._extraRows.length === 0) {
      flat = this._baseData.subarray(0, count * this.dims);
    } else {
      flat = new Int8Array(count * this.dims);
      if (this._baseCount > 0) {
        flat.set(this._baseData.subarray(0, this._baseCount * this.dims), 0);
      }
      for (let i = 0; i < this._extraRows.length; i++) {
        flat.set(this._extraRows[i], (this._baseCount + i) * this.dims);
      }
    }
    const bin = encodeSq8Rows({
      scales,
      data: flat,
      count,
      dims: this.dims,
    });
    const tail = encodeSq8CacheTail({
      model: this.model,
      dims: this.dims,
      domain: this.domain,
      hashes: this._hashes,
    });
    const indexPath = path.join(this.dir, "embed-cache.index.json");
    atomicWriteFile(path.join(this.dir, "embed-cache.sq8.bin"), Buffer.concat([bin, tail]));
    // Remove legacy sidecar only after the single-file .bin rename succeeded.
    fs.rmSync(indexPath, { force: true });
    this._baseData = flat;
    this._baseCount = count;
    this._scales = scales.slice();
    this._scalesCount = count;
    this._extraRows = [];
    this._dirty = false;
    return true;
  }
}

export const saveFullSq8Index = (dir, { domain = RAG_DOMAIN, model, dims, corpusFingerprint = "", chunks, scales, data }) => {
  const count = chunks.length;
  const bin = encodeSq8Rows({ scales, data, count, dims });
  const jsonl = chunks.map((c) => JSON.stringify(c)).join("\n") + (chunks.length ? "\n" : "");
  const meta = {
    schemaVersion: 1,
    domain,
    model,
    dims,
    quant: "sq8_sym",
    chunkCount: count,
    corpusFingerprint,
    updatedAt: new Date().toISOString(),
  };
  atomicWriteFile(path.join(dir, "vectors.sq8.bin"), bin);
  atomicWriteFile(path.join(dir, "chunks.jsonl"), jsonl);
  atomicWriteFile(path.join(dir, "index.meta.json"), JSON.stringify(meta, null, 2));
};

export const loadFullSq8Index = (dir, { domain = RAG_DOMAIN, model, dims = 0, corpusFingerprint = "" } = {}) => {
  const metaFile = path.join(dir, "index.meta.json");
  const binFile = path.join(dir, "vectors.sq8.bin");
  if (!fs.existsSync(metaFile) || !fs.existsSync(binFile)) return null;
  try {
    const meta = JSON.parse(fs.readFileSync(metaFile, "utf8"));
    if (meta.domain && meta.domain !== domain) return null;
    if (meta.model !== model) return null;
    if (dims > 0 && meta.dims !== dims) return null;
    if (corpusFingerprint && meta.corpusFingerprint && meta.corpusFingerprint !== corpusFingerprint) return null;
    const decoded = decodeSq8Binary(fs.readFileSync(binFile));
    if (decoded.count !== meta.chunkCount) return null;
    return { meta, ...decoded };
  } catch {
    return null;
  }
};
