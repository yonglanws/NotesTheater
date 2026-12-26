<div align="center">

# NotesTheater

**A headless, pure-API BanG Dream! Our Notes-style Live2D story video rendering and AI scriptwriting server**

*无头纯 API 的 BanG Dream! Our Notes 风格 Live2D 剧情视频渲染与 AI 编剧服务*

<a href="#features">Features</a> ·
<a href="#docker-compose-deployment">Docker Compose deployment</a> ·
<a href="#quick-start-local">Quick start (local)</a> ·
<a href="#api-usage">API usage</a> ·
<a href="#offline-tools--official-benchmarks">Offline tools</a> ·
<a href="#common-commands">Common commands</a> ·
<a href="#documentation">Documentation</a> ·
<a href="#related-projects--license">Related projects</a>

[简体中文 README](README.md) · [GitHub repository](https://github.com/yonglanws/NotesTheater)

</div>

## Features

Give it a scene prompt or an `ournotes.story-script/1` director script and NotesTheater performs **AI casting & RAG retrieval → persona-grounded dialogue writing & polishing → storyboarding & acting validation → optional TTS synthesis → on-demand cloud asset materialization → episode compilation → headless Chrome frame capture → audio mixing & encoding**, returning an Our Notes-style MP4 over HTTP.

Rendering picks one of two real `StorySession` engines depending on the site data format:
- **Site-format / default cloud runtime** (`paths.siteFormat` set, or default cloud-first mode with `paths.site` unset): sets `siteEngine: true` and loads `StorySession` in the browser from `/site-engine/`, served from the npm alias dependency `ournotes-player-site` (`npm:ournotes-player@0.1.8`). Both AI-generated scripts and user director scripts compiled by `compileScript` (`scripts/lib/story-author/script.js`) render through this path.
- **Local product story layout** (`paths.site` pointing to an `nnnotes.product/1` site): `siteEngine: false`, running this repository's `src/story/` `StorySession`.

Consequently, compiler-level behavior in `compileScript` (smooth default camera durations, transition target addresses, scene-swap `closeSceneEffects`) applies to **both** engines, whereas runtime `src/` internals changed in `f86314d..HEAD` (`Focus` resetting `fieldRotation`, `postfx` LUT caching, Live2D `WEBGL_multi_draw` batching attempt) apply **only** to `siteEngine: false` product-site renders. The chart player, UI preview and standalone browser player have been removed; this repository maintains only the headless HTTP API (`/api/v1/health` returns `service: "notes-theater-host"`), and external bots or clients integrate purely over HTTP.

> **Naming compatibility contract**: the project is renamed to **NotesTheater** (npm packages `notes-theater` / `notes-theater-host`), but the following compatibility identifiers are intentionally kept and must not be renamed in examples: the `OURNOTES_*` environment variable prefix, format IDs such as `ournotes.story-script/1` and `ournotes.story-manifest/2`, the `ournotes_tts` cue sheet, the npm dependency alias `ournotes-player-site` (aliased to `ournotes-player@0.1.8`), and `native/ournotes-export-rs/` with its Rust crate/binary names. `Our Notes` is the game's name.

- **Zero-local-site cloud-first runtime**: `paths.site` and `paths.siteFormat` default to `""`. Built-in code defaults to `assets.cloudOnly: false` (automatic cloud runtime), while the Docker image sets `OURNOTES_ASSETS_CLOUD_ONLY=true` by default (strict cloud-only isolation that forces local site paths to be ignored). The host bootstraps a lightweight cloud runtime into `paths.cache/cloud-site` on startup and materializes only the Live2D models, stages, BGM/SE, frames, post-effects, particle effects, stills and transitions needed per script from `storage.bdon.moe/moenotes` and `assets.bdon.moe`. The offline Chinese semantic catalog covers **343** stages, **91** BGMs, **345** SEs and **267** Live2D models (209 TW + 58 JP).
- **29 bundled personas, RAG, and accurate pipeline roles**: `personas/` ships **29** Our Notes persona sheets across 4 groups (`家团`, `梦限大`, `茉团`, `鸡狗`), auto-discovered when `story.personaDirs` is omitted. An explicit `personaDirs` list replaces auto-discovery (use `[auto, /custom]` or `[personas, /custom]` to keep built-ins alongside custom dirs; YAML `[]` or `OURNOTES_STORY_PERSONA_DIRS=none` disables). `llm.pipeline` supports `staged` (default), `single`, and the currently equivalent `hybrid` / `agent` (both run Phase 1 read-only exploration with 3 tools followed by the shared staged passes; they differ only in the result metadata `pipeline` name; Phase 1 is internally capped at 4 turns and `agentFallbackToStaged` only governs Phase 1 failure fallback). Request `mode: "chat"` forces `single` (capped at 1.5 minutes). Adaptive RAG uses `qwen3-embedding-8b` + `qwen3-reranker-8b` RRF reranking with BM25 + CJK bigram lexical fallback, and stores loaded vectors in a contiguous `Int8Array` slab to reduce heap fragmentation.
- **LLM model fallback & per-stage routing**: `llm.fallbackModels`, `llm.modelExtraBody` and `llm.stageModels` configure fallback chains, per-model/per-stage extra JSON body fields, and per-stage model/sampling overrides (**`config.yaml` only — no environment variable mappings**). Exact model-chain order, per-model retries vs cross-model fallback rules, `"*"` non-merging lookup, and `reasoning_effort` precedence are documented in [LLM routing (Chinese deep-dive)](docs/host.md#llm-路由与模型回退).
- **4-slot PBO overlap & native Rust export engine**: `native/ournotes-export-rs/` contains 6 crates (`core` / `audio` / `encode` / `bridge` / `cli` / `napi`) and exposes both a NAPI-RS addon and a CLI binary (falling back to JS/FFmpeg when missing, unavailable, or throwing). All three render-page capture constructors pass **4-slot PBO rings** (`pboCount: 4`; steady state keeps 3 slots in flight — each frame renders and fences the newest frame before waiting on and reading back the oldest slot; one `gl.flush()` right after `fenceSync` and zero `gl.flush()` inside `_waitFence` polling). Conversion prefers the shared renderer WebGL2 context via `copyTexSubImage2D` (`RGB8` `srcTex` matching `alpha: false` default framebuffers, full GL and PACK state restoration, `uFlipY` handling), producing BT.709 limited-range planar `I420` or semi-planar `NV12`. Hardware encoders cover Intel QSV (`-preset veryfast -async_depth 4`, with `-low_power 1` when enabled), VAAPI `low_power` (with fallback to non-low-power VAAPI then software), NVIDIA NVENC, AMD AMF, `libx264`/`libx265` (`video.codec: h264 | hevc`), with BT.709 VUI-preserving MP4 muxing.
- **Strict FIFO, frame-recycling guards & zero-copy single pipe**: `RawFramePipeSender` chains `sendBatch` calls through `sendChain` so batches can never be overtaken on the transport (`maxInFlight` bounds queued pre-copy backlog depth), and guards `lastFrame` with `lastFrameInPending` / `lastFrameInFlight` so a frame still queued or in flight is never returned early to the pool. Un-headered singleton HTTP raw-pipe flushes send the pooled `Uint8Array` directly without batch copying; the WebSocket pipe packs frames into pooled 16-byte-header packets and hands them to Rust `PipeSession::write_chunk_owned`, which shares the entire incoming `Vec<u8>` via `Arc<Vec<u8>>` slices without re-copying payloads in Rust. Identical static frames coalesce into zero-payload `KIND_REPEAT_FRAME` repeats (zero-copy `Arc` repeat in Rust). Encoders write `<name>.partial.mp4` first and atomically rename on clean completion; aborts, failures and WebSocket disconnects (including still-open file sinks) abort and delete partial files.
- **CRI BGM ducking, SE bus gain & -1 dBFS soft limiter**: the recording-event mix (Rust `mix_recording_events` and the JS `audioMix.js` fallback share the same parameters) rebuilds a stereo timeline at `video.audioSampleRate` (default `48000`): BGM bus gain follows `bgm.enabled` / `bgm.volume` (default `0.7`), SE bus gain is fixed at `0.80`, and the Voice bus gain is `1.0` on this path. Voice spans duck BGM to `0.65` (`0.5 s` release `1 - (1-x)^1.5`, CRI `SquareReverse(0.5)`) and SE spans duck BGM to `0.80` (`0.5 s` linear release), combining overlaps by minimum gain with instantaneous attack. Before writing the mix WAV, samples pass a `tanh` soft-knee waveshaper (knee `0.75` ≈ -2.5 dBFS, ceiling `0.8912509` = -1.0 dBFS; non-finite values become `0`). Lip sync / MotionSync read pre-mix voice PCM and are unaffected by post-mix ducking. None of the ducking/SE/limiter constants has a config toggle.
- **TTS, acting hygiene & cloud transitions (with known caveats)**: TTS supports GPT-SoVITS (`api_v2`) and Irodori-TTS (OpenAI-compatible `/v1/audio/speech`) selected by `tts.provider`, with voices in `tts.voices` or `tts.voicesFile` (see `voices.example.yaml`; `defaultVoice` + `voices` host structure with field naming shared with [SekaiTheater](https://github.com/yonglanws/SekaiTheater)). Irodori's target language is always `ja` (translation is controlled by `llm.translateForTts`, default `true`); spoken lines are gated by kana/Japanese checks, and bare punctuation/lone-sokuon lines are converted to kana vocal cues. AI beat `ttsCaption` values containing Han characters but zero kana are filtered during normalization/voice direction (see [TTS guide](docs/tts.md) for exact kana range and known downstream Chinese-rewrite caveats). Persona parsing gates the special `EXTRA_NAME_KEYS` alias table behind `explicitAliases` so teammates' romaji/aliases no longer leak into another character's sheet and mis-trigger prompt-mentioned cast locks. Staged/hybrid/agent `validateAndFixStory(fix: true)` runs acting hygiene repairs (zero-duration `action` → same-speaker `say` collision folding, back-to-back speaker nod replacement, repeated-listener-nod / heavy-motion mismatch replacement with slot idle, nod side alignment, inserting `frameStop`/`postEffectStop` after non-final `fade: "out"`, shy-apology smile exemption) — **with known side effects in current code** (inserted stop beats break `fade: out -> scene` adjacency causing a double `FadeOut` that loses `fadeRule`/`fadeColor` and re-exposes the old scene on its first frame; listener nod history never resets across scenes; deleting `act.motion` when no idle candidate exists leaves empty `actions` entries that fail `emptyAction` — documented in [Story director](docs/story-director.md), not modified per task scope). `compileScript` default camera moves ease smoothly (push-in `0.35 s`, pull-back `0.55 s`, lateral pan `0.5 s`, close-tier lateral `0.4 s`; explicit `focusDuration: 0` hard-cuts) and apply to both engines (though staged AI post-processing still deletes or zeroes some explicit durations). In the director-script DSL, `fadeRule` accepts only `"0001"`–`"0005"` (`"0006"` exists in the catalog donor pool but is rejected by `parseScript`); staged merge normalizes prefixed/path forms back to valid 4-digit strings; cloud asset materialization normalizes 4-digit tails to `adv_transition_XXXX` for donor lookup, and missing bundled transitions are silently blanked (`TargetAssetName = ""`) to fall back to the player default transition (no warning emitted).
- **Deterministic frames & safe defaults**: fixed `1/30 s` virtual clock; secrets are read only from environment variables named by `*apiKeyEnv` and never stored in YAML; strict SSRF checks on caller-supplied URLs (operator LLM/RAG/TTS endpoints follow `security.allowPrivateServiceEndpoints`, code default `false`); optional Bearer auth (`security.apiKeyEnv`, default env `OURNOTES_API_KEY`) and per-IP sliding-window rate limiting (default `60` requests per `60000 ms` on generate/render endpoints, `0` disables); CORS off by default.

## Docker Compose deployment

The multi-stage `Dockerfile` bundles the compiled Rust NAPI exporter and CLI, Chromium, `ffmpeg` and the 29 `personas/` sheets, defaulting to `OURNOTES_ASSETS_CLOUD_ONLY=true` and supporting **pure-environment startup without mounting `config.yaml`**. The Compose service name is `notes-theater` and the default image is `notes-theater:latest`.

```sh
# Copy the env template and set OURNOTES_LLM_API_KEY / OURNOTES_LLM_BASE_URL / OURNOTES_LLM_MODEL.
# Docker Compose reads .env automatically (bare-metal runs do NOT — see next section).
cp .env.example .env

# Default startup (CPU / SwiftShader, encoder auto):
docker compose up -d --build

# China mirror build acceleration (rsproxy.cn + npmmirror; or set BUILD_MIRROR=cn in .env):
BUILD_MIRROR=cn docker compose up -d --build

# Intel iGPU / Arc (QSV + VAAPI / Vulkan, /dev/dri passthrough):
docker compose -f docker-compose.yml -f docker-compose.intel.yml up -d --build

# NVIDIA GPU (NVENC + Vulkan, requires NVIDIA Container Toolkit on host):
docker compose -f docker-compose.yml -f docker-compose.nvidia.yml up -d --build

# Day-to-day operations (service name is notes-theater):
docker compose ps
docker compose logs -f notes-theater
docker compose exec notes-theater npm run check
docker compose down
```

- **Upgrading from the old Compose service name**: the service and image were renamed from `ournotes-player` to `notes-theater`. Compose creates a new `notes-theater` container rather than reusing an old `ournotes-player` container. Run `docker compose down` before switching, and stop/remove any leftover old `ournotes-player` container manually. The `./output` and `./cache` bind mounts are unchanged, so videos and caches persist.
- **Hardware & memory profiles**: `OURNOTES_GPU_PROFILE` (`auto | intel | nvidia | amd | cpu`, alias `OURNOTES_GPU_MODE`) and `OURNOTES_MEMORY_PROFILE` (`standard | low`) rank below fine-grained `OURNOTES_*` env vars and above `config.yaml`. `low` sets `queue.concurrency=1`, `render.preset=standard` (`1300x600` at `30 fps`), `llm.concurrency=1`, and `tts.concurrency=1`. On Linux, `intel`/`nvidia` profiles set `render.gpu: true` and default Vulkan `chromeArgs` (`amd` only sets `video.encoder=amd`); `docker/entrypoint.sh` also sets `OURNOTES_RENDER_GPU` and default encoder env values for Intel/NVIDIA profiles in Docker.
- **Heap & glibc tuning**: the image sets `NODE_OPTIONS=--max-old-space-size=1536` (1536 MB V8 old-space cap); `docker-compose.intel.yml` also interpolates `NODE_OPTIONS` with default `--max-old-space-size=1536`, so you can override it in `.env` with e.g. `NODE_OPTIONS=--max-old-space-size=2048`. `MALLOC_ARENA_MAX=2` and `MALLOC_MMAP_THRESHOLD_=131072` limit glibc arena growth and route larger allocations through `mmap`. Base Compose sets `shm_size: 2gb`; the Intel overlay uses `ipc: host` to share host `/dev/shm`. The browser pool also caps Chrome disk/media caches at 1 MiB, disables shader disk cache/background networking, and adds `--disable-dev-shm-usage` automatically on Linux when `/dev/shm` is small.
- **Persona directories**: `/app/personas` inside the image loads by default. Setting `OURNOTES_STORY_PERSONA_DIRS` **replaces** that list rather than appending: use `OURNOTES_STORY_PERSONA_DIRS=/app/personas,/app/custom-personas` or `auto,/app/custom-personas` to keep built-ins alongside custom mounts (mount the host custom directory in `volumes` yourself), or `none` to disable.
- **Limits of pure-env deployment**: `llm.fallbackModels`, `llm.modelExtraBody`, `llm.stageModels` and `tts.voicesFile` have no environment variable mapping. To use them in Docker, copy `config.example.yaml` to `config.yaml` and uncomment `- ./config.yaml:/app/config.yaml:ro` under `volumes` in `docker-compose.yml`. Also note `tts.enabled` defaults to `true` in code while `.env.example` sets `OURNOTES_TTS_ENABLED=false` for quick Docker startup without a TTS server; set it back to `true` (and configure voices + `tts.baseUrl`) when you want speech.

## Quick start (local)

Bare-metal execution requires **Node.js ≥ 22**, Chrome/Chromium/Edge, and `ffmpeg` (`npm install` installs `ffmpeg-static`; if unavailable set `video.ffmpegPath` or `OURNOTES_FFMPEG` to a system `ffmpeg`). Building the native Rust exporter additionally requires a Rust toolchain (`cargo`). For development and tests, see [CONTRIBUTING.md](CONTRIBUTING.md).

> **Important: bare-metal runs do NOT automatically load `.env`!**
> `npm start` is plain `node host/main.js` — there is no dotenv package or `process.loadEnvFile()` call in the codebase, and `npm run check`, `npm run tts:check`, and the story benchmark CLIs do not read `.env` either. `.env` is read automatically only by Docker Compose.
> To use `.env` outside Docker, do one of the following:
> 1. Load it explicitly with Node 22+'s built-in `--env-file=.env` flag (requires `.env` to exist);
> 2. Export it into your current shell first (Bash/Zsh: `set -a; . ./.env; set +a`) and then run normal `npm` scripts. In Windows PowerShell, set variables directly with `$env:OURNOTES_LLM_API_KEY="..."` etc.

```sh
npm install                        # one install at repo root; host/ is an npm workspace
npm run init-config                # interactive wizard generating config.yaml & .env (or: cp config.example.yaml config.yaml)
npm run build:rust                 # optional speedup; REQUIRED before running `npm run test:host` locally

# Option A: explicit .env loading (cross-platform, including Windows PowerShell)
node --env-file=.env host/tools/check.mjs   # verify config, 29 personas, ffmpeg, Chrome, site mode, voices
node --env-file=.env host/main.js           # start API: http://127.0.0.1:9881

# Option B (Bash/Zsh): export .env into the shell, then use regular npm scripts
# set -a; . ./.env; set +a
# npm run check
# npm start
```

In another terminal, check health and voices (`tts:check` requires `tts.enabled: true` — even list-only mode exits 1 when `tts.enabled` is `false`, although list-only never sends a TTS HTTP request):

```sh
curl -sS http://127.0.0.1:9881/api/v1/health
node --env-file=.env host/tools/tts-check.mjs                 # list voices (requires tts.enabled: true)
node --env-file=.env host/tools/tts-check.mjs -- --synthesize # synthesize test lines into output/tts-check/
# With env vars already exported you can also run: npm run tts:check -- --synthesize
```

Key configuration reminders:

- Local/LAN LLM, RAG, GPT-SoVITS and Irodori endpoints require `security.allowPrivateServiceEndpoints: true` (code default `false`; both the `init-config` wizard and `config.example.yaml` set it to `true`). Pure public HTTPS endpoints can set it back to `false`.
- With no TTS server, set `tts.enabled: false` (or export `OURNOTES_TTS_ENABLED=false`): MP4 export still works without character speech while BGM/SE continue to mix according to `bgm.*` and story events.
- Secret env vars: `llm.apiKeyEnv` defaults to `OURNOTES_LLM_API_KEY` (override the variable name via `OURNOTES_LLM_API_KEY_ENV`); `security.apiKeyEnv` defaults to `OURNOTES_API_KEY`; `tts.apiKeyEnv` defaults to `""` (sends no TTS key). To authenticate to TTS, set `tts.apiKeyEnv: OURNOTES_TTS_API_KEY` (or `OURNOTES_TTS_API_KEY_ENV=OURNOTES_TTS_API_KEY`) and provide `OURNOTES_TTS_API_KEY` in the process environment. RAG keys inherit the LLM key when their `apiKeyEnv` is left empty.
- Relative paths (`paths.*`, `tts.voicesFile`, etc.) resolve from the **repository root** (`ROOT`), not from the directory of a custom `config.yaml` file.
- Bare-metal Linux GPU rendering caveat: the wizard writes `render.gpu: true` with `render.chromeArgs: []`, whereas `config.js` only fills default Vulkan `chromeArgs` inside the `OURNOTES_GPU_PROFILE=intel|nvidia` environment-variable preset branch. If you use the wizard on a Linux GPU host, either set `render.chromeArgs` manually in `config.yaml` (`["--use-gl=angle", "--use-angle=vulkan", "--enable-features=Vulkan"]` for Intel, `["--use-angle=vulkan"]` for NVIDIA) or export `OURNOTES_GPU_PROFILE` / `OURNOTES_CHROME_ARGS` in your shell.

### TTS quick links

TTS supports GPT-SoVITS and Irodori-TTS configured through `tts.provider`. Run `npm run tts:check` (with `tts.enabled: true`) to inspect the voice table and `npm run tts:check -- --synthesize` (or `node --env-file=.env host/tools/tts-check.mjs -- --synthesize`) to synthesize one test line per voice into `output/tts-check/`. See the [TTS guide](docs/tts.md).

## API usage

Default bind is `127.0.0.1:9881` in code (`server.host`); the Docker image sets `OURNOTES_HOST=0.0.0.0`. Once `llm` is configured, zero-local-site one-sentence generation works out of the box:

```sh
curl -sS -X POST http://127.0.0.1:9881/api/v1/generate \
  -H 'Content-Type: application/json' \
  -d '{"prompt":"A quiet talk after school about the next live","pipeline":"staged","timeout":1800000}'
```

Add `"wait": false` for an async task, poll `GET /api/v1/tasks/:id` for status/phase/progress, and download the MP4 from `GET /api/v1/download/<file>`. See [Render host](docs/host.md) for endpoints, request fields, LLM routing, configuration, RAG/Rust details and security notes.

> [!WARNING]
> When exposing the API on a LAN or the public internet, set `OURNOTES_API_KEY` (or the env var named by `security.apiKeyEnv`) to require Bearer authentication and restrict reverse-proxy exposure. CORS is off by default. Rate limiting keys on the socket peer IP (`req.socket.remoteAddress`), so behind a reverse proxy clients may share the proxy's IP unless handled accordingly. See [Deployment & security](docs/host.md#部署与安全).

## Offline tools & official benchmarks

```sh
# Optional: download a published bdon.moe episode, UI/fonts, audio and Live2D models to resources/site
npm run host:fetch-story -- --adv 10610 --lang ja --out resources/site

# Render that episode directly (no AI/TTS; --core/--motionsync also default to vendor copies when present)
npm run host:render-story -- --site resources/site --story stories/10610.json --lang ja \
  --core resources/site/vendor/live2dcubismcore.min.js \
  --motionsync resources/site/vendor/live2dcubismmotionsynccore.min.js \
  --out output --job bdon-10610

# Compile a local director script onto a site and render it (host:site-story does not use an LLM)
npm run host:site-story -- --site resources/site --base stories/10610.json \
  --script host/fixtures/director-demo.json --adv 90001 --lang ja --title "ライブのあとで"
npm run host:render-story -- --site resources/site --story stories/90001.json --lang ja \
  --core resources/site/vendor/live2dcubismcore.min.js \
  --motionsync resources/site/vendor/live2dcubismmotionsynccore.min.js \
  --out output --job director-demo

# AI story to site compilation (add --no-tts if no TTS server is configured; bare-metal .env needs --env-file or shell export)
# node --env-file=.env host/tools/ai-site-story.mjs --site resources/site --base stories/10610.json \
#   --prompt "ライブのあとの会話" --adv 90002 --minutes 2 --no-tts

# Multi-band official short-prompt restoration & frame-audit benchmark (no npm aliases; run via node):
# 1) First download the curated 15-story benchmark corpus into cache/official-bench/{site,corpus}
node scripts/stories/bench-corpus.mjs

# 2) Offline baseline statistics without LLM (writes cache/official-bench/baseline-report.json and prompts.json)
node scripts/stories/official-bench.mjs --mode baseline

# 3) Short-prompt restoration eval (--mode eval REQUIRES --run; --render also runs frame-audit automatically per render)
#    Reads <repo>/config.yaml directly (OURNOTES_CONFIG filename override is ignored here; field env overrides apply).
#    --ensure-corpus is only forwarded in --mode baseline; run bench-corpus.mjs first for eval.
node --env-file=.env scripts/stories/official-bench.mjs --mode eval --run quick-eval --pipeline hybrid --render --render-limit 2
```

Local assets stay in `resources/` and `cache/` (git-ignored); the repository redistributes no game data or Live2D runtimes. The 15-story `bench-corpus` set is distinct from the 30 fixed `OFFICIAL_IDS` required by `baseline:stories` (documented in [host.md](docs/host.md#测试)).

## Common commands

| Command | Purpose |
| --- | --- |
| `npm run init-config` (alias `npm run init`) | Interactive / non-interactive wizard generating `config.yaml` and `.env` (see above for bare-metal `.env` loading) |
| `npm start` | Start the HTTP API server (`node host/main.js`, default `http://127.0.0.1:9881`; does not auto-read `.env`) |
| `npm run build:rust` / `npm run test:rust` | Build / test the Rust native exporter workspace (all 6 crates: `core` / `audio` / `encode` / `bridge` / `cli` / `napi`) |
| `npm run check` | Validate config, built-in personas, `ffmpeg`, Chrome, site mode and voices (use `node --env-file=.env host/tools/check.mjs` to load `.env`) |
| `npm run tts:check` | List voices (requires `tts.enabled: true`; `-- --synthesize` synthesizes test WAVs; flags `--voice`, `--emotion`, `--text`, `--out`, `--json`) |
| `npm test` (`npm run test`) | Engine, story, Live2D, director script and story-author unit tests |
| `npm run test:host` | Full host tests (queue / LLM routing / AI / RAG / personas / TTS / mixing / raw pool / Rust export / Docker / API / browser smoke). **Requires `npm run build:rust` first** (`rustExport.test.mjs` has no skip); set `OURNOTES_SKIP_BROWSER=1` on machines without Chrome |
| `npm run test:stories` | Offline unit tests for official baseline, AI quality gate, command/frame audits and benchmarks (external-corpus/report cases skip with explicit reasons; never calls an LLM itself) |
| `npm run lint` | ESLint |
| `npm run host:fetch-story` / `host:render-story` | Download a public episode/models to a local site; render an existing site episode to MP4 |
| `npm run host:site-story` / `host:ai-site-story` | Compile a director script onto a site; or AI-generate a script (optional TTS), materialize cloud assets and compile it |
| `npm run baseline:stories` | Recompute the 30-episode fixed official baseline (needs `OURNOTES_AI_LAB` and local corpus covering all 30 `OFFICIAL_IDS`; writes `<lab>/official-baseline.json`) |
| `npm run eval:stories` | 8 fixed two-person AI eval scenes with command audit (`--pipeline staged\|single`, required `--run`; needs local `siteFormat` and LLM) |
| `npm run audit:stories` | Audit a compiled `episode.json` for command whitelist, ranges and required command closure (`--episode` must be uncompressed JSON) |
| `npm run audit:frames` | Extract MP4 frames at renderer `<job>.timeline.json` timestamps and compute frame diffs (also requires uncompressed `episode.json`) |

Full flags, input file provenance, environment variables and copy-paste examples for `baseline:stories`, `eval:stories`, `audit:stories` and `audit:frames` are in [Render host — 测试](docs/host.md#测试).

## Documentation

| Topic | Doc |
| --- | --- |
| 简体中文 README | [README.md](README.md) |
| HTTP API, config & LLM routing, cloud runtime, Rust export, Docker, security, test/benchmark/audit tools | [Render host](docs/host.md) (Chinese) |
| Historical server tuning log (Nov 2026 snapshot, pre-raw-pipe JPEG measurements) | [Host tuning (archival)](docs/host-tuning.md) (Chinese) |
| TTS voices, GPT-SoVITS / Irodori, caption hygiene & non-Japanese filter, emotions & timbre lock, translation | [TTS guide](docs/tts.md) (Chinese) |
| Director script, smooth camera defaults, transition rule IDs, acting hygiene and AI storyboard rules | [Story director](docs/story-director.md) (Chinese) |
| CLI authoring, checks, builds, shot sheets (`node scripts/story-author.mjs`, experimental) | [Story author](docs/story-author.md) (English) |
| Product story data format (`nnnotes.product/1`), language groups, fonts and models | [Story data format](docs/story-data-format.md) (English) |
| Generic `nnnotes.product/1` product and Live2D model formats, site entry formats | [Data format](docs/data-format.md) (English) |
| Local `src/story/` product-engine feature coverage and limits (default cloud / `siteFormat` uses the `ournotes-player-site` package engine) | [Story features](docs/story-features.md) (English) |
| CRI Lips mouth analysis (and how it differs from mixer BGM ducking) | [CRI Lips](docs/crilips.md) (English) |
| Development conventions, CI triggers, release pitfalls and version history | [Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md) |

## Related projects & license

- Repository: <https://github.com/yonglanws/NotesTheater>. This repository provides the HTTP server only and does not bundle or depend on a specific chat-bot plugin; external clients integrate through the [HTTP API](docs/host.md).
- [SekaiTheater](https://github.com/yonglanws/SekaiTheater): sibling Project SEKAI-style headless Live2D story video server (TTS character-block field names are compatible in origin, using the same `defaultVoice` + `voices` host structure).
- Upstream & license: based on the upstream project [empty-sekai/ournotes-player](https://github.com/empty-sekai/ournotes-player) (kept solely as upstream provenance and historical version reference), licensed under **[AGPL-3.0-only](LICENSE)**. Game assets, trademarks, Live2D Cubism Core, LLM and TTS services remain under their own licenses and are not shipped here.
