<div align="center">

# NotesTheater

**无头纯 API 的 BanG Dream! Our Notes 风格 Live2D 剧情视频渲染与 AI 编剧服务**

*Headless pure-API BanG Dream! Our Notes-style Live2D story video rendering and AI scriptwriting server*

<a href="#它能做什么">它能做什么</a> ·
<a href="#docker-一键部署">Docker 一键部署</a> ·
<a href="#三分钟上手">三分钟上手</a> ·
<a href="#常用接口">常用接口</a> ·
<a href="#常用命令">常用命令</a> ·
<a href="#文档导航">文档导航</a> ·
<a href="#english-summary">English</a> ·
<a href="#相关项目与协议">相关项目与协议</a>

[English README](README.en.md) · [GitHub 仓库](https://github.com/yonglanws/NotesTheater)

</div>

## 它能做什么

给它一句场景描述或一份 `ournotes.story-script/1` 导演脚本，NotesTheater 就能在服务器后台自动完成 **AI 选角与语料检索（RAG）→ 人设台词写作与润色 → 导演分镜与演出校验 → 可选 TTS 配音 → 按需拉取云端资源 → 剧情编译 → 无头 Chrome 逐帧渲染 → 混音与编码**，直接输出 Our Notes 风格的 MP4 视频。

渲染按站点数据格式分两条引擎路径（都用真实 `StorySession`，不是另画一套 UI）：
- **站点格式 / 默认云端运行时**（`paths.siteFormat` 非空，或未配置本地 `paths.site` 的默认云端优先模式）：设置 `siteEngine: true`，浏览器从 `/site-engine/` 加载 npm 依赖别名 `ournotes-player-site`（即 `npm:ournotes-player@0.1.8`）里的 `StorySession` 与 ADV 播放器。AI 生成和用户导演脚本经 `scripts/lib/story-author/script.js` 的 `compileScript` 编译成站点剧情后都走这条路。
- **本地产品站点格式**（`paths.site` 指向 `nnnotes.product/1` 站点）：`siteEngine: false`，运行本仓库 `src/story/` 的 `StorySession`。

因此 `compileScript` 层的编译行为（如平滑默认运镜时长、转场目标地址生成、切场时编译器 `closeSceneEffects`）对两条路径都生效；而 `src/` 运行时的内部改动（`Focus` 重置场地 `fieldRotation`、`postfx` LUT 缓存、Live2D `WEBGL_multi_draw` 尝试合批）只作用于 `siteEngine: false` 的产品站点路径。谱面播放、UI 预览与独立浏览器播放器已移除；本仓库只维护无头 HTTP API（`/api/v1/health` 返回 `service: "notes-theater-host"`）。

> **命名兼容约定**：项目名已更名为 NotesTheater（npm 包 `notes-theater` / `notes-theater-host`），但以下兼容标识有意保留、不会改名：`OURNOTES_*` 环境变量前缀、`ournotes.story-script/1` 与 `ournotes.story-manifest/2` 等格式 ID、`ournotes_tts` cue 表名、npm 依赖别名 `ournotes-player-site`（指向 `ournotes-player@0.1.8`），以及 `native/ournotes-export-rs/` 目录与 Rust crate/产物名。`Our Notes` 是游戏名。

核心特点：

- **零本地站点云端优先（Cloud-First）**：`paths.site` 与 `paths.siteFormat` 默认均为 `""`，本地代码默认 `assets.cloudOnly: false`（自动云端运行时），Docker 镜像则通过环境变量默认设 `OURNOTES_ASSETS_CLOUD_ONLY=true`（严格纯云端隔离，强制忽略本地站点路径）。启动时在 `paths.cache/cloud-site` 初始化轻量云端底座，编译时按需从 `storage.bdon.moe/moenotes` 与 `assets.bdon.moe` 物化模型、舞台、BGM/SE、遮罩、后期滤镜、粒子、CG 与转场。内置离线中文语义目录覆盖 **343** 张舞台、**91** 首 BGM、**345** 条 SE、**267** 套模型（209 TW + 58 JP）。
- **29 份内置人设、RAG 与清晰的管线分工**：`personas/` 内置 **29** 份 Our Notes 角色卡（家团/梦限大/茉团/鸡狗 4 组），省略 `story.personaDirs` 时自动加载；显式 `personaDirs` 列表会整体替换自动发现列表（用 `[auto, /custom]` 或 `[personas, /custom]` 叠加内置，`YAML []` 或 `OURNOTES_STORY_PERSONA_DIRS=none` 禁用）。`llm.pipeline` 支持 `staged`（默认）与 `single`，以及当前等价的 `hybrid` / `agent`（二者都跑 Phase 1 三工具只读探索 + 共享 staged 阶段，仅结果元数据 `pipeline` 名不同；探索内部最多 4 轮，`agentFallbackToStaged` 只管 Phase 1 探索失败回退）。请求 `mode: "chat"` 强制走 `single`（上限 1.5 分钟）。RAG 默认 `qwen3-embedding-8b` + `qwen3-reranker-8b` RRF 重排，接口不可用时降级 BM25 + CJK bigram；向量加载采用连续 `Int8Array` slab 降低内存碎片。
- **LLM 模型回退与分阶段路由**：`llm.fallbackModels`、`llm.modelExtraBody`、`llm.stageModels` 支持主备模型链、按模型/按阶段注入额外请求体和按阶段指定模型与采样参数（**仅支持 `config.yaml`，无环境变量入口**）。跨模型回退、单模型重试、`"*"` 通配与 `reasoning_effort` 优先级的精确规则见 [LLM 路由与模型回退](docs/host.md#llm-路由与模型回退)。
- **4-slot PBO 重叠与 Rust 原生导出管线**：`native/ournotes-export-rs/` 含 6 个 crate（`core` / `audio` / `encode` / `bridge` / `cli` / `napi`），提供 NAPI-RS 与 CLI 双后端（未构建、不可用或报错时回退 JS/FFmpeg）。渲染页三处采集统一使用 **4-slot PBO 环**（`pboCount: 4`，稳态保留 3 个在飞槽，先渲染并 fence 当前帧再等待/回读最老槽；`fenceSync` 后只 `gl.flush()` 一次，轮询循环不再刷 `gl.flush()`），优先复用主渲染 WebGL2 上下文通过 `copyTexSubImage2D` 做共享上下文转换（`alpha: false` 时匹配 `RGB8` 源纹理、完整恢复 GL/PACK 状态），输出 BT.709 limited-range `I420` 或 `NV12`。
- **严格 FIFO、回收守卫与零拷贝单管道**：`RawFramePipeSender` 用 `sendChain` 严格串行化 `sendBatch` 发送顺序（`maxInFlight` 约束排队预拷贝深度），并以 `lastFrameInPending` / `lastFrameInFlight` 守卫 `lastFrame` 缓冲不被提前回收；无头 HTTP 单帧批次直接发送池化缓冲零拷贝，WS 管道走 16 字节桥接头 + 池化批缓冲，由 Rust `write_chunk_owned` 以 `Arc<Vec<u8>>` 切片共享整个 WS 消息缓冲（Rust 侧不再二次拷贝负载），静态帧发送零负载 `KIND_REPEAT_FRAME` 复帧（`Arc` 无拷贝复帧）。编码先写 `.partial.mp4` 成功后再原子改名，失败/中断/WS 断开（含未关闭文件流）都会 abort 并清理半成品文件。
- **CRI BGM Ducking、SE 总线与 -1 dBFS 软限幅**：剧情事件混音（Rust `mix_recording_events` 与 JS `audioMix.js` 回退同一套参数）按事件重建 48 kHz 立体声时间轴（采样率由 `video.audioSampleRate` 控制，默认 48000）：BGM 总线用 `bgm.enabled`/`bgm.volume`（默认 `0.7`），SE 总线固定增益 `0.80`，Voice 总线为 `1.0`；Voice 期间 BGM 压至 `0.65`（0.5s 释放曲线 `1-(1-x)^1.5`）、SE 期间 BGM 压至 `0.80`（0.5s 线性释放），重叠取最小值。混音写出前统一做 knee `0.75`（约 -2.5 dBFS）到 ceiling `0.8912509`（-1.0 dBFS）的 `tanh` 软限幅。口型驱动使用混音前的语音 PCM，不受后级混音包络影响。
- **TTS、演出 hygiene 与云端转场（含已知边界）**：支持 GPT-SoVITS（`api_v2`）与 Irodori-TTS（`/v1/audio/speech`），音色表用 `tts.voices` / `tts.voicesFile`（模板见 `voices.example.yaml`）。Irodori 目标语言固定 `ja`（翻译开关是 `llm.translateForTts`），带假名或满足日文条件的汉字句送合成，纯标点/促音行转拟声提示；AI 生成的“含汉字但无假名”的 `ttsCaption` 会在归一化/配音导演阶段被过滤（已知下游中文改写缺口见 [TTS 文档](docs/tts.md)）。人设解析用 `explicitAliases` 门控特殊别名表，防止把队友罗马音/别名串到当前角色导致提示词点名锁错演员；staged/hybrid/agent 的 `validateAndFixStory(fix: true)` 会执行演出 hygiene 自动修复（零时长 `action` 与紧接同角色台词冲突折叠、同说话人连续点头替换、听者重复点头/重动作错位换槽位 idle 与朝向对齐、非末尾 `fade: "out"` 后补写 `frameStop`/`postEffectStop`、害羞道歉豁免），**但当前实现存在已知副作用**（淡出后插入 stop 拍会破坏 `fade: out -> scene` 相邻判定引发双重 `FadeOut` 闪屏与规则/颜色丢失、剧终淡出自伤 `unclosed_effect` 警告、听者点头跨场记忆过久、无 idle 候选时删空动作产生 `emptyAction` 等，详见 [导演脚本](docs/story-director.md)，本任务未改业务代码）。`compileScript` 自动运镜默认平滑过渡（推近 0.35s / 拉回 0.55s / 横移 0.5s、近景横移 0.4s，显式 `focusDuration: 0` 硬切），两条引擎路径均生效（AI staged 分镜里部分显式时长仍会被预算规则改写/清零）。导演脚本 `fadeRule` 语法只接受 `"0001"`–`"0005"`（`"0006"` 虽在目录 donor 里但语法不收）；staged 合并会把路径/前缀形式归一回合法四位编号；云端素材物化层会把 4 位尾段归一成 `adv_transition_XXXX` 去匹配 donor，打包时缺失的转场会把 `FadeIn`/`FadeOut` 的 `TargetAssetName` 静默置空回退播放器默认转场（不推 warning）。
- **确定性渲染与安全默认值**：固定 `1/30s` 虚拟时钟推进；密钥只从环境变量读取、不写进 YAML；调用方远程 URL 严格防 SSRF（运维自配的 LLM/RAG/TTS 内网地址由 `security.allowPrivateServiceEndpoints` 控制，代码默认 `false`）；支持可选 Bearer 鉴权与滑动窗口限流（默认 `60000ms / 60` 次），CORS 默认关闭。

## Docker 一键部署

多阶段 `Dockerfile` 自带 Rust NAPI 导出引擎与 CLI、Chromium、`ffmpeg` 和 29 份 `personas/` 角色卡，默认 `OURNOTES_ASSETS_CLOUD_ONLY=true`，支持**不挂载 `config.yaml` 的纯环境变量启动**。Compose 服务名为 `notes-theater`，默认镜像名为 `notes-theater:latest`。

```bash
# 复制环境变量模板，填入 OURNOTES_LLM_API_KEY / OURNOTES_LLM_BASE_URL / OURNOTES_LLM_MODEL
# Compose 会自动读取 .env（裸机宿主入口也会自动读取，见下方说明）
cp .env.example .env

# 默认启动（CPU / SwiftShader，编码器 auto）
docker compose up -d --build

# 国内网络加速构建（Rust 使用 rsproxy.cn，npm 使用 npmmirror；也可写进 .env 的 BUILD_MIRROR=cn）
BUILD_MIRROR=cn docker compose up -d --build

# Intel 核显 / Arc（QSV + VAAPI / Vulkan，透传 /dev/dri）
docker compose -f docker-compose.yml -f docker-compose.intel.yml up -d --build

# NVIDIA 独显（NVENC + Vulkan，需宿主机安装 NVIDIA Container Toolkit）
docker compose -f docker-compose.yml -f docker-compose.nvidia.yml up -d --build

# 日常运维（注意服务名是 notes-theater）
docker compose ps
docker compose logs -f notes-theater
docker compose exec notes-theater npm run check
docker compose down
```

- **从旧 Compose 服务名升级**：服务名与镜像名从 `ournotes-player` 改成了 `notes-theater`，Compose 会新建 `notes-theater` 容器而不会原地复用旧 `ournotes-player` 容器。升级前建议先 `docker compose down`，残留的旧 `ournotes-player` 容器按需手动停止清理。挂载卷 `./output`、`./cache` 不变，成片与缓存继续保留。
- **硬件与内存预设**：`OURNOTES_GPU_PROFILE`（`auto` / `intel` / `nvidia` / `amd` / `cpu`，别名 `OURNOTES_GPU_MODE`）与 `OURNOTES_MEMORY_PROFILE`（`standard` / `low`）组合快速调优，优先级低于细粒度 `OURNOTES_*` env、高于 `config.yaml`。`low` 会把 `queue.concurrency=1`、`render.preset=standard`（`1300x600`、`30fps`）、`llm.concurrency=1`、`tts.concurrency=1`。Linux 下 `intel`/`nvidia` profile 会自动设 `render.gpu: true` 和 Vulkan `chromeArgs`（AMD 只设编码器）；`entrypoint.sh` 在 Intel/NVIDIA profile 下也会补对应 `OURNOTES_RENDER_GPU` 与编码器默认值。
- **堆内存与 glibc 调优**：镜像默认 `NODE_OPTIONS=--max-old-space-size=1536`（V8 old-space 上限 1536 MB）；base Compose 与 Intel overlay 的 `NODE_OPTIONS` 默认插值也都是 `1536`，可在 `.env` 里写 `NODE_OPTIONS=--max-old-space-size=2048` 覆盖。裸机 `npm start` 也默认通过 `node --max-old-space-size=1536 host/main.js` 带 1536 MB old-space 堆顶（自定义请直接运行 `node --max-old-space-size=2048 host/main.js`）。注意 `--max-old-space-size` **只限制 V8 old-space 堆**，管不住 `Buffer`/`ArrayBuffer` external 内存、NAPI Rust `Vec<u8>` 与 Chromium/ffmpeg 子进程 RSS（Node 24 的 `heap_size_limit` 另含约 192 MB 新生代预留，实测约 1728 MB），需配合有界队列/背压与内存护栏。`MALLOC_ARENA_MAX=2` 与 `MALLOC_MMAP_THRESHOLD_=131072` 控制 glibc arena/大块 mmap 阈值。Base Compose 设 `shm_size: 2gb`，Intel overlay 改用 `ipc: host` 共享宿主机 `/dev/shm`。
- **人设叠加**：容器内默认加载镜像自带 `/app/personas`。`OURNOTES_STORY_PERSONA_DIRS` 设置后会**整体替换**默认列表：要叠加自定义目录请写 `OURNOTES_STORY_PERSONA_DIRS=/app/personas,/app/custom-personas` 或 `auto,/app/custom-personas`；设 `none` 禁用（挂载自定义目录路径需自行在 compose volumes 中挂载）。
- **纯环境变量的边界**：`llm.fallbackModels`、`llm.modelExtraBody`、`llm.stageModels` 和 `tts.voicesFile` 没有环境变量入口。Docker 纯 env 部署要用这些字段时，复制 `config.example.yaml` 为 `config.yaml` 并取消 `docker-compose.yml` 中 `- ./config.yaml:/app/config.yaml:ro` 的挂载注释。`tts.enabled` 在代码里默认 `true`，`.env.example` 面向无 TTS 快速启动默认设为 `false`，需要配音时改回 `true` 并配置音色与 `tts.baseUrl`。

## 三分钟上手

宿主机直接运行需要 **Node.js ≥ 22**、Chrome / Chromium / Edge 与 `ffmpeg`（根目录 `npm install` 会安装 `ffmpeg-static`；下载失败时设 `video.ffmpegPath` 或 `OURNOTES_FFMPEG` 指向系统 `ffmpeg`）。构建 Rust 原生导出引擎另需 Rust 工具链（`cargo`）。

> **裸机运行会自动加载 `.env`（Node 22+ 内置 `process.loadEnvFile`，不依赖 dotenv 包）：**
> `npm start`、`npm run check`、`npm run tts:check`、`ai-site-story`、`render-story`、`npm run eval:stories` 与 `official-bench.mjs --mode eval` 会在 `loadConfig` 前自动读取 `<仓库根>/.env`（文件不存在时静默忽略）。
> 优先级为 **已存在的 OS 环境变量 > `.env`**（绝不覆盖已设置的环境变量）；自定义 `.env` 路径可在 OS 环境设 `OURNOTES_ENV_FILE`（相对路径按仓库根解析）。
> 注意：`npm start` 已自带 `--max-old-space-size=1536` 启动参数；其它 `NODE_OPTIONS`、`MALLOC_*` 启动期参数写进 `.env` 对当前裸机进程不生效（必须在启动前在 OS 环境设置，或直接用 `node --max-old-space-size=...` CLI 参数）；直接代码调用 `loadConfig()` 不会自动读 `.env`（测试/嵌入调用保持隔离）。`node --env-file=.env ...` 仍可显式使用且效果兼容。

```bash
npm install                        # 根目录一次安装；host 是 npm workspace
npm run init-config                # 交互式生成 config.yaml 与 .env（也可手动 cp config.example.yaml config.yaml）
npm run build:rust                 # 可选加速；注意：本地要跑 npm run test:host 前必须先构建 Rust 产物

npm run check                      # 自动读 .env：检查配置、29 份人设、ffmpeg、Chrome、站点模式与音色
npm start                          # 自动读 .env：启动 API：http://127.0.0.1:9881
# 需要指定其它 .env 路径时（OS 环境变量）：
# OURNOTES_ENV_FILE=/path/to/.env npm start   # PowerShell: $env:OURNOTES_ENV_FILE="C:\path\to\.env"
```

另开一个终端检查服务状态与音色表（`tts:check` 要求配置里 `tts.enabled: true`——即使只列音色不发合成请求，`tts.enabled: false` 也会报错退出 1）：

```bash
curl -sS http://127.0.0.1:9881/api/v1/health
npm run tts:check                 # 列出音色（自动读 .env；需 tts.enabled: true）
npm run tts:check -- --synthesize # 试音到 output/tts-check/
```

配置要点提醒：

- 本地/内网的 LLM、RAG、GPT-SoVITS、Irodori 地址需要 `security.allowPrivateServiceEndpoints: true`（代码默认 `false`；`init-config` 向导和 `config.example.yaml` 默认已设为 `true`）。纯公网 LLM/TTS 可以设回 `false`。
- 暂无 TTS 服务时把 `tts.enabled` 设为 `false`（或 `OURNOTES_TTS_ENABLED=false`），成片照常导出、只是没有角色配音；BGM/SE 仍按 `bgm.*` 与脚本事件混音。如果改成纯环境变量方式跑裸机，把对应环境变量在 shell 导出即可（例如 `OURNOTES_TTS_ENABLED=false npm start`）。
- 密钥环境变量：`llm.apiKeyEnv` 默认指向 `OURNOTES_LLM_API_KEY`（可用 `OURNOTES_LLM_API_KEY_ENV` 改指向的环境变量名）；`security.apiKeyEnv` 默认 `OURNOTES_API_KEY`；`tts.apiKeyEnv` 代码默认 `""`（不发送 TTS 密钥），要给 TTS 加 key 必须设 `tts.apiKeyEnv: OURNOTES_TTS_API_KEY`（或 `OURNOTES_TTS_API_KEY_ENV=OURNOTES_TTS_API_KEY`）再提供 `OURNOTES_TTS_API_KEY` 的值。
- 相对路径基准：`paths.*`、`tts.voicesFile` 等相对路径相对**仓库根目录**（`ROOT`）解析，不受自定义 `config.yaml` 所在位置影响。
- 裸机 Linux GPU 渲染：配置向导会写出 `render.gpu: true` 和 `render.chromeArgs: []`；`config.js` 在 Linux 下只要最终 `render.gpu` 为 `true` 且未提供非空 YAML `chromeArgs` 或 `OURNOTES_CHROME_ARGS` 环境变量，就会自动补默认 ANGLE/Vulkan `chromeArgs`（有 `OURNOTES_GPU_PROFILE=nvidia` 时用 `["--use-angle=vulkan"]`，其余情况用 Intel/通用 ANGLE Vulkan 组 `["--use-gl=angle", "--use-angle=vulkan", "--enable-features=Vulkan"]`）。想完全自定义参数时写非空 `render.chromeArgs` 或 `OURNOTES_CHROME_ARGS` 即可原样覆盖（完整说明见 [host.md](docs/host.md)）。

## 常用接口

默认监听 `http://127.0.0.1:9881`（代码默认 `server.host: 127.0.0.1`；Docker 镜像设 `OURNOTES_HOST=0.0.0.0`）。配好 `llm` 后，零本地站点即可用一句话生成视频（首次启动会自动初始化 `cache/cloud-site` 并按需拉取所用资产）：

```bash
curl -sS -X POST http://127.0.0.1:9881/api/v1/generate \
  -H 'Content-Type: application/json' \
  -d '{"prompt":"放学后的教室里，灯和爽世聊起下次 Live","pipeline":"staged","timeout":1800000}'
```

异步调用（推荐给机器人或反向代理环境）：请求加 `"wait": false`，轮询 `GET /api/v1/tasks/:id`，完成后从 `GET /api/v1/download/<file>` 下载 MP4。请求字段、SSE/任务状态、配置优先级和部署说明见 [渲染宿主](docs/host.md)。

> [!WARNING]
> 部署到局域网或公网时，请务必设置 `OURNOTES_API_KEY`（或通过 `security.apiKeyEnv` 指定的环境变量）启用 Bearer 鉴权，并限制反向代理暴露范围；默认 CORS 关闭。限流按 TCP 对端 IP（`req.socket.remoteAddress`）统计，反向代理后请注意来源 IP 归并。完整安全配置见 [渲染宿主](docs/host.md#部署与安全)。

### 可选离线工具与官方基准

```bash
# 可选：离线下载 bdon.moe 的一集剧情、UI/字体、音频与 Live2D 模型到 resources/site
npm run host:fetch-story -- --adv 10610 --lang ja --out resources/site

# 直接渲染这一集（不经过 AI / TTS；--core/--motionsync 未传且 vendor 下存在时也会自动采用）
npm run host:render-story -- --site resources/site --story stories/10610.json --lang ja \
  --core resources/site/vendor/live2dcubismcore.min.js \
  --motionsync resources/site/vendor/live2dcubismmotionsynccore.min.js \
  --out output --job bdon-10610

# 编译本地导演脚本到站点格式并渲染（host:site-story 不需要 LLM）
npm run host:site-story -- --site resources/site --base stories/10610.json \
  --script host/fixtures/director-demo.json --adv 90001 --lang ja --title "ライブのあとで"
npm run host:render-story -- --site resources/site --story stories/90001.json --lang ja \
  --core resources/site/vendor/live2dcubismcore.min.js \
  --motionsync resources/site/vendor/live2dcubismmotionsynccore.min.js \
  --out output --job director-demo

# 让 AI 写一集并编译进站点（没有 TTS 服务时加 --no-tts；自动读仓库根 .env 中的 LLM/TTS 密钥）
# npm run host:ai-site-story -- --site resources/site --base stories/10610.json \
#   --prompt "ライブのあとの会話" --adv 90002 --minutes 2 --no-tts

# 多团极简提示词还原与逐帧对照基准（没有 npm 别名，直接用 node 运行）：
# 1) 首次先准备 15 部精选官方基准语料到 cache/official-bench/{site,corpus}
node scripts/stories/bench-corpus.mjs

# 2) 不需要 LLM 的官方基线统计（写 cache/official-bench/baseline-report.json 与 prompts.json）
node scripts/stories/official-bench.mjs --mode baseline

# 3) 提示词还原评测（--mode eval 必须指定 --run；--render 会自动对每个渲染结果跑 frame-audit）
#    配置路径优先级：显式参数 > OURNOTES_CONFIG > OURNOTES_CONFIG_PATH > <仓库根>/config.yaml（自动读 .env，字段级 OURNOTES_* env 覆盖仍生效；--ensure-corpus 只对 baseline 模式生效）
node scripts/stories/official-bench.mjs --mode eval --run quick-eval --pipeline hybrid --render --render-limit 2
```

本地资源只落在 `resources/` 与 `cache/`（已 gitignore），仓库不重新分发游戏数据或 Live2D 运行时。`bench-corpus` 的 15 部精选集与 `baseline:stories` 要求的 30 个固定 `OFFICIAL_IDS` 不是同一套语料，后者详见下文与 [host.md](docs/host.md#测试)。

## 常用命令

| 命令 | 作用 |
| --- | --- |
| `npm run init-config`（别名 `npm run init`） | 交互式/非交互式配置向导：生成 `config.yaml` 与 `.env`（裸机宿主入口会自动加载该 `.env`） |
| `npm start` | 启动 HTTP API 宿主（`node --max-old-space-size=1536 host/main.js`，默认 `http://127.0.0.1:9881`；自动加载 `<仓库根>/.env`，OS 环境变量优先） |
| `npm run build:rust` / `npm run test:rust` | 构建 / 测试 Rust 原生导出工作区（全部 6 个 crate：`core` / `audio` / `encode` / `bridge` / `cli` / `napi`） |
| `npm run check` | 检查配置、内置人设、`ffmpeg`、Chrome、站点模式与音色（自动加载 `<仓库根>/.env`） |
| `npm run tts:check` | 列出音色表（需 `tts.enabled: true`；加 `-- --synthesize` 合成试音，支持 `--voice` / `--emotion` / `--text` / `--out` / `--json`） |
| `npm test`（`npm run test`） | 引擎 / 剧情 / Live2D / 导演脚本 / story-author 单元测试 |
| `npm run test:host` | 宿主全量测试（队列 / LLM 路由 / AI / RAG / 人设 / TTS / 混音 / 原始帧池 / Rust 导出 / Docker / API / 浏览器冒烟）。**要求先跑过 `npm run build:rust`**（`rustExport.test.mjs` 无跳过断言）；无 Chrome 可设 `OURNOTES_SKIP_BROWSER=1` |
| `npm run test:stories` | 官方基线 / AI 质量门 / 命令与抽帧审计 / 对比基准的离线单元测试（缺外部 30 集语料或评测报告时对应测试按原因 skip，不会自行调 LLM） |
| `npm run lint` | ESLint 代码检查 |
| `npm run host:fetch-story` / `host:render-story` | 下载公开剧集/角色模型到站点；直接渲染现成站点剧情为 MP4 |
| `npm run host:site-story` / `host:ai-site-story` | 把导演脚本编译进站点格式；或让 AI 生成脚本（可选 TTS）并物化云端资产后编译进站点 |
| `npm run baseline:stories` | 重算 30 部固定官方剧情基线统计（需 `OURNOTES_AI_LAB` 与 30 个 `OFFICIAL_IDS` 本地语料，写 `<lab>/official-baseline.json`） |
| `npm run eval:stories` | 8 个固定双人场景 AI 评估与命令审计（`--pipeline staged\|single`，`--run` 必填；需本地 `siteFormat` 与 LLM） |
| `npm run audit:stories` | 审计编译后 `episode.json` 的命令白名单/参数区间/命令清单闭合（`--episode` 必须是未压缩 JSON） |
| `npm run audit:frames` | 按渲染器 `<job>.timeline.json` 时间戳从 MP4 抽帧算帧差（需同时提供未压缩 `episode.json`） |

上述 4 个故事基线/评估/审计脚本（`baseline:stories`、`eval:stories`、`audit:stories`、`audit:frames`）的完整参数、输入文件来源、环境变量和可运行示例见 [渲染宿主 · 测试](docs/host.md#测试)。

## 文档导航

| 文档 | 讲什么 |
| --- | --- |
| [English README](README.en.md) | English version of this README (mirrored structure and commands) |
| [渲染宿主](docs/host.md) | 无头 API、配置优先级、LLM 模型回退与分阶段路由、云端运行时、Rust 导出与内存调优、Docker 部署、测试/基准/审计脚本与排障 |
| [宿主调优记录（历史存档）](docs/host-tuning.md) | 2026-11 专用服务器调优历史记录（含当时 JPEG 路径数据，非当前默认管线教程） |
| [TTS 配置与试音](docs/tts.md) | 音色表、GPT-SoVITS / Irodori、caption 清洗与非日文过滤、情绪与音色锁定、语言翻译与排障 |
| [导演脚本](docs/story-director.md) | 镜头、平滑自动运镜、转场规则 ID、动作、听者反应、acting hygiene 自动修复与 AI 分镜规则 |
| [剧情编写工具](docs/story-author.md) | `scripts/story-author.mjs` 命令行编写、校验、构建与分镜图（实验性） |
| [剧情数据格式（产品）](docs/story-data-format.md) | `nnnotes.product/1` 产品剧情文档、语言分组、字体与模型引用（站点 `story-manifest` 格式另见导演脚本/CLI） |
| [数据格式](docs/data-format.md) | 通用 `nnnotes.product/1` 产品与模型格式、站点入口格式说明 |
| [剧情功能](docs/story-features.md) | 本仓 `src/story/` 产品引擎支持范围与限制（默认云端 / `siteFormat` 路径使用 `ournotes-player-site` 包引擎） |
| [CRI Lips](docs/crilips.md) | CRI Lips 口型分析（与混音器 CRI 总线 ducking 的区别见文末说明） |
| [贡献指南](CONTRIBUTING.md) · [更新日志](CHANGELOG.md) | 开发/测试约定、CI 触发条件、发版注意事项与变更记录 |

## English Summary

**NotesTheater** (`https://github.com/yonglanws/NotesTheater`, npm package `notes-theater`, Node.js ≥ 22) is a headless, API-only BanG Dream! Our Notes-style Live2D story video rendering and AI scriptwriting server. It drives the native `StorySession` engine (`src/story/`) in headless Chrome and renders MP4 via a 6-crate Rust native workspace (`native/ournotes-export-rs/`, NAPI-RS + CLI with JS/FFmpeg fallback). Legacy compatibility names (`OURNOTES_*` env vars, `ournotes.*` format IDs, the `ournotes-player-site` npm alias, Rust crate names) are intentionally kept; [English README](README.en.md) has the full mirrored guide.

- **Cloud-first**: `paths.site` and `paths.siteFormat` default to `""` (local code default `assets.cloudOnly: false`, Docker sets `OURNOTES_ASSETS_CLOUD_ONLY=true`). Offline Chinese semantic catalog: **343** stages, **91** BGMs, **345** SEs, **267** Live2D models (209 TW + 58 JP).
- **Personas, LLM routing & pipelines**: **29** built-in personas in `personas/`. `staged` (default) and `single`, with `hybrid` / `agent` currently running the same unified pipeline (Phase 1 read-only exploration with 3 tools, internally capped at 4 turns, then staged passes; `hybrid` and `agent` differ only in result metadata `pipeline`). YAML-only `llm.fallbackModels` (chain `[stage.model || llm.model, ...stage.fallbackModels, ...global fallbacks]` deduplicated), `llm.modelExtraBody` and `llm.stageModels` (stage `extraBody` shallow-merges over per-model body; `reasoning_effort` precedence call > stage `reasoningEffort` > `extraBody.reasoning_effort` > global; `"*"` fallback never merges). Details: [LLM routing](docs/host.md#llm-路由与模型回退).
- **Render & export**: fixed `1/30 s` virtual clock, **4-slot PBO** overlap (`pboCount: 4`, render+fence before waiting on oldest slot, single flush per frame, no `gl.flush` in poll loop), shared WebGL2 context `copyTexSubImage2D` (`RGB8` `srcTex` for `alpha: false`, full GL/PACK state restore), BT.709 `I420`/`NV12`, strict FIFO `sendChain` + `lastFrameInPending`/`lastFrameInFlight` recycling guards in `RawFramePipeSender`, Rust `write_chunk_owned` `Arc` zero-copy slice handoff and zero-payload `KIND_REPEAT_FRAME`, `.partial` atomic rename + orphan cleanup on WS disconnect, QSV `veryfast -async_depth 4` / VAAPI `low_power` / NVENC / AMF / `x264` / `x265`. Docker (image ENV, base compose and Intel overlay) sets `NODE_OPTIONS=--max-old-space-size=1536`, and bare-metal `npm start` passes `--max-old-space-size=1536` on the `node` CLI (caps V8 old-space only, not external/Rust/Chromium RSS).
- **Audio & TTS**: event-driven mix in both Rust and JS applies SE bus `0.80`, BGM `bgm.volume` (`0.7`), CRI BGM ducking (Voice `0.65`, SE `0.80`, 0.5 s release) and a `-1 dBFS` (`0.8912509`, knee `0.75`) `tanh` soft limiter. Optional GPT-SoVITS / Irodori TTS; Irodori target language is fixed `ja` (controlled by `llm.translateForTts`), and AI beat `ttsCaption` strings containing Han without kana are filtered at normalization/voice-direction stages.
- **Docker quick start**: `cp .env.example .env` → fill `OURNOTES_LLM_*` in `.env` → `docker compose up -d --build` (service `notes-theater`, image `notes-theater:latest`; logs via `docker compose logs -f notes-theater`).
- **Bare-metal quick start (`.env` auto-loaded via `process.loadEnvFile`, OS env wins)**:
  `npm install && npm run init-config && npm run build:rust`, then `npm run check` and `npm start` (set OS env `OURNOTES_ENV_FILE` for a custom `.env` path).
- **Full English guide**: [README.en.md](README.en.md) · Chinese deep-dive docs: [Render host](docs/host.md) · [Story director](docs/story-director.md) · [TTS guide](docs/tts.md)

## 相关项目与协议

- 仓库地址：<https://github.com/yonglanws/NotesTheater>。本仓库只提供 HTTP 服务，不包含也不依赖特定的聊天机器人插件；外部客户端按 [API 文档](docs/host.md) 对接即可。
- [SekaiTheater](https://github.com/yonglanws/SekaiTheater)：同系列 Project SEKAI 风格无头 Live2D 剧情视频渲染服务（TTS 角色块字段命名同源兼容，宿主结构均为 `defaultVoice` + `voices`）。
- 上游基础与协议：基于上游 [empty-sekai/ournotes-player](https://github.com/empty-sekai/ournotes-player)（上游项目名，仅作出处与历史版本溯源保留）发展而来，采用 **[AGPL-3.0-only](LICENSE)**。游戏资源、商标、Live2D Cubism Core、LLM 与 TTS 服务分别受各自许可约束，本仓库不附带这些资源。
