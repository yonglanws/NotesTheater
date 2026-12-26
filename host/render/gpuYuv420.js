/**
 * Browser-side GPU RGBA -> planar I420 (YUV420p) BT.709 converter using WebGL2
 * MRT / packed 4-bytes-per-pixel RGBA8UI/RGBA8 render target + multi-slot (up to 4) PBO ring
 * for non-blocking async readback.
 *
 * Adapted for Ournotes viewports (1300x600 standard, 1920x886 best):
 * requires `width % 4 === 0 && height % 2 === 0`.
 */

const PACKED_VERT = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

// Packs planar I420 (Y plane: width*height, U plane: width/2*height/2, V plane: width/2*height/2)
// or semi-planar NV12 (Y plane: width*height, interleaved UV plane: width*height/2)
// into a packed RGBA8 texture of dimensions (width / 4) x (height * 3 / 2).
// Uses GL_LINEAR hardware 2x2 box averaging at block centers to cut chroma texture fetches by 75%.
const PACKED_COMMON = `#version 300 es
precision highp float;
precision highp int;

uniform sampler2D uSource;
uniform int uWidth;
uniform int uHeight;
uniform float uInvW;
uniform float uInvH;
uniform int uFlipY;

in vec2 vUv;
out vec4 outColor;

float mapV(float v) {
  return uFlipY != 0 ? (1.0 - v) : v;
}

float rgbToY709(vec3 rgb) {
  float y = 16.0 + 219.0 * (0.2126 * rgb.r + 0.7152 * rgb.g + 0.0722 * rgb.b);
  return clamp(y, 16.0, 235.0) / 255.0;
}

float rgbToU709(vec3 rgb) {
  float cb = 128.0 + 224.0 * (-0.1145721060573399 * rgb.r - 0.3854278939426601 * rgb.g + 0.5 * rgb.b);
  return clamp(cb, 16.0, 240.0) / 255.0;
}

float rgbToV709(vec3 rgb) {
  float cr = 128.0 + 224.0 * (0.5 * rgb.r - 0.4541529083058166 * rgb.g - 0.0458470916941834 * rgb.b);
  return clamp(cr, 16.0, 240.0) / 255.0;
}

vec3 sampleSource(int x, int y) {
  // Separate context (uFlipY=0): top canvas row is at v=0.
  // Shared context copyTexSubImage2D (uFlipY=1): bottom canvas row is at v=0.
  return texture(uSource, vec2((float(x) + 0.5) * uInvW, mapV((float(y) + 0.5) * uInvH))).rgb;
}

vec3 sampleChroma2x2(int bx, int by) {
  // srcTex uses GL_LINEAR, so sampling at the exact center of a 2x2 block computes the 4-tap box average in hardware.
  return texture(uSource, vec2((float(bx) + 1.0) * uInvW, mapV((float(by) + 1.0) * uInvH))).rgb;
}
`;

// Branchless packed planar I420 shader for height % 4 === 0 (e.g. 1300x600).
const PACKED_FRAG_I420_ALIGNED = `${PACKED_COMMON}
void main() {
  ivec2 fc = ivec2(gl_FragCoord.xy);
  int ix = fc.x;
  int iy = fc.y;
  int bIdx0 = ix * 4;

  if (iy < uHeight) {
    float v = mapV((float(iy) + 0.5) * uInvH);
    outColor = vec4(
      rgbToY709(texture(uSource, vec2((float(bIdx0) + 0.5) * uInvW, v)).rgb),
      rgbToY709(texture(uSource, vec2((float(bIdx0 + 1) + 0.5) * uInvW, v)).rgb),
      rgbToY709(texture(uSource, vec2((float(bIdx0 + 2) + 0.5) * uInvW, v)).rgb),
      rgbToY709(texture(uSource, vec2((float(bIdx0 + 3) + 0.5) * uInvW, v)).rgb)
    );
    return;
  }

  int quarterH = uHeight >> 2;
  int halfW = uWidth >> 1;
  int chromaRow = iy - uHeight;
  bool isV = chromaRow >= quarterH;
  int planeRow = isV ? (chromaRow - quarterH) : chromaRow;
  int flatByte = planeRow * uWidth + bIdx0;
  int cy = flatByte / halfW;
  int cx0 = flatByte - cy * halfW;
  vec3 c0 = sampleChroma2x2(cx0 * 2, cy * 2);
  vec3 c1 = sampleChroma2x2((cx0 + 1) * 2, cy * 2);
  vec3 c2 = sampleChroma2x2((cx0 + 2) * 2, cy * 2);
  vec3 c3 = sampleChroma2x2((cx0 + 3) * 2, cy * 2);
  if (isV) {
    outColor = vec4(rgbToV709(c0), rgbToV709(c1), rgbToV709(c2), rgbToV709(c3));
  } else {
    outColor = vec4(rgbToU709(c0), rgbToU709(c1), rgbToU709(c2), rgbToU709(c3));
  }
}
`;

// General packed planar I420 shader for height % 4 === 2 (e.g. 1920x886).
const PACKED_FRAG = `${PACKED_COMMON}
float evalPlaneByte(int byteOffset, int ySize, int uvSize, int halfW) {
  if (byteOffset < ySize) {
    int py = byteOffset / uWidth;
    int px = byteOffset - py * uWidth;
    return rgbToY709(sampleSource(px, py));
  }
  int uvOff = byteOffset - ySize;
  if (uvOff < uvSize) {
    int uy = uvOff / halfW;
    int ux = uvOff - uy * halfW;
    return rgbToU709(sampleChroma2x2(ux * 2, uy * 2));
  }
  int vOff = uvOff - uvSize;
  int vy = vOff / halfW;
  int vx = vOff - vy * halfW;
  return rgbToV709(sampleChroma2x2(vx * 2, vy * 2));
}

void main() {
  int packW = uWidth / 4;
  int ix = int(floor(gl_FragCoord.x));
  int iy = int(floor(gl_FragCoord.y));
  int base = (iy * packW + ix) * 4;
  int ySize = uWidth * uHeight;
  int halfW = uWidth / 2;
  int uvSize = halfW * (uHeight / 2);

  float b0 = evalPlaneByte(base, ySize, uvSize, halfW);
  float b1 = evalPlaneByte(base + 1, ySize, uvSize, halfW);
  float b2 = evalPlaneByte(base + 2, ySize, uvSize, halfW);
  float b3 = evalPlaneByte(base + 3, ySize, uvSize, halfW);
  outColor = vec4(b0, b1, b2, b3);
}
`;

// Branchless packed semi-planar NV12 shader (Y plane + interleaved UV plane).
// Works for all width % 4 === 0 && height % 2 === 0 (including 1300x600 and 1920x886).
const PACKED_FRAG_NV12 = `${PACKED_COMMON}
void main() {
  ivec2 fc = ivec2(gl_FragCoord.xy);
  int ix = fc.x;
  int iy = fc.y;
  int bIdx0 = ix * 4;

  if (iy < uHeight) {
    float v = mapV((float(iy) + 0.5) * uInvH);
    outColor = vec4(
      rgbToY709(texture(uSource, vec2((float(bIdx0) + 0.5) * uInvW, v)).rgb),
      rgbToY709(texture(uSource, vec2((float(bIdx0 + 1) + 0.5) * uInvW, v)).rgb),
      rgbToY709(texture(uSource, vec2((float(bIdx0 + 2) + 0.5) * uInvW, v)).rgb),
      rgbToY709(texture(uSource, vec2((float(bIdx0 + 3) + 0.5) * uInvW, v)).rgb)
    );
    return;
  }

  int cy = iy - uHeight;
  int cx0 = ix * 2;
  vec3 c0 = sampleChroma2x2(cx0 * 2, cy * 2);
  vec3 c1 = sampleChroma2x2((cx0 + 1) * 2, cy * 2);
  outColor = vec4(rgbToU709(c0), rgbToV709(c0), rgbToU709(c1), rgbToV709(c1));
}
`;

let yieldChannel = null;
const yieldQueue = [];

/**
 * Yields to the browser microtask/macrotask loop without the ~4ms clamp of setTimeout(r, 0/2).
 * @returns {Promise<void>}
 */
export const fastYield = () => {
  if (typeof MessageChannel === "function") {
    if (!yieldChannel) {
      yieldChannel = new MessageChannel();
      yieldChannel.port1.onmessage = () => {
        const resolve = yieldQueue.shift();
        if (resolve) resolve();
      };
      yieldChannel.port1.unref?.();
      yieldChannel.port2.unref?.();
    }
    return new Promise((resolve) => {
      yieldQueue.push(resolve);
      yieldChannel.port2.postMessage(null);
    });
  }
  return new Promise((resolve) => setTimeout(resolve, 0));
};

/**
 * Fast 32-bit word comparison for pixel/I420 frame deduplication.
 * @param {Uint8Array} a
 * @param {Uint8Array|null|undefined} b
 * @returns {boolean}
 */
export const fastBufferEquals = (a, b) => {
  if (!a || !b || a.byteLength !== b.byteLength) return false;
  if (a === b) return true;
  const len = a.byteLength;
  const aligned = len & ~3;
  if (
    aligned > 0 &&
    (a.byteOffset & 3) === 0 &&
    (b.byteOffset & 3) === 0
  ) {
    const wa = new Uint32Array(a.buffer, a.byteOffset, aligned >> 2);
    const wb = new Uint32Array(b.buffer, b.byteOffset, aligned >> 2);
    for (let i = 0; i < wa.length; i++) {
      if (wa[i] !== wb[i]) return false;
    }
    for (let i = aligned; i < len; i++) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  }
  for (let i = 0; i < len; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
};

const compileShader = (gl, type, source) => {
  const shader = gl.createShader(type);
  if (!shader) throw new Error("Failed to create WebGL2 shader");
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) || "unknown error";
    gl.deleteShader(shader);
    throw new Error(`Shader compile error: ${log}`);
  }
  return shader;
};

const createProgram = (gl, vsSrc, fsSrc) => {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
  const prog = gl.createProgram();
  if (!prog) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    throw new Error("Failed to create WebGL2 program");
  }
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog) || "unknown error";
    gl.deleteProgram(prog);
    throw new Error(`Program link error: ${log}`);
  }
  return prog;
};

/**
 * WebGL2 PBO-pipelined RGBA -> BT.709 planar I420 converter.
 * Supports a multi-slot (up to 4) async readback ring (`enqueueAsync` + `drainAllAsync`) as well as
 * synchronous single-frame readback (`convertSync`).
 */
export class GpuYuv420Converter {
  static isSupportedDimensions(width, height) {
    return (
      Number.isInteger(width) &&
      Number.isInteger(height) &&
      width > 0 &&
      height > 0 &&
      width % 4 === 0 &&
      height % 2 === 0
    );
  }

  /**
   * Creates a GPU converter or returns null when WebGL2 is unavailable or dimensions are incompatible.
   * @param {number} width
   * @param {number} height
   * @param {{ pboCount?: number }} [opts]
   */
  static tryCreate(width, height, opts = {}) {
    if (!GpuYuv420Converter.isSupportedDimensions(width, height)) return null;
    if (typeof document === "undefined") return null;
    const canvas = document.createElement("canvas");
    canvas.width = width / 4;
    canvas.height = (height * 3) / 2;
    const gl = canvas.getContext("webgl2", {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: "high-performance",
    });
    if (!gl) return null;
    try {
      return new GpuYuv420Converter(gl, canvas, width, height, opts);
    } catch {
      return null;
    }
  }

  /**
   * Creates a same-context GPU converter sharing the renderer's WebGL2 context.
   * Uses `copyTexSubImage2D` directly on the same GPU context instead of cross-context `texSubImage2D(canvas)`,
   * eliminating the second WebGL2 context allocation and compositor sync stalls.
   * @param {WebGL2RenderingContext} gl
   * @param {number} width
   * @param {number} height
   * @param {{ pboCount?: number, pixelFormat?: string }} [opts]
   */
  static tryCreateShared(gl, width, height, opts = {}) {
    if (!gl || !GpuYuv420Converter.isSupportedDimensions(width, height)) return null;
    if (typeof gl.copyTexSubImage2D !== "function" || typeof gl.fenceSync !== "function") return null;
    try {
      return new GpuYuv420Converter(gl, gl.canvas || null, width, height, { ...opts, sharedContext: true });
    } catch {
      return null;
    }
  }

  constructor(gl, canvas, width, height, { pboCount = 3, pixelFormat = "yuv420p", sharedContext = false } = {}) {
    this.gl = gl;
    this.canvas = canvas;
    this.width = width;
    this.height = height;
    this.isSharedContext = Boolean(sharedContext);
    this.pixelFormat = String(pixelFormat || "yuv420p").toLowerCase() === "nv12" ? "nv12" : "yuv420p";
    this.packW = width / 4;
    this.packH = (height * 3) / 2;
    this.i420Size = this.packW * this.packH * 4;
    this.pboCount = Math.max(2, Math.min(4, pboCount | 0));
    this.disposed = false;

    const prevFbo = this.isSharedContext ? gl.getParameter(gl.FRAMEBUFFER_BINDING) : null;
    const prevActiveTex = this.isSharedContext ? gl.getParameter(gl.ACTIVE_TEXTURE) : null;
    const prevTex2d = this.isSharedContext ? gl.getParameter(gl.TEXTURE_BINDING_2D) : null;
    const prevVao = this.isSharedContext ? gl.getParameter(gl.VERTEX_ARRAY_BINDING) : null;
    const prevArrayBuf = this.isSharedContext ? gl.getParameter(gl.ARRAY_BUFFER_BINDING) : null;
    const prevPackBuf = this.isSharedContext ? gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING) : null;

    const fragSrc =
      this.pixelFormat === "nv12"
        ? PACKED_FRAG_NV12
        : height % 4 === 0
          ? PACKED_FRAG_I420_ALIGNED
          : PACKED_FRAG;
    this.program = createProgram(gl, PACKED_VERT, fragSrc);
    this.uSource = gl.getUniformLocation(this.program, "uSource");
    this.uWidth = gl.getUniformLocation(this.program, "uWidth");
    this.uHeight = gl.getUniformLocation(this.program, "uHeight");
    this.uInvW = gl.getUniformLocation(this.program, "uInvW");
    this.uInvH = gl.getUniformLocation(this.program, "uInvH");
    this.uFlipY = gl.getUniformLocation(this.program, "uFlipY");

    this.vao = gl.createVertexArray();
    this.vbo = gl.createBuffer();
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
      gl.STATIC_DRAW
    );
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    this.srcTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.srcTex);
    // GL_LINEAR lets sampleChroma2x2 compute 2x2 box average in a single hardware fetch.
    // Y samples hit exact texel centers (x + 0.5)/W, (y + 0.5)/H so luma stays crisp.
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    // When copying from a default framebuffer created with `alpha: false` (effective format RGB8),
    // WebGL2 rejects copyTexSubImage2D into RGBA8 with GL_INVALID_OPERATION (1282), leaving srcTex black.
    const ctxAttrs =
      this.isSharedContext && typeof gl.getContextAttributes === "function"
        ? gl.getContextAttributes()
        : null;
    const useRgbSrc = ctxAttrs?.alpha === false;
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      useRgbSrc ? gl.RGB8 : gl.RGBA8,
      width,
      height,
      0,
      useRgbSrc ? gl.RGB : gl.RGBA,
      gl.UNSIGNED_BYTE,
      null
    );

    this.outTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.outTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA8,
      this.packW,
      this.packH,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      null
    );

    this.fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.outTex, 0);
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error(`Incomplete framebuffer status: 0x${status.toString(16)}`);
    }

    this.pbos = [];
    for (let i = 0; i < this.pboCount; i++) {
      const pbo = gl.createBuffer();
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo);
      gl.bufferData(gl.PIXEL_PACK_BUFFER, this.i420Size, gl.STREAM_READ);
      this.pbos.push(pbo);
    }
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);

    this.pending = [];
    this.nextPbo = 0;
    this._lastSyncWarnAtMs = -Infinity;
    this._checkedCopyError = false;

    if (this.isSharedContext) {
      gl.activeTexture(prevActiveTex);
      gl.bindTexture(gl.TEXTURE_2D, prevTex2d);
      gl.bindVertexArray(prevVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, prevArrayBuf);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, prevPackBuf);
      gl.bindFramebuffer(gl.FRAMEBUFFER, prevFbo);
    }
  }

  _warnSyncIssue(reason) {
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    if (now - this._lastSyncWarnAtMs < 5000) return;
    this._lastSyncWarnAtMs = now;
    console.warn(`[GpuYuv420Converter] ${reason}`);
  }

  _renderSourceToPbo(sourceCanvas, pbo) {
    const { gl } = this;
    const shared = this.isSharedContext;
    const hasUnpackFlipY = gl.UNPACK_FLIP_Y_WEBGL !== undefined;
    const prevFbo = gl.getParameter(gl.FRAMEBUFFER_BINDING);
    const prevVp = gl.getParameter(gl.VIEWPORT);
    const prevProg = gl.getParameter(gl.CURRENT_PROGRAM);
    const prevVao = gl.getParameter(gl.VERTEX_ARRAY_BINDING);
    const prevActiveTex = gl.getParameter(gl.ACTIVE_TEXTURE);
    const prevPackBuf = gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING);
    const prevPackAlign = gl.getParameter(gl.PACK_ALIGNMENT);
    const prevPackRowLen = gl.getParameter(gl.PACK_ROW_LENGTH);
    const prevPackSkipPixels = gl.getParameter(gl.PACK_SKIP_PIXELS);
    const prevPackSkipRows = gl.getParameter(gl.PACK_SKIP_ROWS);
    const prevUnpackFlipY = hasUnpackFlipY ? gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL) : undefined;
    const prevScissor = gl.isEnabled(gl.SCISSOR_TEST);
    const prevBlend = gl.isEnabled(gl.BLEND);
    const prevDepth = gl.isEnabled(gl.DEPTH_TEST);
    const prevCull = gl.isEnabled(gl.CULL_FACE);
    const prevStencil = gl.isEnabled(gl.STENCIL_TEST);
    const prevColorMask = gl.getParameter(gl.COLOR_WRITEMASK);
    let prevTex2d;
    let tex2dCaptured = false;

    try {
      gl.activeTexture(gl.TEXTURE0);
      prevTex2d = gl.getParameter(gl.TEXTURE_BINDING_2D);
      tex2dCaptured = true;
      if (shared) {
        gl.disable(gl.SCISSOR_TEST);
        gl.disable(gl.BLEND);
        gl.disable(gl.DEPTH_TEST);
        gl.disable(gl.CULL_FACE);
        gl.disable(gl.STENCIL_TEST);
        gl.colorMask(true, true, true, true);
      }
      gl.pixelStorei(gl.PACK_ALIGNMENT, 4);
      gl.pixelStorei(gl.PACK_ROW_LENGTH, 0);
      gl.pixelStorei(gl.PACK_SKIP_PIXELS, 0);
      gl.pixelStorei(gl.PACK_SKIP_ROWS, 0);

      gl.bindTexture(gl.TEXTURE_2D, this.srcTex);
      if (shared) {
        // Read directly from the default framebuffer on the same WebGL2 context (GPU-to-GPU copy).
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        if (!this._checkedCopyError && typeof gl.getError === "function") {
          // Drain any pre-existing error once before checking the first copyTexSubImage2D.
          while (gl.getError() !== gl.NO_ERROR) { /* clear prior error */ }
        }
        gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, this.width, this.height);
        if (!this._checkedCopyError && typeof gl.getError === "function") {
          this._checkedCopyError = true;
          const err = gl.getError();
          if (err !== gl.NO_ERROR) {
            this._warnSyncIssue(`copyTexSubImage2D failed with GL error ${err}; converted frames may be black`);
          }
        }
      } else {
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, sourceCanvas);
      }

      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
      gl.viewport(0, 0, this.packW, this.packH);
      gl.useProgram(this.program);
      gl.uniform1i(this.uSource, 0);
      gl.uniform1i(this.uWidth, this.width);
      gl.uniform1i(this.uHeight, this.height);
      gl.uniform1f(this.uInvW, 1 / this.width);
      gl.uniform1f(this.uInvH, 1 / this.height);
      gl.uniform1i(this.uFlipY, shared ? 1 : 0);

      gl.bindVertexArray(this.vao);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.bindVertexArray(null);

      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo);
      gl.readPixels(0, 0, this.packW, this.packH, gl.RGBA, gl.UNSIGNED_BYTE, 0);
    } finally {
      // Best-effort per-call restore so one failing restore never skips the remaining GL state.
      const restore = (fn) => { try { fn(); } catch { /* ignore restore failure */ } };
      restore(() => gl.bindBuffer(gl.PIXEL_PACK_BUFFER, prevPackBuf));
      restore(() => gl.pixelStorei(gl.PACK_ALIGNMENT, prevPackAlign));
      restore(() => gl.pixelStorei(gl.PACK_ROW_LENGTH, prevPackRowLen));
      restore(() => gl.pixelStorei(gl.PACK_SKIP_PIXELS, prevPackSkipPixels));
      restore(() => gl.pixelStorei(gl.PACK_SKIP_ROWS, prevPackSkipRows));
      if (hasUnpackFlipY) restore(() => gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, prevUnpackFlipY));
      restore(() => gl.bindFramebuffer(gl.FRAMEBUFFER, prevFbo));
      if (prevVp && prevVp.length >= 4) {
        restore(() => gl.viewport(prevVp[0], prevVp[1], prevVp[2], prevVp[3]));
      }
      restore(() => gl.useProgram(prevProg));
      restore(() => gl.bindVertexArray(prevVao));
      if (tex2dCaptured) {
        restore(() => gl.activeTexture(gl.TEXTURE0));
        restore(() => gl.bindTexture(gl.TEXTURE_2D, prevTex2d));
      }
      restore(() => gl.activeTexture(prevActiveTex));
      restore(() => { if (prevScissor) gl.enable(gl.SCISSOR_TEST); else gl.disable(gl.SCISSOR_TEST); });
      restore(() => { if (prevBlend) gl.enable(gl.BLEND); else gl.disable(gl.BLEND); });
      restore(() => { if (prevDepth) gl.enable(gl.DEPTH_TEST); else gl.disable(gl.DEPTH_TEST); });
      restore(() => { if (prevCull) gl.enable(gl.CULL_FACE); else gl.disable(gl.CULL_FACE); });
      restore(() => { if (prevStencil) gl.enable(gl.STENCIL_TEST); else gl.disable(gl.STENCIL_TEST); });
      if (prevColorMask && prevColorMask.length >= 4) {
        restore(() => gl.colorMask(prevColorMask[0], prevColorMask[1], prevColorMask[2], prevColorMask[3]));
      }
    }
  }

  async _waitFence(sync) {
    const { gl } = this;
    try {
      for (let i = 0; i < 1000 && !this.disposed; i++) {
        // Timeout must stay 0: Chromium rejects non-zero clientWaitSync timeouts.
        const res = gl.clientWaitSync(sync, 0, 0);
        if (res === gl.ALREADY_SIGNALED || res === gl.CONDITION_SATISFIED) {
          return true;
        }
        if (res === gl.WAIT_FAILED) {
          this._warnSyncIssue("clientWaitSync returned WAIT_FAILED; proceeding with PBO readback");
          return true;
        }
        // Never flush inside this loop: on Chromium ANGLE-Vulkan every gl.flush() submits the command buffer
        // (vkQueueSubmit) and hundreds of them per frame starve the very fence we are polling. enqueueAsync
        // already flushed once right after fenceSync, so polling with fastYield() is enough.
        await fastYield();
      }
      if (!this.disposed) {
        this._warnSyncIssue("waitFence timed out after 1000 yields; proceeding with PBO readback");
        return true;
      }
      return false;
    } finally {
      gl.deleteSync(sync);
    }
  }

  get frameByteLength() {
    return this.i420Size;
  }

  async _readSlot(slot, reuseBuffer = null) {
    const { gl } = this;
    const ok = await this._waitFence(slot.sync);
    if (!ok || this.disposed) return null;
    const out =
      reuseBuffer instanceof Uint8Array && reuseBuffer.byteLength === this.i420Size
        ? reuseBuffer
        : new Uint8Array(this.i420Size);
    const prevPackBuf = typeof gl.getParameter === "function" && gl.PIXEL_PACK_BUFFER_BINDING !== undefined
      ? gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING)
      : null;
    try {
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, slot.pbo);
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, out);
    } finally {
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, prevPackBuf);
    }
    return { meta: slot.meta, data: out };
  }

  /**
   * Enqueues `sourceCanvas` into the PBO ring and returns an already-finished older slot
   * `{ meta, data }` when the ring is full, or `null` while priming.
   *
   * The new frame is rendered and fenced BEFORE the oldest slot is waited on and read back, so the GPU
   * converts the new frame while the CPU waits for the fence and copies the old one out.
   * @param {HTMLCanvasElement|OffscreenCanvas|ImageBitmap} sourceCanvas
   * @param {*} meta
   * @param {Uint8Array|null} [reuseBuffer]
   * @returns {Promise<{ meta: *, data: Uint8Array } | null>}
   */
  async enqueueAsync(sourceCanvas, meta, reuseBuffer = null) {
    if (this.disposed) return null;
    let completed = null;
    if (this.pending.length >= this.pboCount) {
      // The caller left the ring full: reclaim the oldest slot (which is `pbos[nextPbo]`) before rendering.
      const oldest = this.pending.shift();
      completed = await this._readSlot(oldest, reuseBuffer);
      if (this.disposed) return null;
      reuseBuffer = null; // the buffer now belongs to `completed.data`
    }
    const pbo = this.pbos[this.nextPbo];
    const prevNextPbo = this.nextPbo;
    this.nextPbo = (this.nextPbo + 1) % this.pboCount;
    let sync = null;
    let handedOff = false;
    try {
      this._renderSourceToPbo(sourceCanvas, pbo);
      sync = this.gl.fenceSync(this.gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      this.gl.flush();
      this.pending.push({ pbo, sync, meta });
      handedOff = true;
    } catch (err) {
      if (!handedOff) {
        this.nextPbo = prevNextPbo;
        if (sync) {
          try { this.gl.deleteSync(sync); } catch { /* ignore GL teardown */ }
        }
      }
      throw err;
    }
    if (completed === null && this.pending.length >= this.pboCount) {
      // Ring just filled: the oldest slot is exactly the one `nextPbo` needs next call, so reading and
      // shifting it here frees it before the next enqueue.
      const oldest = this.pending.shift();
      completed = await this._readSlot(oldest, reuseBuffer);
      if (this.disposed) return null;
    }
    return completed;
  }

  /**
   * Drains all remaining queued PBO slots in FIFO order.
   * @param {(() => Uint8Array)|null} [acquireBuffer]
   * @returns {Promise<Array<{ meta: *, data: Uint8Array }>>}
   */
  async drainAllAsync(acquireBuffer = null) {
    const out = [];
    while (this.pending.length > 0 && !this.disposed) {
      const slot = this.pending.shift();
      const reuse = typeof acquireBuffer === "function" ? acquireBuffer() : null;
      const read = await this._readSlot(slot, reuse);
      if (read) out.push(read);
    }
    return out;
  }

  /**
   * Converts one canvas synchronously into an I420 buffer (reusing `reuseBuffer` if sized).
   * @param {HTMLCanvasElement|OffscreenCanvas|ImageBitmap} sourceCanvas
   * @param {Uint8Array|null} [reuseBuffer]
   * @returns {Uint8Array}
   */
  convertSync(sourceCanvas, reuseBuffer = null) {
    if (this.disposed) throw new Error("GpuYuv420Converter disposed");
    const { gl } = this;
    const pbo = this.pbos[0];
    this._renderSourceToPbo(sourceCanvas, pbo);
    gl.finish();
    const out =
      reuseBuffer instanceof Uint8Array && reuseBuffer.byteLength === this.i420Size
        ? reuseBuffer
        : new Uint8Array(this.i420Size);
    const prevPackBuf = typeof gl.getParameter === "function" && gl.PIXEL_PACK_BUFFER_BINDING !== undefined
      ? gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING)
      : null;
    try {
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo);
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, out);
    } finally {
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, prevPackBuf);
    }
    return out;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    const { gl } = this;
    while (this.pending.length > 0) {
      const slot = this.pending.shift();
      try {
        gl.deleteSync(slot.sync);
      } catch { /* ignore GL teardown */ }
    }
    for (const pbo of this.pbos) {
      try {
        gl.deleteBuffer(pbo);
      } catch { /* ignore GL teardown */ }
    }
    this.pbos = [];
    for (const fn of [
      () => gl.deleteFramebuffer(this.fbo),
      () => gl.deleteTexture(this.srcTex),
      () => gl.deleteTexture(this.outTex),
      () => gl.deleteBuffer(this.vbo),
      () => gl.deleteVertexArray(this.vao),
      () => gl.deleteProgram(this.program),
    ]) {
      try {
        fn();
      } catch { /* ignore GL teardown */ }
    }
  }
}
