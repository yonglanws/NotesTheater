<div align="center">

# NotesTheater

**无头纯 API 的 BanG Dream! Our Notes 风格 Live2D 剧情视频渲染服务**

*Headless HTTP API server for Our Notes-style Live2D story video rendering & AI scriptwriting*

<a href="#它能做什么">它能做什么</a> ·
<a href="#docker-一键部署">Docker 一键部署</a> ·
<a href="#三分钟上手">三分钟上手</a> ·
<a href="#常用接口">常用接口</a> ·
<a href="#常用命令">常用命令</a> ·
<a href="#文档导航">文档导航</a> ·
<a href="#english-summary">English</a> ·
<a href="#相关项目与协议">相关项目与协议</a>

</div>

## 它能做什么

给它一句场景描述或一份 `ournotes.story-script/1` 导演脚本，它就能在服务器后台自动完成 **AI 选角与语料检索（RAG）→ 人设台词写作与润色 → 导演分镜与演出校验 → TTS 配音 → 按需拉取云端资源 → 剧情编译 → 无头 Chrome 逐帧渲染 → Rust 原生混音与编码**，直接输出 Our Notes 风格的 MP4 视频。

画面使用本仓库自带的剧情引擎（游戏原生的 13:6 对话框、Live2D 着色器、舞台与相机），不是另画一套 UI；谱面播放、UI 预览与浏览器播放器等无关功能已移除。配合独立 AstrBot 插件，可以直接在聊天里用一句话生成并发出视频。

核心特点：

- **零本地站点即可开箱运行（Cloud-First / `cloudOnly`）**：`paths.site` 与 `paths.siteFormat` 默认均可留空（`""`），也可设 `assets.cloudOnly: true`（`OURNOTES_ASSETS_CLOUD_ONLY=true`）强制启用纯云端隔离。无需预先下载 `resources/site`，宿主启动时会通过 8 路并发与异步原子写入从 `https://storage.bdon.moe/moenotes` 初始化轻量云端底座到 `paths.cache/cloud-site`，并在编译时按剧本需求从 `storage.bdon.moe/moenotes` 与 `assets.bdon.moe` 自动拉取模型、舞台、BGM/SE、遮罩、后期滤镜、粒子特效、CG 与规则转场。
- **全量云端中文语义目录与官方 ADV 演出**：内置离线语义目录，覆盖 **343** 张舞台、**91** 首 BGM、**345** 条 SE、**267** 套 Live2D 模型（209 TW + 58 JP）及遮罩/滤镜/粒子/CG/转场 donor 索引；支持两人 `left`/`right` + `middle`、三人 `far-left`/`center`/`far-right` + `near` 与单人 `close` 特写、`_L`/`_R`/`_C` 朝向自动映射、平滑自动运镜、听者反应、角色专属动作隔离与景深自动闭合。
- **内置 29 份角色人设与统一三阶段 AI 编剧**：仓库内置 `personas/` 目录（`家团`、`梦限大`、`茉团`、`鸡狗` 4 组共 **29 份** BanG Dream! Our Notes 角色人设卡，严格隔离非本域设定），省略 `story.personaDirs` 时自动加载（支持自定义目录覆盖或设 `OURNOTES_STORY_PERSONA_DIRS=none` 关闭）。支持 `staged`（默认）、`hybrid` / `agent`（三阶段上下文隔离 + 14 工具驱动 + 导演终审闭环，失败自动回退 `staged`）与 `single`，内置自适应多维 RAG（默认 `qwen3-embedding-8b` + `qwen3-reranker-8b` RRF 重排，接口不可用时自动降级 BM25 + CJK bigram 词法检索）。
- **原生 Rust + 二进制 WebSocket 零拷贝导出**：`native/ournotes-export-rs/` 提供 NAPI-RS 插件与 CLI 双后端（缺构建产物时无缝回退 JS/FFmpeg），覆盖 Symphonia 解码、CRI Ducking 与口型包络混音、WebGL2 4-slot PBO / 共享上下文 NV12 & I420 采集、`RawFramePipeSender` 有界缓冲池、单通道二进制 WebSocket 零拷贝桥接与静态帧重复，以及 Intel QSV / VAAPI `low_power` / NVIDIA NVENC / AMD AMF / `libx264` / `libx265`（`video.codec: h264 | hevc`）与保留 BT.709 VUI 的 MP4 封装。
- **可选语音合成与混音**：支持 GPT-SoVITS（`api_v2`）与 Irodori-TTS（OpenAI 兼容 `/v1/audio/speech`），通过 `tts.provider` 切换，音色表写在 `tts.voices` 或 `tts.voicesFile: voices.yaml`（模板见 `voices.example.yaml`），与 [SekaiTheater](https://github.com/yonglanws/MySekaiStoryteller-API) 共享相同字段格式。
- **确定性渲染与安全默认值**：固定 `1/30s` 虚拟时钟推进，音频由页面事件在虚拟时间轴重建；密钥仅从环境变量读取，调用方远程 URL 严防 SSRF，API 支持 Bearer 鉴权与滑动窗口限流，CORS 默认关闭。

## Docker 一键部署

内置多阶段 `Dockerfile`（自带 Rust NAPI 导出引擎、Chromium、`ffmpeg` 与 29 份 `personas/` 角色卡），默认启用 `OURNOTES_ASSETS_CLOUD_ONLY=true` 纯云端模式，支持**纯环境变量零 `config.yaml` 启动**：

```bash
# 复制环境变量模板，填入 OURNOTES_LLM_API_KEY / BASE_URL / MODEL
cp .env.example .env

# 默认启动（CPU / SwiftShader）
docker compose up -d --build

# 国内网络加速构建（Rust 使用 rsproxy.cn，npm 使用 npmmirror）
BUILD_MIRROR=cn docker compose up -d --build

# Intel 核显 / Arc（QSV + VAAPI / Vulkan，透传 /dev/dri）
docker compose -f docker-compose.yml -f docker-compose.intel.yml up -d --build

# NVIDIA 独显（NVENC + Vulkan，需宿主机安装 NVIDIA Container Toolkit）
docker compose -f docker-compose.yml -f docker-compose.nvidia.yml up -d --build
```

- **硬件与内存预设**：可通过 `OURNOTES_GPU_PROFILE`（`intel` / `nvidia` / `amd` / `cpu`）与 `OURNOTES_MEMORY_PROFILE`（`standard` / `low`）组合快速调优。
- **自定义人设叠加**：默认自动加载镜像内 `personas/`；如需覆盖或禁用，可通过 `OURNOTES_STORY_PERSONA_DIRS` 配置（设为 `none` 可禁用）。

## 三分钟上手

宿主机直接运行需要 **Node.js ≥ 22**、Chrome / Chromium / Edge 与 `ffmpeg`（根目录 `npm install` 会安装 `ffmpeg-static`；下载失败时将 `video.ffmpegPath` 指向系统 `ffmpeg`）。启用 Rust 原生加速另需 Rust 工具链（`cargo`）。

```bash
npm install                    # 根目录一次安装；host 是 npm workspace
npm run init-config            # 交互式生成 config.yaml 与 .env（也可手动 cp config.example.yaml config.yaml）

# 可选：构建原生 Rust NAPI / CLI 导出引擎（不构建时自动回退 JS / FFmpeg）
npm run build:rust

npm run check                  # 检查配置、内置人设、ffmpeg、Chrome、站点模式与音色
npm start                      # 启动 API：http://127.0.0.1:9881
```

另开一个终端检查服务状态与音色表：

```bash
curl -sS http://127.0.0.1:9881/api/v1/health
npm run tts:check              # 列出音色表（加 -- --synthesize 可试音到 output/tts-check/）
```

## 常用接口

默认监听 `http://127.0.0.1:9881`。配好 `llm` 后，零本地站点即可直接用一句话生成视频（首次启动会自动初始化 `cache/cloud-site` 并按需拉取所用资产）：

```bash
curl -sS -X POST http://127.0.0.1:9881/api/v1/generate \
  -H 'Content-Type: application/json' \
  -d '{"prompt":"放学后的教室里，灯和爽世聊起下次 Live","pipeline":"hybrid","timeout":1800000}'
```

异步调用（推荐给机器人或反代环境）：请求加上 `"wait": false`，轮询 `GET /api/v1/tasks/:id`，完成后通过 `GET /api/v1/download/<file>` 下载 MP4。完整端点、配置与部署说明见 [渲染宿主](docs/host.md)。

> [!WARNING]
> 部署到局域网或公网时，请务必配置 Bearer 鉴权密钥并限制反向代理暴露范围；默认 CORS 关闭。完整安全配置见 [渲染宿主](docs/host.md)。

### 可选离线工具与官方对照基准

```bash
# 可选：离线下载 bdon.moe 的一集剧情、UI/字体、音频与 Live2D 模型到 resources/site
npm run host:fetch-story -- --adv 10610 --lang ja --out resources/site

# 直接渲染这一集（不经过 AI / TTS）
npm run host:render-story -- --site resources/site --story stories/10610.json --lang ja \
  --core resources/site/vendor/live2dcubismcore.min.js \
  --motionsync resources/site/vendor/live2dcubismmotionsynccore.min.js \
  --out output --job bdon-10610

# 编译并渲染本地导演脚本
npm run host:site-story -- --site resources/site --base stories/10610.json \
  --script host/fixtures/director-demo.json --adv 90001 --lang ja --title "ライブのあとで"
npm run host:render-story -- --site resources/site --story stories/90001.json --lang ja \
  --core resources/site/vendor/live2dcubismcore.min.js \
  --motionsync resources/site/vendor/live2dcubismmotionsynccore.min.js \
  --out output --job director-demo

# 官方 bdon.moe 多团剧本极简提示词还原与逐帧对照基准
node scripts/stories/official-bench.mjs --mode eval --pipeline hybrid --render --render-limit 2
```

本地资源只落在 `resources/` 与 `cache/`（已忽略），仓库不重新分发游戏数据或 Live2D 运行时。

## 常用命令

| 命令 | 作用 |
| --- | --- |
| `npm run init-config` | 交互式配置向导：生成 `config.yaml` 与 `.env` |
| `npm run build:rust` / `test:rust` | 构建 / 测试原生 Rust 导出工作区（`core` / `audio` / `encode` / `bridge` / `napi`） |
| `npm run check` | 检查配置、内置人设、`ffmpeg`、Chrome、站点模式与音色 |
| `npm start` | 启动 HTTP API 宿主（默认 `http://127.0.0.1:9881`） |
| `npm run tts:check` | 列出音色表（加 `-- --synthesize` 合成试音） |
| `npm test` | 引擎 / 剧情 / Live2D / 导演脚本单元测试 |
| `npm run test:host` | 宿主全量测试（队列 / AI / RAG / 人设 / TTS / Rust 导出 / Docker / API / 浏览器冒烟） |
| `npm run test:stories` | 官方基线 / 质量门 / 命令审计 / 对比基准测试 |
| `npm run lint` | ESLint 代码检查 |

更多脚本（`baseline:stories`、`eval:stories`、`audit:stories`、`audit:frames`）与端到端环境变量设置见 [渲染宿主](docs/host.md#测试)。

## 文档导航

| 文档 | 讲什么 |
| --- | --- |
| [渲染宿主](docs/host.md) | 无头 API、云端运行时、`hybrid`/RAG、Rust 导出、Docker 部署与安全配置 |
| [宿主调优记录](docs/host-tuning.md) | 服务器调优与长片稳定性记录 |
| [TTS 配置与试音](docs/tts.md) | 音色表、GPT-SoVITS / Irodori、参考音频、权重/LoRA、情绪与试音 |
| [导演脚本](docs/story-director.md) | 镜头、平滑自动运镜、动作、听者反应与 AI 分镜规则 |
| [剧情编写工具](docs/story-author.md) | 命令行编写、校验、构建与分镜图（实验性） |
| [剧情数据格式](docs/story-data-format.md) | 剧情数据结构、字体、音频与模型 |
| [数据格式](docs/data-format.md) | 通用产品与模型格式 |
| [剧情功能](docs/story-features.md) | 剧情引擎支持范围 |
| [CRI Lips](docs/crilips.md) | CRI Lips 口型驱动说明 |
| [贡献指南](CONTRIBUTING.md) · [更新日志](CHANGELOG.md) | 参与贡献与版本变更记录 |

## English Summary

**NotesTheater** is a headless, API-only BanG Dream! Our Notes-style Live2D story video rendering and AI scriptwriting server built on Node.js (≥ 22), Chrome/Chromium, the native `StorySession` engine, and a Rust native export/audio engine (`native/ournotes-export-rs`).

- **Zero-local-site cloud-first runtime**: Defaults to cloud-only materialization (`OURNOTES_ASSETS_CLOUD_ONLY=true`) backed by an offline semantic catalog (**343** stages, **91** BGMs, **345** SEs, **267** Live2D models [209 TW + 58 JP]).
- **Built-in personas & 3-stage AI writer**: Ships **29** BanG Dream! Our Notes character personas in `personas/` (`staged` / `hybrid` / `agent` / `single`), adaptive multi-facet RAG (`qwen3-embedding-8b` + `qwen3-reranker-8b` with lexical fallback), and smooth automatic camera direction.
- **Fast deterministic export**: Fixed `1/30s` virtual clock, shared-context GPU NV12/I420 capture with 4-slot PBO overlap, zero-copy binary WebSocket piping, hardware encoding (QSV / VAAPI `low_power` / NVENC / AMF / `x264` / `x265`), and optional GPT-SoVITS / Irodori-TTS audio.
- **Quick start**: `cp .env.example .env` → `docker compose up -d --build`, or locally `npm install && npm run init-config && npm run build:rust && npm start`.
- **Full English docs**: [README.en.md](README.en.md) · [Render host](docs/host.md) · [Story director](docs/story-director.md) · [TTS guide](docs/tts.md)

## 相关项目与协议

- [astrbot_plugin_ournotes_script](https://github.com/yonglanws/astrbot_plugin_ournotes_script)：独立 AstrBot 插件，提供 `/视频对话`、`/剧本生成` 指令对接本服务。
- [SekaiTheater](https://github.com/yonglanws/MySekaiStoryteller-API)：同系列 Project SEKAI 风格无头 Live2D 剧情视频渲染服务，共享 TTS 配置格式。
- 开源协议沿用 **[AGPL-3.0-only](LICENSE)**（上游基础：[empty-sekai/ournotes-player](https://github.com/empty-sekai/ournotes-player)）。游戏资源、商标、Live2D Cubism Core、LLM 与 TTS 服务分别受各自许可约束；本仓库不附带这些资源。
