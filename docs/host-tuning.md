# 宿主调优记录（历史存档：2026-11-12 至 2026-11-13）

> **历史快照声明（请勿直接照抄部署参数）**：本文记录的是 2026-11-12 至 2026-11-13 一台特定 Linux 服务器上的调优实验与故障复盘。当时的管线与今天（2026-12-26 代码状态）已有很大不同：
> - 当时渲染页走的是**逐帧 POST JPEG 到宿主的采集路径**（下文第 4 节详细描述了那条路径的 `Failed to fetch` 故障）；现在默认走的是 GPU YUV（4-slot PBO、BT.709 I420/NV12）经 Rust WebSocket 原始帧桥或 HTTP `/rawframe` 原始帧管道的采集路径，采集回退链见 [渲染宿主](host.md#渲染管线)。
> - 当时宿主仓库尚未移除 AstrBot 插件目录，文中提到的插件侧参数与测试行均为**当时历史记录**，当前仓库不随附任何机器人插件；外部 HTTP 调用方应按纯 HTTP 客户端超时与并发原则配置。
> - 下文的成片音量读数（如 max -2.4 dB / -6.9 dB）是在事件混音引入 SE 总线 `0.80`、CRI BGM ducking 与 `-1 dBFS` `tanh` 软限幅**之前**测得的；现在导出混音峰值会被软限幅限制在约 `-1 dBFS` 天花板附近（有损 AAC 编码后仍可能有极轻微过冲）。
> - 当前配置字段、预设优先级、渲染/编码参数与排障请以 [渲染宿主](host.md) 和 [config.example.yaml](../config.example.yaml) 为准。下文保留的原始测量数据用于解释当时为什么调那些参数，不代表当前默认管线性能指标。

本文只记录当时部署环境相关的调优，不改代码路径。当时服务器硬件与另一项目共用：i5-4590（4 核）、15.9 GB 内存、CMP 40HX 8 GB 显存、Irodori-TTS `:8088`。

## 1. 编码：改用系统 ffmpeg（NVENC）

`ffmpeg-static` 的构建不包含 `h264_nvenc`。`encoder: auto` 时宿主会探测 NVENC、AMF、QSV（并与 libx264 测速比较）择优选择硬件编码器或回退 `libx264` 软编（当前精确探测顺序与 JS/Rust 编码器表差异见 [渲染宿主 · 渲染管线](host.md#渲染管线)）。当时服务器配置：

```yaml
video:
  ffmpegPath: /usr/bin/ffmpeg   # 当时的系统 ffmpeg（7.1.3，带 h264_nvenc）；对应环境变量 OURNOTES_FFMPEG
  crf: 28                        # NVENC 的 -cq 也跟随这个值（JS 编码器表会把参数里的字面 "20" 替换成 crf）
```

当时实测（12 句、36 秒、1079 帧，JPEG 上传管线时代）：

| 配置 | 编码器 | 渲染段 | 成片 |
| --- | --- | --- | --- |
| 优化前 | libx264 | 195.2 s | 4.33 MB（0.96 Mbps） |
| 优化后 crf20 | h264_nvenc | 96.8 s | 20.6 MB（4.6 Mbps） |
| 优化后 crf28 | h264_nvenc | 96.8 s | 5.87 MB（1.31 Mbps） |

`-cq 20` 的 NVENC 码率远高于 x264 crf20；当时 crf28 与 SekaiTheater 的成片码率大致相当，画质在 1300x600 下没有可见劣化。

## 2. 并发

当时设置 `queue.concurrency: 2`（代码默认是 `1`）。两个 36 秒任务同时运行时（历史数据）：

- 各任务 163 s 完成（单任务 109 s），吞吐从 1 个/109 s 提升到 2 个/163 s（约 1.34 倍）。
- 显存峰值 5.3 GB（当时 Irodori 缓存 8 个 LoRA）；把 Irodori 服务端的 LoRA 缓存上限降到 3 后，同一场景显存余量约 4 GB。注意这个缓存上限是 **Irodori 服务自身**的运行参数，不是 NotesTheater 的 YAML 配置项。
- CPU 4 核接近饱和，当时不建议再提高并发。更多请求由队列（`maxSize: 20`）承接。

## 3. 与共享 TTS 的关系

当时 Irodori 服务只有一个合成槽位，其他业务 TTS 高峰时每分钟 7–9 个请求。视频每句 TTS 需要排队 30–70 秒，是当时导出耗时的主要部分：

- 已验证的 2 句视频（TTS + 渲染）整单约 74 s（低峰）；
- 12 句纯渲染（无 TTS）约 109 s；
- 4 句 TTS 在混合负载下的整单时间当时记录在外部测试笔记里（未随本仓归档）。

因此外部调用方（例如直接调 HTTP `/api/v1/generate` 的客户端或机器人服务）当时建议把**整体请求超时**设为 **3600 秒**（对应本 API 的 `timeout` 参数或客户端自身超时；注意 API 的 `timeout` 默认 1,800,000 ms 即 30 分钟，同步请求超时会取消任务），客户端同时下发的并发控制在 **2 个以内**。不要在共享 Irodori 已饱和时继续提高宿主 `queue.concurrency` 或 `tts.concurrency`。当前仓库自身不包含外部客户端的超时配置项。

## 4. 稳定性

- 客户端断连会 abort 剧本生成并取消渲染任务；排队中/运行中取消都会释放 Chrome。Rust 导出路径现在还会在 WebSocket 断开时对 Pipe 与 File 目标都执行 `abort()` 清理 `.partial` 半成品文件。
- **浏览器崩溃快速失败**：渲染器用 `Browser.onClosed()` 与页面结果做 race。`kill -9` Chrome 主进程后任务在 5 秒内失败（`the browser closed before the render page reported a result`），队列立即释放，不会占槽到 `render.taskTimeoutMs`。当时服务器把该上限从 1 小时降到 30 分钟作为卡死兜底（代码默认 `render.taskTimeoutMs` 为 1,800,000 ms 即 30 分钟）。
- 当时服务器上的 `render-healthcheck.timer` 每 2 分钟探测 `/api/v1/health`，连续 3 次失败才重启 unit（这是当时宿主机的 systemd timer 配置，仓库 `docker-compose*.yml` 使用容器自身的健康检查，不依赖该 unit）。
- **当时 JPEG 逐帧 POST 上传重试与帧体重编码（历史路径记录）**：在 2026-11-13 的旧 capture 路径下，渲染页每帧 POST 一次 JPEG。当时生产上出现两次长片失败（01:38、02:10），第二次的重试日志为 `frame 3873: Failed to fetch (after 3 attempts)`；同一时刻页面把字符串结果 POST 回宿主却成功，说明不是整机或结果通道中断。合成压测（6000 帧小 JPEG、6000 帧 WebGL 671KB/帧共 3.9GB）全部通过，排除了请求数/字节上限。当时的修复分三层：
  1. 每个响应的 `ok` body 都读掉，连接及时回到 Chrome 的复用池，不再堆积未读响应导致的陈旧 keep-alive socket。
  2. 帧体先 `arrayBuffer()` 再上传，请求体不再依赖 Blob 存储的延迟读取。
  3. 帧上传失败时重新编码/读取字节再重试，而不是复用可能已失效的请求体，错误带帧号与尝试次数。

  **在当前代码中的对应情况**：页面服务端 `keepAliveTimeout` 保持在 **120 秒**（`120000` ms）仍然有效；CDP `Network.loadingFailed` 日志与页面上报栈保留逻辑仍然有效。但当前默认管线已不再逐帧 POST JPEG，而是走原始帧管道：
  - Rust WS 二进制桥发送前会 `await bridge.waitDrain(16 * 1024 * 1024)`（16 MiB 背压），并通过 `RawFramePipeSender` 的 `sendChain` 严格串行发送（后一批一定等前一批发送 promise settle 后才发起）；
  - HTTP 原始帧回退路径 POST `/job/:id/rawframe`（`application/octet-stream`， attempts 3）同样在 `sendChain` 上串行执行，且 `maxInFlight: 1` 限制排队预拷贝批缓冲深度，并有 `lastFrameInPending`/`lastFrameInFlight` 回收守卫与 Rust 侧有界队列（`QUEUED_FRAMES = 8`）背压，详见 [渲染宿主](host.md#渲染管线)。
  历史验证记录：旧路径修复后 60 句、165.5 秒、4965 帧长片 373.8s 成功，跨过 3873 帧且 0 条告警。
- **TTS 重试**：当时服务器设 `tts.retries: 5`（代码默认 `1`，范围 `0..5`；退避间隔 0.5 + 1 + 2 + 4 + 8 秒）。Irodori 短时重启（实测 2–7 秒）不再把整段台词变成静音；当时 02:03 一次 2 秒重启曾让 19 句被跳过（计入 `failedLines`）。
- **CDP Network 域默认关闭**（至今仍有效）：调试请求失败时曾启用 `Network.enable`。2026-11-13 的 3 角色带 TTS 剧本在页面加载约 10 秒后 `DevTools socket closed`，但 Chrome 进程仍存活（`exitCode=null`）；加缓冲上限仍复现，不启用 Network 域后同一剧本正常渲染。现在仍然只有显式设 `OURNOTES_CDP_NETWORK=1` 时才开启 CDP Network 域（`scripts/lib/story-author/chrome.js` 直接读取该环境变量）。浏览器退出或 WS 关闭会记录 exitCode、signal 和 Chrome stderr 尾部，便于定位。
- 站点写入由 `_withSiteWrite` 串行化，manifest / stories.json 原子写入；并发渲染不会互相覆盖（内容寻址资产已存在时不重写，避免并发读取截断）。

## 5. 实测（历史数据存档）

以下数字均为 2026-11-12 至 2026-11-13 在旧 JPEG 采集路径与软限幅引入前的混音管线上测得：

| 场景 | 结果 |
| --- | --- |
| 12 句纯渲染（36 s，1079 帧） | 207.5 s → 108.6 s（NVENC + 空闲 GPU 修复） |
| 2 个 36 s 任务并发 | 各 163 s，吞吐约 1.34 倍，显存峰值 5.3 GB |
| 2 句 + TTS（11.4 s） | 107.9 s，2/2 句有声，mean -22.7 dB / max -6.9 dB |
| 渲染中 kill Chrome | 5 s 内任务失败，队列释放；下一个任务 54 s 成功 |
| 当时外部 AstrBot 插件的测试（该插件源码现已不在本仓） | 23 passed + 3 subtests |
| 当时的单元/宿主测试规模 | 525 + 178 passed（1/3 skip），lint 干净（当前测试数量以本仓 `npm test` / `npm run test:host` 实测为准，见 [host.md](host.md#测试)） |
| 似梦非梦的身影（38 句 / 3 角色 / TTS） | 5609 帧，187.0 s，32.2 MB；38/38 有声，音频 mean -21.3 dB / max -2.4 dB（软限幅加入前数据） |
