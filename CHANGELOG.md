# Changelog

All notable changes to this package. Versions follow [Semantic Versioning](https://semver.org/).

## Unreleased

### Rename and packaging

- Rename the project to **NotesTheater**: root package `notes-theater`, host workspace `notes-theater-host`,
  repository `https://github.com/yonglanws/NotesTheater`, health `service: "notes-theater-host"`, and fetch user-agent
  `notes-theater-host/1`. Docker Compose service is now `notes-theater` and the default image is `notes-theater:latest`
  (previously service `ournotes-player` / image `ournotes-player:latest`); overlay service keys and config tests are
  updated together. Existing containers under the old service name are not reused automatically.
- Compatibility identifiers intentionally stay unchanged: `OURNOTES_*` environment variables,
  `ournotes.story-script/1` / `ournotes.story-manifest/*` format IDs, the `ournotes_tts` cue sheet, the
  `ournotes-player-site` npm alias (`npm:ournotes-player@0.1.8`), and `native/ournotes-export-rs/` crate/binary names.
- Remove the obsolete in-repo AstrBot plugin CI job and clean stale plugin references from current docs and release
  metadata. `package.json` repository/bugs/homepage and `cliff.toml` links now point to `yonglanws/NotesTheater`.

### LLM routing and fallback

- Add YAML-only LLM routing keys (`llm.fallbackModels`, `llm.modelExtraBody`, `llm.stageModels`; none has an `OURNOTES_*`
  environment variable mapping, so pure-env Docker deployments must mount `config.yaml` to use them):
  - Model chain is `[stage.model || llm.model, ...stage.fallbackModels, ...llm.fallbackModels]` deduplicated in order,
    sharing one `llm.baseUrl` and API key across all models.
  - Stage lookup checks `stage = opts.stage ?? opts.label` by exact key, then the single-pass normalized base (strip
    leading `agent-` and trailing `-retry`/`-repair`), then `"*"`; matches are not merged, so `"*"` is only a fallback.
  - `modelExtraBody` is keyed by each attempted model name; stage `extraBody` shallowly overrides it and applies to the
    stage chain. Request `model`/`messages`/`temperature`/`max_tokens`/`stream` fields are set by the client and cannot be
    overridden from `extraBody`. `reasoning_effort` precedence is call option > stage `reasoningEffort` > merged
    `extraBody.reasoning_effort` (an empty string or `null` omits the field, suppressing global effort) > `llm.reasoningEffort`.
  - Stage `reasoningEffort` accepts `minimal`/`low`/`medium`/`high`/`max`; global `llm.reasoningEffort` accepts
    `minimal`/`low`/`medium`/`high`.
- Harden stage routing (`llm.js`): own-property (`Object.hasOwn`) lookups avoid prototype keys; `storyboard` repair and
  voice direction pass explicit `stage` values (`storyboard`, `voice-direction`); single-pass suffix stripping handles
  `agent-*` and `*-retry`/`*-repair` labels.
- Routing retry/fallback semantics: per-model retries (`llm.retries`, default 2, range 0–8; backoff `700ms * 2^n` capped
  at 8 s, `maxTokens` grown by `1 + attempt * 0.5` capped at 131072) run before moving to the next model on retryable
  failures (timeouts, connection failures, HTTP 408/409/429/5xx, non-JSON 2xx, `finish_reason=length` truncation, empty
  answers) and immediate non-retryable model errors except 401/403 and tool-calling-unsupported responses. Caller abort
  stops immediately. `llm.json()` retries without `opts.json` `response_format` only on non-excluded 4xx statuses (not
  401/403/404/429, and no longer on 403/404), re-running from the start of the chain; note that `400`/`422` in JSON mode
  also aborts the JSON-mode chain pass on the model that returned it so `json()` can rerun without `response_format`.
- Document `hybrid` and `agent` pipeline reality: both currently run `generateStaged` with `explore: true` (Phase 1
  read-only exploration with 3 tools — `lookup_character`, `search_official_corpus`, `search_assets` — plus the shared
  staged passes), differing only in result metadata `pipeline`. Phase 1 turn count is clamped to `2..4` internally
  (`llm.agentMaxSteps` config range `4..32`), and `llm.agentFallbackToStaged` only governs fallback when Phase 1 exploration
  fails. The 14-tool `runAgenticStoryGeneration` loop is not wired to production requests.

### Rendering and export pipeline

- PBO capture uses a 4-slot ring (`pboCount: 4` at all render-page call sites; class accepts 2–4): render and fence the new
  frame (single `gl.flush()` after `fenceSync`) before waiting on and reading back the oldest slot, keeping
  `pboCount - 1` slots in flight at steady state. `_waitFence` polls with `clientWaitSync(sync, 0, 0)` + fast yield and no
  longer spams `gl.flush()` (which submits command buffers on ANGLE-Vulkan and starves the fence).
- Shared-context GPU conversion (`GpuYuv420Converter.tryCreateShared`): uses `copyTexSubImage2D` on the story renderer's
  own WebGL2 context (`uFlipY=1`) instead of allocating a second WebGL2 context and cross-context `texSubImage2D(canvas)`.
  Saves and restores FBO, viewport, program, VAO, active texture/texture binding, `PIXEL_PACK_BUFFER` binding, PACK
  alignment/row length/skip states, and scissor/blend/depth/cull/stencil/color-mask states. When the shared context has
  `alpha: false` (default framebuffer format RGB8), `srcTex` is allocated as `RGB8`/`RGB` to avoid `GL_INVALID_OPERATION`
  and black frames; first-copy GL errors are surfaced as warnings. Chroma uses `GL_LINEAR` hardware 2x2 box sampling with
  texel-center luma fetches; branchless I420 shader for `height % 4 === 0`, general I420 for `height % 4 === 2`, and NV12
  output (`PipeFormat::Nv12`) selected by `preferredRustPipeFormat` (NV12 for QSV/VAAPI/AMF and Linux GPU auto mode, I420
  for software/NVENC and others). Raw pipe/GPU-YUV fast paths require `width % 4 === 0` and `height % 2 === 0`.
- Capture fallback order in `createCapturePipeline`: WebCodecs (when enabled by `video.captureMode` and hardware probe)
  -> Rust binary WebSocket raw pipe (`rust-ws-pipe`, when `useRustExporter` and no watermark) -> HTTP raw pipe
  (`raw-http-pipe`) -> JPEG/canvas pipe (`createPipeCapture`). `captureMode: pipe` skips WebCodecs; `captureMode: webcodecs`
  bypasses `auto`'s software-GL/Linux prefilters and 250 ms speed cutoff but still requires `prefer-hardware` support and
  falls back on failure. (Some legacy log strings still say `image2pipe`.)
- `RawFramePipeSender` strict FIFO and recycling guards:
  - New `sendChain` promise chain serializes `sendBatch` transport calls strictly in submission order so a slow
    `waitDrain` or HTTP POST cannot be overtaken by later batches; `maxInFlight` now bounds queued pre-copy backlog depth
    (render page passes `maxInFlight: 1`). Transport errors latch `pipelineError` and skip not-yet-started sends.
  - Zero-copy singleton fast path (`frames.length === 1 && headerBytes === 0`) sends the pooled single-frame `Uint8Array`
    directly to `sendBatch` without copying into a batch buffer (used on un-headered HTTP raw pipe singleton flushes).
  - `lastFrame` is kept for byte-equality deduplication (`fastBufferEquals`); `lastFrameInPending` and `lastFrameInFlight`
    prevent returning a buffer to the reusable pool while it is still queued or still being sent asynchronously. Static
    repeats coalesce up to `repeatFlushThreshold` (default 60) frames, flush pending frames and in-flight sends first,
    and send zero-payload `KIND_REPEAT_FRAME` (WS) or `/frame-repeat` (HTTP) commands.
- Rust bridge and pipe zero-copy: `KIND_PIPE_FRAME` packets (16-byte bridge header: streamId, kind, flags with bit 1 =
  dedup, offset/repeat u64) are handled by `PipeSession::write_chunk_owned`, wrapping the incoming `Vec<u8>` in
  `Arc<Vec<u8>>` and enqueueing `PipeBuf::Shared` slices (`as_slice()` spans from header offset, `write_all` writes the
  whole multi-frame chunk at once). Bounded pipe queue `QUEUED_FRAMES` raised from 3 to 8; recycled buffers use bounded
  `sync_channel` + `try_send` (pool cap `QUEUED_FRAMES + 2`) and `Arc::try_unwrap` so in-use/shared buffers are never
  mutated. `last_out_shared` keeps the last frame slice for no-copy `repeat_last_frame` (`Arc` cloning) and coalesced
  repeat counts. NV12 input skips redundant `format=nv12` filter steps and shortens `format=nv12,hwupload` to `hwupload`.
- Partial-file cleanup and atomic output: `PipeSession` writes `<name>.partial.<ext>` and renames only after a clean
  ffmpeg exit (removing partial files on abort/write failure/encode failure). When a bridge WebSocket closes or drops
  open streams, remaining `Pipe` targets and `File` sinks (`KIND_WRITE_FILE_AT` file targets) are both aborted so
  unclosed partial files (e.g. WebCodecs MP4 streams) are deleted rather than orphaned.
- Memory/heap and browser tuning:
  - Docker runtime image sets `NODE_OPTIONS=--max-old-space-size=1536` (inherited by base and NVIDIA Compose; Intel
    Compose passes `${NODE_OPTIONS:---max-old-space-size=1536}` so `.env` or host `NODE_OPTIONS` can override it).
    Bare-metal `npm start` sets no Node heap cap automatically — set `NODE_OPTIONS` in the OS environment before Node
    starts or run `node --max-old-space-size=... host/main.js`. glibc tuning `MALLOC_ARENA_MAX=2` and
    `MALLOC_MMAP_THRESHOLD_=131072` are set in both `Dockerfile` and base `docker-compose.yml`.
  - Orphaned warm page-server entries (no live `waiterRes`) older than 5 minutes (`WARM_TTL_MS`) are swept on new warm
    registrations; `removeJob` and server `close()` close open MP4 handles and drop `job.files`/`job.config` immediately.
    Host ffmpeg `createDecodePool` concurrency lowered from 4 to 2 and `decodePool.clear()` releases predecoded PCM after
    encoding; `decodePcm` reuses a `Float32Array` view directly when alignment/slab size permit instead of always copying.
    `AssetStore.fromManifest` clears its temporary download map after building the store.
  - Chrome `BrowserPool` launch flags cap disk/media caches at 1 MiB and disable shader disk cache, background
    networking, component update and default apps; `--disable-dev-shm-usage` is added automatically on Linux when
    `/dev/shm` is small (<512 MiB for single browser launch, <256 MiB for `BrowserPool`). Base Compose sets `shm_size: 2gb`;
    Intel overlay uses `ipc: host` to share host `/dev/shm`.
- Encoder and engine performance: QSV uses `-preset veryfast -async_depth 4` (plus `-low_power 1` when enabled) to reduce
  EU contention with WebGL2; VAAPI gains `low_power` probing, `-low_power 1` CQP args, `*_vaapi_lp` labels, and low-power
  -> non-low-power VAAPI -> software fallback specs; `ffmpeg.js` Intel QSV profiles also use `veryfast` + `-async_depth 4`.
  PostFX color grading LUT is cached by parameter/curve identity key; Live2D drawing batches consecutive same-state
  drawables via `WEBGL_multi_draw` (with `gl.drawElements` fallback); RAG vector index stores loaded rows in a contiguous
  `Int8Array` slab + `Float32Array` scales instead of per-row TypedArrays.
- Default camera transitions are now smooth instead of hard cuts on zoom changes: initial `scene` hard-sets (`0 s`),
  push-in `0.35 s`, pull-back `0.55 s`, same-distance lateral pan `0.5 s` (`0.4 s` at `close`/`very-close` distances);
  `focusDuration` / `cameraDuration` (including explicit `0`) override automatic durations. Standalone `track` uses
  `trackDuration` when given, positive Focus duration when `> 0`, otherwise `0.5 s` (unless initial/`scene` shot or
  explicit zero focus duration). `Focus` also resets story field-rotation state on character and background stages.

### Audio and TTS

- Recording-event audio rebuild (used by HTTP render) now applies CRI category ducking and bus gains identically in Rust
  `mix_recording_events` and the JS `audioMix.js` fallback: BGM bus gain is `bgm.enabled`/`bgm.volume` (`0.7` default, 0 when
  disabled), SE bus gain is fixed `0.80` (`ACF_GAIN_SE`), and Voice bus gain is `1.0` on this path. Voice play spans duck
  BGM to `0.65` (release over `0.5 s` with `SquareReverse(0.5)` curve `1 - (1-x)^1.5`) and SE play spans duck BGM to `0.80`
  (`0.5 s` linear release); overlapping spans take the minimum gain envelope and attack is instantaneous (0 ms). Only BGM
  is attenuated. Note: pre-mix PCM (not the post-mix WAV) drives lip sync/MotionSync.
- Summed mix peaks now pass through a soft-knee `tanh` waveshaper limiter before WAV writing in both Rust and JS paths
  instead of hard clipping at `±1.0`: samples with `|x| <= 0.75` (≈ -2.5 dBFS) pass unchanged; above the knee output is
  `sign(x) * (0.75 + (0.8912509 - 0.75) * tanh((|x| - 0.75) / (0.8912509 - 0.75)))` with ceiling `0.8912509` (-1.0 dBFS);
  non-finite samples become `0`. Ducking, SE gain and limiter have no enable/tuning config switches.
- Filter non-Japanese AI `ttsCaption` strings: `sanitizeIrodoriCaption(..., { requireKanaForCjk: true })` drops strings
  containing Unicode Han characters (`\p{Script=Han}`) with zero characters in `[ぁ-んァ-ヶ]` (pure Latin/English captions
  without Han pass). Applied in script `normalize` (silently deletes `b.ttsCaption`), `normalizeVoiceDirection` (emits
  `code: "nonJapaneseTtsCaption"` into script `warnings`), and `applyDirectorReviewPatches` (sets `""` without warning).
  Operator `voices.yaml` `caption` and the TTS request layer do not apply this flag (see host docs for known downstream
  caption-rewrite caveats).
- Irodori speech text normalization (`normalizeIrodoriSpeechText`) and timbre lock/speed/specialScene rules documented in
  `docs/tts.md`: unsafe emoji removal, curated emoji cap of 2 per line, punctuation/lone-sokuon lines mapped to kana vocal
  cues, base-ref lock under `timbreLockMode: normal`, speed clamps `[0.92, 1.08]` normal / `[0.85, 1.18]` specialScene, and
  `specialScene` budget cap (~15%, at most 1 for fewer than 7 speaking lines).

### AI and story quality

- Prevent teammate alias pollution in `extractPersonaAliases`: `EXTRA_NAME_KEYS` variant entries (e.g. `长崎爽世` -> `soyo`,
  `三角初音` -> `uika`, `富士见夜子` -> `miyako`/`夜子老师`, `夜子老师` -> `miyako`, `墨提斯`/`薇欧拉`/`泽海奏多` variant
  keys) are only added when the alias name is the sheet's `baseName` or an explicit `亦作` / `真名` / `笔名` value on the
  `- 姓名：…` line (optional quotes supported), not merely because a teammate's name appears in the sheet body. Added
  `富士见夜子` mapping to `miyako` and `夜子老师`.
- Fade-out FX cleanup in staged acting hygiene (`syncBeatEmotionContinuity` via `repairActingHygieneInvariants` ->
  `validateAndFixStory(fix: true)`): a non-final `fade: "out"` beat now closes any open `frame` (`frameStop: true`) and
  `postEffect` (`postEffectStop: true`) immediately behind the fade-out curtain so the next scene fades in clean.
- Listener nod hygiene (same staged acting-hygiene path on `say` beats' `actions` where `actorId !== speaker`):
  - Consecutive listener nod motions (`^mtn_nod` following another `^mtn_nod` as that character's last non-empty listener
    motion) and heavy simultaneous/staggered listener motions are replaced with a slot-aligned idle motion
    (`mtn_idle01_L`/`_R`/`_C` by slot side -> `mtn_idle01` -> any `mtn_idle*`) or have `motion` removed if none exists —
    no longer replaced with another `mtn_nod*`.
  - Remaining listener nods with `_L`/`_R`/`_C` suffix are aligned to `_L` for `left`-type slots or `_R` for `right`-type
    slots when that exact motion exists on the model.
  - Shy-apology guard: listener `happy` expression replacement under high tension is skipped when the speaker's line is
    sad-toned with a shy expression and prior scene tension `< 2` (so a gentle smile on a shy apology is not forced sad).
  - These fixes run in `staged` / `hybrid` / `agent` storyboard validation after basic checks pass (not in `single` or in
    read-only `lintOfficialScript`). Fix strings are not appended to `warnings`; the count is reported as
    `normalization.actingFixes` (first pass).
- Cloud/site transition rule resolution and fallback (`cloudSite.js` / `site-story.mjs`): bare 4-digit rule IDs such as
  `"0005"`, `"adv_transition_0005"`, or full paths ending in them normalize to `adv_transition_0005`; `"dissolve"`/`"fade"`
  are treated as built-in transitions and not requested as rule donors. `fadeRule`, `transition`, `in`, `out` are
  normalized; donor lookup also matches path tails and `adv_frame_` / `adv_effect_posteffect_` / `adv_transition_`
  prefixes case-insensitively. `site-story` registers 4-digit numeric transition aliases and, when a requested transition
  cannot be resolved or bundled, rewrites affected `FadeIn`/`FadeOut` `TargetAssetName` to `""` (UI default transition)
  instead of aborting render with `UIError: transition ... not in the data`.

### Host AI (previous unreleased entries)

- `POST /api/v1/generate`, `/render` and `/script/generate` accept `mode` (`story` / `chat`), `history`
  (`[{role, content}]`) and `pipeline` (`single` / `staged` / `hybrid` / `agent`). Chat mode always uses the single pass,
  caps the target at 1.5 minutes, passes the recent conversation to the quick-cast and story prompts, and asks for a
  short reply instead of a complete short play.
- A request-level `pipeline` overrides `llm.pipeline` for that job.

## [0.4.0] - 2026-11-01

### Configuration and TTS

- Add `paths.siteFormat`: when no nnnotes product site is configured, a downloaded bdon site (`resources/site`)
  provides the stages, BGM, models and character sheets for the full `POST /api/v1/generate` pipeline. The script is
  compiled into a new story on that site, then rendered with the site engine; `POST /api/v1/script/generate` still
  returns only the script.
- Add `astrbot_plugin_ournotes_script` (added mid-cycle and removed from this repository before release; see "Headless
  render host only" below): the `/剧本生成` AstrBot command (aliases `/写剧本`, `/storygen`) submits
  `POST /api/v1/generate` with `wait: false`, reports phase progress, downloads the finished MP4 and sends it. It
  configures the host URL/API key, language, base story, duration, line limit, timeout, polling and progress intervals,
  video size warning and retained video count; a timeout cancels the host task.
- TTS is now configured in the host's own format: `tts.defaultVoice` (fallback reference) plus `tts.voices` inline or
  `tts.voicesFile: voices.yaml` for a large cast. `tts.astrbotConfig` was removed, `tts.characters` was renamed to
  `tts.voices`, and the flat `defaultRefAudioPath`/`defaultPromptText` fields are grouped under `tts.defaultVoice`.
  The loader reports every old field with a migration hint instead of silently ignoring it.
- Voice entries support aliases, GPT/SoVITS weights, per-emotion references and per-voice synthesis parameters. Names
  fold common simplified/traditional/Japanese variants, and aliases from `story.personaDirs` sheets are merged into the
  matching voice, so a site model name `高松燈` finds the voice `高松灯`; a name that belongs to another voice is never
  stolen by alias enrichment.
- `npm run check` (`host/tools/check.mjs`) validates the whole setup in one pass: unknown settings with spelling
  suggestions, wrong types, old TTS fields, service URLs, the story site, ffmpeg, Chrome, the site-format engine,
  Cubism Core, character sheets, LLM and TTS voices, writable output directories, and a non-loopback server without an
  API key. `node host/main.js --check` prints the same report as JSON.
- `npm run tts:check` (`host/tools/tts-check.mjs`) lists the voice table and, with `--synthesize`, writes one short
  WAV per voice to `output/tts-check/` so each reference can be listened to before generating an episode. `--voice`,
  `--emotion` and `--text` narrow the test.
- TTS synthesis retries transient failures (`tts.retries`) and reports `tts.voices`, `tts.fallbackLines`,
  `tts.silentLines`, `tts.failedLines` and the affected speakers in the API result and `.story.json`, so a missing
  reference or an unmatched character is visible instead of a silently quiet video.
- Add [docs/tts.md](docs/tts.md) and `voices.example.yaml`; `config.example.yaml` is a shorter quick-start with the
  fields that must change marked.
- The default server bind is now `127.0.0.1` instead of `0.0.0.0`, and operator service endpoints (LLM/TTS) reject
  private addresses unless `security.allowPrivateServiceEndpoints` is explicitly true.
- `host` is an npm workspace: one `npm install` at the repository root installs js-yaml, ffmpeg-static and the
  site-format engine; `npm run host:install` is gone. The render page resolves `ournotes-player-site` through Node and
  serves it at a stable `/site-engine/` route, so hoisted, pnpm and global installs work. The API version comes from the
  root package.
- CI and release workflows match the application again: both run the unit and host suites plus lint on a clean
  workspace install; the release job no longer tries to `npm publish` a private application or use the removed
  `typecheck`/`build.mjs`/`contract:check` scripts.

### Headless render host only

- The repository is now a video rendering framework only: the chart player, UI preview, browser player, npm browser
  bundles and the AstrBot plugin are removed. Any client uses the HTTP API.
- Add a director script extension: `camera` / `fade` / `pause` / `action` beats, `focus` (a cast id, a position, or a
  focus point 1--9), `track` pans, `lookAt`, and `actions` before or inside a line for speaker or listener motions,
  expressions and gaze.
- `actions` at `0` compile to pre-line `Motion`/`Expression`/`LookTarget` rows (the game's usual listener reaction);
  later actions run as `HostActions` on the line's virtual clock, so they cannot drift with render speed.
- Compiled `Motion`/`Expression` rows now carry `MotionFadeIn: -1`: the player uses each clip's own 1 s fade-in, so a
  new motion cross-fades from the pose on screen instead of snapping to its first frame (the cause of the jerky AI
  script motion switches).
- Add a staged AI pipeline (`llm.pipeline: staged`, now the default) for long character prompts: pass 1 casts 2--3
  models and designs one micro-event, pass 2 writes only the dialogue with the full `story.personas` of the selected
  cast, pass 3 directs that finished dialogue (stage, blocking, camera, motion, expression, gaze, listener reactions,
  BGM). The merge restores the dialogue verbatim and keys direction by `line` id, so the storyboard cannot rewrite a
  line; a repair round re-asks only for the storyboard. The storyboard prompt carries explicit focus/camera/lookAt and
  action budgets derived from the line count, and the merge trims extra listener reactions and standalone expressions.
  `llm.pipeline: single` keeps the one-call writer and its optional `llm.directorPlan`.
- Rewrite the AI prompt around the measured staging of eight official episodes (four two-person friendship stories,
  three chapters and 10610): 20--40 lines for a 2--3 minute scene, a cut every 3--4 lines with two-shot / speaker-side
  alternation, about 1.1 motions per line with some lines unacted, expressions attached to motions, `lookAt` every
  2--3 lines in two-person scenes, one character opening alone and the next entering after a few lines, and line-length
  variation with 20--35% two-row lines. The few-shot example was rewritten to show that pacing; the old 10--18 line /
  cut-every-line guidance is gone. Per-character line styles for the MyGO cast are measured from the same episodes.
- Camera work now follows 30 measured official episodes (1300 lines: 2 = 153 Focus rows, 3 = 176, 4 = 141, 1 = 21,
  5 = 16; 20% of lines sit at the 2.8x close-up): `close` (4) and `very-close` (5) join `near` / `middle` / `far`; a
  cast `focus` compiles to its slot as `PositionType` (the official solo close-up shape) instead of an off-centre
  `TargetName`; camera timing cuts in (no `Duration`), eases back out over 1.2 s and pans 0.5 s laterally; and the
  optional `zoom` / `zoomDuration` compile to the game's slow `Zoom` row (0--2 per scene). The AI prompt uses `close`
  about once per 8 lines, reserves `near` (1.2x) for the one wide shot, and adds the slow zoom on emotional shots; the
  normalizer turns a `near` line focused on one character into `close` and aims a group close-up at its speaker.
  `docs/story-director.md` has the measured table and shot grammar.
- A cast label copied from the persona list with its group suffix (`高松灯（鸡狗）`) is stripped to the display name
  before it reaches the talk window; the group still drives casting and voice matching.
- Motions still carry short semantic notes (`mtn_nod01` = nod, ...); the optional director-plan pre-pass stays off by
  default (`llm.directorPlan: false`) because the main prompt already carries the shot rules.
- Stage positions are normalized so characters do not stack: two people are moved to `far-left` / `far-right`; three
  to `far-left` / `center` / `far-right` with `camera: far`, `focus: 5` and `track: 0`. `story.maxOnStage` defaults to
  3 (the official group shot); set it to 2 to keep only the far pair and have the third wait outside. The AI cast pass
  chooses at most `maxOnStage` people, and a too-large stage is a storyboard repair problem.
- Add `fetch-story --characters`: read the published site's global `models.json` (194 entries), pick one preferred
  costume per character key, download its manifest and content-addressed files, and merge `models.json` / `site.json`.
  A site built from one episode now covers all 28 modeled characters of MyGO/Ave Mujica, millsage, 梦限大 and
  一家Dumb Rock!; the name map also knows `uika`, `umiri`, `nyamu`, `sub_mortis`, `sub_viola` and `sub_kanata`.
- The site-format AI catalog lists every model whose character has a sheet (`story.personaDirs`) or a known name, one
  costume per character and base-story outfits first, so a story can cast another band; `story.cast` still restricts
  the list. `buildSiteStory` merges the new cast into `story.json.models` and `manifest.models`, which is what lets
  those cross-band episodes render at all.
- Voice data can be copied once from AstrBot's `persona_storage`/`emotion_storage` (reference audio, GPT/SoVITS
  weights, per-emotion references, per-character `fragment_interval`) into `tts.voices` / `voices.yaml`; the runtime
  reads only the host's own table. The field mapping is in [docs/tts.md](docs/tts.md).
- Add `story.personaDirs`: every `*.md` in the configured directories is one character sheet. The cast pass sees only
  the name, group and one-line role; the dialogue pass gets the full sheet of the selected cast only. The sheet name,
  file stem, Japanese name and romanized name become aliases, so `adv_live2d_nagi_018_...` finds 琴平凪.
- The first live generation with the new prompt (36 lines, 3 cast, 0 warnings) exposed two staging gaps: the near shot
  was held to the end, and a three-person group used `left/center/far-right` and overlapped. The prompt now requires a
  return to the two-shot/group 1--2 lines after a close-up, 7--10 `Focus` changes in a 30-line scene, and
  `far-left/center/far-right` whenever three are on stage.
- Add `host/tools/site-story.mjs`: compile the same director script onto an `ournotes.story-manifest/2` site, with
  browser-font conversion, new episode assets and a `stories.json` entry.
- `fetch-story` merges `stories.json` / `models.json` instead of replacing them, so downloading several episodes for
  comparison keeps the earlier ones in the site index.
- `ai-site-story.mjs` now synthesizes TTS for the site-format path: 18+ WAV cues, a `ournotes_tts` cue sheet,
  `VoiceIDs`/`voiceCues` on Talk rows, and a `story.json` audio entry, so `render-story` plays real voices.
- Add per-line emotion judgement and per-character emotion reference/pacing overrides (`tts.emotion`,
  `voices[].emotions`); GPT/SoVITS weight pairs are switched through the server before a character's first line.
- The LLM JSON extractor unwraps double-encoded JSON strings returned by some gateways.
- Add a director demo (`host/fixtures/director-demo.json`) and an opt-in end-to-end test that compiles and renders it.
- Add `docs/story-director.md` and merge the useful staging rules from MySekaiStoryteller's story format.

### Headless render host

- Add `host/`: a pure-API ournotes-style video renderer that drives `StorySession` in headless Chrome, captures fixed-step frames, rebuilds the BGM/TTS audio timeline and encodes MP4 with ffmpeg.
- Move the queue, AI story writer and GPT-SoVITS TTS into the backend.
- Add `config.example.yaml`, `docs/host.md` and host tests (queue, prompt/validation, TTS cue injection, audio mixing, API, browser smoke).
- Add `host/tools/fetch-story.mjs`: download one episode of a published story site (manifest, common/language files, Live2D models, optional Cubism runtimes) with SSRF checks and content-addressed resume.
- Add `host/tools/render-story.mjs` and a site-format engine path: render an existing `ournotes.story-manifest/2` episode with the same `ournotes-player@0.1.8` engine bdon.moe's player uses, including deterministic voice PCM for MotionSync lip sync.

## [0.2.0](https://github.com/empty-sekai/ournotes-player/compare/v0.1.8...v0.2.0) - 2026-10-19

### Product loading and compatibility

- Read shared object resources from `nnnotes.product/1` manifests through typed texture, material, mesh, prefab, animation and shader accessors.
- Play Live2D model format 3, live products and UI packs through the shared object layer.
- Read format 2 chart and Live2D model sites through the same rendering interfaces.
- Story and UI inputs use the product formats generated by nnnotes 0.3.x.
- Route story cue volumes by CRI category names while retaining sound-row stop and crossfade behavior.

### Data validation

- Check product chart listings against manifest metadata and the complete unique asset closure.
- Validate chat status text values in story UI documents.
- Validate prefab hierarchy documents against their published transform and component schema.
- Describe room, spot, sound, video and CRI Lips documents, and accept null localization on native text records.

### Site products

- Select regional model aliases by region and localize standalone chart band names.
- Expose chart metadata for standalone live products and site aliases.
- Load live variants from entry manifests and accept variant paths in read-set requests.
- Validate product chart aliases, language-indexed UI references and offered variants.
- Honor audio-disabled story products and select an available playback language from story listings.

### Story products

- Story loading, playback and authoring use `nnnotes.product/1` manifests with shared object resources and language-specific UI and fonts.
- Home and live-result stories resolve their host prefabs, room geometry, Spine materials and animation bindings by object identity.
- Data validation checks the story product graph, font bindings, shader variants, audio files and model dependencies. `--lang` selects an explicit language scope.
- Node story loading accepts a manifest or a product layout containing exactly one story.

### Bug fixes

- Keep Spine index uploads from changing another renderer's vertex array.
- Keep model and shared-object validation caches independent.
- Clear loading text after language changes and display configured audio volumes in the controls.

## [0.1.8](https://github.com/empty-sekai/ournotes-player/compare/v0.1.7..v0.1.8) — 2026-10-16

### Features
- report fixes for script problems, and pace each line _(story-author)_


### Bug Fixes
- cull per-object lights against the layer of each draw _(story)_
- refuse nested DOTween Sequences _(story)_
- play a cue missing from its sheet as silence _(story)_


### Documentation
- list every export of the story and UI entry points


## [0.1.7](https://github.com/empty-sekai/ournotes-player/compare/v0.1.6..v0.1.7) — 2026-10-14

### Features
- support nominal chart expectations _(songs)_
- let a pack name a browser font family for its text _(ui)_
- export the replay input presets as ournotes-player/replay/preset _(replay)_
- draw font glyphs in the browser with TextMeshPro layout _(story)_
- add an experimental command-line story author _(story)_


### Bug Fixes
- cancel failed and aborted loads _(assets)_
- release MotionSync native resources _(live2d)_
- give uGUI draws the constants a 2D Shader Graph sprite material reads _(story)_
- preserve Sprite geometry and native formation perspective _(ui)_
- sample atlas Sprites from integer local crops _(ui)_
- draw nothing for the zero glyph of a browser font _(story)_


### Documentation
- add a changelog generated by git-cliff


## [0.1.6](https://github.com/empty-sekai/ournotes-player/compare/v0.1.5..v0.1.6) — 2026-09-30

### Features
- chart data page over nnnotes songs and chart-stats _(examples)_
- the chart data page reads nnnotes music-data _(examples)_
- the chart data page names the deck model commit _(examples)_
- play scenarios and accuracy sliders on the chart data page _(examples)_
- the chart detail shows the rank measure of every Gekisou range _(examples)_
- add single-skill aptitude functions and master factor conversion _(examples)_
- show Gekisou skill aptitude and chart factors in details _(examples)_
- label chart data and Gekisou aptitude as Beta _(examples)_
- refine chart data and add optional replay controls _(songs)_
- add experimental serialized prefab preview _(ui)_


### Bug Fixes
- the chart data page guide renders its definition lists; hedged wording _(examples)_
- keep mobile tables complete and contain replay controls _(songs)_
- keep engine notes consistent across line endings _(ui)_
- keep unsupported motion timing finite _(ui)_
- preserve notes and keep manual runs unpublished _(release)_


### Documentation
- the chart data page guide gives the rank 1 to rank 5 ratio _(examples)_
- chart data guide: figures come from a rewrite checked against the game's code _(examples)_
- chart data guide: how Gekisou skills work _(examples)_
- correct the Just-count support interaction claim _(examples)_
- record the scoped native whole-live verification _(examples)_


## [0.1.5](https://github.com/empty-sekai/ournotes-player/compare/v0.1.4..v0.1.5) — 2026-09-28

### Bug Fixes
- let a page's video keep its own clock, as CRI Mana does _(story)_
- catch up a late frame's game time up to Time.maximumDeltaTime _(story)_


### Performance
- drain the phases of a step in user-blocking tasks _(engine)_
- upload only the uniforms and blocks that changed; switch only changed vertex arrays _(engine)_
- draw a model from shared buffers; leave out the state a run of draws already set _(live2d)_


## [0.1.4](https://github.com/empty-sekai/ournotes-player/compare/v0.1.3..v0.1.4) — 2026-09-28

### Bug Fixes
- lay dialog texts and font fallbacks out with the game's line metrics _(story)_


## [0.1.3](https://github.com/empty-sekai/ournotes-player/compare/v0.1.2..v0.1.3) — 2026-09-28

### Bug Fixes
- lay open fonts out with the game's line metrics _(story)_


## [0.1.2](https://github.com/empty-sekai/ournotes-player/compare/v0.1.1..v0.1.2) — 2026-09-28

### Bug Fixes
- relay the log event and ignore taps while a session is replaced _(story)_


### Performance
- cache shader variants and pass states per material _(engine)_
- draw at the game's screen resolution, lighter frames on phones _(story)_


## [0.1.1](https://github.com/empty-sekai/ournotes-player/compare/v0.1.0..v0.1.1) — 2026-09-27

### Features
- read compressed assets and stories that reference their models


### Documentation
- describe the live, story and Live2D players in the README


## [0.1.0](https://github.com/empty-sekai/ournotes-player/releases/tag/v0.1.0) — 2026-09-27

### Features
- add the chart player, its API and the <ournotes-player> element
- add a Live2D model viewer
- support chart sites of several regions and languages
- describe regions, languages and model names in the manifests
- add read-set --plan: a chart's read set without stepping it
- add read-set --serve: many charts in one process
- add the game's Live settings and a note speed control
- add the Live2D story runtime, motion events and the URP post stack
- add bar lines and the flick arrows of note designs 2 and 3
- add the story player _(story)_
- chat phone, centered talk window, frame particles, URP-lit rooms, CRI Lips lip sync and emoji sprites _(story)_
- text underlines, named colours, missing glyphs, frame texts and video seek re-speed _(story)_
- frame canvas texts laid out and drawn through the story UI _(story)_
- text layout and drawing through TMP font fallback chains _(story)_
- particle effects draw from their own random stream _(story)_
- line and video bars in the control bar, seeking to a line or within a movie _(story)_
- a film-grain option, off by default; the grain tiles at the game's render size _(story)_
- seek within a clip; the control labels follow the story's language _(story)_
- the home spot's post-processing volume _(story)_


### Bug Fixes
- element state in ready, property setters, single play event
- model opacity curves and expression ids the model lacks _(live2d)_
- follow the host's visibility; check the Cubism Core before loading
- sort the ENGINE: notes list the same way on every platform
- accept any AudioContext sample rate and suspend it at the chart end
- simple talk window draws and checks text from fallback fonts _(story)_
- rebind every model's views after the Cubism Core heap grows _(live2d)_
- hide the backlog and choices at start, show letterbox bands in time, drop the menu _(story)_
- apply the UI stencil state, so the video curtain and masked UI draw _(engine)_
- drop the story page's line caption, which repeated the talk window with its tags _(examples)_
- a voice's PCM source made before the voice starts no longer drops the voice _(audio)_
- the story pages keep the core and motionsync query entries in their links _(examples)_
- a story motion that has ended holds its last pose instead of replaying _(live2d)_
- story videos play their sound and pause with the player _(story)_
- the story pages load a Spine runtime from ?spine= for home talks _(examples)_
- supply the sprite, camera and object built-ins that particle effects read _(story)_
- a float4 value on a float, float2 or float3 uniform uploads its leading components _(engine)_


### Performance
- build the per-draw uniform sheet on demand
- a forward clip seek plays on from the current session; cheaper undrawn steps _(story)_


### Documentation
- describe the chart data format, with JSON schemas and a validator
- write the readme, fidelity notes and contributing guide
- link nnnotes at its home, MetaSekaiLab/nnnotes
- install from GitHub until the package is on npm
- add performance.md: the CPU cost of a frame
- a file holds each controller and clip once; the validator checks every reference _(story)_
