# NotesTheater 渲染宿主（host）

无头、纯 API 的 Our Notes 风格 Live2D 视频渲染后端（`notes-theater-host`）。它运行真实的 `StorySession` ADV 播放器（游戏剧情 UI、Live2D 着色器、13:6 舞台），并在后端完成队列、自适应 RAG 检索、AI 编剧、GPT-SoVITS / Irodori TTS、按需云端资产物化、逐帧采集、事件驱动音频混音与 MP4 编码。

按站点数据格式分两条引擎路径：
- **默认云端运行时与本地站点格式**（`paths.siteFormat` 非空，或未设 `paths.site` 的默认云端模式）：`siteEngine: true`，浏览器从 `/site-engine/` 加载 npm 依赖别名 `ournotes-player-site`（`npm:ournotes-player@0.1.8`）里的 `StorySession`。
- **本地产品站点格式**（`paths.site` 指向 `nnnotes.product/1` 站点）：`siteEngine: false`，运行本仓库 `src/story/` 的 `StorySession`。

`compileScript` 层的导演脚本编译行为（平滑默认运镜时长、切场 `closeSceneEffects` 等）对两条路径都生效；`src/` 运行时内部特性只作用于 `siteEngine: false` 路径。

完整说明见 [../docs/host.md](../docs/host.md)（含 [LLM 路由与模型回退](../docs/host.md#llm-路由与模型回退) 与 [测试/基准/审计](../docs/host.md#测试)），导演脚本格式见 [../docs/story-director.md](../docs/story-director.md)，TTS 配置与试音见 [../docs/tts.md](../docs/tts.md)。

## 快速启动（仓库根目录执行，host 是 npm workspace）

```sh
npm install
npm run init-config  # 交互式生成 config.yaml 与 .env（也可手动 cp config.example.yaml config.yaml）
npm run build:rust   # 可选加速：编译 native/ournotes-export-rs 原生导出引擎（NAPI addon + CLI）。本地跑 test:host 前必须先跑这一步！

# 重要：裸机 npm scripts 不会自动读取 .env（.env 只有 Docker Compose 自动读）！
# 方式 A：用 Node 22+ 原生 --env-file 显式加载（跨平台）
node --env-file=.env host/tools/check.mjs     # 等价 npm run check：配置、29 份内置人设、ffmpeg、Chrome、站点模式、音色
node --env-file=.env host/main.js             # 等价 npm start：启动 API http://127.0.0.1:9881

# 方式 B（Bash/Zsh）：先导出 .env，再用 npm scripts
# set -a; . ./.env; set +a
# npm run check
# npm start

# tts:check 要求配置中 tts.enabled: true（即使只列音色不发请求，tts.enabled: false 也会报错退出 1）
node --env-file=.env host/tools/tts-check.mjs                  # 列出音色
node --env-file=.env host/tools/tts-check.mjs --synthesize     # 逐角色试音到 output/tts-check/（或在已导出 env 的 shell 里用 npm run tts:check -- --synthesize）
```

本地/内网 LLM、RAG、TTS 服务需要 `security.allowPrivateServiceEndpoints: true`（代码默认 `false`，`init-config` 向导与 `config.example.yaml` 已默认设为 `true`）。Docker 部署时 Compose 服务名为 `notes-theater`（默认镜像 `notes-theater:latest`，运维命令 `docker compose logs -f notes-theater`、`docker compose exec notes-theater npm run check`），镜像默认 `NODE_OPTIONS=--max-old-space-size=1536` 与 `OURNOTES_ASSETS_CLOUD_ONLY=true`，支持纯环境变量启动。

## 要点

- **零本地站点云端优先**：`paths.site` 与 `paths.siteFormat` 默认均为 `""`（本地代码默认 `assets.cloudOnly: false` 自动云端运行时；`assets.cloudOnly: true` / `OURNOTES_ASSETS_CLOUD_ONLY=true` 则是严格纯云端隔离、强制忽略本地站点路径）。启动时在 `paths.cache/cloud-site` 初始化云端底座，编译时按需拉取所用资产。
- **内置 29 份人设与管线选择**：`personas/` 内置 29 份 Our Notes 角色卡，省略 `story.personaDirs` 时自动发现（显式数组整体替换列表，可用 `auto`/`personas` 叠加；`OURNOTES_STORY_PERSONA_DIRS=none` 或 YAML `[]` 禁用）。`llm.pipeline` 支持 `staged`（默认）与 `single`，`hybrid` / `agent` 当前**走同一条生产管线**（Phase 1 用 3 个只读工具做探索，内部最多 4 轮、最后一轮强制总结，然后进入与 staged 相同的台词/分镜/配音导演与校验流程；二者仅结果元数据 `pipeline` 名不同）。`llm.agentFallbackToStaged` 只管 Phase 1 探索失败回退。`llm.fallbackModels`、`llm.modelExtraBody`、`llm.stageModels` 仅能在 `config.yaml` 配置（无环境变量映射）。
- **原生 Rust 加速与导出管线**：`host/export/` 与 `native/ournotes-export-rs/`（6 个 crate：`core`/`audio`/`encode`/`bridge`/`cli`/`napi`）提供 NAPI-RS / CLI 双后端：4-slot PBO overlap（`pboCount: 4`）、共享 WebGL2 上下文 NV12/I420 转换（`alpha: false` 时 `RGB8` 源纹理修正）、`RawFramePipeSender` 严格 FIFO `sendChain` 与 `lastFrame` 回收守卫、WS 16 字节头批包与 Rust `write_chunk_owned` `Arc` 零拷贝切片、零负载 `KIND_REPEAT_FRAME` 复帧、QSV `veryfast -async_depth 4` 与 VAAPI `low_power`、`.partial` 原子改名与断连清理。事件混音（`mix_recording_events` 与 JS 回退一致）带固定 SE 总线 `0.80`、CRI BGM ducking（Voice 0.65 / SE 0.80）与 `-1 dBFS` `tanh` 软限幅。未构建、不可用或报错时导出自动回退 JS/FFmpeg（但 `test:host` 要求本地产物存在）。
- **安全与密钥**：密钥只从 `*apiKeyEnv` 指向的环境变量读取。`tts.apiKeyEnv` 代码默认 `""`（不发送 TTS 密钥）——要让宿主读取 `OURNOTES_TTS_API_KEY`，需设 `tts.apiKeyEnv` 或 `OURNOTES_TTS_API_KEY_ENV` 为该变量名。TTS 音色表使用宿主自有结构（`tts.defaultVoice` 三键 + `tts.voices`/`tts.voicesFile`）。

命令行工具（不自动读 `.env`，需要环境变量时可改用 `node --env-file=.env <脚本>` 或在 shell 先导出）：

```sh
node host/tools/fetch-story.mjs --adv 10610 --lang ja --out resources/site
node host/tools/render-story.mjs --site resources/site --story stories/10610.json --lang ja \
  --core resources/site/vendor/live2dcubismcore.min.js --out output --job bdon-10610
node host/tools/site-story.mjs --site resources/site --base stories/10610.json --list --lang ja
node host/tools/ai-site-story.mjs --site resources/site --base stories/10610.json --lang ja \
  --prompt "ライブのあとの会話" --adv 90002 --minutes 2 --no-tts   # 没有 TTS 服务时加 --no-tts（工具默认 tts: true）
```
