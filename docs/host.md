# 无头渲染宿主（Our Notes 风格 Live2D 视频 API）

本仓库只保留**视频渲染框架**：无头、纯 API 的 Our Notes 风格剧情视频渲染器。它接收一句场景描述或一份
`ournotes.story-script/1` 导演脚本，在后端完成 **AI 分镜与剧本 → TTS 配音 → 按需拉取云端资源 → 编译 Our Notes 剧情 →
无头浏览器逐帧渲染 → 音频混合 → MP4**，通过 HTTP 返回视频（`GET /api/v1/health` 的 `service` 为 `notes-theater-host`）。
浏览器播放器、谱面播放与 UI 预览等无关功能已移除；本仓库只提供 HTTP 服务，任何机器人或客户端都直接通过 HTTP API 对接，
不依赖也不内置特定的聊天机器人插件。

与 [SekaiTheater](https://github.com/yonglanws/SekaiTheater) 的对应关系：

- **画风是 Our Notes，按数据格式分两条引擎路径**：
  - **站点格式 / 默认云端运行时**（`paths.siteFormat` 非空，或未配置 `paths.site` 的默认云端模式）：`siteEngine: true`，
    浏览器从 `/site-engine/` 加载 npm 依赖别名 `ournotes-player-site`（`npm:ournotes-player@0.1.8`）里的 `StorySession`
    与 ADV 播放器。AI 剧本和用户导演脚本经 `compileScript` 编译成 `ournotes.story-manifest/2` 后都走这条路。
  - **本地产品站点格式**（`paths.site` 指向 `nnnotes.product/1` 站点）：`siteEngine: false`，运行本仓库 `src/story/` 的 `StorySession`。
  - 两者都用游戏自己的 13:6 对话 UI、Live2D 着色器、舞台、相机与字体，不是 Project SEKAI 的 PixiJS 渲染器。`compileScript`
    层的改动（如平滑默认运镜时长、切场 `closeSceneEffects`）对两条路径都生效；`src/` 运行时内部改动（`Focus` 重置
    `fieldRotation`、postfx LUT 缓存、Live2D 绘制合批尝试）只作用于 `siteEngine: false` 的产品路径。
- **队列、AI 写作、TTS 全部在后端**：客户端不配置 LLM/TTS，也不维护队列。TTS 音色表是本项目自己的格式
  （`tts.defaultVoice` + `tts.voices` / `voices.yaml`），不读取 AstrBot 等外部机器人的配置；见 [TTS 配置与试音](tts.md)。
- **确定性渲染**：无头页面以固定 1/30 秒步进推进剧情，只在虚拟时间轴上取帧；音频由页面上报的播放事件在
  后端重建，不依赖实时录音速度。
- **导演脚本**：AI 不只写台词，还写镜头焦点、远近、横向平移、Live2D 动作/表情、听者反应、转场和留白。提示词
  按官方剧情的实测节奏（双人戏 36~44 句、每 3~4 句切一次、约 1.30 个动作/句、表情挂在动作上、双人戏常用
  `lookAt`）和 30 部官方剧情的镜头分布编写。格式与规则见 [导演脚本](story-director.md)。

## 目录

- `host/`：宿主源码（纯 ESM，Node 22+）
- `host/ai/`：提示词与三阶段管线（`prompt.js`、`staged.js`、`agentTools.js`、`storyWriter.js`）、结构化人设解析（`personaParser.js`、`personas.js`）、官方范例（`corpusExamples.js`）、演技/表情/口型校验与 Linter（`actingSemantics.js`、`officialLinter.js`、`dialogueLinter.js`、`validate.js`、`ttsText.js`）、语义目录筛选（`catalogSelection.js`）
- `host/rag/`：自适应多维语义检索（`storyCorpus.js`、`retriever.js`、`embeddingClient.js`、`rerankClient.js`、`vectorIndex.js`）
- `host/export/` & `native/ournotes-export-rs/`：Rust NAPI-RS / CLI 原生导出引擎（`ournotes-core`、`ournotes-audio`、`ournotes-encode`、`ournotes-bridge`、`ournotes-cli`、`ournotes-napi`）与分段协调器
- `host/render/`：无头渲染页与流管线（`renderer.js`、`page.js`、`pageServer.js`、`gpuYuv420.js`、`rawFramePool.js`、`audioMix.js`、`ffmpeg.js`、`mp4Muxer.js`）
- `host/story/`：站点目录、云端目录层与异步原子落盘（`cloudSite.js`、`fsAsync.js`、`cloudCatalogData.js`、`cloud-catalog.json`、`site-resources.yaml`、`siteFormat.js`）
- `personas/`：仓库内置 **29 份** BanG Dream! Our Notes 非 PJSK 角色人设卡（`家团` / `梦限大` / `茉团` / `鸡狗`），省略 `story.personaDirs` 时自动发现
- `scripts/init-config.mjs`：`npm run init-config`，交互式/非交互式 Easy Config 与 `.env` 生成向导
- `Dockerfile`、`docker-compose.yml`、`docker-compose.intel.yml`、`docker-compose.nvidia.yml`、`docker/entrypoint.sh`、`.env.example`：生产级多阶段 Docker 与 GPU 编排
- `scripts/stories/official-bench.mjs`、`scripts/stories/bench-corpus.mjs`：官方 `bdon.moe` 多团极简提示词还原与逐帧对照评测工具
- `host/tools/build-cloud-catalog.mjs`：离线从 `assets.bdon.moe` 与 `storage.bdon.moe/moenotes` 采集并生成全量云端中文语义目录
- `host/tools/fetch-story.mjs`：可选离线工具，下载一集公开剧情站点或按角色预下载模型到本地
- `host/tools/render-story.mjs`：不经过 AI/TTS，直接把一集本地剧情渲染成 MP4
- `host/tools/site-story.mjs`：把导演脚本编译到站点格式的剧情站点（`ournotes.story-manifest/2`）
- `host/tools/ai-site-story.mjs`：让 AI 直接为站点格式写导演脚本、合成 TTS、物化缺失云端资产并编译
- `host/tools/check.mjs`：`npm run check`，检查配置、内置人设、站点模式、ffmpeg、Chrome、音色
- `host/tools/tts-check.mjs`：`npm run tts:check`，列出音色并逐角色试音（需 `tts.enabled: true`）
- `scripts/stories/`：`official-baseline.mjs`、`ai-eval.mjs`、`compiled-command-audit.mjs`、`frame-audit.mjs` 及对应单元测试
- `src/story/`、`src/live2d/`、`src/engine/`：本仓产品格式剧情引擎（`siteEngine: false`）、Live2D 运行时与渲染内核
- `scripts/story-author.mjs`：命令行编写/校验/构建/预览分镜图
- `config.example.yaml`：配置示例（含 5 分钟极速配置区）
- `voices.example.yaml`：角色音色表模板
- [TTS 配置与试音](tts.md)：音色、权重、情绪、翻译、试音与常见问题
- `host/tests/`：队列、AI、RAG、人设、Rust 导出、Easy Config、Docker 资源、TTS、云端物化、混音、API、无头浏览器与真实站点测试

## 前置条件与三种站点模式

| 需要 | 用途 | 说明 |
| --- | --- | --- |
| Node.js 22+ | 宿主 | 与引擎一致 |
| Chrome / Chromium / Edge | 无头渲染 | 宿主自动查找；`render.chrome` 可指定 |
| ffmpeg | 编码/解码 | 根目录 `npm install` 安装 `ffmpeg-static` 即自带；也可 `video.ffmpegPath` 指定 |
| 剧情站点（可选） | 游戏资源 | `paths.site` 与 `paths.siteFormat` 默认均可留空，自动启用零本地站点云端运行时 |
| Live2D Cubism Core | Live2D | `render.core` 指向本地 `live2dcubismcore.min.js` 或 URL；留空用 Live2D 官方 CDN（云端模式也会缓存到 `cloud-site/vendor/`） |
| OpenAI 兼容 LLM | AI 剧本 | `llm.baseUrl` / `llm.model`，密钥只从环境变量读取 |
| GPT-SoVITS / Irodori TTS | 配音 | `tts.provider` + `tts.baseUrl`；没有 TTS 也能渲染无声/仅有 BGM 的视频 |

**仓库不附带游戏资源。** 宿主支持三种运行模式：

1. **零本地站点云端优先模式（默认）**：`paths.site` 和 `paths.siteFormat` 都留空（`""`）。
   - 启动 `host/main.js` 时，`ensureCloudRuntimeBase()` 自动从 `https://storage.bdon.moe/moenotes` 初始化一个轻量云端运行时到
     `paths.cache/cloud-site`：拉取 `models.json`（TW）与 `jp/models.json`（JP）、MotionSync Core、可选 Cubism Core，
     以及种子剧情 `10610` 的非语音公共文件（跳过 `audio/adv_voice_*` 与全量 1,021 部剧情归档）。
   - 每次生成或编译剧本时，`materializeSiteStoryAssets()` 仅按该剧本实际用到的资源，从
     `https://storage.bdon.moe/moenotes` 与 `https://assets.bdon.moe` 按需拉取：
     - Live2D 模型（支持 TW 与 JP manifest 自动回退）；
     - 舞台背景（优先从 donor manifest 提取完整 prefab/shader/VolumeProfile；无 donor 时直接拉取 `.webp`，用 `webpDimensions()` 解析 RIFF/VP8X/VP8L/VP8 尺寸并由 `synthesizeStagePrefab()` 合成兼容 `AdvStage` prefab）；
     - BGM 与 SE（优先从 donor manifest 提取完整 `cues.json`/audio；无 donor 时直接拉取 `.m4a` 并由 `probeM4aCue()` 解析 MP4 `mdhd` 采样率与长度，记录到 `cloud-pool.json`）；
     - 画面遮罩、后期滤镜、粒子特效、CG 与规则转场（通过 `cloud-catalog.json` 中的 `donors` 索引定位 donor 剧情并按需拉取到 `official-bundles.json`）。
2. **本地 bdon 站点格式（`paths.siteFormat`）**：指向离线下载或局部准备的 `ournotes.story-manifest/2` 目录（如 `resources/site`）。
   若局部站点缺少部分舞台/BGM/SE/模型/特效，`materializeSiteStoryAssets()` 同样会按需补齐缺失的云端资源而不删除已有文件。
3. **nnnotes 产品站点（`paths.site`）**：指向你自己的游戏文件通过 [nnnotes](https://github.com/MetaSekaiLab/nnnotes) 构建的
   `nnnotes.product/1` 站点，走产品编译路径。

本地缓存与下载内容写入 `cache/` 与 `resources/`（均已 `.gitignore`），不会提交到仓库。

## 全量云端中文语义目录与 AI 选角筛选

为了避免 AI 在站点模式下盲选或受限于单集资源，`host/tools/build-cloud-catalog.mjs` 离线生成了全量简体中文语义目录
`host/story/cloud-catalog.json`（`ournotes.cloud-catalog/1`）与 `host/story/site-resources.yaml`（`ournotes.site-resources/1`）：

- **343 张舞台**（`adv_bkg_stage_*`）：包含简体中文名称、描述、`indoor`（室内/室外）、`timeOfDay`（白天/黄昏/夜晚）、`band`、
  `tags` 与 `kind: shared` 通用场地标记；`adv_bkg_stage_000217` / `000218` / `000333` 标为 `kind: "title"`，会自动从场景池过滤。
- **91 首 BGM**（`sound_bgm_adv_*`）：覆盖全量常驻与活动曲目（含 `sound_bgm_adv_f6b483` 等），附带中文曲名、情绪、节拍与用途。
- **345 条 SE**（`sound_se_adv_*`）：附带中文名称、分类与适用动作。
- **267 套 Live2D 模型（209 TW + 58 JP）**：按角色、所属乐队（`MyGO!!!!!`、`Ave Mujica`、`梦限大`、`家团`、`茉团`）与服装后缀分组，
  并包含预提取的动作/表情列表。
- **扩展资源 Donor 索引**：覆盖 **53** 个画面遮罩（`frames`）、**14** 个后期滤镜（`postEffects`）、**10** 个粒子特效（`effects`）、
  **349** 张 CG（`stills`）与 **6** 个规则转场（`transitions`）。

AI 提示词与编译集成（`host/ai/catalogSelection.js`、`host/tools/site-story.mjs`）：

- `readSiteCatalog()` 默认 `castOnly = false`、`cloud = true`，将全量云端目录并入可用词表（显式传 `castOnly: true` 仍会按卡司过滤私有场地），
  使编译与校验接受全部云端合法资源 ID。
- 提示词构造不再使用盲目的 `.slice(0, 40)` / `.slice(0, 80)` 截断，而是按两字 CJK 切片 + 语义词库扩展 + `tone`/所属乐队匹配度打分，
  分类输出均衡的舞台、BGM 与 SE 候选集，并按角色与乐队整理服装列表。

## 可选离线工具：下载公开资源并渲染

以下工具为**可选离线工具**（正常使用 `npm start` 云端模式无需提前运行）：

```sh
npm install     # 根目录一次安装（host 是 workspace）

# 1. 可选：离线下载一集剧情（默认从 https://storage.bdon.moe/moenotes 读取，例如 10610「ライブ後」）
npm run host:fetch-story -- --adv 10610 --lang ja --out resources/site

# 2. 直接渲染这一集本地剧情（13:6、30fps、带原版 BGM/SE/语音）
npm run host:render-story -- --site resources/site --story stories/10610.json --lang ja \
  --core resources/site/vendor/live2dcubismcore.min.js \
  --motionsync resources/site/vendor/live2dcubismmotionsynccore.min.js \
  --out output --job bdon-10610
```

完整索引在 `https://storage.bdon.moe/moenotes/stories.json`（含标题、章节、命令数与语言），
用 `--adv <id>` 下载对应集；`--lang` 选择 UI/字体语言，剧情文本行通常自带五种语言。

`fetch-story` 会：
- 校验站点 URL（仅 http/https，拒绝 localhost/环回/私有/保留地址，并校验 DNS 与每次重定向）；
- 下载 `stories/<advId>.json`、公共文件、所选语言组（UI、字体、字体图集、文本）以及所有 Live2D 模型清单及其文件；
- 保持资源的内容寻址布局（`assets/<sha256>.<ext>[.gz]`），重复运行只补齐缺失文件；
- 把这一集合并进 `stories.json` / `models.json`，保留已经下载的其他集与模型，并更新 `site.json`；
- 把 Live2D Cubism Core 与 MotionSync Core 存到 `<site>/vendor/`，两者都不进 Git。

### 补齐其他角色的模型

`--adv` 只下载那一集剧情实际用到的模型。用 `--characters` 可按角色 key 离线预下载首选服装（下载模型清单与资源并合并进本地 `models.json` / `site.json`）：

```sh
npm run host:fetch-story -- --out resources/site \
  --characters chieri,hotaru,houka,mahoro,miku,shizuku,yomogi,raika,uika,umiri,nyamu,sub_viola,sub_kanata,sub_mortis
```

角色 key 取自模型 id（`adv_live2d_<key>_<number>_...`，副角色是 `sub_<key>`）；也可以直接传完整模型 id
指定某一套服装。重复运行会跳过已存在的资源。

`render-story` 不经过队列、LLM 或 TTS：它把站点清单交给页面，页面加载站点格式引擎，跑完整的
`StorySession`（场景、Live2D、UI、音频事件），宿主再混音并编码 MP4。输出在 `output/<job>.mp4`。
加 `--max-duration 20` 可以只渲染前 20 秒做快速检查。

### 渲染一份导演脚本（镜头 + 动作 + 听者反应）

`host/fixtures/director-demo.json` 是一份 16 个 beat（9 句 `say` 台词、1 个 `scene`、3 个独立 `positions`、2 个 `action`、1 个 `pause`）的连续场景导演脚本，包含：

- 三个角色（`tomori`、`anon`、`soyo`）、一个舞台、BGM；用 `positions` 换组，不反复 fade；
- `focus` 使用构图点 `3` / `5` / `7` 与角色 id `"tomori"`，配合 `camera` 的 `"middle"` 与 `"near"`（含开场 `camera: { distance, focus, track }` 对象写法）和 `track` 横移（`0.2` / `0.3` / `0.4`）；该 fixture 不含 `zoom` 或 `far`/`close`；
- 台词开始前的听者反应（8 处 `actions` 中 7 处 `at: 0`），以及一次台词中段反应（`at: 0.5`）；
- `lookAt` 视线、`pause` 呼吸、无台词反应镜头（`action`）。

把它编译到下载好的站点并渲染：

```sh
npm run host:site-story -- --site resources/site --base stories/10610.json \
  --script host/fixtures/director-demo.json --adv 90001 --lang ja --title "ライブのあとで"

npm run host:render-story -- --site resources/site --story stories/90001.json --lang ja \
  --core resources/site/vendor/live2dcubismcore.min.js \
  --motionsync resources/site/vendor/live2dcubismmotionsynccore.min.js \
  --out output --job director-demo
```

`site-story` 会：

- 从底本与合并后的云端语义词表读取舞台、BGM、SE、遮罩/滤镜/转场、模型、动作、表情，校验脚本；
- 编译成新的 `episode.json`（包含 `Focus`、`Track`、`Motion`、`Expression`、`LookTarget`、`Talk` +
  `HostActions`、`Delay`、`FadeOut/FadeIn` 等官方命令）；
- 把字体产品切换为 browser-font 模式，让脚本里的新台词不会因字体图集缺字而变成方块；
- 写 `stories/<adv>.json`、内容寻址的 episode 资源，并更新 `stories.json`。

输出时长取决于剧本与语速（随当前平滑运镜与句数估算策略而定），默认 1300×600、30fps。`site-story --out <相对路径>` 可指定写入站点内的 manifest 路径（默认 `stories/<adv>.json`）；`--ensure-assets` 会先补齐官方基础 FX/转场包。`--list` 可列出站点与云端合并后可用的舞台、BGM、音效（`sounds`）、遮罩、滤镜、转场、模型、动作和表情：

```sh
npm run host:site-story -- --site resources/site --base stories/10610.json --list --lang ja
```

### 让 AI 直接写站点格式的剧情

命令行下也可以调用 `ai-site-story` 对本地站点（或 `cache/cloud-site`）生成导演脚本、合成 TTS、自动调用 `materializeSiteStoryAssets()` 补齐云端资源并编译：

```sh
npm run host:ai-site-story -- --site resources/site --base stories/10610.json --lang ja \
  --prompt "ライブのあと、灯と愛音と爽世が次の演奏について話す" --adv 90002 --minutes 2
```

输出会打印新剧情 manifest、生成的脚本 JSON 路径和行数；之后用 `render-story` 渲染。它能写的演出与 HTTP 队列相同，支持跨乐队选角、按乐队统一服装、以及完整的 `ournotes.story-script/1` 字段。该工具默认 `tts: true`（`--minutes` 默认 3、`--lines` 默认 60），没有 TTS 服务时加 `--no-tts`；`--script <path>` 可在已有导演脚本上只做 TTS + 云端物化 + 编译（不加 `--no-tts` 仍会尝试合成）。工具在 `loadConfig` 前会自动读取 `<仓库根>/.env`（OS 环境变量优先），裸机密钥直接写进 `.env` 即可生效。

> 资源版权归 Bushiroad / Craft Egg / Ishimori 所有；下载与云端拉取脚本只用于本地、非商业的渲染测试。Live2D Cubism Core
> 与 MotionSync Core 受 Live2D 自己的许可约束；仓库不重新分发它们。

## 安装与启动

```sh
git clone https://github.com/yonglanws/NotesTheater.git
cd NotesTheater
npm install                       # 根目录一次安装；host 是 npm workspace
npm run init-config               # 交互式生成 config.yaml 与 .env（也可手动 cp config.example.yaml config.yaml）
npm run build:rust                # 可选加速：构建原生 Rust NAPI/CLI 导出引擎（导出缺省回退 JS/FFmpeg；但 test:host 必需）

# 裸机宿主入口会自动加载 <仓库根>/.env（Node 22+ 内置 process.loadEnvFile，无需 dotenv；OS 环境变量优先，缺失则忽略）
npm run check   # 配置、29 份内置人设、ffmpeg、Chrome、站点模式（cloud-auto / cloud-only）、音色
npm start       # API: http://127.0.0.1:9881

# 自定义 .env 路径用 OS 环境变量 OURNOTES_ENV_FILE 指定（相对路径按仓库根解析）：
# OURNOTES_ENV_FILE=/path/to/.env npm start
# 也可继续用 Node 原生 --env-file=.env 或 shell 导出（Bash: `set -a; . ./.env; set +a`）——OS 环境变量不会被 .env 覆盖
```

Windows PowerShell 下也可以直接用 `$env:OURNOTES_LLM_API_KEY="..."` 等 OS 环境变量（优先级高于 `.env`）。自动加载 `.env` 的裸机入口包括：`host/main.js`（`npm start` 与 `node host/main.js --check`）、`host/tools/check.mjs`、`host/tools/tts-check.mjs`、`host/tools/ai-site-story.mjs`、`host/tools/render-story.mjs`、`scripts/stories/ai-eval.mjs`（`npm run eval:stories`）与 `scripts/stories/official-bench.mjs --mode eval`；`loadConfig()` 函数本身不自动读 `.env`（单元测试与嵌入调用隔离），`fetch-story.mjs` 与纯编译工具 `site-story.mjs` 不走 `loadConfig`。`npm run check` 会一次列出所有配置问题、拼写建议与组合预设提示；当 `paths.site` 与 `paths.siteFormat` 均为空时显示 `cloud-auto`，设 `assets.cloudOnly: true`（`OURNOTES_ASSETS_CLOUD_ONLY=true`）时显示 `cloud-only`。配置校验错误（`issues.errors`，如未知类型/越界字段值）只记录 error 日志并被规范化/丢弃，**不会阻止 `npm start` 启动**，但 `npm run check` 会判失败；`unknown setting` 拼写提示属于 warning。TTS 音色很多时，把 `tts.voicesFile` 指向 `voices.yaml`（模板见 `voices.example.yaml`；相对路径相对**仓库根目录**解析），再用 `npm run tts:check`（需 `tts.enabled: true`）试音；完整说明见 [TTS 配置与试音](tts.md)。本地/内网的 LLM、RAG、GPT-SoVITS、Irodori 地址需 `security.allowPrivateServiceEndpoints: true`（代码默认 `false`，`init-config` 向导与 `config.example.yaml` 默认已开）。裸机若没跑配置向导、直接设 `OURNOTES_RENDER_GPU=true` 或 `OURNOTES_GPU_PROFILE` 时，非 Linux 平台 `OURNOTES_GPU_PROFILE` 不会自动打开 `render.gpu`，需显式设 `OURNOTES_RENDER_GPU=true`（Linux 下 `intel`/`nvidia` profile 会自动开 `render.gpu` 并补对应 Vulkan `chromeArgs`；Linux 下 YAML `render.gpu: true` / `OURNOTES_RENDER_GPU=true` 在未给非空 `chromeArgs` 或 `OURNOTES_CHROME_ARGS` 时也会自动补默认 ANGLE/Vulkan 参数；AMD profile 只设编码器）。

### Easy Config 预设与 Docker 生产部署

- **组合预设环境变量**：`OURNOTES_GPU_PROFILE`（`auto | intel | nvidia | amd | cpu`，别名 `OURNOTES_GPU_MODE`）与 `OURNOTES_MEMORY_PROFILE`（`standard | low`，4–8GB 内存/NAS 推荐 `low`），优先级低于细粒度 `OURNOTES_*` 环境变量、高于 `config.yaml`（仅在预设本身对应的判断未被更细粒度 env 覆盖时生效）。`MEMORY_PROFILE=low` 会设：`queue.concurrency=1`、`render.preset="standard"`（`1300x600`、`30fps`）、`video.width=1300`、`video.height=600`、`video.fps=30`、`llm.concurrency=1`、`tts.concurrency=1`（不修改 `NODE_OPTIONS`）。
- **Node 堆与 glibc 内存**：Docker 镜像 `Dockerfile` ENV、base `docker-compose.yml` 与 `docker-compose.intel.yml` 现在都默认设 `NODE_OPTIONS` 为 `${NODE_OPTIONS:---max-old-space-size=1536}`（可在 `.env` 写 `NODE_OPTIONS=--max-old-space-size=2048` 让 Compose 启动容器时覆盖），并配 `MALLOC_ARENA_MAX=2`、`MALLOC_MMAP_THRESHOLD_=131072`（128 KiB）。裸机根目录 `npm start`（及 `host/` 下 `npm start`）默认直接执行跨平台 CLI flag 形式 `node --max-old-space-size=1536 host/main.js`（在 `host/` 下为 `main.js`，不用 POSIX 内联 env 语法，Windows cmd/PowerShell 同样生效），因此裸机 `npm start` 默认也带 1536 MB old-space 上限。直接敲 `node host/main.js`（不经 `npm start`）则不带该 CLI flag；若要自定义裸机堆顶，用 `node --max-old-space-size=2048 host/main.js` 或启动前在 OS shell 设 `NODE_OPTIONS=--max-old-space-size=...`。V8 只在进程启动时读 `NODE_OPTIONS`（且命令行 `--max-old-space-size` 优先于 `NODE_OPTIONS`），写进 `.env` 后无论是自动 `process.loadEnvFile` 还是 `--env-file` 加载都对当前裸机进程的 V8 堆上限不生效（glibc 的 `MALLOC_*` 同理）。注意边界：`--max-old-space-size` **只限制 V8 old-space 堆**（Node 24 下 `heap_size_limit` 还会额外计入约 192 MB 新生代预留，1536 MB old-space 对应 `heap_size_limit` 约 1728 MB），**限制不了** `ArrayBuffer`/`Buffer` external 内存、NAPI Rust `Vec<u8>`、libuv 线程栈以及 Chromium/ffmpeg 子进程 RSS——必须配合有界帧队列/背压、内存护栏与浏览器定期回收一起生效。Docker base compose 设 `shm_size: 2gb`，Intel overlay 用 `ipc: host` 共享宿主 `/dev/shm`。
- **Docker 一键部署**：仓库提供多阶段 `Dockerfile`、`docker-compose.yml`、`docker-compose.intel.yml`、`docker-compose.nvidia.yml`、`docker/entrypoint.sh` 与 `.env.example`（已内置 Rust NAPI 导出引擎与 29 份 `personas/`，默认 `OURNOTES_ASSETS_CLOUD_ONLY=true` 纯环境变量启动，无需挂载 `config.yaml`）。Compose 服务名为 **`notes-theater`**，base 默认镜像名为 **`notes-theater:latest`**：

```sh
cp .env.example .env
# 编辑 .env 中的 OURNOTES_LLM_API_KEY / OURNOTES_LLM_BASE_URL / OURNOTES_LLM_MODEL（国内构建可加 BUILD_MIRROR=cn）
docker compose up -d --build
# Intel GPU（QSV + VAAPI / Vulkan）：
docker compose -f docker-compose.yml -f docker-compose.intel.yml up -d --build
# NVIDIA GPU（NVENC + Vulkan）：
docker compose -f docker-compose.yml -f docker-compose.nvidia.yml up -d --build
# 日常管理（Compose 会自动读取 .env 与挂载）：
docker compose ps
docker compose logs -f notes-theater
docker compose exec notes-theater npm run check
docker compose down
```

> **从旧服务名升级**：Compose 服务键与默认镜像名已从 `ournotes-player` 改为 `notes-theater`，升级时 Compose 不会原地复用旧容器。建议切换前先 `docker compose down`，残留的旧容器手动停止清理。`./output` 与 `./cache` 挂载路径不变。
>
> **Docker 纯环境变量的限制**：`llm.fallbackModels`、`llm.modelExtraBody`、`llm.stageModels` 和 `tts.voicesFile` **没有环境变量映射**。纯 env 部署如果需要它们，取消 `docker-compose.yml` 里 `- ./config.yaml:/app/config.yaml:ro` 的注释，把配置写进仓库根的 `config.yaml`（容器内路径 `/app/config.yaml`；`voicesFile` 相对 `/app` 解析）。`.env.example` 为了无 TTS 开箱默认 `OURNOTES_TTS_ENABLED=false`，而代码默认 `tts.enabled: true`，要配音请改回 `true`。

启动后：

```sh
curl http://127.0.0.1:9881/api/v1/health
```

`health` 会报告 `service: "notes-theater-host"`、站点配置（`site.kind`：`product` / `site-format` / `cloud-auto` / `cloud-only`）、ffmpeg、浏览器、LLM、TTS（音色数量/默认音色）和队列状态。其中 `llm` 块始终公开：`configured`、`model`（全局主模型）、`fallbackModels`（全局回退数组）、`stageModels`（**阶段键名数组**，不含各阶段的模型名/参数）、`key`（布尔，密钥是否存在）、`personas`、`concurrency` / `active` / `waiting`；**不会**在 health 中暴露 `modelExtraBody` 或各阶段具体参数。`ffmpeg-static` 首次安装会下载
对应平台的二进制；如果安装脚本被 npm 策略或网络拦截，可执行 `npm install --ignore-scripts` 后把
`video.ffmpegPath` 指向系统 ffmpeg，或设置 `OURNOTES_FFMPEG`。

## 快速调用

### 一句话生成视频（同步）

```sh
curl -sS -X POST http://127.0.0.1:9881/api/v1/generate \
  -H 'Content-Type: application/json' \
  -d '{"prompt":"放学后的教室里，灯和爽世聊起下次 Live","timeout":1800000}'
```

成功返回：

```json
{
  "success": true,
  "message": "Video exported successfully",
  "videoPath": "D:\\...\\output\\task-...mp4",
  "storyPath": "D:\\...\\output\\task-...story.json",
  "fileSize": 5242880,
  "duration": 41.2,
  "frameCount": 1236,
  "truncatedByMaxFrames": false,
  "maxDurationSec": 600,
  "downloadUrl": "/api/v1/download/task-...mp4",
  "storyDownloadUrl": "/api/v1/download/task-...story.json",
  "tts": { "enabled": true, "lines": 24, "voiced": 24, "voices": { "高松灯": 18, "长崎素世": 6 },
           "fallbackLines": 0, "silentLines": 0, "failedLines": 0 },
  "warnings": [],
  "timings": { "totalMs": 95000, "renderMs": 41000 },
  "story": { "title": "…", "language": "zh-Hans", "lines": 24, "cast": [] }
}
```

`diagnostics`（同步结果与 `<jobId>.story.json` 内均为非 `null` 对象）除 AI 链路的 `stages`/`plan`/`dialogue`/`usage`/`actingReport` 外，统一包含页面报告的 `timeline` 与 `motionTrace`（截断时另带 `traceTruncated: true`）；手写 `req.script` 路径同样带 `{ timeline, motionTrace }`。`motionTrace` 为 `{ seq, t, actorId, channel: "body"|"facial", event: "play"|"end"|"skip", name, storySnippetIndex, reason? }` 数组：`t` 是剧情虚拟时钟 `loop.time`（与 `timeline[].storySeconds` 同基准，非墙钟），`storySnippetIndex` 为当前 Talk 的 0 基行号（首行 Talk 前为 `null`），`seq` 从 1 严格递增；默认最多收集 20000 条（`session` 构造参数 `motionTraceMaxEvents` 可调）。渲染内部页报告字段为 `motionTrace`（数组）与 `traceTruncated`（布尔）。

### 异步任务（推荐给机器人）

```sh
# 提交
curl -sS -X POST http://127.0.0.1:9881/api/v1/generate \
  -H 'Content-Type: application/json' \
  -d '{"prompt":"…","wait":false,"timeout":1800000}'
# -> {"success":true,"taskId":"task-…","status":"queued",...}

# 轮询
curl -sS http://127.0.0.1:9881/api/v1/tasks/task-…
# status: queued | running | completed | failed | cancelled
# phase: casting | dialogue | storyboard | writing | synthesizing | compiling | rendering | mixing | encoding | done
#        （staged 管线用 casting/dialogue/storyboard；single 管线用 writing/planning）
# progress: 0..1
```

`completed` 时 `result` 与同步响应相同。`POST /api/v1/tasks/<id>/cancel` 取消排队或运行中的任务。

### 渲染现成剧本

```sh
curl -sS -X POST http://127.0.0.1:9881/api/v1/render \
  -H 'Content-Type: application/json' \
  --data-binary @request.json
# request.json: {"script": { "format": "ournotes.story-script/1", ... }, "tts": true}
```

`script` 的完整字段见[导演脚本](story-director.md)和[剧情编写工具](story-author.md)。宿主会先经 `prepareScript` 校验并自动修复
已知问题（`normalize`、`enforceGroupShots` 三人机位归一、近似名称、重复 id、冲突站位等 JSON Patch），无法修复时（`wait: true` 同步模式下）返回 400 和 JSON Pointer 错误列表；`wait: false` 时请求先返回 202，脚本编译/校验错误在后台任务执行阶段体现为任务 `status: "failed"`。注意：用户提供的 `script` **不会**跑 AI staged 专属的分镜级 `validateAndFixStory`（officialLinter 连续性/点头 hygiene），只跑 `prepareScript` 层修复与编译期 `closeSceneEffects`。

### 只校验剧本

```sh
curl -sS -X POST http://127.0.0.1:9881/api/v1/script/check \
  -H 'Content-Type: application/json' \
  -d '{"script": { ... }}'
```

校验通过（HTTP 200）返回 `{ ok: true, errors, warnings, script }`，其中 `script` 是套用 `prepareScript` 自动修复后的文档；校验失败返回 HTTP 400 `{ ok: false, errors, warnings }`（**不含** `script` 字段）。该接口同样不受限流桶限制、不做 TTS/AI 调用。

## API 一览

| 方法 | 端点 | 说明 |
| --- | --- | --- |
| `GET` | `/api/v1/health` | `service: "notes-theater-host"`、站点、ffmpeg、浏览器、LLM/TTS、队列；无需鉴权。仅当服务端配置了 API key **且**本次请求带有效 Bearer（`authed === true`）时才返回 `site.dir` 与 ffmpeg/browser 详细路径；否则 `site.dir` 与二进制路径省略（`ffmpeg`/`browser` 只给 `{ available }`），`tts.baseUrl`（去 userinfo）只在未配置服务端 key 或 `authed` 时返回 |
| `GET` | `/api/v1/status` | 队列摘要 + 最近 50 个任务 + 产物数量 |
| `POST` | `/api/v1/generate` | 一句话/剧本生成视频；`wait:false` 返回 202（受滑动窗口限流保护，超限返回 429 + `Retry-After`） |
| `POST` | `/api/v1/render` | 与 generate 相同（语义上用于现成剧本；同受限流保护） |
| `POST` | `/api/v1/script/generate` | 只用 AI 写剧本并返回 JSON（不配音、不渲染；同受限流保护） |
| POST | `/api/v1/script/check` | 校验/修复 `ournotes.story-script/1` |
| GET | `/api/v1/tasks` | 最近任务列表 |
| GET | `/api/v1/tasks/:id` | 任务状态、阶段、进度、排队位置、结果 |
| GET | `/api/v1/tasks/:id/status` | 同上（别名） |
| POST | `/api/v1/tasks/:id/cancel` | 取消任务 |
| GET | `/api/v1/resources` | 站点目录：底本、舞台、音乐、音效、模型、动作、表情、音色名、人格名 |
| GET | `/api/v1/files?page=&limit=&sort=` | 分页列出 `paths.output` 中的 `.mp4` / `.json` |
| GET | `/api/v1/download/:filename` | 下载产物 |
| POST | `/api/v1/cleanup` | 立即清理超过 `queue.outputMaxAgeHours` 的产物 |
| GET | `/api/v1/cleanup/stats` | 清理策略与累计统计 |

### 请求字段（generate / render / script/generate）

`/api/v1/script/generate` 使用同一组 AI 字段（`prompt`、`base`、`language`、`mode`、`history`、`pipeline`、
`targetMinutes`、`maxLines`），但不接受 `script`、`tts`、`wait` 与队列字段。

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `prompt` | string | 场景/剧情要求；与 `script` 二选一 |
| `script` | object | 完整的 `ournotes.story-script/1`；优先于 `prompt` |
| `base` | string | 底本 manifest，如 `stories/10002.json`；默认 `story.base` 或站点第一篇 Normal |
| `language` | string | `ja` / `en` / `zh-Hant` / `zh-Hans` / `ko` |
| `mode` | string | `story`（默认）或 `chat`；`chat` 始终走 single、目标时长最多 1.5 分钟，并在提示词里带上最近对话 |
| `history` | array | `[{role, content}]`，请求规范化保留最近 12 条（每条截到 2000 字）；提示词层实际注入 quick-cast 最近 4 条、写本提示词最近 6 条 |
| `pipeline` | string | `single` / `staged` / `hybrid` / `agent`，覆盖本次任务的 `llm.pipeline`；`chat` 模式强制 `single` |
| `directorReview` | boolean | 可选：覆盖 `llm.directorReview`（默认 `false`；开启时在分镜/配音导演后追加演技终审与微调补丁，并在有补丁时重跑校验修复） |
| `maxToolTurns` / `agentMaxSteps` | number | 可选请求级字段：传入 Phase 1 探索轮数上限（内部 `Math.min(4, Math.max(2, round(...)))` 成本护栏夹紧到 `2..4`，即最多 3 轮工具调用 + 最后一轮强制 `llm.json` 总结禁用工具；配 `10` 或 `32` 也最多跑 4 轮） |
| `title` | string | 标题；留空由 AI 取 |
| `targetMinutes` | number | 目标时长，默认 `story.targetMinutes` |
| `maxLines` | number | 台词条数上限，默认 `story.maxLines` |
| `tts` | boolean | 本条任务是否配音，默认 `true` |
| `wait` | boolean | 默认 `true` 同步等待；`false` 立即返回 202 |
| `timeout` | number | 同步等待上限（毫秒），含排队；到点取消任务 |
| `priority` | number | 队列优先级，越大越先执行 |
| `userId` | string | 仅用于日志/公平性观测 |

## 配置

完整注释见 [config.example.yaml](../config.example.yaml)。要点：

| 配置 | 说明 |
| --- | --- |
| `paths.site` | 可选：nnnotes 产品站点目录（`nnnotes.product/1`）；留空且 `siteFormat` 也留空时自动启用云端运行时 |
| `paths.siteFormat` | 可选：本地 bdon 站点格式目录（`ournotes.story-manifest/2`）；留空时自动在 `paths.cache/cloud-site` 初始化云端运行时并按需拉取资源 |
| `paths.output` / `paths.cache` | 成片、故事 JSON、TTS 缓存、RAG 向量缓存与云端底座（`paths.cache/cloud-site`） |
| `assets.cloudOnly` | `true` = 严格纯云端隔离模式，强制忽略本地 `paths.site` / `paths.siteFormat`（env: `OURNOTES_ASSETS_CLOUD_ONLY`） |
| `bgm.enabled` / `bgm.volume` | BGM 总线开关与增益 `0.0..1.0`（官方默认 `0.7`；env: `OURNOTES_BGM_ENABLED` / `OURNOTES_BGM_VOLUME`） |
| `story.base` / `story.language` | 默认底本与语言；留空自动选择（云端模式默认种子底本 `10610`、语言 `zh-Hans`） |
| `story.cast` | 模型 id、`character` 或显示名列表（**不支持乐队名直接筛选**）。**只在 `paths.site` 产品站点模式（`StoryCatalog`）过滤候选模型**；默认云端模式和 `paths.siteFormat` 模式（`SiteFormatCatalog`）不接收 `story.cast`，但提示词仍会打印“`story.cast` 已限定可用角色”一句（已知代码/提示不一致，见最终报告问题清单） |
| `story.maxOnStage` | 同台人数上限：3（默认，官方群像 `far-left/center/far-right` + `camera: near` 1.2×，近景仅单人 `close`）或 2（严格两人 `left/right` + `middle`，第三人换组进出） |
| `story.personaDirs` | 角色卡目录（省略或 `null` = 自动发现仓库内置 `personas/` 共 29 份 Our Notes 角色卡；显式数组**整体替换**自动发现列表，用 `[auto, /custom]` 或 `[personas, /custom]` 叠加内置；YAML `[]` 或 env `OURNOTES_STORY_PERSONA_DIRS=none`/`off`/`[]` 禁用；env 逗号分隔路径，不经过 YAML 解析） |
| `story.personas` | 单条人格覆盖；与目录里的角色卡同名时覆盖它 |
| `llm.pipeline` | `staged`（默认）、`single`（一次写整本）或 `hybrid` / `agent`（**当前生产走同一管线** `generateUnifiedExplore`：Phase 1 三个只读工具探索 + staged 后续，二者仅结果元数据 `pipeline` 名不同；env: `OURNOTES_LLM_PIPELINE`） |
| `llm.fallbackModels` | 全局备用模型数组（默认 `[]`）：按顺序接在阶段链尾部跨模型回退；**仅 `config.yaml`，无 env**。详见下方 [LLM 路由与模型回退](#llm-路由与模型回退) |
| `llm.modelExtraBody` | 按模型名注入额外请求字段的对象（默认 `{}`）：键为模型名，值为浅合并进请求体的对象（`reasoning_effort` 需写蛇形键）；**仅 `config.yaml`，无 env** |
| `llm.stageModels` | 按阶段键覆盖模型/采样/回退/extraBody 的对象（默认 `{}`）：支持精确阶段键、去 `agent-`/`-retry`/`-repair` 基名与 `"*"` 兜底（命中即返回、不合并）；**仅 `config.yaml`，无 env** |
| `llm.retries` / `llm.timeoutMs` / `llm.maxTokens` / `llm.temperature` | 单模型重试次数（默认 `2`，`0..8`，总尝试 `retries+1`）、超时 ms（默认 `120000`，最小 `1000`）、最大输出 token（默认 `8192`，最小 `256`）、默认温度（默认 `0.85`，配置夹 `0..2`；调用方显式传的 `opts.temperature` 会覆盖阶段与全局温度） |
| `llm.concurrency` | LLM 并发槽位上限（默认 `2`，最小 `1`，FIFO 等待；env: `OURNOTES_LLM_CONCURRENCY`）。一次逻辑 `chat`（含其内部单模型重试与跨模型回退）全程只占 1 个槽 |
| `llm.agentMaxSteps` / `llm.agentFallbackToStaged` | `agentMaxSteps`：Phase 1 探索轮数配置（env `OURNOTES_LLM_AGENT_MAX_STEPS`，config 夹 `4..32` 默认 `10`，但 Phase 1 内部硬夹 `2..4`，正常配置实际最多 4 轮、最后一轮强制总结无工具）。`agentFallbackToStaged`（默认 `true`，无 env）：**只在 Phase 1 探索失败**时退回不带探索简报的 staged 继续生成；设 `false` 直接抛错。不管后续台词/分镜失败（那些走 `repairRounds` 与分镜降级） |
| `llm.polishDialogue` / `llm.directorReview` / `llm.condenseDialogue` | 对白润色开关（默认 `true`，env `OURNOTES_LLM_POLISH_DIALOGUE`）、导演终审补丁开关（默认 **`false`**，env `OURNOTES_LLM_DIRECTOR_REVIEW`，也可请求级 `directorReview` 开启）、过长台词精简开关（默认 `true`，无 env） |
| `llm.voiceDirection` | 配音导演开关（默认 `true`，无 env）：为台词分配行级 `emotion` / `ttsCaption` / `ttsSpeed` / `specialScene` 等；`false` 时跳过配音导演阶段。注意：staged 的 `validateAndFixStory(fix: true)` 在校验循环里无论配音导演成功/开启与否都会跑 |
| `llm.rag.*` | 自适应语义检索（默认 `qwen3-embedding-8b` + `qwen3-reranker-8b` 双阶段 RRF 重排 + 词法降级，索引官方剧情、演出分镜范例与内置人设；`rag.apiKeyEnv` 为空时继承 LLM key） |
| `llm.directorPlan` | 仅 `single`：先让 AI 写分镜计划再写完整剧本（默认 `false`，无 env） |
| `llm.translateForTts` | TTS 前把非目标语言台词翻译到目标语言的开关（默认 `true`，env: `OURNOTES_LLM_TRANSLATE`）。**在 `llm` 节下**（`tts.translateForTts` 不是合法 YAML 键，会报 unknown setting；日志提示也已统一为 `llm.translateForTts`） |
| `llm.reasoningEffort` | 全局思考强度（默认 `""` 不传）：config 只接受 `minimal`/`low`/`medium`/`high`（`max` 会被 warning 清空），env `OURNOTES_LLM_REASONING_EFFORT`。阶段级 `stageModels.*.reasoningEffort` 额外允许 `"max"`，优先级与抑制方法见下节 |
| `llm.*` | OpenAI 兼容端点（`baseUrl` 默认 `https://api.openai.com/v1`）、模型（`model` 默认 `gpt-4.1-mini`；`LLMClient.available` 要求 `llm.enabled && llm.model` 非空，即使配了 `stageModels` 也不能省掉全局 `model`）；`apiKeyEnv` 只给环境变量名（默认 `OURNOTES_LLM_API_KEY`，可用 env `OURNOTES_LLM_API_KEY_ENV` 改这个变量名） |
| `tts.defaultVoice` | 没有单独音色的角色使用的参考音频：`refAudioPath` / `promptText` / `promptLang` |
| `tts.voicesFile` | 角色音色表文件（本项目自己的格式，模板见 `voices.example.yaml`）；路径相对仓库根目录 |
| `tts.voices` | 内联音色条目；与 `voicesFile` 同名时按字段覆盖、`aliases` 合并 |
| `tts.*` | provider（`gpt-sovits` / `irodori`）、端点、语言、语速/采样参数、`fragmentInterval`、并发、重试、失败策略 |
| `tts.irodori` | Irodori 推理默认值（model / numSteps / cfg / chunking / seed / 默认 LoRA / caption / emotionLabels） |
| `tts.required` | `true` = 任一句合成失败或非日文跳过就让任务抛错失败（没有 `tts` 结果报告）；`false`（默认）= 失败/缺参考静音、未匹配落默认音色、非日文跳过，并把计数与角色名写进 **API 结果的 `tts` 报告对象**（`silentLines`/`failedLines`/`nonJapaneseLines`/`fallbackLines` 与对应 `*Speakers`）和 warn 日志，**不会写进顶层 job `warnings`**。详见 [TTS 文档](tts.md) |
| `tts.emotion` | `enabled`（默认 `false`）只控制“无 AI 标签时是否额外调 LLM 判别情绪”；剧本自带的 `emotion` 标签**始终**参与音色/预设匹配。`irodori.emotionLabels` 非空会自动打开该开关。详见 [TTS 文档](tts.md) |
| `video.*` | `width`/`height`（默认 `1300x600`，env `OURNOTES_VIDEO_WIDTH`/`OURNOTES_VIDEO_HEIGHT`，范围 320..7680 / 180..4320）、`fps`（默认 `30`，夹 `1..30`，env `OURNOTES_VIDEO_FPS`）、`codec`（`h264`/`hevc`，默认 `h264`，非法值 warning 回 `h264`，env `OURNOTES_VIDEO_CODEC`）、`crf`（默认 `20`，夹 `0..51`，env `OURNOTES_VIDEO_CRF`）、`encoder`（默认 `auto`；config 不做枚举校验直接透传，env `OURNOTES_FFMPEG_ENCODER` 或 `OURNOTES_VIDEO_ENCODER`）、`useRustExporter`（默认 `true`，env `OURNOTES_USE_RUST_EXPORTER`）、`captureMode`（`auto`/`webcodecs`/`pipe`，默认 `auto`，非法值 warning 回 `auto`，env `OURNOTES_CAPTURE_MODE`）、`audioBitrate`（默认 `192k`）、`maxDurationSec`（默认 `600`，夹 `1..3600` 秒；若剧情尚未结束就触到 `maxFrames` 上限被截断，结果 JSON 与 `<jobId>.story.json` 会带 `truncatedByMaxFrames: true` 和 `maxDurationSec`，并向 `warnings` 与宿主日志写入明确截断提示，HTTP 成功状态不变）、`audioSampleRate`（默认 `48000`，最小 `8000`，控制混音 WAV 采样率）、`watermark`（非空时禁用 WebCodecs 与 Rust WS/HTTP 原始帧管道，强制走 JPEG/image2pipe 慢路径加印水印）。GPU YUV 快速路径要求整数尺寸且 `width % 4 === 0 && height % 2 === 0`（`1300x600`、`1920x886` 均满足；config 只提示奇数宽高，不满足该条件会回退非 GPU-YUV 采集）。env 真值统一约定（`host/util/envBool.js` 共享 `parseEnvBool`）：`OURNOTES_USE_RUST_EXPORTER` 在 `config.js` 与运行时 `rustExporter.js` 完全一致——`0/false/no/off`（去空白、忽略大小写）判关，`1/true/yes/on`（及其他非假值字符串）判开 |
| `render.*` | `preset`（`standard` 1300×600 / `best` 1920×886，env `OURNOTES_RENDER_PRESET`）、`chrome`（env `OURNOTES_CHROME`）、`gpu`（默认 `false`，env `OURNOTES_RENDER_GPU`；Linux `intel`/`nvidia` GPU profile 自动设为 `true`；Linux 下 `gpu` 为 `true` 且 `chromeArgs` 为空且未显式设 `OURNOTES_CHROME_ARGS` 时自动补默认 ANGLE/Vulkan 参数，非 Linux 不会自动开或补参数）、`chromeArgs`（数组；env `OURNOTES_CHROME_ARGS` 按空白拆分**整体替换**数组）、`core`/`motionsync`（env `OURNOTES_CORE` 等）、`taskTimeoutMs`（默认 `1800000`）、`settleFrames`（默认 `0`） |
| `queue.*` | `concurrency`（默认 `1`，env `OURNOTES_QUEUE_CONCURRENCY`）、`maxSize`（默认 `20`）、`taskTimeoutMs`（默认 `3600000`）、`outputMaxAgeHours`（默认 `24`） |
| `security.apiKeyEnv` / `allowPrivateServiceEndpoints` | `apiKeyEnv` 默认 `OURNOTES_API_KEY`（无改此名的 env；该环境变量非空时 API 需要 `Authorization: Bearer <值>`）；`allowPrivateServiceEndpoints`（env: `OURNOTES_ALLOW_PRIVATE_SERVICE_ENDPOINTS`）控制是否允许内网/本机 LLM/RAG/TTS 端点（代码默认 `false`；若不开，默认 `tts.baseUrl: http://127.0.0.1:9880` 本身就会产生 `tts.baseUrl` 校验 error） |
| `server.cors` / `server.corsOrigins` | 打开 CORS 并给出精确来源白名单；不使用 `*` |
| `server.rateLimitWindowMs` / `server.rateLimitMax` | 单 IP 滑动窗口限流（默认 `60000` ms 内最多 `60` 次，env: `OURNOTES_RATE_LIMIT_WINDOW_MS` / `OURNOTES_RATE_LIMIT_MAX`；`0` 关闭），作用于 `/generate`、`/render`、`/script/generate`，超限返回 HTTP 429 `rate_limited` + `Retry-After` 头 |

### 密钥

**配置文件里没有直接填写密钥值的字段。** 宿主只按 `*apiKeyEnv` 指定的环境变量名读取 `process.env`：

- LLM 密钥：`llm.apiKeyEnv` 默认 `"OURNOTES_LLM_API_KEY"`，因此默认读环境变量 `OURNOTES_LLM_API_KEY`（可用环境变量 `OURNOTES_LLM_API_KEY_ENV` 改 `llm.apiKeyEnv` 指向的变量名）。RAG 的 `apiKeyEnv` 留空时继承 LLM 密钥，RAG rerank 的 `apiKeyEnv` 规则同理。
- API 访问令牌：`security.apiKeyEnv` 默认 `"OURNOTES_API_KEY"`，因此默认读环境变量 `OURNOTES_API_KEY`。
- TTS 密钥：`tts.apiKeyEnv` **默认是空串 `""`（默认不带 TTS 密钥）**！只设 `OURNOTES_TTS_API_KEY=xxx` 而不把 `tts.apiKeyEnv` 设为 `"OURNOTES_TTS_API_KEY"`（或设环境变量 `OURNOTES_TTS_API_KEY_ENV=OURNOTES_TTS_API_KEY`）**完全不会发送任何 Authorization 头**。也可把 `tts.apiKeyEnv` 指向任意你自己的环境变量名。

这些密钥值不会出现在 `/health`（只返回布尔 `key: true/false`）、配置打印或剧本 JSON 中；`server.js` 的 HTTP 错误响应与 `redactingLogger` 会对已知密钥值、URL userinfo、Bearer token 做脱敏（500 非 HttpError 统一返回 `"internal server error"`）。但仍需注意两处日志边界：
- `llm` 启动 info 日志会原样打印 `llm.baseUrl`（未剥离 userinfo），**不要把用户名密码嵌进 URL**，请用 `apiKeyEnv`；
- LLM 跨模型回退的 warn 日志包含上游错误体前 300 字符（`e.message`），上游网关若把敏感内容写进错误消息体，可能原样进入宿主 stdout 日志。

密钥读取补充：写进 `<仓库根>/.env` 的 `OURNOTES_LLM_API_KEY` 会由上述裸机入口在 `loadConfig` 前自动加载进 `process.env`（见[安装与启动](#安装与启动)）；如果 OS 环境已经存在同名 `OURNOTES_LLM_API_KEY`，则以 OS 环境的值为准（`.env` 不覆盖）。

### LLM 路由与模型回退

本节精确对应 `host/ai/llm.js` 与 `host/config.js` 的行为。三个新配置 `llm.fallbackModels`（默认 `[]`）、`llm.modelExtraBody`（默认 `{}`）、`llm.stageModels`（默认 `{}`）**均没有环境变量映射**，只能写在 `config.yaml`（Docker 需挂载 `config.yaml`，见前文）。其中 `stageModels` 与 `modelExtraBody` 的模型名/阶段名键不会触发 `unknown setting` 警告，但 `stageModels` 每个条目内部的子字段只接受：`model`、`fallbackModels`、`extraBody`、`maxTokens`、`temperature`、`reasoningEffort`（写 `baseUrl`、`apiKey`、`reasoning_effort` 等其它键会报 `unknown setting` warning 并被丢弃）。

配置示例：

```yaml
llm:
  baseUrl: https://api.example.com/v1   # 所有主模型与备用模型共用同一个 baseUrl 与 apiKey
  model: primary-chat                   # 全局主模型；LLMClient.available 要求它非空
  apiKeyEnv: OURNOTES_LLM_API_KEY
  reasoningEffort: medium               # 全局默认 reasoning_effort（只收 minimal/low/medium/high）
  fallbackModels: [fallback-a, fallback-b]
  modelExtraBody:
    primary-chat:
      thinking: { type: disabled }      # 原样透传给网关的顶层字段（不能是 model/messages/temperature/max_tokens/stream）
      reasoning_effort: low             # 蛇形键！写 camelCase reasoningEffort 只会原样透传、不参与优先级
    fallback-a:
      chat_template_kwargs: { enable_thinking: false }
  stageModels:
    "*":
      model: cheap-fast-model           # 未匹配到精确/基名阶段的调用走这里；空 {} 也会挡住 "*"
      maxTokens: 8192
    cast:
      model: cast-model
      fallbackModels: [cast-backup]     # 该阶段链：[cast-model, cast-backup, ...全局 fallbackModels]，不含 llm.model
      reasoningEffort: high             # 阶段级允许 max；空串/null 在 config 规范化时被忽略（不会清全局 effort）
    storyboard:
      maxTokens: 16384                  # 只写 maxTokens 时 model 省略 → 该阶段链首为全局 llm.model
      extraBody:
        reasoning_effort: ""            # 在 extraBody 里写空串/null 可抑制（删除）该阶段的 reasoning_effort 请求字段
```

#### 1. 模型链构造（`chainFor`）

`stage = opts.stage ?? opts.label`（没有传 `stage` 时退回调用标签 `label`）。`stageOverride(stage)` 按以下顺序找第一个命中的条目，**命中即返回该对象本身，绝不与 `*` 或其它条目合并**：

1. 精确键 `map[stage]`（用 `Object.hasOwn` 判断）；
2. 若 `stage` 以 `agent-` 开头或以 `-retry` / `-repair` 结尾：执行一次 `key.replace(/^agent-/, "").replace(/-(?:retry|repair)$/, "")` 得到 `base`（只跑一遍正则），`base !== key` 时查 `map[base]`；
3. 兜底 `map["*"]`。

因此模型链是：

```
chain = dedupeNonEmpty([
  stageOverride.model || config.llm.model,
  ...(stageOverride.fallbackModels || []),
  ...(config.llm.fallbackModels || []),
])
```

重要推论：
- 若阶段写了 `override.model`，**全局 `llm.model` 不再出现在该阶段链里**（除非把它显式写进该阶段或全局 `fallbackModels`）；但**全局 `llm.fallbackModels` 永远接在阶段 `fallbackModels` 之后**——阶段写 `fallbackModels: []` 清不掉全局回退（不想追加全局回退只能靠 `*` 或精确阶段的模型列表自行覆盖全局需求，目前代码无“关闭全局回退”开关）。
- 若阶段只配 `{ maxTokens: 16384 }` 没写 `model`，链首就是全局 `config.llm.model`，其后是全局 `fallbackModels`（阶段没写 `fallbackModels` 时）。
- 所有模型共用同一个 `llm.baseUrl` 与 `llm.apiKey`（同一个 OpenAI 兼容网关）。不同上游请用网关路由模型名区分。`baseUrl` 拼接规则：去掉尾部 `/` 后，以 `/chat/completions` 或 `/responses` 结尾原样用，以 `/v<数字>` 结尾补 `/chat/completions`，其它补 `/v1/chat/completions`（客户端请求/响应格式均为 Chat Completions，请使用兼容该格式的端点）。
- 规范化细节（非法项进 `issues.errors` 并跳过/回退）：`fallbackModels` 非数组报错；非字符串或空项报错丢弃并去重保序。`stageModels` entry 非对象报错跳过；`model` 空串/`null` 忽略，非字符串报错；`fallbackModels` 非数组报错；`extraBody` 须对象（`null` 忽略，浅拷贝，不能靠 `{}` 清空模型级 `modelExtraBody` 里的键）；`maxTokens` 须 `>=256`（四舍五入，数字字符串可转）；`temperature` 用 `Number()` 转换并夹 `[0,2]`（注意 **`null` 会变 `0`、`true` 会变 `1`**，别写 null）；`reasoningEffort` 允许 `minimal|low|medium|high|max`（非法只 warning 丢弃，空串/`null` 忽略）。一个条目若所有子字段都没通过/被省略而剩 `{}`，它依然会作为精确命中项挡住 `"*"`。

#### 2. 生产实际用到的阶段键（`stageModels` 键名参考）

| 管线/环节 | `stage` 值（精确键） | 基名/映射说明与注意 |
| --- | --- | --- |
| Phase 1 探索（`hybrid`/`agent` 及显式探索） | `hybrid-explore` | 原生工具调用与最后强制总结都标 `"hybrid-explore"`，调用方固定 `opts.temperature: 0.3` |
| 快速选角（池大时 fast cast / `single` 首轮选角） | `quick-cast` | 精确键；**不会**映射到 `cast` |
| staged / hybrid / agent 选角 | `cast` | `stageModels.cast` 命中；`cast-retry`（截断重试 label）去 `-retry` 后映射到 `cast` |
| staged / hybrid / agent 台词 | `dialogue`、`dialogue-expand`、`dialogue-expand-2`、`dialogue-polish`、`dialogue-persona-critic` | 都不去 `-expand`/`-polish` 后缀：只有精确键或 `dialogue-repair`（去 `-repair` → `dialogue`）归 `dialogue`；`dialogue-retry` → `dialogue`，但 `dialogue-repair-retry` 只剥一次得 `dialogue-repair`（**不会**归到 `dialogue`）。`dialogue-polish` 调用方固定温度 `0.35`、`dialogue-persona-critic` 固定 `0.3` |
| 配音导演 | `voice-direction` | 仅在生产配音导演及测试工具入口使用 |
| 分镜与分镜修复 | `storyboard` | 分镜修复 `llm.json` 显式传 `{ stage: "storyboard" }`，截断 `ask` 重试 label 为 `storyboard-retry` → 去 `-retry` 也得 `storyboard`；因此 **`stageModels["storyboard-repair"]` 不会命中生产分镜修复**，配 `storyboard` 即可同时覆盖 |
| 导演终审 | `director-review` | 仅 `llm.directorReview: true` 或请求 `directorReview: true` 时运行 |
| `single` / `chat` | `quick-cast`、`plan`（`directorPlan` 开时）、`story`（首轮）、`repair`（第 2 轮起的 label 就叫 `"repair"`） | **`repair` 不会映射到 `story`**；`story-retry` → `story` |
| TTS 辅助 | `tts-translate`、`tts-emotion` | 调用方分别固定温度 `0.25`、`0.2`；`model`/`maxTokens`/`extraBody`/`reasoningEffort` 生效，`temperature` 被覆盖 |
| 测试专用 14 工具循环 | `agent-step-N` / `agent-react-N` / `agent-condense` / `agent-voice-direction` | 只出现在 `runAgenticStoryGeneration`（生产不调用，仅测试 import）；`agent-react-N` 剥 `agent-` 后为 `react-N` |

**为什么某些阶段的 `temperature` 配了不生效**：客户端优先级是 `opts.temperature ?? stage.temperature ?? config.temperature`（`LLMClient` 内不再 clamp），所以凡调用方硬编码了 `opts.temperature` 的阶段——`dialogue-polish`（0.35）、`dialogue-persona-critic`（0.3）、`hybrid-explore`（0.3）、`tts-translate`（0.25）、`tts-emotion`（0.2）——你在 `stageModels` 里写的 `temperature` 都会被 `opts.temperature` 压过。

#### 3. 单模型重试（`_chatWithModel`）

对链上的**当前一个模型**，总尝试次数 = `max(0, retries) + 1`（`retries` 取 `opts.retries ?? config.llm.retries`，config 默认 `2`、范围 `0..8`）：
- 只有标记为 `retryable` 的 `LLMError` 才重试；非 `LLMError` 或 `!retryable` 立即抛到外层跨模型回退逻辑。`retryable` 的情况包括：网络错误/连接中断、请求超时（`timeoutMs` 默认 120000 ms，计时器同时覆盖 `fetch` 与响应体 `text()` 读取）、HTTP `408` / `409` / `429` / `>=500`（工具不支持除外）、HTTP 200 但返回非 JSON、`finish_reason === "length"`（回答截断）、以及返回 `content` trim 后为空且无有效 `toolCalls`。
- 带 `tools` 的请求若返回 HTTP `400` / `404` / `422` / `501` 且响应体命中 `/tool|function_call|tool_choice|not support|unsupported|unrecognized|unknown field|invalid.*tool/i`，标记 `toolCallingUnsupported: true`、`retryable: false`。
- 退避间隔：`min(8000, 700 * 2^(attempt-1))` ms（即 700 / 1400 / 2800 / 5600 / 8000 ms，可被 `AbortSignal` 中断）。
- 每次重试（不仅是截断）都会把本次 `maxTokens` 放大为 `min(131072, round(baseMaxTokens * (1 + attempt * 0.5)))`；`baseMaxTokens` 本身按 `max(256, opts.maxTokens ?? stage.maxTokens ?? config.maxTokens ?? 8192)` 取（base 本身无 131072 封顶，重试公式封顶 131072）。切换到下一个备用模型时重新从 `attempt = 0` 和它的 base `maxTokens` 开始。

#### 4. 跨模型回退（`_chat`）与禁回退条件

`_chat` 在整个调用期间（含当前模型的所有重试和后续备用模型的尝试）**只占 1 个并发槽**（`llm.concurrency`）。当前模型重试耗尽或不可重试而抛错时，按 `chain` 顺序尝试下一个模型；链尾也失败则抛最后一次错误。单次 `_chat` 内失败后不会回头重试链首（但 `json()` 的 rf 降级重跑或上层 `ask`/修复轮重新调 chat 时会从 `chain[0]` 重新走）。

以下失败**不会**切到下一个备用模型，直接抛出：
- 调用方主动 `abort`（信号取消）；
- HTTP **`401` / `403`**（鉴权错误视为网关/密钥级问题；若配了多个不同权限模型同网关也不会切）；
- `toolCallingUnsupported`（主模型不支持 native tools 时直接抛给上层改 ReAct 降级，**不会**尝试 `fallbackModels` 里可能支持 tools 的模型）；
- `opts.json === true`（`response_format: json_object` 请求）时链上**任何**模型返回 **HTTP `400` 或 `422`**（立即中止整条 rf 链，把控制权交给 `.json()` 的 `json:false` 重跑逻辑）。

其余失败（HTTP `404`、重试耗尽的 `429`/`5xx`/超时/截断/空内容/非 JSON，以及 `json: false` 模式下的 `400`/`422` 等）都会在还有下一个候选模型时切到下一个模型。链首模型本身的失败重试由 `_chatWithModel` 负责，跨模型回退不会原地重试链首。

#### 5. `.json()` 的 `response_format` 降级（`json()`）

`llm.json()` 先以 `json: true` 调用 `chat`（请求体加 `response_format: { type: "json_object" }`）。只有当这次 `chat` 最终抛出的 `LLMError` 满足 **`400 <= status < 500` 且 `status` 不在 `{401, 403, 404, 429}` 中**时（典型为 `400`/`422`，**也包括链耗尽后以 `408`/`409` 收尾的情况**），才会再发起一次 `json: false` 的 `chat`（不带 `response_format`，**从 `chain[0]` 重新跑整条链**，并重新获取并发槽；第二次再失败直接抛出）。

典型请求序列（主模型 `P`，备用 `B`）：
- `P` 对 `response_format` 返回 `400`，`json:false` 正常：序列是 `P(rf 400) → P(no-rf 200)`（`B` 根本不会被调用，因为 `P` 在 rf 失败后还没触发跨模型回退——`400` 属于 rf 禁回退状态，直接跳出 rf 链交给 `json()` 重跑）。
- `P` 在 rf 与 no-rf 下都 `400`，`B` 正常：序列是 `P(rf 400) → P(no-rf 400，400 非 rf 模式可回退) → B(no-rf 200)`。
- `P` 返回 `503`（rf 可回退），回退到 `B` 返回 `422`：rf 链执行 `P(rf 503) → B(rf 422)`，随后整链以 `json:false` 从链首重跑：`P(no-rf …) → B(no-rf …)`（若还有 `C`，`C` 从未在 rf 模式下被尝试过，且已知的 `P` 会先被再试一次）。
- `401` / `403` / `404` / `429`、超时（`status: null`）、网络错误、HTTP 200 非 JSON、空回答不会触发 `json:false` 整链重跑（它们先走单模型重试与跨模型回退，链耗尽后直接抛错）。
- 注意：如果你自己在 `extraBody` 里写了 `response_format`，`json:false` 重跑**不会删掉它**（`opts.json` 为 false 只是不再覆盖它），可能让“降级为不带 `response_format` 重试”失效。

#### 6. 请求体合并与 `reasoning_effort` 优先级

`extraBody` 合并：`byModel` 取 `config.llm.modelExtraBody[currentModel]`——按**当前正在尝试的那个模型名**查表，所以切到备用模型会自动换成备用模型的条目；`byStage` 取当前命中 `stageOverride(stage).extraBody`（对该阶段链上**所有**模型生效，包括来自全局 `fallbackModels` 的模型）。两者浅合并 `{ ...byModel, ...byStage }`（嵌套对象不做 deep merge，`byStage` 同名顶层键整体覆盖 `byModel`）。

请求体构造顺序：`{ ...extraBody, model, messages, temperature, max_tokens, stream: false }`：
- **`model`、`messages`、`temperature`、`max_tokens`、`stream` 这 5 个字段永远由客户端计算值覆盖**——写进 `extraBody` 不会生效（也不会告警），调温度请改顶层/stage/调用处，调输出上限请改 `maxTokens`；
- `response_format` 只在 `opts.json` 为真时由客户端写入覆盖，否则 `extraBody.response_format` 保留；
- `tools` 仅在实际传入 `tools` 时覆盖，`tool_choice` 仅在有 `tools` 且 `opts.toolChoice !== undefined` 时覆盖；
- 其余字段（如 `top_p`、`thinking`、`chat_template_kwargs`、`reasoning_effort` 等）原样透传。

`reasoning_effort` 四级优先级（从高到低）：
1. 调用方 `opts.reasoningEffort`（trim 后非空）；
2. 阶段配置 `stageModels.*.reasoningEffort`（trim 后非空）；
3. 合并后的 `extraBody` 中存在自有键 `reasoning_effort`（蛇形）：值 trim 后非空则写该原值；若为空串 `""` 或 `null`，则 **`delete body.reasoning_effort`**（这是阶段/模型想关闭全局 `llm.reasoningEffort` 的唯一配置方式；阶段里写 `reasoningEffort: ""` 会在 config 加载时被忽略，起不到清除作用）；
4. 全局 `llm.reasoningEffort`（trim 后非空时写入；为空则不传该字段）。

## 渲染管线

1. **AI 剧本**：
   - `staged`（默认）：
     ① 选角（`buildCastMessages`）：只给角色/舞台清单和用户要求，输出标题、开头一句话、小事件、2~3 名角色及各自作用与大纲；结果不可用时的 `fallbackCastPlan` **优先采用提示词明确点名的角色**（`extractPromptMentionedModels`，会排除“聊起/回想起某人”这类 `ABSENT_MENTION_PREFIX_RE` 非出场提及，并套用明确服装规则），不足目标人数时从可出演角色池补齐；同时 `applyDeterministicPlanLocks` 会把提示词明确点名的模型锁进 `plan.cast`（上限 `story.maxOnStage`，2~3 人，满员时替换未点名成员）。`personaParser` 用 `explicitAliases` 门控特殊别名表，避免队友别名污染 `p.aliases` 导致锁错人（见[导演脚本](story-director.md)）。
     ② 台词（`buildDialogueMessages`）：只带选中角色的核心人设段落、句式参考和大纲，用 `turns` 结构输出台词（一个角色一次发言为一个 turn，内部 1~6 条台词），看不到动作/镜头/BGM 清单；句数或总字数明显低于目标时长时自动请求补写（最多两次）。默认还会跑对白润色（`llm.polishDialogue: true`）与 `voiceDirection` 配音导演（`llm.voiceDirection: true`）。
     ③ 分镜（`buildStoryboardMessages`）：输入定稿台词、选中角色的动作/表情、舞台和 BGM，输出只引用 `line` id 的演出 beat。合并时台词逐字取第二轮，第三轮即使写了 `say`/`text` 也只取演出字段；合并器按 `directionBudgetFor` 的 **`motionMax` 行数预算**修剪过量动作行（`maxStatic` 只是提示词里的参考数字，合并器并不按静止句比例摘句）。
   - `hybrid` / `agent`：当前生产都调用 `generateUnifiedExplore` = `generateStaged({ explore: true, ... })`。Phase 1 `runPhase1Exploration` 只用 **3 个只读工具**（`lookup_character`、`search_official_corpus`、`search_assets`；不是 14 工具——14 工具的 `runAgenticStoryGeneration` 生产无调用、仅供测试 import），内部 `maxTurns` 硬夹 `2..4`（`llm.agentMaxSteps` 配 4~32 时正常就是 4 轮，最后一轮强制 `llm.json` 总结并禁用工具）。Phase 1 结果作为简报进入与 `staged` 相同的后续台词/分镜流程，`hybrid` 与 `agent` 仅结果元数据 `pipeline` 字段名不同。`llm.agentFallbackToStaged: true`（默认）只在 **Phase 1 探索失败**时记 stageWarning 并退回无探索简报的普通 `staged` 继续；设 `false` 则直接抛 `StoryWriterError`。后续台词/分镜失败不走这个开关，仍走 `repairRounds` 与分镜兜底。
   - `single`：一次输出整本 `ournotes.story-script/1`；角色池大于同台人数时先做 `resolveFastCast` 快速选角（简单 `name`/`character` 子串 `prompt.includes` 匹配，**不做** staged 的“非出场提及”排除，失败保留完整池），可选 `llm.directorPlan: true`（默认 `false`）先写短计划再写整本。请求 `mode: "chat"` 强制 `single` 且目标时长上限 1.5 分钟。
2. **校验与修复**：两条管线都经过 JSON 提取 → `parseScript`/`checkScript` 结构校验 → 已知问题 JSON Patch 自动修复 → 最多 `llm.repairRounds`（默认 `2`，`0..4`）轮定向修复。staged 的修复轮只重发分镜提示词（label `"storyboard-repair"` 但显式带 `stage: "storyboard"`），台词稿固定在上下文里；single 的修复轮在同一对话里追加上一轮输出与问题清单（label 为 `"repair"`）。
   - **分镜级 acting hygiene（仅 staged / hybrid / agent）**：staged 分镜候选通过基础检查后进入校验循环（分镜校验、`parseScript`/`checkScript` 无错、无 `speakerOffStage`/`onStageProblems`、句数 >=2，拿到配音导演结果后无论配音导演是否成功都会执行）调用 `validateAndFixStory(..., { fix: true })`（内部调 `repairActingHygieneInvariants` → `syncBeatEmotionContinuity` 与 `alignScriptTtsEmotionsAndCaptions`）。若开启 `llm.directorReview`（默认 `false`）且终审补丁有生效条数（`applied > 0`），会再跑一次 `postFix`。`single`、用户自带 `script`（`/generate` `/render` `/script/check` 走 `prepareScript`）以及只读 linter 都**不跑**这套 hygiene 自动改写。hygiene 的具体规则与**当前已知副作用**（淡出后插入 stop 拍破坏 `fade: out -> scene` 相邻判定导致双重 `FadeOut`、剧终淡出自伤 `unclosed_effect` 警告、听者点头跨场记忆过久、`emptyAction` 边缘）完整记录在[导演脚本 · 校验与自动修复](story-director.md#校验与自动修复)。
   - 分镜经修复仍不可用时，staged 退回「默认走位 + 无动作演出」的可用剧本而不是让整个任务失败；`normalization.actingFixes` 记录第一轮修复条数（fix 文本本身不塞进 `warnings`，`actingReport` 是修复后重新 lint 的结果）。站点格式与云端模式 AI 目录通过 `host/ai/catalogSelection.js` 在全量云端语义目录中按 CJK 二字切片 + 语义/情绪/乐队打分分类精选。选角轮声明 `tone`，分镜提示词要求 BGM 跟 `tone`；合并按分段同台人数归一化站位与镜头（2 人 `left`/`right`，3 人 `far-left`/`center`/`far-right` + `near` 1.2×，单人特写 `close`），并把换行比例调整到官方约 38% 两行（只移动现有标点后的换行位置）。
3. **TTS**：按台词逐句调用 GPT-SoVITS 或 Irodori（可并发、磁盘缓存、可重试、失败降级；GPT-SoVITS 配了 `gptWeightsPath`/`sovitsWeightsPath` 时强制串行切权重，Irodori 不降并发）。角色音色来自宿主自有配置 `tts.defaultVoice` / `tts.voices` / `tts.voicesFile`（结构为 `defaultVoice` + `voices`，不读取外部机器人配置文件）。
   - 语言与翻译：Irodori 目标语言恒为 `ja`（`tts.textLang` 不影响其目标语言）；GPT-SoVITS 目标语言取 `tts.textLang`（`auto` 用剧本语言，具体语言如 `ja` 则译到该语言）。`llm.translateForTts`（默认 `true`，env `OURNOTES_LLM_TRANSLATE`）为 `false` 时跳过 LLM 批量翻译（`label: "tts-translate"`，调用方固定温度 0.25），`ttsText` 非空的行视为可信文本直接跳过翻译。
   - Irodori 行级判定与纯标点转换：规范化文本（去白名单外 emoji、行内白名单 emoji 最多 2 个）在日文预检前执行；**纯标点/省略号/孤立促音行会被替换成带假名的拟声语气提示**（如 `"\u{1F62E}\u{200D}\u{1F4A8} ふぅ……"`）送去合成，不会因无假名被跳过。行级判定公式为 `japaneseLine = hasKana(synthText) || ((speaksJapanese || !!line.ttsText) && isJapaneseSpeechText(synthText))`，其中 `hasKana` 区间 `[\u3040-\u30ff\u31f0-\u31ff]` 含 `ー`/`・`/`ゔ`，`isJapaneseSpeechText` 接受假名或汉字 `[\u3400-\u9fff]`，`speaksJapanese = to === "ja" && (from === "ja" || translated)`。因此日文剧本（`from==="ja"`）里纯汉字无假名日文句（如「了解」）也会送合成。不满足 `japaneseLine` 的行在 `tts.required: true` 时直接抛错终止任务，`false` 时计 `nonJapaneseLines`/`nonJapaneseSpeakers` 并静音跳过。已知边界：LLM 翻译失败时 `translateLines` 返回原文但 `synthesizeStory` 仍置 `translated = true`，可能让无假名纯汉字中文句漏过预检（详见 [TTS 文档](tts.md) 与问题清单）。
   - 行级 `ttsCaption` 过滤：AI 产出的 `ttsCaption` 会做身份/音色词剥离与 120 字 / 4 分句上限，并在故事归一化、`normalizeVoiceDirection`、`alignScriptTtsEmotionsAndCaptions` 与 TTS 发送层（`VoiceBook.resolveFor` / `IrodoriClient.requestBody`）统一以 `{ requireKanaForCjk: true }` 过滤“含汉字但无假名”的 caption（`normalizeVoiceDirection` 丢弃时写 `warnings`：`code: "nonJapaneseTtsCaption"`；其余位置清空或 `delete` 不另加 warning）。`alignScriptTtsEmotionsAndCaptions` 的情绪冲突替换短语也全部是含假名的日文（如 `"自然で柔らかく"`、`"やや速めのテンポで"`）。被丢的行 caption 先回退到同样经过滤的情绪/角色 `caption` → 角色 `promptText` → `irodori.defaultCaption`；全空时 HTTP 请求体**省略 `irodori.caption` 键**（纯参考音模式）。不含汉字的纯英文与手写 `voices.yaml` 里带假名的日文 `caption` 仍保留（详见 [TTS 文档](tts.md#ttscaption-清洗与非日文过滤)）。
   - 情绪与音色锁：`tts.emotion.enabled` 只控制是否额外调 LLM 判别情绪（`label: "tts-emotion"`，温度 0.2）；只要 harness 已为**任意**行产出 `emotion` 或 `ttsCaption`（默认配音导演开启时几乎总是如此），就跳过 LLM 情绪判别，直接沿用各行 `b.emotion` 标签匹配角色 `emotions` 和全局 `presets`。GSV 下情绪条目 `refAudioPath` 覆盖基础参考音；Irodori 默认 `timbreLockMode: "normal"` 且非 `specialScene` 时**锁定基础参考音频**（情绪条目的 `refAudioPath`/`refAudioPaths` 不生效，但 `caption`/`speed`/`numSteps`/`loraAdapter`/`cfgScaleCaption`/`cfgScaleSpeaker` 生效），只有 `specialScene: true`（配额：台词数 >=7 时最多 `floor(n*0.15)` 句，<7 句时最多 1 句）或 `timbreLockMode: "off"` 才解锁情绪参考音。
   - 每句 WAV 被编译成 `story.sound` 产物，Talk 行写入 `VoiceIDs`；站点格式与云端路径写入 `VoiceIDs`/`voiceCues` 供页面解码波形给 MotionSync（MotionSync 读取的是混音前语音 PCM）。同时宿主会在 TTS 后用 Rust `computeLipSync({ path })` 预计算 60 Hz 语音包络（按 `path+mtime+size` 缓存、每 10 行让出一次事件循环），以 `{ values, frameMs, releaseStep, ... }` 按 `soundId` 一次随 `job.lipSyncTracks` 下发给页面：口型优先级为 **MotionSync > 预计算 60 Hz 包络（纯查表 `getOpenInfo`）> 文本定时伪口型（`airlipsync_voice`）**。产品站点仅在显式 `forceAirLipSync: true` 或该行无预计算包络时才写 `airlipsync_voice`（`IgnoreLipSync` 行永不写、无 `VoiceIDs`）；无 MotionSync 的站点格式路径用预计算包络替换旧的 40 ms 粗 RMS。API 结果的 `tts` 报告包含 `lines, voiced, voices, fallbackLines, silentLines, failedLines, nonJapaneseLines, thoughtSilentLines` 及对应 `*Speakers`（`tts.required: true` 中途失败时直接抛错、没有这份 `tts` 报告）。完整规则见 [TTS 配置与试音](tts.md)。
4. **并行预热、云端资产物化与编译**：
   - 在 AI 写本同时（用户自带 `script` 则在 `prepareScript` 通过后），`Pipeline` 并发启动 `renderer.warm()`：复用按 `(siteDir, core, motionsync, outputDir, useRustExporter !== false)` 池化的 `pageServer`（`/warm/<id>/{config.json,job}` 长轮询），预热浏览器的 key 还包含 `siteEngine`、`gpu`、输出尺寸与帧率、`captureMode`、`codec`，按对应引擎路径预热 `/site-engine/*` 或本地引擎模块、字体、WebGL2 上下文并无竞争执行 `probeWebCodecs()`。`pageServer` 对 warm 记录的 TTL 为 5 分钟（`WARM_TTL_MS`），注册新 warm 时清扫已过期且**没有活跃等待者**的孤儿 warm 记录（有活跃等待者的不扫）；取消或失败时联动 `AbortController` 回收未认领的预热浏览器。
   - 在云端模式或本地 `paths.siteFormat` 模式下，`synthesizeStory()` 与 `materializeSiteStoryAssets()`（`mapLimit(4)` 并发下载 + donor 清单缓存）并行执行，按剧本需求从 `storage.bdon.moe/moenotes` 与 `assets.bdon.moe` 补齐缺失的模型、舞台、BGM/SE、遮罩、后期滤镜、粒子特效、CG 与规则转场，再由 `buildSiteStory()` 编译成站点 manifest 与内容寻址的 `episode.json`（字体切换为 browser-font 模式，写入站点 `assets/*.json.gz` 并更新 `stories/<id>.json` 和 `stories.json`）。
     - **转场规则物化与缺失回退**：`extractRequestedAssets` 对 `fadeRule` / `transition` / `in` / `out` 字段中的值做规范化（`normalizeTransitionTarget`）：空值、精确小写 `"dissolve"` / `"fade"` 视为内建转场跳过；取最后一个 `/` 后的尾段，若匹配 `/^(?:adv_transition_)?(\d{4})$/i` 归一成单段 `adv_transition_XXXX`（**只认 4 位数字**，裸 `5`/`"5"` 不会补零成 `0005`；大小写 `dissolve` 写成 `"Dissolve"` 不会被过滤而会按原样当资源名查找）。donor 查找支持原键、尾段与补 `adv_transition_` 前缀及大小写不敏感匹配；`site-story` 打包池另给 `adv_transition_XXXX` 注册 4 位短数字别名。**注意导演 DSL 的 `fadeRule` 语法本身只接受 `"0001"`–`"0005"`**（`"0006"` 在目录 donor 里但会被 `parseScript` 报 `unknownFadeRule`，见[导演脚本](story-director.md#beat-一览)）。
     - 打包时仍缺失且 UI 里原本也没有的规则转场（`missingTransitions`）会被回退处理：`activeCmds` 中对应 `FadeIn`/`FadeOut` 行的 `TargetAssetName` 被原地置为 `""`，运行时回退到播放器 `_defaultTransitionAssetAddress`，避免 `UIError: transition ... not in the data` 中断渲染。此回退**完全静默**（不写 `checked.warnings`），且只检查 `transition` 条目本身是否存在——若缺的是规则贴图 metadata，或基础 `ui.json` 的 `transitions` 里也没有默认转场地址，运行时仍会报 `UIError`（见故障排除/问题清单）。
   - 在产品站点（`paths.site`）模式下，由 `Site.compose` 把剧本编译成底本的 `episode.json`/`story.json`，只替换故事、字体与 TTS 音轨；舞台、UI、着色器、BGM 仍来自底本站点。
   - 编译层（`compileScript`）将 `focus` 编译成 `Focus`、`track` 编译成 `Track`，`at: 0` 的 `actions` 编译成 Talk 前的 `Motion`/`Expression`/`LookTarget`（`MotionFadeIn: -1`；按 `SIDE = { 1: "L", 3: "L", 5: "C", 7: "R", 9: "R" }` 解析方向后缀），`at > 0` 的 `actions` 编译成 `Talk` 行的 `HostActions`（`MotionFadeIn: 0.15`），`fade`/`pause` 编译成 `FadeOut`/`FadeIn`/`Delay`。非 dissolve `scene` 切场与剧终时编译器 `closeSceneEffects` 会关闭它追踪到的 `activeFrame`/`activePostEffects`、DoF/Role/Tilt/亮度/CameraShake/Look/Angle/Still/Subtitles/TalkWindow 等（详见[导演脚本](story-director.md)）。云端 `FadeOut`/`FadeIn` 若 `TargetAssetName` 为空串会使用 `_defaultTransitionAssetAddress`。
5. **逐帧渲染与原生导出采集管线**：无头 Chrome 打开（或接管已预热）页面，剧情以固定 `1/30 s` 虚拟时钟推进（`autoplay` 按 `siteEngine` 设定，由步进驱动），渲染速度不影响成片时间轴；`scheduleSiteActions` 在按字数估算回退时长前剥离 `<[^>]*>` 富文本标签，`SiteRecordingAudio.decodeVoices` 以 6 并发预解码语音（宿主 `resolveCueFileOnHost` 为 8 并发）。`captureMode`（`auto`/`webcodecs`/`pipe`）与 `watermark` 共同决定采集路径：

   - **GPU YUV420 转换（`GpuYuv420Converter`）**：类构造函数默认 `pboCount = 3`（夹紧范围 `[2, 4]`），但渲染页三个采集入口（Rust WS 管道、HTTP 原始帧管道、WebCodecs）全部显式传 `{ pboCount: 4 }` 即 **4-slot PBO 环**。仅当尺寸满足整数且 `width % 4 === 0 && height % 2 === 0` 时启用（默认 `1300x600` 与 `best` `1920x886` 都满足）。格式由 `preferredRustPipeFormat({ encoder, gpu })` 决定：`intel|qsv|intellower|intellowpower|vaapi|amd|amf` 以及 `auto` + Linux GPU 输出半平面 **`NV12`**（Y 平面 + 交错 UV 平面），`libx264|libx265|cpu|software|nvidia|nvenc|videotoolbox|vt` 及非 Linux `auto` 输出平面 **`yuv420p`（I420）**；两者每帧字节数都是 `w * h * 1.5`。
     - **4-slot overlap 顺序**：正常进入 `enqueueAsync` 时先 `_renderSourceToPbo`（把当前画面渲染到打包目标并 `readPixels` 进该槽 PBO）→ 创建 `fenceSync` → **只调用一次 `gl.flush()`** → 槽位入队 `pending`；当 `pending.length >= pboCount` 时 shift 出最老槽执行 `_readSlot` 返回。稳态 `pending` 保持 `pboCount - 1`（3）个槽在飞：每次捕获完当前帧后立即去读一个更早提交、大概率已完成的旧槽，让 GPU 转当前帧与 CPU 等旧 fence/回读旧帧重叠（若进入时环已被塞满会防御性先回收最老槽；页面在 `pending.length + 1 >= pboCount` 时提前从池里 `acquireSingle()` 准备好 `reuse` 缓冲传给 `enqueueAsync`）。
     - **fence 轮询不刷 `gl.flush()`**：`_waitFence` 循环调用 `gl.clientWaitSync(sync, 0, 0)`（Chromium 要求 timeout 为 0）加 `fastYield` 轮询，**循环内绝不调 `gl.flush()`**——ANGLE-Vulkan 每次 flush 都会触发 `vkQueueSubmit`，在轮询中反复 flush 会饿死正在等的那个 fence（flush 已在 `fenceSync` 后做过一次）。
     - **共享 WebGL2 上下文转换与状态恢复**：优先 `tryCreateShared(gl, ...)` 复用主渲染 WebGL2 上下文（失败回退 `tryCreate` 独立上下文）：共享模式从默认 framebuffer（`bindFramebuffer(FRAMEBUFFER, null)`）用 `copyTexSubImage2D` 直接 GPU-to-GPU 拷到 `srcTex`（省去第二个 WebGL2 上下文与跨上下文同步），着色器 `uFlipY = 1`（`mapV(v) = 1 - v`）；独立上下文模式用 `texSubImage2D(canvas)` 且 `UNPACK_FLIP_Y_WEBGL = false`、`uFlipY = 0`。构造和每次 `_renderSourceToPbo`/`_readSlot` 都完整保存与恢复：FBO 绑定、`viewport`、当前 program、VAO、`activeTexture` 与 `TEXTURE_BINDING_2D`、`ARRAY_BUFFER`、`PIXEL_PACK_BUFFER` 绑定（恢复之前的绑定值而非盲置 null）、`PACK_ALIGNMENT`/`PACK_ROW_LENGTH`/`PACK_SKIP_PIXELS`/`PACK_SKIP_ROWS`、SCISSOR/BLEND/DEPTH/CULL/STENCIL 开关与 `COLOR_WRITEMASK`。
     - **`alpha: false` 的 `RGB8` 源纹理修复**：当渲染上下文属性 `ctxAttrs.alpha === false`（默认 framebuffer 有效格式为 `RGB8`）时，`srcTex` 使用 `internalformat = RGB8`、`format = RGB`（而非 `RGBA8`/`RGBA`），避免 WebGL2 对 RGB8 默认帧缓冲 `copyTexSubImage2D` 进 RGBA8 纹理报 `GL_INVALID_OPERATION (0x0502)` 导致黑帧；首次 copy 前先 drain 一次旧 `getError`，copy 后检查错误码，非 `NO_ERROR` 打 warn。
     - **着色器与色彩**：输出 BT.709 limited range（Y 16..235）。`srcTex` 设 `GL_LINEAR` 使色度采样函数在 2×2 块中心做一次纹理采样即可完成硬件 4-tap 盒式平均（色度采样次数减少 75%），Y 亮度仍在精确 texel 中心采样保持锐利。I420 有 `height % 4 === 0` 无分支 shader 与 `height % 4 === 2` 通用 shader（适配 `1920x886`），NV12 用专门的 `PACKED_FRAG_NV12`。
   - **`RawFramePipeSender`：严格 FIFO、帧回收守卫与批量打包**：
     - **严格 FIFO `sendChain`**：每个发送任务挂在 `this.sendChain.then(...)` 上并更新 `this.sendChain = sendTask`，保证后一批 `sendBatch` promise 一定在前一批 settle 后才发起（杜绝慢 `bridge.waitDrain` 或慢 HTTP 响应被后续 microtask 超车）。`maxInFlight`（页面两处 sender 均传 **`1`**）现在限制的是 `inFlightSends` 集合中**排队待发送的预拷贝批缓冲深度**（满时 `await Promise.race(inFlightSends)`），而不是并发网络请求数。任何错误锁存到 `this.pipelineError ??=`，后续排队回调检查 `disposed || pipelineError` 不再发送，但仍在 `.finally` 中释放持有的池缓冲。
     - **`lastFrame` 缓冲回收守卫**：`lastFrame` 是用于 `fastBufferEquals` 字节去重与静态复帧参照的最后唯一帧引用。批路径把 `f` 拷入批缓冲后，非 `lastFrame` 立即 `releaseSingle(f)`；是 `lastFrame` 则只清 `lastFrameInPending = false` 而不立即还池。无头 HTTP 单帧零拷贝路径若 `single === lastFrame` 则置 `lastFrameInPending = false, lastFrameInFlight = true`，等 `sendBatch` 的 `.finally` 再判断：只有它已不再是 `lastFrame` 时才 `releaseSingle(single)`。`pushFrame` 推入新唯一帧前也会检查 `!lastFrameInPending && !lastFrameInFlight` 才把旧 `lastFrame` 还池——彻底杜绝“仍被队列或异步发送引用的缓冲被池回收后改写内容”。`finish`/`dispose` 清空引用与 pending 并 `pool.dispose()`，`dispose` 会 `await Promise.allSettled(inFlightSends)`。
     - **字节去重与零负载复帧**：与 `lastFrame` 字节完全相等的帧立即还池并累加 `pendingRepeatCount` / `repeatedFrameCount`（达到 `RAW_REPEAT_FLUSH_THRESHOLD = 60` 自动冲刷）。`flushPendingRepeats` 先 `await this.flushPendingFrames()`，再在 `inFlightSends` 非空时 `await Promise.all([...this.inFlightSends])`（确保之前的真实帧已真正发出），然后再调 `sendRepeat(count)`——复帧指令绝不会超车它所复刻的真实帧。
     - **批大小与池容量**：`computeRawBatchFrames` 以目标 `8 MiB`（`RAW_CHUNK_TARGET_BYTES`）计算并夹紧 `1..4` 帧/批（`RAW_MAX_BATCH_FRAMES = 4`）：`1300x600`（每帧 `1,170,000` 字节）为 **4 帧/批**，`1920x886`（每帧 `2,551,680` 字节）为 **3 帧/批**。单帧池上限 `max(4, batchFrames + 3)`，批池上限 `maxInFlight + 1`。
     - **两条原始帧通道**：
       - **Rust WS 二进制桥**（`createRustWsPipeCapture`）：`headerBytes = 16`，批包 16 字节头写 `[streamId u32 LE = 2][kind u8 = KIND_PIPE_FRAME][flags u8 = 2（dedup）][reserved u16][u64 LE = 1]`。`sendBatch` 先 `await bridge.waitDrain(16 * 1024 * 1024)`（16 MiB WebSocket 背压）再 `bridge.sendBinary(payload)`；`sendRepeat` 发 16 字节零负载的 `KIND_REPEAT_FRAME` 包（`u64` 字段为复帧次数 `count`）。
       - **HTTP 原始帧管道**（`createRawHttpPipeCapture`）：`headerBytes = 0`，POST `/job/:id/rawframe`（`application/octet-stream`，attempts 3；宿主校验 body 长度是 `rawFrameBytes` 的整数倍否则 400）。**单帧无头零拷贝快速路径**：当冲刷 pending 时只剩 1 帧且 `headerBytes === 0`（例如推入重复帧前的提前冲刷或收尾尾批），直接把这个池化 `single` `Uint8Array` 传给 `sendBatch(single, 1)`，**不申请批缓冲、不做内存拷贝**。`sendRepeat` 走 POST `/frame-repeat` JSON `{ count }`。
   - **Rust `PipeSession::write_chunk_owned` 零拷贝与队列复用**（`native/ournotes-export-rs/`）：
     - WS 桥收到 `KIND_PIPE_FRAME` 调 `pipe.write_chunk_owned(bin, 16, Some(1), repeat, dedup)`（`repeat` 取桥包头 `offset_or_count.max(1)`）。对 `Yuv420p`/`Nv12` 校验 `(data.len() - 16) % frame_bytes == 0`（不整除直接返回 `Err`）；帧数 `n_frames = payload_len / frame_bytes`。随后把整个 `bin` 包进 `Arc<Vec<u8>>`，主循环只入队 `PipeBuf::Shared { data: Arc::clone(&shared), offset: 16 }`——`as_slice()` 是 `&data[offset..]` 连续多帧切片，writer 线程一次 `pipe.write_all(buf.as_slice())` 写进 ffmpeg stdin，**Rust 侧不逐帧拆分、不拷贝负载**，`self.frames += n_frames` 计数准确。
     - 最后一帧位置另以 `last_out_shared` 记录（`offset = data.len() - frame_bytes`），所以多帧批后的 `repeat_last_frame` 只重复最后一帧：若有 `last_out_shared` 直接 `Arc::clone` 切片入队 `count` 次（零 Vec 拷贝），否则回退 `last_out_frame` Vec 拷贝。
     - **有界背压与非阻塞回收**：有界队列 `QUEUED_FRAMES` 从 3 提至 **8**（`mpsc::sync_channel<PipeBuf>(8)`）；回收通道 `recycle_tx/rx` 为有界 `sync_channel<Vec<u8>>(10)`（`QUEUED_FRAMES + 2`），备用池 `spare` 容量上限也是 10。writer 写完后，Owned `Vec`（`v.clear()`）或 `Arc::try_unwrap` 成功（确认没有别处引用，仍在队列或 `last_out_shared` 里的缓冲绝不会被复用篡改）才 `recycle_tx.try_send(v)`，通道满立即丢弃（不阻塞 writer、不无限膨胀）。非 owned 的 `write_chunk`（HTTP `/rawframe` 路径）仍会把负载拷入池化回收 `Vec`；WebCodecs 或非 YUV 格式回退标准 `write_chunk`。
   - **捕获模式选择（`probeWebCodecs` + `createCapturePipeline`）与回退链**：
     - `captureMode: pipe` 或设置了非空 `video.watermark` → `useWebCodecs = false`（带水印时也不会走 Rust WS 或 HTTP raw 快路径，直接走 `createPipeCapture` JPEG 管道加印水印）。
     - `captureMode: auto` 下，若 GL renderer 是软件渲染（`swiftshader`/`llvmpipe`/`softpipe`），或 `isLinux && (!gpu || /nvidia/i.test(glRenderer))`，直接跳过 WebCodecs；其余探测 `VideoEncoder` `prefer-hardware` 支持（HEVC 先试 `hvc1`/`hev1` 再回退 AVC，H.264 试 `avc1` high/main/baseline；码率 `max(1.5Mbps, round(w*h*fps*0.18))`；2 帧 warmup + flush + 5 帧计时，`latencyMode: "realtime"`），要求无错误且出满 5 个 chunk，**且 5 帧耗时 `<= 250 ms`**（超了直接返回 false，不换其它 codec 再试）。
     - `captureMode: webcodecs`（显式指定）跳过 `auto` 的软件/Linux/NVIDIA 预筛与 250 ms 时限，但仍要求 `prefer-hardware` 支持且能出满 5 个 chunk，否则打 warn（文案说明回退到非 WebCodecs 帧管道 `rust-ws-pipe` / `raw-http-pipe` / JPEG `pipe`）并设 `useWebCodecs = false`。
     - `createCapturePipeline` 实际回退顺序：
       1. `probe.useWebCodecs` → 尝试 `createWebCodecsCapture`（内部用 I420 `GpuYuv420Converter` 池，`maxSinglePoolSize: 5`；背压用编码器 `dequeue` 事件 + 16 ms 超时兜底；产物为直出 MP4 chunk 经 `StreamingMp4Muxer` 或在 `useRustExporter` 开启时经 WS `KIND_WRITE_FILE_AT` 写入 Rust `File` sink；抛错则 warn 落下一级）；
       2. `video.useRustExporter !== false && !watermark && pipeVideoFile` → 尝试 `createRustWsPipeCapture`（失败 catch warn 落下一级）；
       3. `rawHttpPipe && !watermark`（`renderer.js` 在 `!watermark && isSupportedDimensions(w, h)` 时提供 `rawHttpPipe`）→ 尝试 `createRawHttpPipeCapture`；
       4. 兜底 `createPipeCapture`（JPEG / image2pipe 慢路径）。
     - 渲染完成后，`<paths.output>/<jobId>.mp4` 为成片，同时原子写入 `<paths.output>/<jobId>.timeline.json`（`{ version: 1, videoStart, commands: report.timeline || [] }`）。API 任务还会写 `<paths.output>/<jobId>.story.json`——注意它是导演脚本与任务信息包装（含 `script`、`warnings`、`tts` 等），**不是编译后的 `episode.json`，不含 `.commands`**（不能当 `audit:stories` 的 `--episode` 或带 `commands` 的 `--story`）。
   - **宿主内存与句柄释放**：
     - `pageServer.removeJob` 关闭该 job 的 `mp4Handle` 并把 `job.files` / `job.config` 置 `null`（即使外部调用方还持有 job 对象也不再钉住剧本缓冲）；`pageServer.close()` 对所有未移除 job 同样关闭句柄、置空 `files`/`config` 并清空 `jobs`/`warms` 映射，调用 `server.closeAllConnections()` 并 `Promise.allSettled` 等待关闭。HTTP server `keepAliveTimeout = 120000`（120 s）。
     - 宿主侧预解码 `createDecodePool`（ffmpeg `decodePcm`）并发从 4 降到 **2**（与页面语音解码 6 并发、宿主 cue 解析 8 并发区分开），编码完成后调用 `decodePool.clear()` 释放预解码 PCM；`decodePcm` 在 `byteOffset % 4 === 0` 且底层 ArrayBuffer 不过大时直接返回零拷贝 `Float32Array` 视图而不重新拷贝；`AssetStore.fromManifest` 构建完 store 后 `got.clear()` 释放临时下载 Map。
     - Chrome 启动参数（`BrowserPool`）：固定加 `--disable-default-apps`、`--disable-background-networking`、`--disable-component-update`、`--disk-cache-size=1048576`（1 MiB）、`--media-cache-size=1048576`（1 MiB）、`--disable-gpu-shader-disk-cache`；Linux 下 `/dev/shm` 总容量 `< 256 MiB`（或 `statfsSync` 异常）时自动加 `--disable-dev-shm-usage`（独立 `Browser.launch` 即 CLI `story-author` 预览用 512 MiB 阈值，阈值差异为已知小不一致）。CDP `Network` 域默认关闭，仅设 `OURNOTES_CDP_NETWORK=1` 开启（`scripts/lib/story-author/chrome.js` 直接读 env）。环境变量 `OURNOTES_KEEP_FRAMES` 用显式布尔解析（`parseEnvFlag`，默认 `false`）：`1/true/yes/on` 保留中间帧，`0/false/no/off`/空串或未设置都正常清理中间帧目录。
     - Rust 导出运行时的直接 env 开关：`OURNOTES_USE_RUST_NAPI`（trim 小写为 `0/false/no/off` 时不加载 NAPI addon，有 CLI 二进制走 CLI，否则回退 JS）、`OURNOTES_USE_RUST_BRIDGE`（精确 `"0"` 时在 `pageServer` 关闭 Rust WS 桥端点，回退 HTTP 原始帧）、`OURNOTES_RUST_NAPI_PATH`（自定义 `.node` 路径）与 `OURNOTES_RUST_EXPORTER_PATH`（自定义 CLI 二进制路径）。默认查找顺序 `target/release` → `target/debug`（NAPI 还查 `native/ournotes-export-rs/ournotes-export-napi.node`）。
6. **音频重建与混音（CRI BGM ducking、SE 总线、-1 dBFS 软限幅）**：
   - **先区分三条音频路径，不要混淆参数**：
     1. **剧情事件混音（HTTP `/api/v1/render`、`/generate` 唯一使用的成片混音路径）**：页面里的 `RecordingAudio extends SilentAudio` 不通过 WebAudio 实时放音，只按虚拟游戏时间记录 `play` / `stop` / `end` / `volume` 事件；渲染结束后由宿主 `mixAudio`（`host/render/audioMix.js`）按事件重建混音。**CRI BGM ducking、SE 总线 `0.80`、Voice 总线 `1.0` 与 `-1 dBFS` 软限幅都在这条路径上**，并且这条路径**不做口型包络调制**。
     2. **Rust `mix_audio_plan`**：用预存 ACF 常量 `ACF_GAIN_BGM = 0.75`、`ACF_GAIN_VOICE = 0.90`、`ACF_GAIN_SE = 0.80` 并带 lip-sync 包络的混音器，**生产 HTTP 渲染不调用它**（目前仅测试/工具函数引用）。不要把它的 `0.9` Voice 增益或口型包络当成导出混音参数。
     3. **浏览器 WebAudio 试听总线**（`src/engine/audio.js`）：实时播放用，其 `Se` 总线增益为 `1.0`、无 BGM ducking、无软限幅；本次导出混音参数不影响浏览器内实时试听。
   - **采样率与后端选择**：混音输出采样率为 `video.audioSampleRate`（默认 `48000`，最小 `8000`）立体声 WAV。当 `video.useRustExporter !== false` 且 Rust 导出可用、且所有 `play` cue 文件在宿主存在时，优先调 Rust `mix_recording_events`（NAPI async 或 CLI `mix-events`，底层同为 Rust `ournotes-audio` 的 `mix_recording_events`）；Rust 抛异常时 warn 回退 JS 混音。JS 路径用 ffmpeg `decodePcm` 并发 4 预解码唯一 cue（或用宿主 decodePool 的 `predecoded` PCM）后混音。解码格式：Rust 用 Symphonia（wav/pcm/mp3/ogg/vorbis/aac/isomp4/flac/adpcm）解码、失败回退外部 ffmpeg；站点与官方云端语音/BGM 是 `.m4a`（AAC）/WAV 等，**不含原生 CRI ADX/ACB/HCA 解复用**（Symphonia 的 adpcm feature 是普通 MS/IMA ADPCM，不是 CRI ADX；遇到 ADX 需先转码，靠 ffmpeg 回退也不解 ACB/HCA）。已知边缘：Rust 成功返回但 `mixedCount === 0` 时 `mixAudio` 直接返回 `null` 而不回退 JS。
   - **总线增益（JS 与 Rust 事件混音一致）**：
     - BGM：仅 `bgm.enabled !== false` 时混音，总线增益为 `bgm.volume`（夹紧 `0..1`，默认 `0.7`；`bgm.enabled: false` 时 BGM 增益为 0 且跳过该 BGM 混音）。env `OURNOTES_BGM_ENABLED` / `OURNOTES_BGM_VOLUME`。
     - SE：固定总线增益 **`0.80`**（`ACF_GAIN_SE`，约 -1.94 dB），**没有配置开关、没有 env**。
     - Voice：事件混音总线增益为 **`1.0`**（不是 `0.9`）。
     - 每样本最终增益还乘行 `play.volume`（默认 `1`）与类别 `catVol`（来自记录的 `volume` 事件，初始为 `1`）。
   - **CRI BGM ducking（Voice 与 SE 都触发，只作用在 BGM 上，始终开启、无开关）**：
     - **压限区间来源**：所有通过前置 guard（解码缓冲存在、`startFrame < totalFrames`、`gain = play.volume * busGain > 0`、`endFrame > startFrame`）的 **Voice 与 SE** 播放区间 `[startFrame, endFrame)`（`endSec` 取 `stop` 事件的 `t + fadeOut - offsetSeconds`、循环音的 `end` 事件或自然剩余时长 `(cueDuration - startSec) / speed`，并受成片总长截断）。
     - **与波形响度无关**：静音波形的 voice、或类别音量 `catVol = 0` 的 voice，只要 `play.volume * busGain > 0` 就照样压 BGM（Rust 测试明确用全 0 voice 波形断言 BGM 被压）；`catVol` 不参与压限深度计算。
     - **Attack / Hold / Release 包络**：Attack **瞬时**（`0 ms`，从区间起点采样直接降到最低值）；持续段 `[s, e)` 取 `min(current, level)`；Release 为 **`0.5 s`**（`relSamples = max(1, round(0.5 * sr))`，`x = (k - e) / relSamples`）：
       - **Voice**：`level = 0.65`，释放曲线 `1 - (1 - x)^1.5`（CRI `SquareReverse(0.5)`），即 `v = 0.65 + 0.35 * (1 - (1 - x)^1.5)`；
       - **SE**：`level = 0.80`，释放曲线为**线性** `x`，即 `v = 0.80 + 0.20 * x`（注意 Rust `mix.rs` 源码注释把两种统称 SquareReverse，但实际求值函数对 SE 返回线性 `clamped x`——以代码行为为准）。
     - **重叠与混音顺序**：多个 duck span 重叠时逐样本取**最小值**（Voice 0.65 优先于 SE 0.80；两个同时说话的 voice 也不会叠乘压得更低）。 duck 系数只乘在 BGM 上：`g = gain * catVol * (isBgm ? duckGains[i] : 1)`，且在 BGM 自身的线性 fadeIn/fadeOut 之前应用；所有非 BGM 先处理、BGM 放第二遍混（JS 用 stable sort 非 BGM 在前，Rust 把 BGM 放进 `pending_bgm` 第二遍处理），保证先跑完的非 BGM 区间已建立好完整包络。
   - **总混音峰值 `tanh` 软限幅（-1 dBFS，无开关）**：
     - 参数：`LIMITER_KNEE = 0.75`（精确约 `-2.4988 dBFS`，即约 `-2.5 dBFS` 起开始软压），`LIMITER_CEILING = 0.8912509`（`-1.0 dBFS` 线性值 `10^(-1/20) ≈ 0.89125094` 的 7 位近似），`R = ceiling - knee ≈ 0.1412509`。
     - 公式：非有限输入（`NaN`/`±Infinity`）→ `0`；`|x| <= 0.75` 原样不动（knee 以下完全透明、不改变音色与正常动态）；超过 knee 时输出 `sign(x) * min(ceiling, knee + R * tanh((|x| - knee) / R))`。在 knee 处函数值连续且导数为 1，渐近永不越过 `ceiling`。这是**逐样本瞬时非线性 waveshaper**（没有 lookahead、没有 attack/release 包络计时），不是峰值包络限制器。
     - 作用位置：JS 在写 WAV 前对立体声累加器用 f64 `Math.tanh` 逐样本计算（`writeWav` 自身只做 ±1 硬夹并量化 int16）；Rust 放在底层 `float_to_i16_sample`（f32 `tanh`）里，被 `write_stereo_wav` / `write_stereo_aac` 调用——所以 Rust 侧除事件混音外，`mix_tracks_to_wav`、`mix_audio_plan` 以及测试写 fixture WAV 也会经过它（作用域比 JS 宽，属已知实现细节）。int16 满幅 ±32767/32768，ceiling 处约为 int16 `±29204`/`±29205`（f32/f64 精度与负数半值舍入方向不同会产生极小 LSB 差异）。软限幅后 MP4 仍以 AAC 有损编码（`video.audioBitrate` 默认 `192k`），有损重建在极高瞬态后仍可能有轻微过冲。
   - **口型与混音解耦**：CRI Lips / MotionSync 口型读取的是**混音前**解码出的语音 PCM（`SiteRecordingAudio` / `pcmSource`），不是软限幅、ducking 之后的混音 WAV，因此 BGM 压低与限幅不会改变角色口型开合。
   - **已知混音代码问题（未改源码，详见最终报告）**：
     - JS 按整个 `cueCategories` 固定优先判 `Bgm` → `Se` → `Voice`，Rust `category_name_of` 按 `cue_categories` **数组顺序**返回第一个命中的类别——若某 cue 的 `cueCategories` 为 `["Se", "Bgm"]` 这类多类别数组且顺序不同，JS 判 BGM（吃 `bgm.volume` 并被 duck），Rust 判 SE（固定 0.80 增益并参与 SE duck），两条后端混音结果不同。
     - BGM 的 `volume` 事件双重乘 `DefaultVolume`：引擎 `SoundCategoryVolumes._set` 记录的值已是 `0.7 * v`（如脚本写 `bgmVolume: 0.5` 或 `SoundVolume` 命令把 BGM 调到 0.5 时），混音器又乘 `bgmVolume`（0.7）× `catVol`（0.35），导出 BGM 实际变成 `0.245` 而非 `0.35`（未触发 `volume` 事件前 `catVol = 1` 不受影响；正常 `SoundVolume` 对 `Se` 的修改在引擎层被忽略）。此外 `docs/crilips.md` 描述的 CRI Lips 是口型神经分析，与本节 CRI BGM ducking（总线压限）完全是两回事。
7. **编码与封装**：
   - **容器与像素格式**：支持 H.264（`video.codec: h264` 默认）与 HEVC（`hevc`，硬编 HEVC 均带 `-tag:v hvc1`），BT.709 VUI/`colr` 色彩标记保留并带 MP4 `+faststart`。Rust 编码器支持 `PipeFormat::Nv12`（Y + 交错 UV 半平面）与 `Yuv420p`（I420）；`preferredRustPipeFormat` 在 `libx264`/`libx265` 下选 `yuv420p`，在 QSV/VAAPI/AMF 下选 `nv12`。
   - **JS 编码器表（`host/render/ffmpeg.js`，回退路径）**：
     - 表项：`nvidia`（`h264_nvenc -preset p5 -rc vbr -cq 20 -b:v 0`）、`amd`（`h264_amf -quality balanced -rc cqp -qp_i 20 -qp_p 22`）、`intel`（`h264_qsv -preset veryfast -async_depth 4 -global_quality 20`）、`intelLowPower`（同上 + `-low_power 1`）、`libx264`（`-preset veryfast -crf 20 -x264-params aq-mode=3:deblock=2,2:rc-lookahead=20`）；HEVC 对应 `hevc_nvenc` / `hevc_amf` / `hevc_qsv` / `libx265`。
     - `withCrf` 把参数数组里字面 `"20"` 替换为 `video.crf`（因此 NVENC `-cq`、QSV `-global_quality`、AMF `-qp_i` 会跟随 `crf`，而 AMF `-qp_p 22` 保持 22 不变）；`video.preset` 只对 `sw` 软编生效（硬编表内 preset 固定）。
     - `video.encoder` 指定非 `auto` 时：JS 把 `libx264`/`libx265` 映射为软编 `sw`，其它名字查 `ENCODERS` 表，查不到（包括 `vaapi`、`nvenc`、`qsv` 等别名！JS 表键是 `nvidia`/`intel`/`intelLowPower`/`amd`）回 `[sw]` 软编。`auto` 时实际顺序为 NVENC 探测（通过则 `[nv, sw]`）→ AMF 探测 → QSV（比较 low_power/standard 与 libx264 测速，择优 `[qsv, sw]` 或 `[sw, qsv]`），并非盲目依次试到 `libx264`。
   - **Rust 编码器解析与硬件管线（`native/ournotes-export-rs/.../hardware.rs`，Rust 导出主路径）**：
     - 显式名称识别：`libx264`（默认 preset `veryfast`）/`libx265`（默认 preset `medium`）、`cpu`/`software`，`Backend::from_name` 接受 `nvenc|nvidia`、`qsv|intel`、`amf|amd`、`vaapi`、`videotoolbox|vt`；未识别名字落到 auto 候选探测（Linux `Nvenc, Vaapi, Qsv`；Windows `Nvenc, Qsv, Amf`；macOS `VideoToolbox`）。所以 `video.encoder: vaapi` 在 Rust 路径有效、但若回退到 JS 编码器表则不识别而落软编。
     - QSV 参数统一为 `-preset veryfast -async_depth 4`（`low_power` 时再加 `-low_power 1`），目的是降低 Intel 核显 VME 与 WebGL2 争抢 EU 的开销。
     - VAAPI 支持 `low_power` 探测与 `-low_power 1`（配 `-rc_mode CQP`，标签 `*_vaapi_lp`），回退链为 **VAAPI `low_power` → VAAPI 非 low_power → 软件编码**，并纳入 auto 候选的 low_power 优先队列。
     - 输入滤镜链优化（`filter_chain_for_input`）：输入像素格式已是 `nv12` 时跳过冗余的 `format=nv12`，并把 `format=nv12,hwupload` 缩成 `hwupload`（保留色彩 `scale`/`tag` 处理与 MP4 BT.709 VUI/`+faststart`）。
   - **原子输出与孤儿半成品清理**：Rust `PipeSession` 先写 `<文件名去扩展>.partial.<原扩展>`（如 `pipe.partial.mp4`）。`finish` 关闭通道、join writer 等 ffmpeg 退出：abort、writer 错误或 ffmpeg 非零退出都会删除 `.partial` 文件；只有成功退出且 `.partial` 存在时才删除旧目标文件并原子 `rename` 成正式输出。`abort` 会打原子标记并 kill 子进程、清理 `.partial`；WS 桥连接结束/客户端断开时遍历所有 targets：`StreamTarget::Pipe` 调 `pipe.abort()`，`StreamTarget::File` 也调 `sink.abort()`（未 `close` 的孤儿文件在断连后同样会被删除，不会残留半成品 MP4 或 `open-file` 垃圾文件）。

### 为什么是 30 fps

`StorySession` 的固定步长基准是 30 fps（`STORY_FRAME_RATE = 30`）。`video.fps` 默认 `30`（config 夹紧 `1..30`），30 fps 时一帧对应一个虚拟时间步、时间轴最准确；其它帧率按步长抽取或重复帧，默认不建议修改。

### Our Notes 风格从哪里来

画面由真实的 `StorySession` ADV 播放器产生：13:6 视口、游戏自己的对话框/立绘定位/相机/背景着色器/Live2D 材质。默认云端与 `siteFormat` 路径加载的是 npm 依赖 `ournotes-player-site`（`npm:ournotes-player@0.1.8`）的引擎（浏览器内 `/site-engine/`），`paths.site` 产品站点路径加载本仓库 `src/story/` 的引擎；宿主只负责驱动、取帧、配音与封装，不重画 UI。

## 部署与安全

- API 代码默认监听 `127.0.0.1:9881`（Docker 镜像通过 `OURNOTES_HOST=0.0.0.0` 监听全网卡），且**默认没有鉴权**。需要对外提供服务时，设置 `security.apiKeyEnv`（默认指向 `OURNOTES_API_KEY`）指向一个非空令牌环境变量，或只让反向代理访问；`npm run check` 会在监听非回环地址且没有令牌时给出警告。
  - `/api/v1/health` 无需鉴权，但内部用 `authed = !!secrets.apiKey && _authorized(req)` 控制细节展示：**只有配置了服务端 API key 且请求带对 Bearer 令牌时**才返回 `site.dir`、ffmpeg/browser 详细可执行路径与完整信息；未认证（含服务端根本没设 key 的情况）时这些字段省略或只返回 `{ available: bool }`。`tts.baseUrl` 在未配置服务端 API key 时公开返回（经 `redactUrl` 去掉 userinfo），配置了 API key 但未带对 Bearer 时省略。
  - 对非 HttpError 的 500 错误统一返回 `"internal server error"`，错误响应中的消息与日志会经 `redactSensitive` 对 URL userinfo、Bearer 令牌与已知密钥值做脱敏（`llm.baseUrl` 启动日志与 LLM 上游错误体 warn 日志的例外见[密钥](#密钥)）。
  - **已知错误码包装问题（未改源码）**：`server.js` 把 `PipelineError` 再包进 `new HttpError(e.status, e.message, { code: e.code, details: e.details })`，而 `HttpError` 构造器只设 `.status` 与 `.details`、不设 `.code`。因此 `/api/v1/render`（同步失败）、`/api/v1/script/generate` 出错时，HTTP 响应顶层 `code` 会丢失（400 类没有顶层 `code`；5xx 如 503 会落到默认 `"internal_error"`，504 超时也变成 `"internal_error"` 而非 `"timeout"`），真正的原始 code 被塞进 `details.code`（错误数组嵌在 `details.details`）。例如 `/generate` 或 `/render` 的站点缺失 503 实际顶层 `code` 是 `"internal_error"` 而 `details.code` 才是 `"site_missing"`。客户端排查时请看 `message` 与 `details`。
- `/api/v1/generate`、`/api/v1/render` 与 `/api/v1/script/generate` 受单 IP 滑动窗口限流（`server.rateLimitWindowMs` / `server.rateLimitMax`，默认 60s 内 60 次，`0` 关闭，内存桶上限 4096）保护；触发限流返回 HTTP 429 `code: "rate_limited"` 并附带 `Retry-After` 响应头（与队列满 HTTP 429 `code: "queue_full"` 区分）。限流键取 `req.socket.remoteAddress`：**部署在反向代理后时，所有客户端会共享代理的出口 IP**（代码直接读 `req.socket.remoteAddress`，不解析 `X-Forwarded-For`），请据此调大限额或在反代层限流。`TaskQueue` 会在任务终态释放闭包引用并按 `max(200, queue.maxSize * 10)` 上限裁剪历史记录。
- 无头 Chrome 在 Linux GPU 上若参数不对会落到 SwiftShader（表现为渲染只有 1~2 fps）。Linux `OURNOTES_GPU_PROFILE=intel` 默认补 `["--use-gl=angle", "--use-angle=vulkan", "--enable-features=Vulkan"]`，`nvidia` 补 `["--use-angle=vulkan"]`；Linux 下 `render.gpu: true`（含向导默认写出的 `chromeArgs: []`）在无显式 `OURNOTES_CHROME_ARGS` 时也会按上述规则补默认参数，显式非空 `render.chromeArgs` 或 `OURNOTES_CHROME_ARGS` 会原样覆盖（`chromeArgs` 非空整体替换），可用 `chrome --headless=new --use-angle=vulkan --dump-dom` 的 WebGL renderer 字符串确认是否命中显卡。
- 渲染页面服务器只绑定 `127.0.0.1` 随机端口，任务 id 随机；页面只能读取允许的前缀（如 `/src` 用于产品路径、`/site-engine/` 按 `require.resolve("ournotes-player-site")` 解析的站点格式引擎包、宿主渲染与当前站点文件），路径经过规范化，拒绝 `..`。注意 `/site-engine/` 这个名字是 URL 路由前缀，**有意保留**以对应 npm 依赖别名 `ournotes-player-site`（即 `ournotes-player@0.1.8`），不是旧项目名残留。
- CORS 默认关闭（`server.cors: false`）；需要浏览器直连时设 `server.cors: true`，并在 `server.corsOrigins` 写精确来源白名单，不使用 `*`。Docker 默认 `OURNOTES_SERVER_CORS=false`。
- 宿主对**调用方提供的 URL**执行严格 SSRF 校验（仅 http/https、拒绝 localhost/环回/私有/保留地址，并校验 DNS 与每次重定向）。运维配置的 LLM/RAG/TTS 端点默认也拒绝私有地址（代码默认 `security.allowPrivateServiceEndpoints: false`）；本地/内网的 LLM、GPT-SoVITS 或 Irodori 需要显式设 `security.allowPrivateServiceEndpoints: true`。
- 产物按 `queue.outputMaxAgeHours`（默认 24 小时）清理；下载文件名只允许单段安全字符，目录查询基于目录列表而非拼接路径。
- 兼容标识说明：`OURNOTES_*` 环境变量、`ournotes.story-script/1` 与 `ournotes.story-manifest/1|2` 等格式 ID、`ournotes_tts` cue 表名、`ournotes-player-site` npm 别名、`native/ournotes-export-rs/` 与 Rust crate 名均为有意保留的兼容标识，改名会破坏现有部署与资源格式。
- 游戏资源、Live2D Cubism Core / MotionSync Core、LLM 与 TTS 服务的使用分别受各自许可约束；本仓库不附带这些资源。

## 测试

所有 `npm run` **测试**命令（`test` / `test:host` / `test:stories` / `test:rust`）都不自动加载 `.env`（测试直接调 `loadConfig` 或注入夹具配置，避免读到开发者本机真实密钥；裸机跑需要密钥的测试时请先在 shell 导出）。测试套件总览：

```sh
npm test                     # 引擎/剧情/Live2D/导演脚本/story-author 单元测试（node --test tests/unit/*.test.mjs）
npm run test:host            # 宿主全量测试（node --test "host/tests/**/*.test.mjs"）：队列/AI/RAG/人设/LLM路由/TTS/混音/原始帧池/Rust导出/Easy Config/Docker/API/浏览器冒烟
npm run test:stories         # scripts/stories/*.test.mjs 离线单元测试（基线/AI质量门/命令与抽帧审计/对比基准）；缺外部语料或报告时逐项带原因 skip，不会自行调 LLM
npm run test:rust            # Rust 原生导出工作区全部 6 个 crate 测试（core / audio / encode / bridge / cli / napi）
npm run lint                 # ESLint 检查

# test:host 的两个前提注意：
npm run build:rust                           # 前置必需！host/tests/rustExport.test.mjs 硬断言 NAPI 与 CLI 产物存在且无任何 skip
OURNOTES_SKIP_BROWSER=1 npm run test:host    # 没有 Chrome 的机器跳过浏览器冒烟（其它非浏览器测试照常跑）
```

- **干净 checkout 跑 `npm run test:host` 前必须先执行 `npm run build:rust`**：`target/` 不进 Git，也没有 `postinstall` 自动构建；本机没装 Rust 或没构建产物时，`test:host` 会因 `rustExport.test.mjs` 失败（导出运行本身缺 Rust 产物才会回退 JS/FFmpeg，测试断言不回退）。
- 根目录 `tests/data/story-data.test.mjs` 不在 `npm test` 的 `tests/unit/*.test.mjs` glob 里，需显式设置 `OURNOTES_STORY_SITE` 和 `OURNOTES_STORY_IDS` 后用 `node --test tests/data/story-data.test.mjs` 手动触发。`tests/types/` 下是已移除的上游 npm 库类型测试残留，不在任何测试脚本或 CI 中运行。
- **当前 CI 门禁现状（如实说明，代码未改）**：`commitlint.yml`（workflow 名 `lint-commits`）在 PR 与 push 上只检查 commit 标题格式与长度（≤100 字符），不跑测试；`.github/workflows/release.yml` 只在 tag push（`v*`）或手动 `workflow_dispatch` 时触发，`test` job 依次跑 `npm ci`、`npm test`、`npm run test:host`、`npm run lint`——**没有安装/指定 Rust 工具链步骤，也没有执行 `npm run build:rust`**，因此在干净 `ubuntu-latest` 运行器上 `test:host` 预计会因缺少 Rust 构建产物失败，导致依赖它的 `release` job 无法发布。CI 也不运行 `test:stories` 和 `test:rust`，发版前务必在本地把这 5 项全部跑通。

浏览器冒烟测试会启动一次真实的 headless Chrome，画 10 帧并编码 MP4，不需要游戏站点。
真实剧情渲染需要一个配置好的站点，可参考 `host/tests/e2e-render.test.mjs`：

```sh
OURNOTES_E2E_SITE=/path/to/site \
OURNOTES_E2E_CORE=/path/to/live2dcubismcore.min.js \
node --test host/tests/e2e-render.test.mjs
```

没有站点时，可以先用公开站点做一次真实的端到端渲染：

```sh
node host/tools/fetch-story.mjs --adv 10610 --lang ja --out resources/site
node host/tools/render-story.mjs --site resources/site --story stories/10610.json \
  --max-duration 10 --out output --job check-site
```

`--max-duration` 只截取前若干秒，适合确认浏览器、Live2D、UI、字体和音频都正常。
下载好站点后，也可以跑站点格式的端到端测试（渲染 8 秒并解码 MP4）：

```sh
OURNOTES_E2E_SITE=resources/site \
OURNOTES_E2E_CORE=resources/site/vendor/live2dcubismcore.min.js \
OURNOTES_E2E_STORY=stories/10610.json OURNOTES_E2E_LANG=ja \
node --test host/tests/e2e-site.test.mjs
```

导演脚本的端到端测试会把 `host/fixtures/director-demo.json` 编译到站点（advId 固定 `99001`），渲染 12 秒并检查 `Focus` / `Track` /
`LookTarget` / `HostActions`：

```sh
OURNOTES_E2E_SITE=resources/site \
OURNOTES_E2E_CORE=resources/site/vendor/live2dcubismcore.min.js \
node --test host/tests/e2e-director.test.mjs
```

> **注意：`e2e-director.test.mjs` 不是只读测试，会改写 `OURNOTES_E2E_SITE` 指向的站点目录！**
> - `buildSiteStory` 默认 `writeManifest: true, updateIndex: true`：它会往该站点写入/覆盖 `stories/99001.json`、更新 `stories.json` 索引，并写入内容寻址资产（必要时物化缺失云端资产）。请对站点副本运行，或接受该站点新增/覆盖 `99001` 这集；MP4 视频本身写在系统临时目录（测试日志会打印 `e2e director video: <临时路径>`）。
> - skip 条件只检查 `OURNOTES_E2E_SITE` 非空、`OURNOTES_E2E_CORE` 非空、以及 `path.join(site, base)` 文件存在（`base` 取 `OURNOTES_E2E_DIRECTOR_BASE`，默认 `stories/10610.json`），**不检查 `core` 文件本身是否存在**——把 `OURNOTES_E2E_CORE` 设成 `"1"` 不会触发 skip，而会在运行时报路径错误。
> - 设 `OURNOTES_FRAME_AUDIT=1` 时，测试还会自动把本次编译的 `episode` 写成未压缩 `<临时输出目录>/e2e-director.episode.json`，调用 `frame-audit.mjs --require-camera` 抽取前后帧 PNG 到 `<临时输出目录>/frames/`，生成 `frame-report.json` 并断言 `failures` 与 `duplicates` 均为空（这是快速获得成套真实审计产物最省事的方法，见下文 `audit:frames`）。

### 官方基线重算（`npm run baseline:stories`）

`npm run baseline:stories` 执行 `node scripts/stories/official-baseline.mjs`，对固定的 30 个 `OFFICIAL_IDS` 官方剧情重算基线统计，完全不调 LLM（参数全走环境变量，CLI 位置参数不解析）：

- **必需环境变量**：`OURNOTES_AI_LAB`（基线报告输出目录；脚本会 `mkdir -p` 并在其中写 `official-baseline.json`。本脚本不像 `eval:stories` 那样强制目录必须在仓库外，但建议放在仓库外保持工作树干净）。
- **语料根目录环境变量**：
  - `OURNOTES_OFFICIAL_SITE`（CLI 默认 `<仓库根>/resources/site`）：站点目录，其 `stories/<id>.json` 作为 manifest 来源（`corpusEvidence` 也要求 `<siteRoot>/stories` 目录存在）；
  - `OURNOTES_OFFICIAL_ASSETS`（CLI 默认 `<siteRoot>/assets`）：资产根目录；
  - `OURNOTES_OFFICIAL_SAMPLE`（CLI 默认 `<仓库根>/output/_official-sample`）：若其下存在 `<id>/episode.json` 会优先直接采用，找不到时再回退到 `<siteRoot>/stories/<id>.json`。
- 查找规则（`discoverOfficialCorpus`）：对 30 个固定 ID 逐个查找，跳过符号链接或解析后越出真实根目录的文件，支持未压缩 `.json` 与 gzip 压缩的 `.json.gz` episode 资产（`decodeEpisodeAsset` 自动解压）。
- 退出码：正常写报告后，如果 `report.failures.length > 0`（有单集缺失或解析失败）或成功集数少于 30，进程退出码为 **1**（把每集 `failure` 打到 stderr）；全部 30 集成功才退出 0。
- `test:stories` 里的 `official-baseline.test.mjs` 对比门禁用的是另一套环境变量解析（`corpusConfigFromEnv`）：
  - `OURNOTES_AI_LAB` 指向包含已生成 `official-baseline.json` 的目录；
  - **必须显式设置 `OURNOTES_OFFICIAL_SITE` 和 `OURNOTES_OFFICIAL_ASSETS`**！因为 `corpusConfigFromEnv` 调用 `resolveRoot(env.X, "")` 时 fallback 传的是 `""`，未设置时 `path.resolve("")` 会解析成**当前工作目录**而不是 `resources/site`，导致 `siteRoot/stories` 不存在而直接 skip；
  - `OURNOTES_OFFICIAL_SAMPLE` 未设置时也会解析成当前工作目录（它存在，因此能通过 `fs.existsSync(sampleRoot)` 检查，再由 `discoverOfficialCorpus` 回退到 `siteRoot/stories`；为清晰起见建议显式设成一个存在的目录，例如 `mkdir -p output/_official-sample` 后指向它）。

```sh
# 准备语料：用 fetch-story 逐个拉取这 30 集到 resources/site（30 个 ID 见 scripts/stories/official-corpus.mjs 的 OFFICIAL_IDS），
# 或准备好符合上述布局的 sampleRoot / siteRoot 后执行：
OURNOTES_AI_LAB=/path/to/outside-lab \
OURNOTES_OFFICIAL_SITE="$PWD/resources/site" \
OURNOTES_OFFICIAL_ASSETS="$PWD/resources/site/assets" \
npm run baseline:stories
```

### 固定场景 AI 评估与命令审计

`scripts/stories/ai-eval.mjs` 用固定的 8 个双人场景离线调用 `StoryWriter`，逐场编译、做命令审计并计算与官方语料
相同的指标。场景和中文 logline 直接写在源码里（改动 logline 等于换评估基线）：

| # | label | 场景 |
|---|---|---|
| 1 | `rain-stop` | 雨后便利店屋檐下等雨停，一人想走，一人想再待一会儿 |
| 2 | `lost-ticket` | 检票口找不到车票，另一人嘴上不管却蹲下一起找 |
| 3 | `last-rehearsal` | 熄灯前为一句和声反复磨合，一人失去耐心，一人坚持再来 |
| 4 | `shared-snack` | 深夜厨房最后一份点心推来推去，谁也不肯先吃 |
| 5 | `one-umbrella` | 放学突然下雨只有一把伞，两人挤在伞下谁都不走快 |
| 6 | `before-stage` | 演出前十分钟一人在后台紧张失语，另一人笨拙地让她开口 |
| 7 | `missing-earring` | 更衣室少了一只耳环，一人安慰，一人翻遍每个角落 |
| 8 | `last-train` | 末班车进站前聊起明天，广播响了谁都没有先动 |

```sh
# 必需：本地站点格式目录（paths.siteFormat）+ LLM 配置；报告必须写到仓库外（默认 <repo>/../ournotes-ai-lab）。
# ai-eval.mjs（npm run eval:stories）会先自动读 <仓库根>/.env（或 OURNOTES_ENV_FILE 指定的文件），再读配置。
OURNOTES_CONFIG=/path/to/repo/config.yaml \
OURNOTES_SITE_FORMAT=/path/to/repo/resources/site \
OURNOTES_AI_LAB=/path/to/outside-lab \
npm run eval:stories -- --run phase1 --pipeline staged --temperature 0.8
```

- **`OURNOTES_AI_LAB` 必须在仓库根目录之外**：`assertLabOutsideRepository` 检查若解析后的目录落在仓库 `ROOT` 内会直接抛错（`OURNOTES_AI_LAB must be outside the repository`）；未设置或设为空串时默认使用 `<repo>/../ournotes-ai-lab`。
- 参数解析严格：任何未识别的命令行参数都会抛错退出。各选项校验：
  - `--run <name>`：报告目录名，必填；须匹配 `/^[A-Za-z0-9][A-Za-z0-9._-]*$/` 且不能包含 `..`。
  - `--prompts all|1,2,...`：选择固定场景（1 起始，范围 1~8）；`--runs N`：整数 `1..10`（默认 `1`），将每个选中场景重复 N 次，标签追加 `-runN`。
  - `--pipeline staged|single`：**只接受 `staged` 或 `single`**（传 `hybrid`/`agent` 会抛 `--pipeline must be staged or single`），默认 `staged`。
  - `--temperature <0..2>`：默认 `0.8`；`--target <分钟>`：范围 `0.5..10` 分钟，默认 `2`。
- 配置文件取 `OURNOTES_CONFIG`（别名 `OURNOTES_CONFIG_PATH`，默认 `<repo>/config.yaml`），`OURNOTES_SITE_FORMAT` 环境变量写入 `paths.siteFormat`（支持绝对路径，可在 worktree 中读取主仓库的 `resources/site`）。固定的评测参数还有：`repairRounds: 2`、`retries: 2`、`directorPlan: false`、`translateForTts: false`、`maxTokens: 16384`、`timeoutMs: 180000`、`maxOnStage: 2`；`maxLines` 取 `min(操作者配置 maxLines || 36, 36)`。`config.llm.jsonMode = "auto"` 也会写入并计入 provenance 摘要——**但当前 `LLMClient` 根本不读取 `jsonMode`**（写进 `config.yaml` 反会报 unknown setting），所以它不改变实际 HTTP 请求行为，只影响摘要。`llm.model`、`llm.baseUrl` 和 `llm.apiKeyEnv` 仍来自操作者配置；密钥只从环境变量读取，经脱敏后日志与报告都不出现密钥。
- 评估器每场只调用一次 `StoryWriter`、在内存中 `compileScript` + `auditCompiledStory`（不落盘编译 `episode.json`，不调用 TTS，不写站点文件）。单场超时、JSON 失败、编译失败或命令审计失败只记录该场并继续其余场景。
- **截断重试的真实层数**：传输层 `LLMClient._chatWithModel` 对所有 `finish_reason=length` 都会按 `retries`（本脚本固定 `2`）做单模型重试并每次放大 `maxTokens`（耗尽后还有跨模型回退，若有配置）。此外 **staged 管线内部**的 `ask` 包装器在捕获到截断错误后还会额外以 `<label>-retry` 标签整体重试一次（`llm.json` 内部又会走一轮传输层重试）；`single` 管线没有这个 `ask` 额外重试层，但仍有上述传输层重试与 checker 修复轮。
- 失败记录与 `dialogueShort`：staged 与 single 的失败记录都保留 `raw`、`stages`、`usage`、`warnings` 和 `latencyMs`（single 的 `StoryWriterError.partial` 由同一记录路径写出）。**staged 管线**的台词补写以目标字数（2 分钟基线提示目标约 480 字）为提示目标最多补写两次；两轮后仍短于目标、但有候选稿达到固定下限 `FIXED_MIN_LINES = 28` 句且 `FIXED_MIN_CHARS = 300` 字时，选字数/句数最高的候选按“短场”接受并写入 `{ code: "dialogueShort", ... }` stageWarning；没有任何候选达到 `28 句 / 300 字` 时抛 `StoryWriterError`（该场记为失败）。分镜经修复仍不可用、退回「默认走位 + 无动作演出」时也按失败场记录（该场没有可验收的演出）。成功场数与失败列表分开写入。

报告目录：

```text
runs/<run>/<label>.story.json     该场最终脚本（ournotes.story-script/1）
runs/<run>/<label>.report.json    该场 latency/usage/warnings/summary/compiled counts、raw/final 指标与归一化统计；失败场记录 error
runs/<run>/<label>.raw.txt        最后一次模型回复（分镜修复或降级时用于诊断，不含提示词和密钥）
runs/<run>/all-stories.json       label -> 脚本
runs/<run>/report.json            generatedAt、provenance、脱敏配置、逐场结果、仅成功场的 aggregate、failures
```

`report.json` 的 provenance 绑定固定场景列表、评测源码、配置和站点底本：

- `sceneList.digest` / `labels`：共享的 8 个固定场景；结果必须覆盖全部 8 个 base label（`--runs` 会重复，
  但重复次数必须等于 runs，不能少场景）。
- `source.digest` / `gitHead`：影响生成与编译的源码文件摘要（含 `host/ai`、story-author、评测脚本，以及提供
  官方目标的 `official-baseline.mjs` / `official-corpus.mjs`）和当前 HEAD。
- `config.digest`：pipeline、temperature、targetMinutes、maxLines、minLines、minChars、maxOnStage、repairRounds、
  retries、directorPlan、systemPrompt 摘要、角色卡身份摘要、模型/baseUrl/密钥是否存在、catalog/scene 摘要；
  报告只存摘要，不存提示词或密钥。每场下限固定在 `FIXED_MIN_LINES = 28`、`FIXED_MIN_CHARS = 300`：
  官方双人场实测总字数均值约 338.8、中位 372，300 低于官方均值，不是凭空放宽；28 行保留官方 32 行下限的容差。
- `catalog.digest`：站点底本的舞台/音乐/SE/角色动作与表情清单。质量门在设置了 `OURNOTES_SITE_FORMAT` 时会从该
  站点重新构建 catalog 并重算摘要；未设置时该检查按明确原因跳过，不会假装通过。
- `generatedAt`：报告时间；质量门默认拒绝超过 72 小时或未来的报告。
- `policy`：固定的 line-break 产品决策（见下），报告和门禁都要求 `ournotes-eval-policy/1`。

质量门读取一次命名 run 的报告；报告未设置或不存在时按明确原因 skip，不当作通过：

```sh
OURNOTES_EVAL_REPORT=/path/to/ournotes-ai-lab/runs/phase1/report.json npm run test:stories
```

门禁检查固定 scene 列表与 runs 覆盖、provenance 摘要/新鲜度、`targetMinutes: 2`、`maxLines: 36`、`minLines`、
`minChars` 等固定基线，每场 `summary.count >= FIXED_MIN_LINES`、`charsTotal >= FIXED_MIN_CHARS`、`warnings` 与
`compiled.commands` 存在，并交叉检查 `compiled.commandCount`/`commands`/`counts` 与
`summary.count == Talk count`。聚合区间为
`charsMean 12..19`、`twoLineShare 0.25..0.50`、`shortShare 0.12..0.30`、`soloRunShare 0.58..0.82`、
`focusPerLine 0.30..0.50`、`motionsPerLine 1.0..1.5`、`lookAnyPerLine 0.20..0.42`、`zoomPerLine 0.03..0.16`、
`pedestalPerLine 0.04..0.15`、`panV2PerLine 0.05..0.18`、`sePerLine 0.04..0.16`，并要求 `Zoom` / `Pedestal` /
`PanV2` / `DoF` / `Look` / `Se` 至少各编译出一条。

为避免宿主后处理“做完全部工作”，每场还报告 raw 模型指标与归一化统计，并限制
`lineBreakChangedShare <= 0.45`、`focusPruneShare <= 0.55`、`gazePruneShare <= 0.40`、
`nameChangedShare <= 0.20`；归一化的 `direction.finalFocus` / `finalGaze` 必须等于编译后的
`summary.focus` / `summary.lookAny`，`names.repaired` / `names.dropped` 必须是非负有限数。raw
`twoLineShare`/`focusPerLine`/`lookAnyPerLine` 也必须落在宽松的模型区间内。聚合只统计成功场；不要为了通过
而放宽区间。

**产品决策（记录在报告的 `policy`）**：line-break balancing 是确定性的 renderer layout 步骤，不是模型必须
自己完成的演出。报告同时保留 `metrics.raw` 与 `metrics.final`，门禁评价最终编译结果，只对 raw 模型输出做
宽松的 focus/gaze 合理性检查；不要求 raw `twoLineShare >= 0.15`，因为多数模型会把台词写成单行，宿主在布局
时按官方两行比例补齐。`docs/host.md` 和报告中的 `ournotes-eval-policy/1` 是这一决策的出处。

### 多团极简提示词还原基准（`official-bench.mjs`，无 npm 别名）

`scripts/stories/official-bench.mjs` 用于 15 部精选官方剧情的极简提示词还原与逐帧对照评测，直接用 `node` 运行（`--mode eval` 会自动读 `<仓库根>/.env`，OS 环境变量优先）。**必须按下面的顺序先准备语料**，不能只跑 `--mode eval`：

```sh
# 1) 首次准备 15 部精选官方基准语料（下载到 cache/official-bench/site 与 cache/official-bench/corpus；加 --force 强制重下）
node scripts/stories/bench-corpus.mjs

# 2) 不需要 LLM 的官方基线统计（写 cache/official-bench/baseline-report.json 与 cache/official-bench/prompts.json）
node scripts/stories/official-bench.mjs --mode baseline

# 3) 提示词还原评测（--mode eval 必须提供 --run；--render 会对每个渲染结果自动运行 frame-audit）
node scripts/stories/official-bench.mjs --mode eval --run quick-eval --pipeline hybrid --render --render-limit 2
```

已知工具链陷阱（代码未改，照抄旧示例必踩）：
- `--mode eval` **强制要求 `--run <name>`**（格式同 `/^[A-Za-z0-9][A-Za-z0-9._-]*$/`），不给会直接报错退出 1。
- `--ensure-corpus` 虽然在 CLI 被解析，但**只在 `--mode baseline` 分支转发**，`--mode eval` 不会自动拉语料——跑 `eval` 前必须先跑 `bench-corpus.mjs`（旧文档只写两行 `official-bench` 示例漏了 `bench-corpus` 和 `--run`，照抄必失败）。
- `--mode eval` 的配置文件按 **显式 `configFile` 参数 > `OURNOTES_CONFIG` > `OURNOTES_CONFIG_PATH` > `<仓库根>/config.yaml`** 解析（`runEvalMode` 先自动读 `<仓库根>/.env` 再解析路径，所以 `.env` 里的 `OURNOTES_CONFIG` 也生效；相对 env 路径按仓库根 `ROOT` 解析）。字段级 `OURNOTES_*` env 覆盖同样生效。（注意 `host/tools/render-story.mjs` 的 config 文件仍固定读 `ROOT/config.yaml`，不吃 `OURNOTES_CONFIG` 改文件路径。）
- CLI 的 `--help` 文本漏列了 `--target-minutes`、`--max-lines`、`--ensure-corpus`（代码中确实支持解析这些参数，以源码 `parseArgs` 为准）。
- `bench-corpus` 的 15 部精选集与上面 `baseline:stories` 的 30 个 `OFFICIAL_IDS` 不是同一组语料，缓存位置也不同（前者在 `cache/official-bench`，后者读 `OURNOTES_OFFICIAL_SITE`/`SAMPLE` 并写 `OURNOTES_AI_LAB`）。

### 编译后命令审计（`npm run audit:stories`）

`npm run audit:stories` 执行 `node scripts/stories/compiled-command-audit.mjs`，检查 `i`/`raw`/`commandCount` 一致性、注册命令白名单、参数区间、SE 资源闭合（cue/sheet/sound 链路）、`HostActions` 里的 `LookTargetPosition`、`IgnoreLipSync` 等规则以及 required-command 清单。

**退出码**：审计跑完且有检查项失败为 **1**；`--help` 或全部通过为 **0**；参数缺失、`JSON.parse` 失败、缺 required 清单等用法/输入错误走顶层 catch 退出 **2**。

参数与硬性规则：
- `--episode <episode.json>`：**必填，且必须是未压缩 JSON**（内部直接 `JSON.parse(fs.readFileSync(..., "utf8"))`，给它 `.json.gz` 会解析报错）。
- 必须提供 `--manifest <site-manifest.json>`（内部同时检查 `manifest.requires.commands` 与 `manifest.story.commands`，**缺其中任何一个数组都会直接报错退出 2**）或 `--story <含 commands 数组的 JSON>`；两个同时给时 `--manifest` 的 `story.commands` 会覆盖进审计 `story` 检查，确保两份清单都检查。缺少所有命令清单时不会打印 `ok: true`。
- `--site <站点目录>` 与 `--base <底本 manifest 相对路径>`：当 `--story` 没有 `parts.sounds` 时，审计要靠 `--site` + `--base` 加载底本资源清单做 SE 声音闭合检查；因此**传了 `--site` 就必须同时传 `--base`**（可选 `--lang` 指定底本语言）。
- 参数区间（与旧文档不同，以审计代码为准）：`Focus` 的 `CameraDistance` 合法区间是 **`[0, 6]`**（含 `full` 的 `0` 和 `macro` 的 `6`，不是旧文档写的 1~5）、`Duration` `[0, 20]`、`PositionType` `[1, 9]`；`Track` 的 `Parameter1` 为 **`[-4, 4]`**、`Duration` `[0, 20]`；`DoF` `Parameter1` `[0, 1]`、`Duration` 按 `Parameter1` 是否为 0 取 `[0,10]` 或 `[0.5,10]`；`Look`/`LookTarget` 停止与非停止有不同区间（停止时省略参数允许）；Pedestal/PanV2 的 `Duration` 等可省略字段按各命令表判断；非停止的 `Bgm` 行必须有 `BgmID`。

**关键：输入文件从哪来？（旧文档示例路径没有任何命令能产出）**

- 渲染器只在 MP4 旁写 `<output>/<jobId>.timeline.json`（时间戳清单，不是完整 episode）。
- HTTP API 只写 `<output>/<jobId>.story.json` 导演脚本包装（含 `script`、`warnings`、`tts`，**没有 `.commands` 字段**）——它既不能当 `--episode`，也不能直接当要求 `story.commands` 的 `--story`。
- `npm run eval:stories` 只在内存编译和审计，只写 `<label>.story.json` 导演脚本和 `<label>.report.json` 摘要，**不落盘 `episode.json`**。
- 站点里编译好的 `episode` 被 `site-story` 以内容寻址 gzip 形式存为 `assets/<sha>.json.gz`，而 `stories/<adv>.json` manifest 本身是未压缩 JSON（已含 `requires.commands` 与 `story.commands`）。

因此，用下面这套**实测可跑通的完整命令链**同时产出 MP4、未压缩 `episode.json`、站点 manifest 和渲染器 `timeline.json`，再依次跑 `audit:stories` 和 `audit:frames`（在仓库根目录执行）：

```sh
# 1) 准备站点底本与模型（已下载过可跳过；director-demo 用到 tomori / anon / soyo 三个模型，云端模式也可用 pool 补齐）
npm run host:fetch-story -- --adv 10610 --lang ja --out resources/site

# 2) 编译导演脚本进站点：生成未压缩的 resources/site/stories/90001.json（含两份 commands 清单）
#    和站点 assets/<sha>.json.gz（压缩 episode），并更新 stories.json
npm run host:site-story -- --site resources/site --base stories/10610.json \
  --script host/fixtures/director-demo.json --adv 90001 --lang ja --title "ライブのあとで"

# 3) 用导出的 readEntry 自动解压内容寻址 episode 资产，导出未压缩 episode.json
node --input-type=module -e '
import fs from "node:fs";
import { readEntry } from "./host/tools/site-story.mjs";
const site = "resources/site";
const m = JSON.parse(fs.readFileSync(`${site}/stories/90001.json`, "utf8"));
fs.mkdirSync("output/audit", { recursive: true });
fs.writeFileSync("output/audit/episode.json", JSON.stringify(readEntry(site, m.files["episode.json"]), null, 2));
console.log("wrote output/audit/episode.json");
'

# 4) 运行命令审计（--manifest 直接给站点里未压缩的 90001.json 即可）
npm run audit:stories -- \
  --episode output/audit/episode.json \
  --manifest resources/site/stories/90001.json \
  --site resources/site --base stories/10610.json --lang ja

# 5) 渲染这份站点剧情，生成配套的 output/audit-demo.mp4 与 output/audit-demo.timeline.json
npm run host:render-story -- --site resources/site --story stories/90001.json --lang ja \
  --core resources/site/vendor/live2dcubismcore.min.js \
  --motionsync resources/site/vendor/live2dcubismmotionsynccore.min.js \
  --out output --job audit-demo

# 6) 运行逐帧审计（第 3 步导出的 episode.json 与第 5 步渲染的是同一集，命令 i 与 cmd 一一对应）
npm run audit:frames -- \
  --video output/audit-demo.mp4 \
  --episode output/audit/episode.json \
  --timeline output/audit-demo.timeline.json \
  --out output/audit-frames --require-camera
```

注意第 5 步 `render-story.mjs` 的 config 文件固定读仓库根 `config.yaml`（会自动读 `<仓库根>/.env` 提供 `OURNOTES_*` 环境变量覆盖，OS 环境变量优先）。若在脚本里用代码调 `buildSiteStory` 直接编译而不写站点，它返回对象的 `episode` 直接就是 `{ commands: [...], ... }`，`manifest` 也含 `requires` 与 `story`，把它们分别 `fs.writeFileSync` 成 JSON 文件也可以喂给两个审计工具。

### 抽帧画面审计（`npm run audit:frames`）

`npm run audit:frames` 执行 `node scripts/stories/frame-audit.mjs`，按渲染器时间戳从真实 MP4 中抽帧做画面变化验证（检查时间轴条目与 `episode.commands` 的 `i`/`cmd` 对齐，跳过开场 settle 窗口后为相机/演出指令挑取前后时间点、调用 ffmpeg 截取 PNG 与灰度帧计算差异，抓出“指令执行了但画面根本没变”或与另一检查点画面完全重复的问题）。

- **必填参数**：`--video <mp4>`、`--episode <未压缩 episode.json>`（含 `.commands`）、`--timeline <timeline.json>`（接受 `{ commands: [...] }`（渲染器产出的 `{version: 1, videoStart, commands}` 即此格式）或直接是数组的 JSON；每项含 `i`、`cmd`、`seconds`）、`--out <目录>`（帧图片与 `frame-report.json` 输出目录，目录会自动创建）。
- **可选参数**：`--ffmpeg <ffmpeg 路径>`（默认走 `resolveFfmpeg` 解析 `ffmpeg-static`/`PATH`）、`--require-camera`（要求 `checks` 里至少有一条视觉类相机指令检查项，即 `Focus`/`Track` 等相机集合中 `visual !== false` 的检查，否则判失败）。
- **退出码**：跑完生成 `frame-report.json` 后按 `validateFrameReport`（含 `verifyFiles: true` 核对帧文件存在、检查失败列表与重复帧窗口）汇总 `summary.ok`：不通过时退出码 **1**；参数校验或运行抛错时 catch 打印错误并退出 **1**。
- 最省事的自动产文件方式（已在 `e2e-director.test.mjs` 内集成并断言零失败）：

```sh
OURNOTES_E2E_SITE=/path/to/site-copy \
OURNOTES_E2E_CORE=/path/to/site-copy/vendor/live2dcubismcore.min.js \
OURNOTES_FRAME_AUDIT=1 \
node --test host/tests/e2e-director.test.mjs
# 测试控制台会打印 e2e director video: <临时目录>/e2e-director.mp4；
# 同目录下自动生成了 e2e-director.episode.json，frames/frame-report.json 就是审计报告。
```

（再次提醒：这条路径会向 `OURNOTES_E2E_SITE` 写入 `stories/99001.json` 并更新 `stories.json`，请用站点副本。）手工方式则直接用上一节第 1～6 步即可，无需跑 e2e 测试。

## 已知限制

- **AI 队列支持三种站点来源与两条引擎路径**：`paths.site` 指向 `nnnotes.product/1` 时走产品编译（`siteEngine: false`，本仓 `src/story/`）；`paths.siteFormat` 指向 `ournotes.story-manifest/2` 时（或两者均留空由宿主自动初始化 `paths.cache/cloud-site`），剧本按需物化缺失云端资产并编译为新剧情写入站点，再由 `siteEngine: true` 的站点引擎（`ournotes-player-site` 包）渲染。三者均支持 `/api/v1/generate`；`ai-site-story` / `site-story` / `render-story` / `fetch-story` 仍是可单独调用的命令行工具。
- `story.cast` 只在 `paths.site` 产品模式过滤候选模型，在 `siteFormat`/默认云端模式不生效但提示词仍声称已限定；`fadeRule` 语法只收 `"0001"`–`"0005"`，但 AI 可用转场列表里包含 `0006` 和 `dissolve` 且标题写着“`fadeRule` 或 `transition`”，staged 合并对非法 `fadeRule` 不删也不告警而留给 `parseScript` 报错，会消耗 LLM 修复轮次。
- 导演脚本核心支持 `scene` / `positions` / `say` / `narrate` / `camera` / `fade` / `pause` / `action` 以及 `move` / `angle` / `bgm` / `frame` / `postEffect` / `brightness` / `shake` / `cameraShake` / `flash` / `stageEnv` / `talkWindow` / `still` / `subtitles` / `se` / `bgmVolume` 等。底本 initialize/finalize 行仍会被播放器执行，但作者不能逐条写任意 ADV 命令；只暴露经命令审计与抽帧验证的白名单（`Focus` / `Track` / `Zoom` / `Pedestal` / `PanV2` / `DoF` / `Role` / `Tilt` / `Look` / `LookTarget` / `Se` 等），`Track` 只作为 `track` 字段暴露，不支持任意参数。
- 编译器的 `closeSceneEffects` 与 AI `validateAndFixStory` 都不会关闭用 `frameAction: "Hide_anime"` 隐藏过的 frame（编译时 `activeFrame` 被提前置空而画面层仍标记显示），这是已知的边缘漏关情况；普通 `frame` / `postEffect` / `DoF` 等在切场与剧终由编译器统一收回。
- `actions` 每条只支持 `motion`、`expression` 和 `lookAt` 组合，不支持逐参数面部曲线。`parseScript` 上限为每条 `say` 12 条 `actions`（`at` 0..1）；staged 合并裁剪到 1 条（`tooManyActions` warning），但 `directorReview` 终审补丁最多可写回 2 条且不会再次按 1 条裁剪，`single` 管线不经合并裁剪。
- 产品站点（`siteEngine: false`）的 AI 剧本 TTS 嘴型使用游戏的 air lip sync（按句时长），不是 MotionSync 音频分析。云端模式与站点格式（`siteEngine: true`）的 AI/TTS 剧情及现成剧情（`render-story`）把语音波形解码成 PCM 喂给 MotionSync Core（读取混音前 PCM），音频仍由宿主按事件重建，不依赖实时墙钟播放。
- BGM/SE 来自底本站点或按需从云端拉取的 cue sheet；TTS 只生成 Voice 轨。导出混音按页面上报的事件在宿主重建，使用事件调度起点、BGM 的 `volume`/`bgmFade` 等参数与类别 `volume` 事件；Voice/SE 对 BGM 的 ducking 是**瞬时 attack + 0.5s 释放**（Voice 曲线 `1-(1-x)^1.5`、SE 线性）并在多区间重叠时取最小值，最后做 `-1 dBFS` `tanh` 软限幅——不逐采样复刻浏览器 WebAudio 的所有调度细节。此外脚本里对 BGM 调 `bgmVolume` 时存在 `DefaultVolume` 被乘两次的已知导出响度偏差（见管线第 6 步与问题清单）。
- 输出帧率以 30 为基准（`video.fps` 夹 `1..30`），低于 30 时按整数步长抽帧；时长估算按 60fps 帧量化口径（详见 `TimelineCalculator` / `talkDurationWithMotionGate` 规则）。
- AI 生成质量取决于配置的 LLM；格式、名称、站位和基础镜头目标由 `parseScript`/`checkScript` 兜底，staged 额外有 acting hygiene 修复与 linter/audit 报告，但 `single` 不走那层 hygiene，`validateAndFixStory` 当前也有已记录的淡出插入与点头抑制副作用（见[导演脚本](story-director.md#校验与自动修复)）。

## 故障排除

| 现象 | 检查 |
| --- | --- |
| `/generate` 或 `/render` 返回 503，但响应 `code` 是 `"internal_error"`、`details.code` 是 `"site_missing"` | 已知 `HttpError` 包装导致顶层 `code` 落到 5xx 默认 `"internal_error"`（见[部署与安全](#部署与安全)）。真实原因多为 `paths.site` / `paths.siteFormat` 均未配置且启动时 `cloud-site` 初始化失败（检查外网访问 `storage.bdon.moe` 或本地 `cache/cloud-site`）；只想要剧本可先调 `/api/v1/script/generate` 或确认站点就绪 |
| 改了 `.env` 但裸机启动没生效（LLM/TTS 密钥或开关没变化） | 先确认改的是 `<仓库根>/.env`（或 `OURNOTES_ENV_FILE` 指向的文件）且文件名为 `.env` 而非 `.env.example`；再查同名变量是否已在 OS 环境 / shell export / Windows `$env:` 中设置（**OS 环境变量优先，`.env` 不覆盖**），或修改的是没有 env 映射的 YAML-only 字段（如 `llm.fallbackModels`、`tts.voicesFile`）。`NODE_OPTIONS` / `MALLOC_*` 必须在启动前在 OS 环境预设或用 `node --max-old-space-size=...` 直接传（写 `.env` 对已启动进程无效） |
| Docker 里设置了 `OURNOTES_*` 但 `fallbackModels` / `stageModels` / `modelExtraBody` / `tts.voicesFile` 没生效 | 这 4 个字段**没有环境变量映射**，必须写进挂载到容器 `/app/config.yaml` 的 `config.yaml`（并取消 compose 中对应挂载行注释）。`npm run check` 能验证配置已读到 |
| `config.yaml` 里有写错的键但 `npm start` 照样起来了 | `loadConfig` 的 `issues.errors` 不会阻止宿主启动（非法值被丢弃/规范化回默认），`npm run check` 才会因此报失败。请运行 `npm run check` 看 error 与拼写建议（`unknown setting` 只是 warning） |
| 内网 `tts.baseUrl` / `llm.baseUrl` 报私有地址被拒或配置 error | 代码默认 `security.allowPrivateServiceEndpoints: false`，且默认 `tts.baseUrl: http://127.0.0.1:9880` 也会触发这条校验；运维本地/内网服务端点请显式设 `security.allowPrivateServiceEndpoints: true`（或在 `.env` 设 `OURNOTES_ALLOW_PRIVATE_SERVICE_ENDPOINTS=true` 并确保进程读到了它） |
| 页面报 `Live2D Cubism MotionSync Core is not loaded` | 无 MotionSync 时宿主自动回退到 Rust 预计算 60 Hz 包络（或产品站点无包络行的 `airlipsync_voice` 伪口型），渲染不中断；需要完整 MotionSync 波形口型时放置 `live2dcubismmotionsynccore.min.js`（云端底座默认已缓存到 `cloud-site/vendor/`） |
| 页面报 WebGL2 不可用或 `GL_INVALID_OPERATION` 相关黑帧警告 | 先确认 Chrome 支持 SwiftShader / 硬件 GL；Linux 开 `render.gpu: true` 时确认 `render.chromeArgs` 含对应 Vulkan ANGLE 参数。GPU YUV 转换只在 `width % 4 === 0 && height % 2 === 0` 时启用；若共享上下文遇到非标准 framebuffer 格式，代码已按 `ctxAttrs.alpha === false` 自动改用 `RGB8` 源纹理避免 `1282` 错误，仍黑帧时看控制台是否有非 `NO_ERROR` warn 并尝试关闭 `render.gpu` 排查 |
| 渲染很慢 | 软渲染（SwiftShader）本身慢；可降低 `video.width/height`、开 `render.gpu`（确认 WebGL renderer 不是 SwiftShader）、检查 `captureMode: auto` 探测是否因 5 帧超 250ms 落到原始帧管道（看页面 warn 日志）、确认 `video.watermark` 为空（非空会强制走 JPEG 慢路径） |
| 中途连接断开，输出目录没有 MP4 但残留 `.partial.*` 或旧文件 | Rust `PipeSession` 正常只保留成功原子改名后的 MP4，断连/abort 会删除 `.partial`；若仍有 `.partial` 残留，检查是否走了非 Rust 的 ffmpeg 外部封装或进程被 `SIGKILL` 硬杀（硬杀无法执行清理钩子） |
| 视频没有声音 | `tts.enabled`（`.env.example` 模板默认 `false`！）、`tts.provider`、`tts.voices`/`tts.defaultVoice`/`tts.voicesFile` 是否配置（只给 `loraAdapter` **没有参考音频不算有音色参考**，会静音！）、`tts.baseUrl` 是否可达、`security.allowPrivateServiceEndpoints` 是否允许内网地址；用 `npm run tts:check -- --synthesize` 试音（自动读 `.env`，需 `tts.enabled: true`）。BGM 没有声音先查 `bgm.enabled` 与底本/云端是否有 `sound_bgm*` cue |
| 部分台词静音 | 看 **API 结果 `tts` 报告对象里的字段**（`tts.silentSpeakers` / `tts.failedSpeakers` / `tts.nonJapaneseSpeakers`——注意它们是响应/`story.json` 里的结果报告字段，**不是 `config.yaml` 键**）：`silentLines` 多为缺参考音频（`refAudioPath`/`refAudioPaths`/`defaultVoice.refAudioPath` 都没有），`failedLines` 为重试耗尽失败，`nonJapaneseLines` 为 Irodori 非日文行跳过。`tts.required: false` 时这些不会写进顶层 `warnings` |
| Irodori 下部分台词没读原句而是发出「ふぅ／あっ」等语气声 | 若原句是纯省略号/标点（如 `……`），`normalizeIrodoriSpeechText` 会按 caption/emotion 把它转成拟声提示（这是刻意行为）。若不想要这种处理，在 `text`/`ttsText` 写实际日文台词 |
| Irodori 下部分台词没有声音且计入 `nonJapaneseLines` | 看 `tts` 结果报告的 `nonJapaneseLines` / `nonJapaneseSpeakers`：这些行不满足日文判定（无假名且未满足日文剧本/已翻译/`ttsText` 条件），检查 `llm.translateForTts` 是否被关（或请求/配置中写成不存在的 `tts.translateForTts`——正确键在 `llm` 下）。注意反过来，翻译失败时 `translated` 仍被置 `true`，无假名纯汉字中文句也可能被误送 Irodori 读成怪音（已知代码缺陷） |
| TTS 服务返回 401/403 或宿主完全没带 API Key | `tts.apiKeyEnv` **默认为空字符串**，不会自动读 `OURNOTES_TTS_API_KEY`！必须设置 `tts.apiKeyEnv: OURNOTES_TTS_API_KEY`（或 env `OURNOTES_TTS_API_KEY_ENV=OURNOTES_TTS_API_KEY`）并保证 `OURNOTES_TTS_API_KEY` 的值在进程环境中 |
| `npm run tts:check` 在列表模式下也退出 1 | `tts-check.mjs` 在判断 `--synthesize` 之前就先要求 `tts.enabled: true` 且 `tts.baseUrl` 非空——即使只想列音色，`tts.enabled: false` 或 `baseUrl` 空也会失败退出 1 |
| `warnings` 或 stageWarnings 里出现 `nonJapaneseTtsCaption` | AI 写的行级 `ttsCaption` 被 `normalizeVoiceDirection` 的“含汉字但无假名”规则丢弃（不写进该条 direction，并推 `{ code: "nonJapaneseTtsCaption", message: "line <id>: dropped non-Japanese ttsCaption ..." }`）。该句会回退到清洗后非空的音色 `caption`/`promptText`/`defaultCaption`，全空则请求体省略 `caption`。注意另外几处丢弃时不写该 warning：故事初归一化、`alignScriptTtsEmotionsAndCaptions` 与 `VoiceBook.resolveFor` 丢弃时静默 `delete`/回退、`directorReview` patch 丢弃时置 `""` |
| 所有角色同一个声音 | 看 `tts` 结果报告的 `fallbackSpeakers`：这些角色没有匹配到命名音色而落到了 `defaultVoice`；给对应 `voices[]` 补 `aliases`（支持 `characterName`/`name`，注意单字母别名容易被包含匹配误撞） |
| 运行了 `npm run test:host` 但 `rustExport.test.mjs` 失败 | 缺 Rust 构建产物。先 `npm run build:rust` 再跑；CI `release.yml` 目前也漏了这一步（见[测试](#测试)） |
| `audit:stories` 退出码 2、报 JSON 解析失败或 `--manifest must contain ...` | `--episode` 传了 `.json.gz`（只收未压缩 JSON，请用上文 `readEntry` 导出方法）或 `--manifest` 缺了 `requires.commands` / `story.commands` 其中一个；退出码 2 表示参数/输入问题，退出码 1 才是审计规则不通过 |
| 转场变成了默认转场，但没有任何 warning 提示原本指定的规则名 | 云端缺失规则转场的打包回退是静默的（`bundleSiteEpisodeAssets` 把缺失的 `TargetAssetName` 置为 `""` 而不写 warning）。若看到 `UIError: ... rule texture not in the data`，说明规则条目在但贴图 metadata 缺失（回退只查 `item.transition` 不查贴图），需清理缓存中对应 `official-bundles`/`ui` 条目或检查云端资源后重试 |
| staged 剧本出现连续两次淡出、第二次颜色变黑且丢掉指定 `fadeRule` | 已知回归：AI 的 `validateAndFixStory` 在非末尾 `fade: "out"` 后插入了 `frameStop`/`postEffectStop`，破坏了编译器对 `fade: out` → `scene` 相邻性的判断（编译器本来就会在切场黑场里 `closeSceneEffects`）。在修复代码前可留意含淡出且挂着 `frame`/`postEffect` 的切场片段（完整根因与证据见[导演脚本](story-director.md#校验与自动修复)及问题清单） |
| 编码失败或 `video.encoder` 没走预期的硬件编码 | `health`（需 `authed` 才给完整路径）看 ffmpeg；先设 `video.encoder: libx264` 排查软编是否正常。注意 JS 回退编码器表键名是 `nvidia`/`amd`/`intel`/`intelLowPower`/`libx264`，写 `nvenc`/`qsv`/`vaapi` 在 JS 回退里会落到软编（Rust 路径支持 `nvenc`/`qsv`/`vaapi` 等名） |
| LLM 401/403 或备用模型没接管 | 401/403 属于跨模型禁回退状态（直接抛出，不换 `fallbackModels`）；检查环境变量是否设置、`llm.baseUrl` 是否是 OpenAI Chat Completions 兼容端点。`404`、`429`、超时、`5xx`、截断/空回答才在重试耗尽后切下一个备用模型（`400`/`422` 在 `json:true` 时也不切备用，而是触发 `json:false` 从链首重跑） |
| `stageModels` 里配了 `temperature` 没效果，或 `model` 没换回全局主模型 | `dialogue-polish`/`dialogue-persona-critic`/`hybrid-explore`/`tts-translate`/`tts-emotion` 的调用方硬编码了 `opts.temperature` 会压过 stage `temperature`；阶段一旦写了 `override.model`，全局 `llm.model` 就不在该阶段链里（除非手动加进 fallback 列表）；阶段匹配命中即返回不合并（见 [LLM 路由与模型回退](#llm-路由与模型回退)） |
| 队列一直等待 | `GET /api/v1/status` 看 `running/waiting`；`queue.concurrency` 默认只有 `1`，`MEMORY_PROFILE=low` 也会把它设为 `1` |
| 站点脚本新台词显示方块 | 用 `site-story` 编译（会切换 browser-font）；不要直接手改底本 episode 文本而不更新字体 |
| 动作/表情不生效 | 名称必须是该模型真实存在的 `mtn_*` / `exp_*`（stem 不带后缀时编译器按槽位 `L/C/R` 解析；若 linter 替换成了带显式 `_C` 后缀的 idle 名，编译器会原样保留 `_C`）；目标必须在台上 |
