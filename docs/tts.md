# TTS 配置与试音

宿主只读取自己的配置文件（`config.yaml` 的 `tts` 节，以及 `tts.voicesFile` 指向的音色表文件），支持两个 TTS 后端：

- `gpt-sovits`（默认 provider）：GPT-SoVITS 的 `api_v2` 接口（`POST /tts`），GPT/SoVITS 权重是服务端全局状态。
- `irodori`：Irodori-TTS-Server 的 OpenAI 兼容接口（`POST /v1/audio/speech`），参考音频 / LoRA adapter /
  caption / 采样参数跟着每个请求体走，服务端没有全局权重切换状态。

音色、参考音频、权重或 LoRA、情绪条目全部写在本宿主的配置里（`tts.defaultVoice` 加 `tts.voices` 或 `tts.voicesFile` 文件里的 `{ defaultVoice, voices }` 结构），可以单独备份、审查和迁移。音色条目的字段命名与 [SekaiTheater](https://github.com/yonglanws/SekaiTheater) 同源兼容（`characterName` 是 `name` 的别名、`emotion` 是 `label` 的别名），同一份 `voices.yaml` 基本可以原样在两个宿主之间复用；但宿主的包装结构不同（宿主顶层是 `tts`，`defaultVoice` 只接受三个键，具体差异见下文）。

早期版本曾直接复用外部机器人配置或旧扁平字段，现在这些键已彻底停用：`tts.astrbotConfig`、`tts.characters`、`tts.defaultRefAudioPath`、`tts.defaultPromptText` 会被 `loadConfig` 报为迁移错误（`npm run check` 失败）并丢弃，运行时不再读取。从外部 GPT-SoVITS 生态迁移过来的用户，只需把数据一次性抄成下面的格式（字段对应见文末第 9 节），之后任何外部程序改配置都不影响本服务。

## 1. 先准备 TTS 服务

### GPT-SoVITS

- GPT-SoVITS 已启动，`api_v2` 地址类似 `http://127.0.0.1:9880` 或 `http://192.168.1.10:9880`。
- 每个角色至少有一段干净人声参考（5~15 秒），以及这段音频**逐字一致**的文本（`promptText`）。两个后端都需要参考音频——只给 Irodori 配 `loraAdapter` 而没有参考音频也会被当成缺参考静音。
- 参考音频和权重路径是 **TTS 服务端进程看到的路径**。宿主跑在容器/远端时，不要写宿主本机的 Windows 盘符路径，除非服务端也看得到该挂载路径。
- 需要切换 GPT/SoVITS 权重时，服务端一次只加载一组权重：只要 `tts.voices` 里**任意一条**音色配了 `gptWeightsPath` 或 `sovitsWeightsPath`，宿主就会把 GPT-SoVITS 的合成并发强制降为 **1**（Irodori 不受影响、永不降并发）。**要么每个音色都配权重，要么都不配**：没配权重的音色会沿用服务端当前已加载的权重；混配时 `npm run check` 会给出权重混配 warning。
- 切权重（`/set_gpt_weights`、`/set_sovits_weights`）只有 HTTP `>=500` 时才按可重试处理，`408`/`429` 切权重失败不走重试。

### Irodori-TTS

Irodori-TTS-Server 提供 OpenAI 兼容的 `POST /v1/audio/speech`。`tts.baseUrl` 填**服务根地址**，不要自己带 `/v1`（客户端会自己拼 `${baseUrl去尾斜杠}/v1/audio/speech`；若填成 `http://127.0.0.1:8088/v1` 会请求到 `/v1/v1/audio/speech` 导致 404）：

```yaml
tts:
  provider: irodori
  baseUrl: http://192.168.1.10:8088
  irodori:
    variant: v4                        # v4（默认）| v5-mf | v5-rf（别名 v5 / v5-small -> v5-rf，v5-small-mf -> v5-mf）
    model: irodori-tts                 # 请求体顶层 model（默认 "irodori-tts"）
    responseFormat: wav                # wav | mp3 | ogg；非 wav 会用 ffmpeg 转成 48 kHz WAV 再进缓存/混音
    numSteps: 40                       # v4/v5-rf 默认 40（v5-rf + nonuniform 且未显式配 numSteps 时默认 24）；v5-mf 恒发固定 4
    tScheduleMode: linear              # v5-rf 时间调度：linear | sway | nonuniform（v5-mf/v4 不发）
    cfgScaleText: 3.0                  # 默认 3
    cfgScaleCaption: 3.0               # 默认 3（v4 caption CFG；v5-rf 一并发送）
    cfgScaleSpeaker: 5.0               # 默认 5
    cfgScaleStyle: 3.0                 # 默认 3（v5-rf style_caption CFG）
    cfgScaleTag: null                  # v5-rf tag CFG；null 省略（服务端默认 5）
    cfgScaleVoice: null                # v5-rf voice_caption CFG；null 省略（服务端默认 3）
    voiceCaption: ""                   # 全局兜底 voice_caption（仅 v5-rf 且无参考音频时发送）
    durationScale: 1.0                 # 默认 1；原样发送，服务端按 duration_scale / speed 计算（客户端不预除 speed）
    speakerKvScale: 1.15               # 默认 1.15；设为 0（或负数）表示请求里省略 speaker_kv_scale 参数（v5-mf 恒不发）
    speakerKvMinT: 0.9                 # 默认 0.9；仅 speaker_kv_scale > 0 时附带发送
    speakerKvMaxLayers: 0              # 默认 0；仅整数 >0 且 speaker_kv_scale > 0 时发送（0 = 省略该字段）
    timbreLockMode: normal             # normal（默认，普通句锁基础参考音）| off（解锁情绪参考音）
    specialSceneCfgScaleCaption: 3.6   # 默认 3.6（specialScene 时 caption/style CFG 的下限）
    clarityStyleEnabled: false         # v5：是否给非空 style_caption 追加情绪分桶的清晰度短语
    defaultStyleCaption: ""            # v5：行无显式 caption 时的兜底 style_caption（与 clarityStyleEnabled 无关）
    numCandidates: 1                   # 配置保留兼容（1~16）；v5 HTTP 请求恒发 num_candidates: 1
    chunkingEnabled: true              # 默认 true（发 chunking_enabled）
    chunkMinChars: 80                  # 默认 80；>0 时发 chunk_min_chars
    seed: -1                           # 默认 -1；只有整数 >=0 才发送 seed 字段，-1 省略交给服务端随机
    defaultLoraAdapter: ""             # 音色没写 loraAdapter 时的全局默认 LoRA（服务端路径）
    defaultCaption: ""                 # 音色 caption/promptText 都没有时的全局兜底 caption（见回退顺序）
    emotionLabels: []                  # 非空会自动打开 tts.emotion.enabled，并把这些标签并入情绪候选列表
```

- 每个请求自带 `ref_wav`（单参考，字段在 `irodori` 子对象内）或 `ref_wavs`（多参考数组，`irodori.ref_wavs` 与 `irodori.ref_wav` 互斥：非空 `refs` 优先发 `ref_wavs`，否则发单个 `ref_wav`）、`lora_adapter`、`caption`、`num_steps`、`cfg_scale_*`、`speaker_kv_*` 等，全部放在请求体的 **`irodori` 子对象**里（`chunking_enabled` 默认就会写入，所以 `irodori` 对象总存在）。顶层请求字段是 `model`、`input`（规范化后的朗读文本）、`response_format` 和 `speed`。
- 参考音频、LoRA adapter 目录是 **Irodori 服务端进程能看到的路径**。如果 GSV 和 Irodori 挂载点不同，同一份 `refAudioPath` 在 Irodori 上可能报 `No such file or directory`；这种情况在 `config.yaml` 的 `tts.voices` 里写同名条目、只覆盖 `refAudioPath` / `refAudioPaths` 即可（内联条目按字段覆盖 `voicesFile`）。
- Irodori **只读日文**（目标语言固定 `ja`，`tts.textLang` 不改变它的目标语言）：非日文剧本默认先用 LLM 把台词翻译成日文（开关是 **`llm.translateForTts`**，默认 `true`，env `OURNOTES_LLM_TRANSLATE`）。`llm.translateForTts` 关闭或翻译后仍不满足行级日文判定的句子，在 `tts.required: false`（默认）时静音跳过并计入 **API 结果 `tts` 报告对象**的 `nonJapaneseLines` / `nonJapaneseSpeakers`（同时打 warn 日志，**不写入顶层 job `warnings`**）；`tts.required: true` 时第一句非日文跳过就会直接抛错让整个任务失败。
- 行级“算不算日文”的判定比“必须含假名”略宽，纯标点句还有特殊处理：准确公式与边界见[第 5 节](#5-语言与翻译)，caption 的清洗与假名过滤规则见 [`ttsCaption` 清洗与非日文过滤](#ttscaption-清洗与非日文过滤)。

### Irodori v5（`v5-mf` / `v5-rf`）

`tts.irodori.variant` 默认 `v4`，v4 行为完全不变（保留 v4 的 `caption`、最多 2 个白名单行内 emoji、假名过滤、LoRA 与 v4 `speaker_kv_*` 逻辑）。切到 v5 时：

**`v5-mf`（MeanFlow 蒸馏，`Aratako/Irodori-TTS-v5-Small-MF`）**
- `irodori.num_steps` **恒为固定 `4`**（不管配置或角色写多少，直接发 `4`，不是 `Math.min(4, numSteps)`）。
- **绝不发送** `voice_caption`、`cfg_scale_*`、`lora_adapter`、`speaker_kv_*`、`t_schedule_mode`。
- 支持 `input` 标签、`style_caption`、参考音频（`ref_wav`/`ref_wavs`）和续写（`continuation_wav` + `original_text`）。

**`v5-rf`（标准 RF，`Aratako/Irodori-TTS-v5-Small`）**
- `num_steps` 默认 **`40`**（`config.js`、`requestBody`、YAML 示例一致；当 `t_schedule_mode` / `tScheduleMode` 为 `nonuniform` 且未显式配置 `numSteps` 时默认 `24`，对应上游 `NONUNIFORM_RF_STEPS`）。显式配置的 `numSteps`（1~40）生效。
- 支持 `voice_caption`（角色/全局 `voiceCaption` -> `irodori.voice_caption`）：**与参考音频互斥**——只要有 `ref_wav` 或 `ref_wavs`，参考音频优先、**绝不同时发送 `voice_caption`**；无参考音频且有 `voice_caption` 时也可正常发起合成（不会被“缺参考音频”拦截）。`v5-rf` 还透传 `cfg_scale_text`、`cfg_scale_caption`、`cfg_scale_speaker`、`cfg_scale_style`、`cfg_scale_tag`（配置非空时）、`cfg_scale_voice`（配置非空时）和 `t_schedule_mode`（`linear`/`sway`/`nonuniform`）。
- `lora_adapter` 对 `v5-rf` **透传**（只在 `v5-mf` 剥离）。注意 v5 服务端默认 `IRODORI_V5_DISABLE_LORA=1`，需要服务端设 `IRODORI_V5_DISABLE_LORA=0` 才会真正加载 LoRA。
- `speaker_kv_*`（`speaker_kv_scale`/`speaker_kv_min_t`/`speaker_kv_max_layers`）在 `v5-rf` **有参考音频**且 `speaker_kv_scale > 0` 时透传（服务端 `resolve_speaker_kv_options` 处理）；`v5-mf` 恒不发。

**两个 v5 变体共同的规则**
- **`num_candidates` 恒为 `1`**：即使配置了 `numCandidates: 4` 或角色 `numCandidates` 大于 1，v5 HTTP 请求也只发 `num_candidates: 1`。原因是 OpenAI 兼容 HTTP 封装只编码 `result.audio`（第一个候选音频），第 2~N 个候选在 HTTP 返回里被直接丢弃，多发步数纯属浪费。缓存键哈希的是实际发送的有效请求体，因此 `numCandidates` 配置在 2~16 之间变动不会改变有效请求、也不会无谓击穿缓存。
- **`durationScale` 与 `speed`**：客户端**不会**用 `durationScale` 预除 `speed`——服务端在 `app.py` 里自己计算 `duration_scale / speed`（`speed != 1.0` 时）。建议 `durationScale` 与 `speed`（或行级 `ttsSpeed`）**只设其中一个**；若两者同时设置，实际时长倍率即 `durationScale / speed`。
- **互斥与成对约束**：`ref_wavs` 与 `ref_wav` 互斥（非空 `refAudioPaths` 优先发 `ref_wavs`，否则发 `ref_wav`）；`voice_caption` 与参考音频互斥（ref 优先）；`continuation_wav` 必须与 `original_text` 同时非空才会发送，缺一两者都不发。
- **标签与 `input` 清洗（`irodoriV5.js`）**：
  - **剥掉全部 emoji**：所有 `Extended_Pictographic`、`Emoji_Presentation`、`Regional_Indicator`、肤色修饰符、VS16（`U+FE0F`）、keycap 组合符、emoji tag 字符、ZWJ 以及 `♩♪♫♬` 音符全部剥除（刻意**不用** `\p{Emoji}`，以免误伤 ASCII 数字、`#`、`*`）。日文标点 `、` `。` `！` `？` `…` `ー` `〜` `・` 均保留；方括号内的 emoji 也在标签校验前剥掉。v5 提示词明确要求不用 emoji、不把音符转成 emoji，且 `v5-mf` / `v5-rf` 提示词分开构造（`v5-rf` 提示词绝不出现 `v5-Small-MF`、`4 steps`、`without CFG or LoRA`）。v4 的行内 emoji 规则不变。
  - **标签小写与词表**：所有 `[...]` 内容小写、空白折叠；所有 `<scoped>` 标签名小写。只允许白名单 7 个闭合 scoped 标签（`soft, whisper, emphasis, stress, slow, fast, forceful`），单栈配对，交叉嵌套（如 `<soft><whisper>a</soft></whisper>`）不会产生破 XML。纯数字/无意义标签（`[2026]`、`[123]`）与 ASMR/NSFW 标签剥除；一行最多保留 4 个方括号标签。
  - **默认/情绪 tag 用 Tier-1 词表**：兜底默认 tag 为 **`[calm, composed]`**（绝不用 `[calm, natural]`）；悲伤类默认 `[dejected, breathy]`（不用裸 `[sad]`/`[sad, soft]`）；`scared` 映射到 `fearful`、`downcast` 映射到 `dejected`、`tired`/`low-energy` 映射到 `weary`。提示词示例只给 `[soft breathy sigh]`、`[laughing]`、`[soft breathy giggle]`、`[soft inhalation]`、`<soft>...</soft>` 等可靠写法，不再给 `[sighs]`/`[laughs]`/`[breath]`/`[soft]`。
  - **行首 delivery tag 判定与顺序**：只有 delivery 类 `[...]` 或 `<soft>`/`<whisper>` 包裹 delivery tag 才算满足行首 delivery tag；事件/声音 tag（`[pause]`、`[soft breathy sigh]`、`[soft inhalation]`、`[laughing]` 等；`[laughing through speech]` 属于 delivery）以及单独的 `<soft>`/`<slow>`/`<fast>`/`<forceful>` 都不算。规范顺序：声音 tag 在 `<soft>`/`<whisper>` **外**，delivery tag 在 `<soft>`/`<whisper>` **内** 且在 `<slow>`/`<fast>`/`<forceful>` **前**（如 `[soft breathy exhale]<soft>[teasing, breathy]…</soft>`、`[furious, shouting]<forceful>…</forceful>`）。已有合法行首 delivery 不重复前置；乱序（`<slow>[calm]...`、`<soft>[sound][delivery]...`）自动重排；缺 delivery 时在规范槽位补情绪默认 tag。
  - **舞台提示与未闭合碎片**：清理 `【...】`（含未闭合 `【...` 到行尾）、全角 `（...）`、中文半角 `(轻笑)` 及英文 `(laughs)`/`(sighs)` 舞台提示（已知 vocal cue 映射到 `[soft breathy chuckle]`、`[soft breathy sigh]`、`[soft inhalation]` 等 Tier-1 声音 tag，其余剥除），并清理 `<soft`（缺 `>`）等未闭合尖括号碎片。
- **续写不自动补行首标签**：当 `continuation_wav` + `original_text` 成对存在时，`ensureLeadingTag` 强制为 `false`（`requestBody`、`synthesize`、`synthesizeStory` 一致，幂等）——新文本是前文的延续，绝不自动前置 delivery tag 或 `[pause]`，但保留新文本里已写的显式标签。`original_text`  transcript 本身应带整句话的 delivery tag。
- **`defaultStyleCaption` 与 `clarityStyleEnabled` 语义**：
  - `defaultStyleCaption` 是**行没有显式 caption 时的兜底 `style_caption`**，与 `clarityStyleEnabled` 开关无关：只要行 `caption` 为空且 `defaultStyleCaption` 非空，就用它（两种开关组合都生效）。当行 caption 和 `defaultStyleCaption` 都为空时，`clarityStyleEnabled: true` 回退到默认 calm 清晰度短语，`false` 则省略 `style_caption`。
  - `clarityStyleEnabled: true` 控制**是否给非空 caption 追加情绪分桶清晰度短语**（`clarityStyleEnabled: false` 时非空 caption 原样保留，仅做 256 token / 1000 字符上限保护）。英文和日文 `base_caption` 都会合并，短语按**大小写不敏感去重**（base 内部与 base/suffix 之间都不会重复出现 `clear articulation`），分桶如下：
    - 高能量/紧张/愤怒/恐惧/兴奋/惊慌桶（`生气, 愤怒, 激动, 兴奋, 恐惧, 害怕, 紧张, 焦虑` 及对应英文/日文词；也看行 `emotion`）：**只加** `"clear articulation, intelligible diction"`，绝不加 `moderate pace`、`steady, even delivery`、`gentle natural tone`；自定义 `defaultStyleCaption` 里混入的这类冲突短语在该桶也会被滤掉。
    - sad/weary/soft/whisper 桶：追加 `"clear articulation, natural phrasing"`（不强迫 `moderate pace`）。
    - calm/neutral 桶：追加 `"steady, even delivery at a moderate pace, clear articulation"`（`DEFAULT_V5_CLARITY_STYLE_CAPTION`）。
  - 所有 v5 `style_caption` 上限 **256 token（保守估算：CJK 1 字 1 token，ASCII 取 `chars/3.5` 与 `words*1.3` 较大者）且不超过 1000 字符**，超限按分句（`, `）或单词/字符边界截断，绝不截半个英文单词。`sanitizeIrodoriCaption`、配音导演 `ttsCaption`、`alignScriptTtsEmotionsAndCaptions` 与导演终审 `ttsCaption` 在 v5 下都走这个英文 `style_caption` 分支（不写 v4 日文模板、不把 `...` 改成 `。`、不按 120 字硬切）。
- **导演终审 `ttsText` 一致性**：`buildDirectorReviewMessages` 上下文携带 `b.ttsText` 并在 v5 下提示 `ttsText` 与 `text` 的对应关系；`applyDirectorReviewPatches`（在 v5 下，由 `storyWriter`/`agentTools` 传入 `ttsVariant`）允许 `fields.ttsText`：若导演改了 `text` 且给了 `ttsText`，用 v5 清洗器清洗（保留合法标签）；若改了 `text` 没给 `ttsText`，用该行 `emotion` 等参数经 `normalizeV5SpeechText` 从新 `text` 重建带合法行首标签的 `ttsText`（而不是删掉标签或留过期 `ttsText`）；`text` 未实质改变时原 `ttsText` 不动。v4 下仍保持改 `text` 即 `delete beat.ttsText` 的原行为。

### 鉴权与网络前提（两个后端通用）

- `tts.apiKeyEnv` **代码默认是 `""`（空字符串）**——这意味着即使你在环境里设了 `OURNOTES_TTS_API_KEY=xxx`，只要没告诉宿主去读这个变量名，请求里就不会带任何 API Key！
  - 要让宿主发送 TTS Bearer 密钥，二选一：
    - 在 `config.yaml` 写 `tts: { apiKeyEnv: OURNOTES_TTS_API_KEY }`（或任意你自定义的环境变量名）；
    - 或设环境变量 `OURNOTES_TTS_API_KEY_ENV=OURNOTES_TTS_API_KEY`（这个环境变量的作用是**修改 `tts.apiKeyEnv` 的值**），然后在进程环境里提供 `OURNOTES_TTS_API_KEY` 的值。
  - TTS 相关的环境变量只有这几个：`OURNOTES_TTS_ENABLED`、`OURNOTES_TTS_PROVIDER`、`OURNOTES_TTS_BASE_URL`、`OURNOTES_TTS_API_KEY_ENV`、`OURNOTES_IRODORI_MODEL`、`OURNOTES_IRODORI_NUM_STEPS`。`tts.timeoutMs`、`tts.retries`、`tts.concurrency`、`tts.voicesFile` **都没有环境变量映射**。
- 本地/内网地址需要 `security.allowPrivateServiceEndpoints: true`（代码默认 `false`；若不开，默认 `http://127.0.0.1:9880` 本身就会报 `tts.baseUrl` 配置 error）。`init-config` 向导和 `config.example.yaml` 默认已把它设为 `true`。
- **裸机也会自动读 `.env`**：把 TTS 密钥写进 `<仓库根>/.env` 后，Docker Compose 和裸机入口（`npm start` / `npm run tts:check` / `npm run check`）都会自动加载（Node 22+ 内置 `process.loadEnvFile`）；已存在的 OS 环境变量优先（`.env` 不覆盖），自定义路径可用 OS 环境 `OURNOTES_ENV_FILE` 指定。

## 2. 最小配置

`config.yaml`（GPT-SoVITS 示例；`textLang` 代码默认是 `auto`，这里演示日文 GSV 音色显式写 `ja`）：

```yaml
security:
  allowPrivateServiceEndpoints: true   # 本地/内网 TTS 需要；纯公网服务可设 false

tts:
  enabled: true                        # 代码默认 true；.env.example 模板为无 TTS 快速启动设成了 false
  provider: gpt-sovits                 # gpt-sovits | irodori
  baseUrl: http://127.0.0.1:9880       # Irodori 填服务根地址（不要带 /v1）
  textLang: ja                         # 代码默认 auto（跟剧本语言）；GSV 音色说什么语言就写什么语言（Irodori 目标固定 ja）
  promptLang: ja                       # 参考音频默认语言（默认 "ja"）
  defaultVoice:
    refAudioPath: /srv/gpt-sovits/refs/default.wav
    promptText: 参考音频里说的话
    # promptLang: ja                   # defaultVoice 只支持 refAudioPath / promptText / promptLang 三个键！
  voices: []
```

- `tts.defaultVoice` **只接受** `refAudioPath`、`promptText`、`promptLang` 三个键（`config.js` 和 `voices.js` 都会丢弃其它键并给出 `unknown field` warning）。所以 `defaultVoice` **不支持** `refAudioPaths`、`caption`、`loraAdapter`：想给未命中角色配默认 LoRA 请用 `tts.irodori.defaultLoraAdapter`，默认 caption 用 `tts.irodori.defaultCaption`。
- 只有 `defaultVoice` 时所有角色共用一个参考音色。要给角色分配独立音色，加 `tts.voices` 或 `tts.voicesFile`（`voicesFile` 相对路径相对**仓库根目录**解析，与 `config.yaml` 文件放在哪里无关；`voicesFile` 无 env 覆盖）。
- 切到 Irodori 最少改三处：`provider: irodori`、`baseUrl` 换成服务根地址（不带 `/v1`）、确认音色有服务端可见的参考音频；`tts.irodori` 全套默认值已在上一节列出，不用逐项照抄。
- `tts` 请求健壮性默认值（无 env）：`timeoutMs: 60000`（最小 `1000` ms）、`retries: 1`（范围 `0..5`；可重试的情况包括连接失败、超时、HTTP `408`/`429`/`>=500`、空音频响应，退避间隔依次为 `0.5s / 1s / 2s / 4s / 8s`。注意：HTTP 200 但 `content-type` 是 `application/json` 的错误 JSON 体不会按可重试处理）、`concurrency: 2`（范围 `1..16`；GPT-SoVITS 有任何一条音色配了权重时强制降为 1）。

## 3. 角色音色

角色少时直接写在 `config.yaml`：

```yaml
tts:
  voices:
    - name: 高松灯
      aliases: [灯, 高松燈, tomori]
      refAudioPath: /srv/gpt-sovits/refs/tomori.wav
      promptText: そよちゃんだけじゃなくて、みんなとも共感できるところがあるんじゃないかって
      promptLang: ja
```

角色多时单独放 `voices.yaml`（推荐，`config.example.yaml` 里已有注释）：

```yaml
# voices.yaml（在 config.yaml 里写 tts.voicesFile: "voices.yaml"）
defaultVoice:
  refAudioPath: /srv/gpt-sovits/refs/default.wav
  promptText: 参考音频里说的话

voices:
  - name: 高松灯
    aliases: [灯, 高松燈, tomori]
    refAudioPath: /srv/gpt-sovits/refs/tomori.wav
    promptText: そよちゃんだけじゃなくて、みんなとも共感できるところがあるんじゃないかって
    promptLang: ja
    gptWeightsPath: /srv/gpt-sovits/models/tomori/tomori.ckpt
    sovitsWeightsPath: /srv/gpt-sovits/models/tomori/tomori.pth
    emotions:
      - label: 开心喜悦
        refAudioPath: /srv/gpt-sovits/refs/tomori-happy.wav
        promptText: うれしい！ありがとう！
        promptLang: ja
```

Our Notes 角色在 Irodori 下的角色块示例（与 `voices.example.yaml` 同款，`characterName` 是 `name` 的别名，`emotion` 是 `label` 的别名）：

```yaml
# voices.yaml
voices:
  - characterName: 千早爱音
    aliases: [爱音, 千早愛音, Chihaya Anon, anon]
    loraAdapter: /srv/Irodori-TTS/models/LoRA/ournotes/千早爱音/lora_adapter
    refAudioPath: /srv/Irodori-TTS/models/LoRA/ournotes/千早爱音/refs/main.wav
    caption: 明るく、軽やかな口調で話している。
    numSteps: 32
    emotions:
      - emotion: 开心
        refAudioPath: /srv/Irodori-TTS/models/LoRA/ournotes/千早爱音/refs/happy.wav
        caption: 嬉しそうに、弾むように話している。
```

```yaml
# config.yaml
tts:
  voicesFile: "voices.yaml"
```

`tts.voices` 与 `voicesFile` 同时存在时，按同名（匹配规则同下）合并音色条目：同名字段内联值覆盖文件值，`aliases` 做并集合并；`emotions` 只有内联条目显式写了 `emotions` 才整体替换文件里的 `emotions`。这样可以在 `config.yaml` 里临时改一个角色的语速或换一套 Irodori 参考音频路径，而不用改主音色表。

### 字段白名单与校验范围

`voices[]` 允许出现的字段（其它未知字段会被报 `unknown field` warning 并忽略）：

`name`（别名 `characterName`）、`aliases`、`refAudioPath`、`refAudioPaths`、`promptText`、`promptLang`、`gptWeightsPath`、`sovitsWeightsPath`、`loraAdapter`、`caption`、`speed`、`numSteps`、`speakerKvScale`、`speakerKvMinT`、`speakerKvMaxLayers`、`cfgScaleCaption`、`cfgScaleSpeaker`、`voiceCaption`、`continuationWav`、`originalText`、`numCandidates`、`durationScale`、`cfgScaleText`、`cfgScaleVoice`、`cfgScaleStyle`、`cfgScaleTag`、`tScheduleMode`、`speedFactor`、`temperature`、`topK`、`topP`、`repetitionPenalty`、`fragmentInterval`、`emotions`。

数值字段范围（越界会产生校验报错/规范化处理）：

| 字段 | 允许范围 | 适用说明 |
| --- | --- | --- |
| `speedFactor` | `0.5` ~ `2` | GSV 主语速字段；Irodori 也会在没有 `speed` 时经回退链用到它 |
| `speed` | `0.25` ~ `4` | Irodori 语速字段；**但未写 `speedFactor` 时也会回退进 GSV 的 `speed_factor`**（见下） |
| `numSteps` | 整数 `1` ~ `200` | Irodori `num_steps`（`>0` 才发，否则回退 `tts.irodori.numSteps`；`v5-mf` 发送恒为 `4`，`v5-rf` 默认 `40`） |
| `speakerKvScale` | `0` ~ `3` | `>0` 时发 `speaker_kv_scale`，设 `0` 是**请求省略该参数、用服务端默认**（不是向服务端发显式关闭指令）；v4 走原逻辑，v5 仅 `v5-rf` 有参考音频时发送（v4 只读角色 `v` 上的值） |
| `speakerKvMinT` | `0` ~ `1` | 仅在 `speaker_kv_scale > 0` 时发送 |
| `speakerKvMaxLayers` | 整数 `0` ~ `64` | 仅在 `speaker_kv_scale > 0` 且为整数 `>0` 时发送 |
| `cfgScaleCaption` / `cfgScaleSpeaker` | `0` ~ `10` | Irodori `cfg_scale_caption` / `cfg_scale_speaker`；**角色级和情绪/预设条目都支持**覆盖 |
| `cfgScaleText` / `cfgScaleVoice` / `cfgScaleStyle` / `cfgScaleTag` | `0` ~ `10` | `v5-rf` 对应 `cfg_scale_*` 覆盖（`cfgScaleTag`/`cfgScaleVoice` 仅在有限数值时发送；`v5-mf` 不发 CFG，v4 不读这些新增字段） |
| `numCandidates` | 整数 `1` ~ `16` | 配置接受，但 v5 HTTP 恒发 `num_candidates: 1`（HTTP 封装只返回第一个候选音频） |
| `durationScale` | `0.1` ~ `10` | v5 `duration_scale` 覆盖（原样发送，服务端算 `duration_scale / speed`；v4 仍只用 `tts.irodori.durationScale`） |
| `temperature` | `0` ~ `2` | **仅 GPT-SoVITS** 有效（Irodori 请求体不发送采样温度） |
| `topK` | 整数 `1` ~ `100` | 仅 GPT-SoVITS |
| `topP` | `0` ~ `1` | 仅 GPT-SoVITS |
| `repetitionPenalty` | `0.5` ~ `2` | 仅 GPT-SoVITS |
| `fragmentInterval` | `0` ~ `2` | 仅 GPT-SoVITS |

非数值可选字段：`voiceCaption`（字符串；仅 `v5-rf` 无参考音频时作为 `voice_caption` 发送）、`continuationWav` 与 `originalText`（字符串；v5 续写对，必须成对存在，否则角色条目两者一起忽略并告警）、`tScheduleMode`（`linear`/`sway`/`nonuniform`，非法值告警忽略；`v5-rf` 发送为 `t_schedule_mode`）。这些字段连同 `cfgScaleText` 等在 `emotions[]` 条目中也允许并可通过 `VoiceBook.resolveFor` 的 `pick` 覆盖角色值（`speakerKv*` 仍只读角色级，保持不变）。

`emotions[]`（或全局 `tts.emotion.presets[]`）允许出现的字段（`EMOTION_KEYS`）：

`label`（别名 `emotion`）、`refAudioPath`、`refAudioPaths`、`promptText`、`promptLang`、`loraAdapter`、`caption`、`speed`、`numSteps`、`cfgScaleCaption`、`cfgScaleSpeaker`、`voiceCaption`、`continuationWav`、`originalText`、`numCandidates`、`durationScale`、`cfgScaleText`、`cfgScaleVoice`、`cfgScaleStyle`、`cfgScaleTag`、`tScheduleMode`、`speedFactor`、`temperature`、`topK`、`topP`、`repetitionPenalty`、`fragmentInterval`。

**情绪条目明确不支持** `gptWeightsPath` / `sovitsWeightsPath`（GSV 权重只在角色级切换，不会按情绪切权重）；`speakerKvScale` / `speakerKvMinT` / `speakerKvMaxLayers` 也**不支持**按情绪覆盖（`resolveFor` 只读角色 `v` 上的值）。

| 常用字段 | 必填 | 精确说明与回退 |
| --- | --- | --- |
| `name` / `characterName` | 是 | 角色名；规范化匹配时去空格/`·`/`・`并转小写 |
| `aliases` | 否 | 日文名、罗马音、昵称等；会与 `story.personaDirs` 角色卡解析出的别名合并（有同名/变体保护，见“匹配顺序”） |
| `refAudioPath` / `refAudioPaths` | 是* | 单条参考音频路径 / 多参考数组（多参考仅 Irodori 用 `ref_wavs`；GSV 用单 `refAudioPath`）。缺省回落 `defaultVoice.refAudioPath` |
| `promptText` | GSV 必填对应文本 | GSV：必须与参考音频逐字一致，缺失影响发音质量。Irodori：**不作为逐字参考文本发送**，但在角色没有写 `caption` 时**会回退当作 Irodori 的 `caption`** 参与清洗（见下） |
| `promptLang` | 否 | 参考音频语言，回退顺序：情绪 `entry.promptLang` > 角色 `v.promptLang` > `defaultVoice.promptLang` > `tts.promptLang`（默认 `"ja"`）。GSV 请求体使用；Irodori 不用 |
| `caption` | 否（Irodori 核心） | Irodori 表演描述（建议日语）。精确回退顺序见下 |
| `loraAdapter` | 否 | Irodori PEFT LoRA adapter 目录（服务端路径）；回退：情绪/预设 `entry.loraAdapter` > 角色 `v.loraAdapter` > `tts.irodori.defaultLoraAdapter`。**即使 `timbreLockMode: normal` 锁定参考音频，情绪条目的 `loraAdapter` 也会生效覆盖角色默认 LoRA！** |
| `speed` / `speedFactor` | 否 | 见下方“语速优先级与夹紧” |
| `emotions` | 否 | 角色情绪条目列表，见第 4 节 |

\* **参考音频是合成的硬前提**：`hasVoiceReference` 只检查 `refAudioPath`（非空）或 `refAudioPaths`（非空数组），**只配 `loraAdapter` 不算有参考音频**！如果某角色解析后的 `refAudioPath`/`refAudioPaths` 为空：
- `tts.required: false`（默认）：该句静音跳过，计入 `silentLines` / `silentSpeakers`（和日志）。
- `tts.required: true`：合成抛错导致任务失败。
- 已知配置提示不一致：`config.js` 的“未配音色”提示（`hasIrodoriLora`）在 Irodori 只配了 `defaultLoraAdapter` 而没有任何参考音频时不会提示缺失，但合成端仍会因缺参考音频静音。请始终给角色或 `defaultVoice.refAudioPath` 配上参考音频。

#### Irodori `caption` 的精确回退顺序

在 `VoiceBook.resolveFor` 与 `IrodoriClient.requestBody` 中（已对照代码实测），行级/音色 caption 按以下顺序确定，且**只在 Irodori 后端使用**：

1. 第一优先：beat 上的行级 `ttsCaption`（非空字符串）经 `sanitizeIrodoriCaption(rawLineCaption, { requireKanaForCjk: true })`（Irodori 下强制假名过滤）后非空 → 用它。
2. 否则用 `fallbackCaption`：`pick("caption", v?.caption || v?.promptText || cfg.irodori?.defaultCaption || "")`，展开即：
   - 命中了情绪/预设条目且其 `caption` 非空 → `entry.caption`；
   - 否则角色 `v.caption`（非空）；
   - 否则本角色 `v.promptText`（非空）；
   - 都没有 → 全局 `tts.irodori.defaultCaption`。
   Irodori 下该 `fallbackCaption` 也会走 `sanitizeIrodoriCaption(fallbackCaption, { requireKanaForCjk: true })` 清洗（剥身份词、120 字/4 分句截断、含汉字无假名过滤）。
3. **未命中命名音色（`v === null`，落 `defaultVoice`）时**：`v` 不存在，所以顺序直接变成 `entry.caption`（若命中预设）→ **`tts.irodori.defaultCaption`**——**不会读 `defaultVoice.promptText`**！`defaultVoice.promptText` 只供 GPT-SoVITS 的 `prompt_text` 使用。
4. 最终在 `requestBody` 写进请求体前，若 `voice.caption` 非空还会再过一次 `sanitizeIrodoriCaption(voice.caption, { requireKanaForCjk: true })` 作为出口最后防线，非空才写 `irodori.caption`；若行级与 `fallbackCaption` 全被清空，则**请求体里完全不写 `caption` 字段**（让 Irodori 走纯参考音韵律条件，不会收到 `caption: ""`）。不含汉字的纯英文 caption（如 `"calm and warm delivery"`）与带假名的日文（如 `"静かに"`）都会正常保留；含汉字但零假名的纯汉字/中文 caption 会被丢弃。

#### 语速优先级与夹紧（两个后端差异很大）

`resolveFor` 里 `speed` 的原始值 `rawSpeed` 精确顺序（高优先级在前）：

1. 行级 `options.ttsSpeed`（即 beat 的 `ttsSpeed`，有限数字）；
2. 情绪/预设条目 `entry.speed`；
3. 情绪/预设条目 `entry.speedFactor`；
4. 角色 `v.speed`；
5. 角色 `v.speedFactor`；
6. 全局 `tts.speedFactor`（默认 `1`）。

Irodori 最终请求体里的 `speed`（`resolveFor` 先算一次，`requestBody` 再算一次夹紧，叠加结果如下）：
- `specialScene: true`：夹紧到 **`0.85` ~ `1.18`**；
- 否则，只要满足以下**任一**条件，就按常态范围 **`0.92` ~ `1.08`** 夹紧（四舍五入到 3 位小数）：行级写了 `ttsSpeed`、或 `timbreLockMode`（默认 `normal`）为 `"normal"`；
  - 因此：**行级 `ttsSpeed` 即使在 `timbreLockMode: "off"` 下也会被夹到 `0.92~1.08`**（除非该行同时是 `specialScene: true`，那时夹到 `0.85~1.18`）；
- 只有当 `timbreLockMode: "off"` 且非 `specialScene` 且该行没有写 `ttsSpeed` 时，`speed` 才**不夹紧**，直接用 `entry.speed` / `v.speed` 等原值（仍受配置字段校验 `speed` 0.25~4 / `speedFactor` 0.5~2 的边界约束）。

跨后端兼容提醒（GPT-SoVITS 也会受 `speed` 影响）：
- GSV 请求体发的是 `speed_factor: Number(voice.speedFactor ?? tts.speedFactor ?? 1)`，而 `resolveFor` 里 `speedFactor` 的计算是 `pick("speedFactor", v?.speedFactor ?? speed ?? 1)`。这意味着：**如果角色只写了 `speed`（比如 `speed: 1.25`）而没写 `speedFactor`，`v.speedFactor` 为空，就会用 `speed`（甚至行 `ttsSpeed`）回退填进 GSV 的 `speed_factor`**！反之，只要角色写了 `speedFactor`，GSV 就优先用 `speedFactor` 不受 `speed` 影响。
- `loraAdapter`、`caption`、`refAudioPaths`、`numSteps`、`cfgScale*`、`speakerKv*` 等只发给 Irodori；GSV 请求体只发 GSV 自有字段（`text`、`text_lang`、`ref_audio_path`、`prompt_text`、`prompt_lang`、`speed_factor`、`top_k`、`top_p`、`temperature`、`repetition_penalty`、`fragment_interval`、`media_type`、`seed` 等）。

### 匹配顺序

`synthesizeStory` 给 `resolveFor` 传入的候选查找名依次是 `[line.voiceName, line.speakerName, line.castId]`（先尝试显式指定的 `voiceName`，再尝试说话人显示名，再尝试卡司 id）。对其中每个名字，`voiceFor` 依次：

1. **精确匹配** `name` / `aliases`（经 `normName`：去空格、`·`、`・`，转小写并做兼容字符归一）。
2. **双向包含匹配**：候选名与音色名/别名存在一方包含另一方即算命中（`灯` 能匹配 `高松灯`，`そよ` 也能匹配 `長崎そよ`）。
   - 注意：包含匹配对**极短别名（尤其是单字符字母）**有风险——例如某个别名写成单字母 `A`，任何含字母 `a` 的罗马音都可能被它先撞到。别名尽量写 2 个字符以上或有区分度的完整名。
3. 全部候选名都不命中时返回 `matched: false`，落到 `defaultVoice`（计入 `fallbackLines` / `fallbackSpeakers`）。

角色卡别名自动合并进音色：加载音色表时，`story.personaDirs` 里同名角色卡解析出的 `aliases`（例如 `高松燈`、`tomori`）会合并到对应音色条目上。匹配角色卡时若一个角色卡同时被主音色和变体音色（例如 `白祥`）匹配，只让名字与角色卡同名的音色接收别名，避免精确名字被别的音色抢走。此外，`personaParser` 现在用 `explicitAliases` 门控特殊别名表（`50a9b56`/`c9e1bdf`），不再因为某角色卡正文提到了队友“墨提斯”“富士见夜子”等就把队友的别名塞进该角色卡——这同时保护了人设匹配和音色别名合并。

## 4. 情绪

先分清两个容易混淆的东西：**剧本自带的情绪标签**与 **LLM 自动判别情绪开关**。

- 每一行 `say` beat 上的 `emotion` 字段（由 AI 配音导演 `voiceDirection` 或你自己手写脚本产出）**始终会被传给 `resolveFor`** 去匹配角色 `emotions[].label` 或全局 `tts.emotion.presets[].label`——**与 `tts.emotion.enabled` 是 `true` 还是 `false` 无关**。即使 `enabled: false`，剧本里写了 `emotion: 开心` 照样会套用 `开心` 的情绪条目。
- `tts.emotion.enabled`（默认 `false`）只控制一件事：**是否额外调用 LLM（`judgeEmotions`，label `"tts-emotion"`，调用方固定温度 `0.2`）自动给台词判情绪**。
  - 触发条件苛刻：只有 `config.emotion?.enabled` 为真、**并且** `!hasHarnessDirection` 时才运行——而 `hasHarnessDirection = lines.some(l => l.emotion || l.ttsCaption)`，即只要 AI 已经为**任意一行**产出了 `emotion` 或 `ttsCaption`，就跳过 LLM 情绪判别，直接沿用行标签！默认 `llm.voiceDirection: true` 时 harness 基本都会产出标签，所以 LLM `judgeEmotions` 很少真正被调用。
  - 如果 `tts.irodori.emotionLabels` 非空，`config.js` 会自动把 `tts.emotion.enabled` 设为 `true`，同时 `labelsFor` 也会把这些标签并入候选标签列表。候选标签总集 `labelsFor` = 角色 `v.emotions` 的 label + 全局 `presets` 的 label + `emotion.labels` + `irodori.emotionLabels` 去重。
  - LLM 情绪判别出错不抛异常、不中断任务，只是拿不到新标签并回落到普通/已有标签，随后经 `smoothEmotions` 平滑。

命中某个 `emotion` 标签后（`resolveFor` 在 `v.emotions` 里先找同名 `label`，找不到再去全局 `cfg.emotion.presets` 找同名 `label`，**角色条目优先于全局同名 preset**），各参数按 `pick(key, fallback)` 规则：只有 `entry[key]` 不是 `undefined` / `null` / `""` 才覆盖 fallback。

### GPT-SoVITS 与 Irodori 的情绪作用差异

- **GPT-SoVITS**：
  - 角色 `emotions` 里有该标签且有 `refAudioPath` → 用情绪参考音频覆盖基础 `refAudioPath`（音色和语气都可能变，前提是参考音属于同一角色音色）。
  - 情绪条目或全局 preset 的 `speedFactor`、`temperature`、`topK`、`topP`、`promptText` 等按 `EMOTION_KEYS` 覆盖。
- **Irodori 与音色锁（`timbreLockMode`，默认 `"normal"`）**：
  - `lockTimbre = isIrodori && lockMode === "normal" && !specialScene`。在默认 `normal` 模式下的普通句：
    - **锁定基础参考音频**：`refAudioPath` 锁为基础 `v.refAudioPath`（或 `defaultVoice.refAudioPath`），`refAudioPaths` 锁为基础参考数组——情绪条目里的 `refAudioPath` / `refAudioPaths` **不会生效**！这样设计是为了避免换参考音导致音色漂移。
    - **仍然生效的情绪字段**：`caption`（表演描述）、`speed` / `speedFactor`（经夹紧）、`numSteps`、`cfgScaleCaption` / `cfgScaleSpeaker`，以及 `loraAdapter`（注意：`loraAdapter` **不被** `lockTimbre` 拦截，情绪条目写了不同 `loraAdapter` 照样换 adapter——换情绪后音色变了先查它！）。
  - **想解锁情绪参考音频**：设 `timbreLockMode: "off"`（解锁所有句子的情绪参考音，同时非行级语速不再夹紧到 0.92~1.08），或只对个别高潮句标 `specialScene: true`（只解锁该句的情绪参考音频并放宽语速夹紧到 `0.85~1.18`）。
  - `specialScene` 的效果与配额：
    - 配额上限（在归一化、配音导演和 `ttsText` 对齐多处执行）：说话行数 `n >= 7` 时最多 `floor(n * 0.15)`（15%）句 `specialScene: true`；`n < 7`（且 `n > 0`）时最多 **1** 句。超出配额时按强度打分保留高分句（`!`/`！` 数量、cry/shout/whisper/泣/叫/囁 等强度词命中 caption/emotion 加分、同分略偏好靠后高潮句），其余降级为 `specialScene: false` 并把语速重新按常态夹到 `0.92~1.08`。
    - `specialScene: true` 的请求提升：解锁情绪 `refAudioPath`/`refAudioPaths`，语速夹紧范围放宽到 `0.85~1.18`，同时强制提高 CFG：`cfg_scale_caption = max(当前值或 3, tts.irodori.specialSceneCfgScaleCaption 或 3.6)`（默认下限 `3.6`），`cfg_scale_speaker = max(当前值或 5, 4.5)`（硬下限 `4.5`）。
  - 全局 `presets` 里的 `speedFactor` / `speed` 会经上面的语速回退链映射到 Irodori 的 `speed`；`temperature` / `topK` / `topP` 只对 GPT-SoVITS 生效，Irodori 请求体不发这些采样参数。

#### Irodori 情绪判别候选标签的 `usable` 过滤（精确规则）

只有在触发 LLM `judgeEmotions` 且 provider 为 Irodori 时，代码会先用 `usable` 集合过滤 `offered` 标签：

- `usable` 从**整张 `config.voices` 音色表**（不是当前剧本的卡司！）收集所有写了非空 `entry.caption || entry.refAudioPath || entry.refAudioPaths.length > 0` 的情绪条目的 label。
- 当 `usable.size > 0`（全表任意角色配了至少一个带 caption/参考的情绪条目）时：执行 `labels = offered.filter(l => usable.has(l))`——如果过滤后 `labels` 变成空数组（例如配了 Irodori 情绪条目的是别的角色，而当前角色可用的 `offered` 与它们没交集），`if (labels.length)` 为假，**会直接跳过这次 LLM 情绪判别，而不是退回全部标签**。
- 只有当 `usable.size === 0`（整张音色表没有任何带 caption/参考的情绪条目）时，才保留全部 `offered` 标签不做过滤。

这与旧文档和代码部分注释说的“按当前卡司过滤、卡司没有才退回全部”不一样，属于当前真实行为（已列入问题清单）。如果你的角色情绪标签没被 LLM 自动选上，优先检查全局音色表里其它角色的情绪条目是否影响了 `usable` 交集，或直接依赖 harness 的 `emotion` 标签。

情绪配置示例：

```yaml
tts:
  emotion:
    enabled: true   # 注意：只有没有任何行带 emotion/ttsCaption 时才会触发 LLM 判别；harness 标签本身始终生效
    labels: [日常平静, 开心喜悦, 低落悲伤]
    presets:
      - { label: 日常平静, speedFactor: 1.0, temperature: 1.0 }
      - { label: 开心喜悦, speedFactor: 1.03, temperature: 1.05 }
      - { label: 低落悲伤, speedFactor: 0.93, temperature: 0.9 }
```

## ttsCaption 清洗与非日文过滤

本节专门说明 `ttsCaption`（AI 为单句写的表演描述文本，beat 字段名是 `ttsCaption`，不是 `voices.yaml` 里的 `caption`）的清洗规则、非日文过滤边界与发送前收口。

### 1. `sanitizeIrodoriCaption` 做了什么

所有 Irodori caption 清洗都走 `host/tts/irodoriControl.js` 的 `sanitizeIrodoriCaption(caption, { maxChars = 120, maxClauses = 4, requireKanaForCjk = false })`，处理顺序严格如下：

1. 换行（CRLF/LF）替换成空格并 `trim`。
2. **身份 / 年龄 / 性别 / 基础音色词剥离**（`IDENTITY_PATTERNS`）：这是刻意设计——音色本身由参考音频或 LoRA 决定，caption 里写“少女声”“低音”容易和参考音冲突导致音色漂移。会被剥掉的典型内容包括：
   - 年龄段/身份名词（可带可选修饰与 `の声`/`声質`）：如 `若い女性`、`少女`、`お姉さん`、`おばさん`、`子供` 等；
   - 音色名词组合：如 `低い声`、`高めの声質`、`アニメ声`、`ハスキーな声`、`甘い声` 等；
   - 性别声标签与英文组合：如 `女声`、`男声`、`イケボ`，以及 `young female voice`、`deep male voice` 等英文短语。
3. 清理剥离后残留的连续空格、句首/句尾悬挂助词和标点；若结果为空返回 `""`。
4. **可选的汉字假名校验**（仅当 `requireKanaForCjk: true` 时执行）：如果文本含至少一个汉字（Unicode `\p{Script=Han}`，包含 `々`/`〇` 等）**且**不含任何 `[ぁ-んァ-ヶ]` 区间字符，则返回 `""`（整条 caption 被丢弃）。
   - **区间细节（排障高频）**：`[ぁ-んァ-ヶ]` 是 `U+3041..U+3093`（标准平假名）加 `U+30A1..U+30F6`（标准片假名，含 `ヴ` `U+30F4`）。它**不包含**：`ゔ`（`U+3094`）、`ゕ`/`ゖ`、长音符号 `ー`（`U+30FC`）、半角片假名（`U+FF66`~`FF9D`）、中点 `・`。所以一个只写 `"ヴ"` 能过、`"ー"` 或半角 `"ｳﾞ"` 不算假名。
   - 因为判的是“含 Han 且无假名”，所以：
     - 纯英文/拉丁字母或纯数字 caption（**没有汉字**）会通过这条规则保留（例如 `"calm and warm delivery"`）；
     - 无假名的纯日文汉字词（例如 `"静寂"`）和中文表演描述（例如 `"声音低沉轻缓地"`、`"低沉 low"`）都会被判为非日文而丢弃；
     - 如果某段文字里的假名只出现在刚被第 2 步剥掉的身份词里（剥完假名没了、只剩汉字），它同样会被丢弃——先剥身份词再查假名的顺序是刻意的。
5. 分句数上限 `maxClauses`（默认最多 **4** 个以 `。、！？!?` 结尾的分句）与总字符上限 `maxChars`（默认 **120** 字）截断：超长时若后半段有 `。` 或 `、` 优先在标点处断句，否则直接硬截断。

### 2. `requireKanaForCjk: true` 在哪几个地方生效，丢弃时各是什么表现

| 触发位置 | 阶段 | 丢弃时的具体行为 |
| --- | --- | --- |
| `storyWriter.js` 的 `normalize`（对 `say` beat 的 `ttsCaption`） | 故事初归一化（`single` 的 `prepareScript`/`generateSingle` 路径和 staged 各归一化点都会调用），**在配音导演 `runVoiceDirection` 之前** | 清洗结果非空才保留/覆盖，为空则**直接 `delete b.ttsCaption`（静默删除，不写 warning）** |
| `staged.js` 的 `normalizeVoiceDirection`（被 `applyVoiceDirection` 调用） | 配音导演结果应用时（仅 staged/hybrid/agent 管线） | 若清洗前非空、但被假名规则清空，往 `stageWarnings`（最终进生成结果的 `warnings` 数组）push 一条 **`{ code: "nonJapaneseTtsCaption", message: 'line <target.id>: dropped non-Japanese ttsCaption "<清洗后文本>"' }`**；归一化 direction entry 里不写 `ttsCaption`，`applyVoiceDirection` 也不会覆盖 `beat.ttsCaption`（若之前 beat 上还有初归一化存活的 `ttsCaption`，保持原状） |
| `staged.js` 的 `applyDirectorReviewPatches` | 导演终审补丁（仅当 `llm.directorReview: true` 或请求 `directorReview: true`） | 直接把 `beat.ttsCaption = sanitizeIrodoriCaption(..., { requireKanaForCjk: true })`——**被过滤时赋成空字符串 `""`**（不是 delete 键），**不加 warning**，且仍计入 `touched` / `applied` 补丁条数（从而触发 `storyWriter` 在终审后重跑一次 `postFix`） |
| `ttsText.js` 的 `alignScriptTtsEmotionsAndCaptions` | hygiene 自动修复（`validateAndFixStory` → `repairActingHygieneInvariants`） | 先以 `{ requireKanaForCjk: true }` 清洗；被清空的非空 `beat.ttsCaption` 直接 `delete`（不写 warning，计入 `updated`），随后回退到音色 `fallbackCaption` 或省略 |
| `tts.js` 的 `VoiceBook.resolveFor` 与 `IrodoriClient.requestBody` | TTS 发送组装与出口最后防线 | 行级 `rawLineCaption`、`fallbackCaption` 与出口 `voice.caption` 全部过 `{ requireKanaForCjk: true }`；全空时请求 JSON **省略 `irodori.caption` 键** |

**v5 分支差异**：当 `tts.irodori.variant` 为 `v5-mf` / `v5-rf` 时，上表各点（含 `storyWriter` 的 `normalize`）都把 `ttsVariant` 传给 `sanitizeIrodoriCaption` 的 v5 分支——输出目标是**英文 `style_caption`**（日文也可保留），**不做假名要求/中文无假名过滤**、不报 `nonJapaneseTtsCaption`、不把 `...` 改成 `。`、不按 120 字 / 4 日文分句硬切，只剥离身份音色词、emoji 与方括号标签并按 256 token / 1000 字符做分句/单词边界截断。`alignScriptTtsEmotionsAndCaptions` 在情绪冲突改写时也写英文 `style_caption`（如 `tense, firm delivery with clear articulation`），不写日文模板。v4（默认）上表逐字不变。

因此（v4 规则）：
- 手写在 `voices.yaml` / `tts.voices` 里的 `caption`（以及 `defaultCaption`、`promptText` 回退）若含汉字但零假名，同样会被 TTS 发送链清掉（省略 `caption` 键走纯参考音）；纯英文（不含汉字）或带假名的日文固定 `caption` 仍会保留。
- 假名过滤只针对 Irodori `caption`，不影响中文 `emotion` 标签（情绪标签靠 `voices[].emotions` / `presets` 的中文 `label` 匹配）、不影响 `ttsText` 正文、也不影响 GSV 的 `promptText`。
- 某行的 AI `ttsCaption` 被丢弃后，这行不会因此静音，也不会丢掉音色：它优先退回清洗后仍非空的 `fallbackCaption`（情绪 `caption` → 角色 `caption` → 角色 `promptText` → `tts.irodori.defaultCaption`），若全部为空则不传 `caption`，并继续沿用该行的 `emotion` 标签和语速设置。

### 4. hygiene 情绪冲突改写规则（已收口为日文）

`alignScriptTtsEmotionsAndCaptions` 在 `requireKanaForCjk` 清洗之后仍会检查 caption 与台词情绪的冲突（保留既有的正则启发式）：

- `NEGATIVE_CAPTION_RE` 含单字 `怒`（会命中带假名的 `"怒りながら"`），开心/正向台词命中时替换为 `"軽快で、少し茶化すように"`（`lightTease`）或 `"自然で柔らかく"`；
- `HAPPY_CAPTION_RE` 含日文 `楽しそう|嬉しそう|朗らか`，生气/悲伤台词命中时替换为 `"やや速めのテンポで"`（`angry`）或 `"低めの声で、ゆっくり"`（`sad`）。

这四个内置替换串现在全部是自然日文且含假名，不会再把中文短语送进 Irodori；加上 `resolveFor` 与 `requestBody` 的出口假名过滤，请求体里的 `irodori.caption` 不会再出现纯汉字无假名的中文表演描述。

## 5. 语言与翻译

### 目标语言 `to` 的计算

- GPT-SoVITS：`to` 取 `tts.textLang`（代码默认 `"auto"`）——当 `textLang` 为空或 `"auto"` 时，`to` 跟随剧本语言 `from`（`langBase(script.language || catalog.language)`）；`textLang` 设成具体语言（如 `"ja"`、`"zh"`）且与 `from` 不同时，先把行翻译到该语言再合成。`textLang` 必须和**音色模型实际说的语言**一致：中文剧本配日文 GSV 音色通常设 `textLang: ja`。
  - 注意一个配置组合后果：如果你设了 `textLang: ja`，但同时把 `llm.translateForTts: false` 关掉，宿主会**跳过 LLM 翻译**却照样把中文原文发给 GSV 并标 `text_lang: ja`——声音会用日文音素硬读中文。关掉翻译时请确认行本身已是目标语言（或行上已手写好 `ttsText`）。
- Irodori：`to` 恒为 `"ja"`，**不参与 `tts.textLang`**。`tts.textLang` 对 Irodori 的影响仅限其配置值会进入 GSV 相关的逻辑分支或缓存键差异（Irodori 缓存键用 `provider: "irodori"` 与 `voice.key`/`irodori` 参数，见第 7 节），实际目标语言永远是日文。

### 翻译流程（`llm.translateForTts`）

- 翻译开关是 **`llm.translateForTts`**（默认 `true`，env `OURNOTES_LLM_TRANSLATE`；YAML 里写在 `llm:` 节下，写成 `tts.translateForTts` 会报 `unknown setting`）。管线调用 `synthesizeStory` 时把 `config.llm.translateForTts` 作为 TTS 运行内存参数的 `translateForTts` 传入。
- 当 `translateForTts !== false && from !== to` 时，对**没有非空 `ttsText`** 的行批量调用 LLM `translateLines`（stage/label 为 `"tts-translate"`，调用方固定 `opts.temperature: 0.25`，可用 `stageModels["tts-translate"]` 覆盖模型/`maxTokens`/`extraBody`/`reasoningEffort`，但 `temperature` 会被调用方 0.25 覆盖）。行上已经写了 `ttsText` 的会**绕过 LLM 翻译直接作为可信文本**送入后续规范化与预检。
- `translateLines` 的容错：`!llm?.available` 或 LLM 调用报错 / JSON 结构不匹配时**不抛错**，返回原始文本并打 warning。

### Irodori 文本规范化与行级日文门（精确代码行为）

每行进入预检前，先对文本执行 `normalizeIrodoriSpeechText(text, { caption, emotion })`：

> **记号说明**：为避免文档里混入图形符号，下文涉及具体 emoji 字符的位置统一用 JS `\u{...}` 码点转义写法表示（例如 `"\u{1F62D} うっ……"` 代表代码里哭脸 emoji 加空格与日文文本的字符串）。代码实际匹配和发给 TTS 服务端的是对应的 Unicode emoji 字符本身。

1. 去换行符并 `trim`；删除 7 个被认为不安全/出戏的 emoji（`\u{1F975}`、`\u{1F445}`、`\u{1F48B}`、`\u{1F634}`、`\u{1F964}`、`\u{1F974}`、`\u{1F443}`）。
2. 对白名单 `CURATED_IRODORI_EMOJIS`（Irodori 官方表情调色板中筛选出的安全表情）内的行内 emoji **每行最多保留 2 个**（`maxEmojis = 2`）。
3. 折叠连续空格再 `trim`；然后用 `NON_VERBAL_STRIP_RE` 测试去掉空白/标点/括号/破折号/省略号/`・`/`っ`/`ッ` 促音及变体选择符/ZWJ 后的残余是否为空。**如果残余为空（典型如纯标点行 `"……"`、`"……！"`、`"！"` 或孤立促音 `"っ"`）**，则调用 `pickNonVerbalCue` 按 `caption` / `emotion` / 原文线索把它替换成带假名的拟声语气提示：
   - 哭线索（`泣`/`涙`/哭 emoji 等）→ `"\u{1F62D} うっ……"`；
   - 喘息/奔跑线索 → `"\u{1F32C}\u{FE0F} はっ……"`；
   - 叹气/疲惫线索 → `"\u{1F62E}\u{200D}\u{1F4A8} ふぅ……"`；
   - 惊讶/紧张线索或原文含 `!`/`！`/`っ` → `"\u{1F62E} あっ……"`；
   - 默认 → `"\u{1F62E}\u{200D}\u{1F4A8} ふぅ……"`。
   **所以纯标点行会被转换成带假名的语气提示并送去合成，绝不会因为“无假名”而被跳过**。只有文本本身就是空白 `""` 时 `synthText` 才会是空字符串。

然后 `synthesizeStory` 计算行级 `japaneseLine`（在规范化之后的 `synthText` 上判断）：

```
hasKana(text)           = /[\u3040-\u30ff\u31f0-\u31ff]/.test(text)   // 注意这个区间含 ー、・、ゔ、半角长音等，比 caption 区间宽
isJapaneseSpeechText(t) = hasKana(t) || /[\u3400-\u9fff]/.test(t)     // 有假名 OR 有汉字（CJK 统一表意文字）
speaksJapanese          = (to === "ja") && (from === "ja" || translated)
japaneseLine            = hasKana(synthText) || ((speaksJapanese || !!line.ttsText) && isJapaneseSpeechText(synthText))
```

由此得出几条重要结论（修正旧文档“没有假名的句子不会送去合成”的过度简化说法）：
1. **只要规范化后的句子还带假名（`hasKana` 为真）**，无论 `from` 是什么、翻译有没有成功，都会直接送 Irodori 合成。
2. **无假名的纯汉字句**（如日文「了解」「大丈夫」或中文汉字句）能不能送，取决于 `(speaksJapanese || !!line.ttsText)`：日文剧本（`from === "ja"`）、翻译被标记为成功（`translated === true`）、或者该行显式写了 `ttsText` 时，纯汉字句**会**送合成（Irodori 能读日文汉字词）；只有中文原文既无假名又无 `ttsText` 且未标记翻译时才不会进这里。
3. **已知翻译失败漏洞**：`synthesizeStory` 在调用 `translateLines` 返回后**无条件执行 `translated = true`**，不检查 `translateLines` 到底是真的翻译成功还是失败返回了原文！因此非日文剧本里，一句翻译失败返回的中文原文即使没有假名，只要含汉字（`isJapaneseSpeechText` 为真），也会因 `speaksJapanese` 为真而被送进 Irodori 用日文硬读中文汉字。真正能被非日文分支拦下跳过的，主要是翻译失败后返回的**既无假名又无 CJK 汉字**的文本（如纯英文/拉丁字母句、纯 ASCII 句）——纯标点句早在前面就被转成拟声提示送出去了。
4. 不满足 `japaneseLine` 的行：`tts.required: true` 时在 per-line try/catch 之外直接抛 `TTSError("Irodori reads Japanese only...")` 终止整个任务；`false` 时 `nonJapaneseLines++`、加入 `nonJapaneseSpeakers`、打 warn 日志并静音跳过。该 warn 日志也会提示 `enable llm.translateForTts`（与真实 YAML 键 `llm.translateForTts` 一致）。

## 6. 检查与试音

### 裸机运行命令（注意 `.env` 与 `tts.enabled` 前提）

```sh
# 裸机 npm run check / npm run tts:check / npm start 都会自动读取 <仓库根>/.env（OS 环境变量优先，无需 set -a 导出）

# npm run check：收集所有配置错误、未知键拼写建议、旧 TTS 字段迁移提示、参考音频缺失与共享别名警告
npm run check

# npm run tts:check（列音色或加 --synthesize 试音；直接 node 调 host/tools/tts-check.mjs 同样自动读 .env，且参数不用加 --）
npm run tts:check
npm run tts:check -- --synthesize
node host/tools/tts-check.mjs --synthesize --voice 高松灯 --emotion 开心喜悦 --text "ありがとう！" --out output/tts-check
```

**`tts-check` 的前置硬性条件（列表模式也一样）**：`host/tools/tts-check.mjs` 在检查 `--synthesize` 标志**之前**就先检查 `tts.enabled` 和 `tts.baseUrl`——只要 `tts.enabled` 为 `false`（`.env.example` 模板默认就是 `false`！）或 `tts.baseUrl` 为空，**即使不加 `--synthesize` 只想列出音色表，也会报错并退出码 1**。列表模式满足这两项后**不会发送任何 TTS HTTP 请求**（也不会因缺参考音频而无网络超时），音色列表从配置与 `voicesFile` 构建（即使 `voices` 为空只有 `defaultVoice` 也能列出并以 0 退出）。

支持的命令行参数：
- `--config <path>`：指定配置文件路径（默认 `OURNOTES_CONFIG` 或 `<仓库根>/config.yaml`）。
- `--voice <名称>`：只看/只试某个音色；`--emotion <标签>`：指定情绪标签；`--text <文本>`：自定义试音文本。
- `--out <目录>`：试音输出目录（默认 `<paths.output>/tts-check`，通常是 `output/tts-check`）。
- `--json`：以 JSON 格式输出结果（方便脚本解析）。
- `--synthesize`：真正调用 `client.synthesize` 逐音色合成试听。任一音色合成失败或没有任何内容可合成时退出码为 **1**（全部成功为 0）。

试音会显示当前 provider、服务地址和音色表；Irodori 下还会显示 model / steps / seed，并把权重列换成 LoRA 信息。失败会打印服务端 HTTP 状态和响应片段。

关于 `--synthesize` 时的日文预检：`--synthesize` 直接调用 `client.synthesize`，**不经过** `synthesizeStory` 的 `japaneseLine` 行级日文门，只经过 `IrodoriClient.synthesize` 内部的 `isJapaneseSpeechText` 预检——而后者判定的是**“有假名 OR 有汉字”**。所以：
- 给 Irodori 试音时 `--text` 请写完整日文台词（带假名最稳）。
- 纯汉字中文（如 `--text "你好"`，含汉字）会通过这个预检发给服务端、被当成日文汉字硬读而不是报错拦截；纯标点则会被转成拟声提示发出去。

### 生成故事时的 TTS 结果报告

API 同步/异步结果与 `.story.json`（API 写的任务 story 包装文件）里带 `tts` 报告对象：

```json
{
  "tts": {
    "enabled": true, "lines": 24, "voiced": 24,
    "voices": { "高松灯": 18, "长崎素世": 6 },
    "fallbackLines": 0, "silentLines": 0, "failedLines": 0, "nonJapaneseLines": 0, "thoughtSilentLines": 0,
    "fallbackSpeakers": [], "silentSpeakers": [], "failedSpeakers": [], "nonJapaneseSpeakers": [], "thoughtSilentSpeakers": []
  }
}
```

再次强调：下面这些都是**结果 `tts` 报告对象**的字段（`tts.silentLines`、`tts.nonJapaneseSpeakers` 等在文档/排障里表示报告字段），**不是 `config.yaml` 里的配置键**，也不要到顶层 `warnings` 里找它们（`tts.required: false` 时计数和 `*Speakers` 不写进顶层 job `warnings`，只通过 logger.warn 输出并由结果 `tts` 字段返回；`tts.required: true` 时中途失败直接抛错、没有这份报告）：

- `silentLines > 0`：有句子因为缺参考音频而静音；看 `silentSpeakers` 找角色，检查 `refAudioPath` / `refAudioPaths` / `defaultVoice.refAudioPath`。
- `fallbackLines > 0`：有角色没匹配到命名音色、用了默认音色；看 `fallbackSpeakers`。
- `failedLines > 0`：请求失败且重试耗尽（在 `tts.required: false` 下）；看 `failedSpeakers` 和宿主 warn 日志。
- `nonJapaneseLines > 0`：Irodori 下行未通过 `japaneseLine` 门而被跳过；看 `nonJapaneseSpeakers`，检查 `llm.translateForTts` 或源句语言。
- `thoughtSilentLines`（及 `thoughtSilentSpeakers`）：**主动静默的心声/闭嘴行数**——`thought: true`（内心独白，除非同时显式写了 `ignoreLipSync: false`）、`ignoreLipSync: true` 或纯标点/空白无朗读字母数字的行在选行阶段就不送翻译和 TTS 合成（共享谓词 `isSilentTalkBeat`，与 `script.js` 写 `IgnoreLipSync: 1` 完全一致），不进 `voices` Map、不挂 `VoiceIDs`/`airlipsync_voice`。这些行属于预期静音，**不计入 `silentLines`（缺参考音频）或 `failedLines`**，也不触发失败告警（只打 info 汇总日志）。

## 7. 缓存

合成结果按 key 缓存在磁盘 `paths.cache/tts/` 下，缓存键为 SHA-256 摘要，两个 provider 的键空间不同、绝不互相覆盖：

- **GPT-SoVITS**：key 包含 provider 标识、朗读文本 `text`、解析后的音色标识 `voice.key`、目标语言 `textLang`（这里是计算出的目标语言 `to`）、`promptLang`，以及 GSV 全局采样相关参数。改参考音频、权重、`promptText`、语速、采样参数或台词文本都会生成新 key。
- **Irodori**：key 是对 `{ provider: "irodori", variant: String(tts.irodori.variant || "v4"), body }` 做 SHA-256，其中 `body` 就是 `requestBody` 实际要发送给 `/v1/audio/speech` 的完整 JSON（顶层 `model`/`input`/`response_format`/`speed` 与 `irodori` 子对象）。因此解析后的 `style_caption`、实际发送的 `voice_caption`（MF 或有参考音时省略）、`variant`、`model`、`num_steps`、`duration_scale`、`speed`、`t_schedule_mode`、实际发送的 `cfg_scale_*`/`speaker_kv_*`/`lora_adapter`、参考音频（`ref_wav`/`ref_wavs`）、续写对 `continuation_wav`/`original_text` 以及清洗后的 `input` 文本全部参与哈希；任何改变线上请求体的参数或正文变化都会产生新 key，而不影响实际请求的无关配置漂移（如 v5 `numCandidates` 在 >1 间调整）不会无谓击穿缓存。`seed: -1`（随机种子）本来就不写入 `body`，因此随机种子配置仍可命中确定性缓存。

想强制清空重算，直接删除 `cache/tts/`（或自定义 `paths.cache` 下的 `tts` 子目录）即可。非 `wav` 的 Irodori `responseFormat` 在缓存前已用 ffmpeg 转成 48 kHz WAV。

## 8. 常见问题

| 现象 | 原因与处理 |
| --- | --- |
| `.env` 里改了 TTS 配置但裸机运行没反应 | 裸机 `npm start` / `tts:check` / `check` 会自动读 `<仓库根>/.env`，但**已存在的 OS 环境变量优先**（检查 shell export / PowerShell `$env:` 是否压住了 `.env` 里的同名值），或改的是 YAML-only 字段（`tts.voicesFile` 无 env 映射；翻译开关 env 名是 `OURNOTES_LLM_TRANSLATE`） |
| `TTS connection failed` | `tts.baseUrl` 不对，或 TTS 服务没启动；先 `curl <baseUrl>/` 确认可达。若 `baseUrl` 是局域网/回环地址，确认 `security.allowPrivateServiceEndpoints: true` |
| 内网地址报 `private` / 不允许私有地址（`tts.baseUrl` 报 error） | 代码默认 `security.allowPrivateServiceEndpoints: false`，且默认 `baseUrl` 就是 `127.0.0.1`；在 `config.yaml` 设 `security.allowPrivateServiceEndpoints: true` |
| TTS 返回 401 / 403，或服务端要求鉴权但宿主没发 key | `tts.apiKeyEnv` 默认是 `""`（不发 key），只设 `OURNOTES_TTS_API_KEY` 环境变量不够。必须设 `tts.apiKeyEnv: OURNOTES_TTS_API_KEY`（或 `OURNOTES_TTS_API_KEY_ENV=OURNOTES_TTS_API_KEY`）并提供对应的密钥环境变量值 |
| `tts:check` 只列音色也失败退出 1 | 需要先满足 `tts.enabled: true` 和 `tts.baseUrl` 非空（即使不发合成请求也是这两个前置检查）。无 TTS 部署可临时在 `config.yaml` 设 `tts.enabled: true` 检查完再关，或只跑 `npm run check` |
| `no reference audio for …` / 大量 `silentLines`（有 `silentSpeakers`） | 角色解析后没有参考音频（只配了 `loraAdapter` **不算**有参考音频），且 `defaultVoice.refAudioPath` 也为空。运行 `npm run tts:check`（满足上述前提）看哪些角色缺参考。若只配了 LoRA 想省事，仍需给一条该角色的干净参考 `refAudioPath` |
| `TTS HTTP 400` 且提到参考音频 / `No such file or directory` | 服务端进程找不到参考音频或 LoRA 目录——这些必须是 **TTS 服务端视角的路径**（Docker 卷挂载路径、远端 Linux 路径），不是宿主本机 Windows 路径 |
| 全部台词静音 | 依次查：`tts.enabled` 是否为 `true`（`.env.example` 默认 false）、`tts.voicesFile` 是否存在（相对仓库根解析）、`tts.baseUrl` 是否可达、`allowPrivateServiceEndpoints` 是否允许内网、以及 `tts` 结果报告里的 `silentSpeakers` / `failedSpeakers` / `nonJapaneseSpeakers` |
| 所有角色同一个声音 | 角色名/别名没匹配上，落到了 `defaultVoice`；看结果报告的 `tts.fallbackSpeakers`，给角色补 `aliases`（并检查是否有同名冲突或别名过短被别的角色抢走） |
| 某个角色换了音色 / 跟别人串了 | 检查 `voices.yaml` 里是否有同名或别名冲突（`npm run check` 会报共享别名 warning）；检查 `voices` 里 `aliases` 是否含单字符/短子串被包含匹配误中；若怀疑人设别名污染已影响，确认升级到了含 `explicitAliases` 门控的版本 |
| 切换权重后很慢 | 配了 `gptWeightsPath` / `sovitsWeightsPath` 时 GPT-SoVITS 强制串行切权重（并发降为 1）；不需要分权重模型时去掉这两个字段即可恢复 `tts.concurrency` 并发 |
| Irodori 请求 404 | 九成是 `tts.baseUrl` 多带了 `/v1`（变成 `/v1/v1/audio/speech`），或端口填成了 GSV 的 9880；Irodori 只填服务根地址 |
| Irodori 音色不像角色 | 检查 `loraAdapter` 是否指向 Irodori 服务端真实存在的目录；`caption` 用日语写语气/表演描述，不要写“女声/低音/少女”等会被剥离的身份音色词；确认参考音频清晰且本人 |
| Irodori 的 caption 里“少女/女声/低い声”等词没了 | **刻意设计**：`sanitizeIrodoriCaption` 会剥离身份/年龄/性别/基础音色词，防止与参考音频/LoRA 冲突。把表演描述写成语气、情绪、语速、场景状态（如 `少しためらいながら、優しく話している。`） |
| Irodori 换情绪后音色变了 | 按概率查两处：1）情绪条目里写了不同的 `loraAdapter`（`timbreLockMode: normal` **不会**锁住 LoRA，只锁参考音频）；2）该行是 `specialScene: true` 或 `timbreLockMode: off` 导致解锁了情绪条目的 `refAudioPath`/`refAudioPaths` |
| Irodori 普通句配了情绪参考音频但没生效 | 默认 `timbreLockMode: normal` 在非 `specialScene` 句锁定基础参考音频，情绪 `refAudioPath`/`refAudioPaths` 被忽略（只应用 caption/speed 等）。这是设计行为；要解锁可设 `timbreLockMode: off` 或把该句标为 `specialScene: true`（受 15% / 1 句配额限制） |
| `speed` 设了 `1.2` 或 `0.8`，实际听起来变化没那么大 / 参数里变成 `1.08` 或 `0.92` | Irodori 常态语速夹紧在 `0.92 ~ 1.08`（`specialScene` 才放宽到 `0.85 ~ 1.18`）。只有 `timbreLockMode: "off"` 且非 `specialScene` 且该行没有写 `ttsSpeed` 时才不夹紧（行级 `ttsSpeed` 在 `normal` 范围外总会先被夹） |
| `speakerKvScale: 0` 想让服务端收到 0 关闭某功能，结果没传 | 代码对 `speaker_kv_scale` 的条件是 `kvScale > 0` 才发送——设为 `0` 的行为是**省略该请求字段、使用服务端默认值**。这是代码当前行为，文档按此说明 |
| `caption` 里没收到预期写的中文/纯汉字控制词 | Irodori 全链路（`alignScriptTtsEmotionsAndCaptions`、`VoiceBook.resolveFor`、`IrodoriClient.requestBody`）都对“含汉字且无假名”执行过滤：纯中文 caption 会被清掉并回退到 `fallbackCaption`，全空时请求体省略 `caption` 键走纯参考音。想传自定义韵律词请写带假名的日文或不含汉字的纯英文 |
| `warnings` 里看到 `nonJapaneseTtsCaption` | AI 写的 `ttsCaption` 含汉字但假名区间 `[ぁ-んァ-ヶ]` 字符为 0，在配音导演应用时被丢弃。改让 AI 用带假名的日语写 `ttsCaption`（注意只写 `ー`、`・`、半角片假名或 `ゔ` 不算该区间内的假名） |
| `Irodori reads Japanese only` / 大量 `nonJapaneseLines` | 行未通过日文判定。确认 `llm.translateForTts` 没关（YAML 在 `llm` 节下，不要写成 `tts.translateForTts`），检查翻译是否失败返回了纯拉丁/纯英文句，或把该行的 `text`/`ttsText` 写成日文 |
| 中文翻译失败句反而被 Irodori 念成怪音、没算 `nonJapaneseLines` | 已知代码缺陷：`translateLines` 失败返回原文后 `synthesizeStory` 仍把 `translated` 置 `true`，纯汉字无假名中文句会漏过预检发给 Irodori。排查宿主日志里 `tts-translate` 的 warning，修复网关/模型可用性 |
| 中文台词念得很怪（GPT-SoVITS） | `tts.textLang` 应与音色模型实际语言一致（如日语音色设 `ja`），并确认 `llm.translateForTts` 没被关成 `false`（`textLang: ja` + `translateForTts: false` 会把中文原文标 `ja` 直接硬读） |
| 导出成片里 BGM 在人声/音效时变轻、音量起伏大 | 前半句属预期：事件混音有始终开启的 CRI BGM ducking（Voice 压到 0.65、SE 压到 0.80，0.5s 释放）和 `-1 dBFS` 软限幅。若 BGM 整体比预期小很多且脚本里写了 `bgmVolume` 字段，注意已知代码问题：`SoundVolume` 记录的 `volume` 事件值本身已乘过 `0.7`，混音器又乘了一次 `bgm.volume`（0.7），会把 BGM 叠乘成偏小的值（可用 `bgm.volume` 配置微调补偿，根本修复需改代码） |

## 9. 从外部 GPT-SoVITS 配置迁移参考数据

运行时只读取宿主自己的 `tts.defaultVoice` 和 `tts.voices` / `tts.voicesFile`（结构 `{ defaultVoice, voices }`），不读取也不依赖任何外部机器人运行时文件。下面这张表仅作为**一次性把数据手工抄进 `voices.yaml`** 时的字段对照参考（左列包含旧 AstrBot GPT-SoVITS 插件 `persona_storage` 等历史命名）：

| 外部参考配置字段（含旧 AstrBot 命名） | 本宿主字段 |
| --- | --- |
| `persona_storage[].persona_id` | `voices[].name`（或 `characterName`） |
| `persona_storage[].ref_audio_path` | `voices[].refAudioPath` |
| `persona_storage[].prompt_text` | `voices[].promptText` |
| `persona_storage[].prompt_lang` | `voices[].promptLang` |
| `persona_storage[].gpt_path` | `voices[].gptWeightsPath`（仅角色级，情绪级不支持） |
| `persona_storage[].sovits_path` | `voices[].sovitsWeightsPath`（仅角色级） |
| `persona_storage[].speed_factor` | `voices[].speedFactor`（若同时也用了 Irodori，留意 `speedFactor` 在 `speed` 缺省时也会喂给 Irodori） |
| `persona_storage[].fragment_interval` | `voices[].fragmentInterval`（仅 GSV） |
| `emotion_storage[]`（按 `persona_id` + `emotion`） | `voices[].emotions[]` 的 `label`（或 `emotion`）/ `refAudioPath` / `promptText` / `promptLang`（Irodori 下若写 `refAudioPath` 请留意默认 `timbreLockMode: normal` 普通句锁基础参考音） |
| `default_params.ref_audio_path` / `prompt_text` | `defaultVoice.refAudioPath` / `defaultVoice.promptText`（注意 `defaultVoice` 只收 `refAudioPath`/`promptText`/`promptLang` 三键） |

外部参考配置里的 `client.base_url` 不属于音色表字段：本宿主用 `tts.baseUrl`（写在 `config.yaml` 的 `tts` 节下），并受 `security.allowPrivateServiceEndpoints` 和 `tts.apiKeyEnv` 约束。
