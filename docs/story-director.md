# 导演脚本：让 AI 写出接近官方 ADV 的演出

`ournotes.story-script/1` 是本项目的演出脚本格式。它不只是“谁说了什么”：每个 beat 都能指定舞台、站位、镜头焦点、镜头远近、横向平移、Live2D 动作、表情、视线、听者反应、黑场和留白。AI 剧本编写器（`host/ai/`）和命令行编写工具（`scripts/story-author.mjs`）使用同一套格式与校验器，因此 AI 生成的脚本可以：

- 用站点里真实存在的舞台、BGM、模型、动作和表情；
- 在台词开始前给听者安排反应（`actions` 的 `at: 0`），也可以在台词中段定时演出；
- 让镜头看向某个角色、站位或 1~9 的构图点，并切换 `near` / `middle` / `far` / `close` / `very-close`；
- 用 `track` 横向平移镜头、`zoom` 缓慢推近/拉远，做出官方那种两人构图、群像横移和情绪推镜；
- 用 `positions` 换组：一组人退场、另一组进场，镜头跟着新组走；
- 用 `fade` 做真正的时间/地点跳转，用 `pause` 留白；
- 在没有台词的瞬间用 `action` beat 演一个反应镜头。

这套格式来自对官方 ADV 命令的归纳：`Stage`、`Character`、`In` / `Out`、`Motion`、`Expression`、`Talk`、`Focus`、`Track`、`LookTarget`、`FadeOut` / `FadeIn`、`Delay`。它不试图暴露全部命令，而是把官方演出中最常用的部分做成可校验、可让 AI 稳定生成的子集。

台词内 `actions` 的时间比例、说话者/听者双通道和“一句一个主动作”的预算，参考了
[SekaiTheater](https://github.com/yonglanws/SekaiTheater) 的 story format；本项目把它们编译成
Our Notes 自己的 `Talk` 行 + `HostActions` 扩展，并在官方 ADV 的虚拟时钟上执行。

## 官方一集的节奏（30 部官方样本：8 部本地章节 + 22 部双人友情戏）

样本是 8 部 MyGO/群像章节（10438、10450、10459、10462、10466、10468、10610、10946）加 22 部不同乐队的双人
友情戏（10460--10598），共 1300 条 `Talk` 行（1158 条有文本、142 条空白）、516 次 `Focus`。10610 有 13 句、
36.8 秒语音、90 条命令：**10 次 `Focus`、5 次 `Track`、20 次 `Motion`、0 次 `Fade`**，但它是 5 人教学场，
镜头比日常戏碎。整体规律是：

1. 有文本台词每集 32~47 条（均值约 38.6）、约 1~2.5 分钟。整条台词均值 15.5 字、中位 14、p90 30；
   显式换行片段均值 11.1 字。约 38.3% 的台词分两行，三行及以上 0.78%；2~6 字短反应占 21.7%。
2. 平均 **0.40 次 `Focus`/`Talk` 行**（按有文本行约 0.45）。`CameraDistance` 在 `Talk` 行上的占比：
   2（1.4×）38.9%、3（1.8×）36.1%、4（2.8×）20.4%；1（1.2×）和 5（4×）是少数。按有文本行算，
   **约 20% 的台词在 4（近景）**、39% 在 2、36% 在 3：近景不是稀有镜头，群像/双人仍以 2/3 为主。
   近景段长 0~2 句（空镜按 1 段；末尾空白 Talk 会缩短段长）约占 **77.9%**（116/149，
   `closeRunOneOrTwoShare`），3 句及以上约 22%。生成脚本没有空白 `Talk` 行，所以预算按 **0.446
   `Focus`/有文本行** 和 **22.88% 近景/有文本行**（265/1158）换算；上面的 0.397 和 20.38% 是官方全量
   `Talk` 行口径。
3. `Motion` 约 1.30 个/有文本行；5.96% 的句子没有 `Motion`；约 **44.7%** 的有文本行有 2 个以上表演动作
   (Motion + Expression + Look + LookTarget) = 518/1158（`twoMotionShare`）；有动作的行中为 518/1094 = 47.3%，
   恰好 2 个 `Motion` 的行是 276/1158 = 23.8%。归属有文本 Talk 的 1502 条 `Motion` 中 1497 条携带
   `ExpressionName`；全语料 1508 条中 1503 条携带。
4. 独立 `Expression` 全语料只有 2 条（约 0.067 条/集）：表情基本都挂在 `Motion` 上；默认 `idle`，不是每句都笑。
5. `Look` 217 + `LookTarget` 145 = 362，约 0.313 次/有文本行；31.26% 的句子带视线。双人戏开场常先 1 人，
   2~4 句后另一人 `In`。
6. 群像章节（约 60 句）镜头切得更碎，角色分批进出；不要把它当成日常双人戏模板。
7. 这 30 集里 `Zoom` 152 次（约 5.1 次/集）、`Pedestal` 122 次（4.1 次/集）、`PanV2` 167 次（5.6 次/集）、
   `Track` 95 次（3.2 次/集）、`DoF` 24 次（0.8 次/集）、`Se` 147 次（4.9 次/集）、`Bgm` 71 次（2.4 次/集）；
   缓慢的 ±10% 推拉很常见，所以脚本格式提供可选的 `zoom`/`zoomDuration`。

所以提示词要求：**双人戏用二人同框（`middle`，`focus: 5`）↔ 说话者近景（`close`，`focus` 该角色）交替，每 3~4 句一组（双人戏 `near` 全场最多 1 次）；三人同台用 `far-left`/`center`/`far-right` + `near`（1.2×，`focus: 5`，`track: 0`）群像，近景只拍单人特写（`close`/`very-close`），不用 `far` 或 `middle` 拍三人同框。
`close` 约占 22.9% 的有文本行（30 句约 7 次），近景停 1~2 句后回到二人/群像；`Focus` 约 0.45/有文本行（官方 Talk 行 0.397）；`track` 只在
换组/群像横移时用（约 0~2 次）；`zoom` 每场约 2~5 次。** `fade` 只留给真正的时间/地点跳跃，连续对话里不用。
10610 的 `10 Focus / 5 Track / 20 Motion` 不要当成日常戏模板。所有预算由 `host/ai/official-targets.js` 的
`dialogueBudgetFor` / `directionBudgetFor` 从同一组 checked 常量计算，提示词、长度闸和 staged merge 不再各写一套。

## 一个完整的导演脚本

下面这份脚本只用来演示字段和写法，镜头密度比官方日常戏高，站位也为了演示三人进出组（严格按上一节与
`story.maxOnStage` 执行时可精简 `positions` 次数）。示例里保留了一处 `at: 0.5` 和一句两条 `actions` 用来演示
语法格式上限；正式写本与 AI 提示词建议听者优先 `at: 0`、每句最多 1 条听者反应（见下文 `actions` 一节）。

```json
{
  "format": "ournotes.story-script/1",
  "base": "stories/10610.json",
  "language": "ja",
  "title": "ライブのあとで",
  "font": "sans",
  "cast": {
    "tomori": {
      "model": "adv_live2d_tomori_001_live_01",
      "name": "燈"
    },
    "anon": {
      "model": "adv_live2d_anon_002_live_01",
      "name": "愛音"
    },
    "soyo": {
      "model": "adv_live2d_soyo_004_live_01",
      "name": "爽世"
    }
  },
  "beats": [
    {
      "scene": "adv_bkg_stage_000189",
      "location": "ライブのあと",
      "music": "sound_bgm_adv_nows_the_time",
      "camera": {
        "distance": "middle",
        "focus": 3,
        "track": 0.2
      },
      "positions": {
        "anon": "far-left",
        "tomori": "center"
      }
    },
    {
      "say": "anon",
      "text": "やり切ったね。\n今日のライブ、最高だった！",
      "motion": "mtn_smile01",
      "expression": "exp_smile02",
      "actions": [
        {
          "at": 0,
          "cast": "tomori",
          "expression": "exp_smile01"
        }
      ]
    },
    {
      "say": "tomori",
      "text": "うん……\nまた、みんなで演奏したい。",
      "motion": "mtn_nod01",
      "expression": "exp_shy01",
      "focus": "tomori",
      "camera": "close",
      "track": 0.3,
      "actions": [
        {
          "at": 0,
          "cast": "anon",
          "expression": "exp_smile02"
        }
      ]
    },
    {
      "positions": {
        "anon": "far-left",
        "tomori": "center",
        "soyo": "far-right"
      },
      "camera": "near",
      "focus": 5,
      "track": 0
    },
    {
      "say": "soyo",
      "text": "ふふ、よかったね。\n次はもっと上手くやろう。",
      "motion": "mtn_smile01",
      "expression": "exp_smile02",
      "actions": [
        {
          "at": 0,
          "cast": "tomori",
          "expression": "exp_smile03"
        }
      ]
    },
    {
      "say": "tomori",
      "text": "次は……\nもっと、ちゃんと。",
      "motion": "mtn_nod02",
      "expression": "exp_serious01",
      "focus": "tomori",
      "camera": "close",
      "actions": [
        {
          "at": 0,
          "cast": "soyo",
          "expression": "exp_idle01"
        }
      ]
    },
    {
      "say": "anon",
      "text": "ちゃんとって？\n燈らしいけど。",
      "motion": "mtn_question01",
      "expression": "exp_smile01"
    },
    {
      "action": "soyo",
      "motion": "mtn_wink01",
      "expression": "exp_smile02",
      "lookAt": "anon",
      "duration": 0.4
    },
    {
      "say": "soyo",
      "text": "燈は燈のままでいいよ。\nね？",
      "motion": "mtn_smile02",
      "expression": "exp_smile02",
      "actions": [
        {
          "at": 0.5,
          "cast": "anon",
          "expression": "exp_smile02"
        }
      ]
    },
    {
      "positions": {
        "tomori": "center",
        "soyo": "far-right"
      },
      "camera": "middle",
      "focus": 7,
      "track": 0.2
    },
    {
      "say": "tomori",
      "text": "……うん。\nありがとう。",
      "motion": "mtn_nod01",
      "expression": "exp_smile01",
      "lookAt": "soyo",
      "focus": "tomori",
      "camera": "close",
      "actions": [
        {
          "at": 0,
          "cast": "soyo",
          "expression": "exp_smile01"
        }
      ]
    },
    {
      "pause": 0.3
    },
    {
      "say": "soyo",
      "text": "そろそろ帰ろっか。\n明日も練習だし。",
      "motion": "mtn_bye01",
      "expression": "exp_smile01"
    },
    {
      "positions": {
        "anon": "far-left",
        "tomori": "center",
        "soyo": "far-right"
      },
      "camera": "near",
      "focus": 5,
      "track": 0
    },
    {
      "say": "anon",
      "text": "明日も！\nじゃあ、またね！",
      "motion": "mtn_bye01",
      "expression": "exp_smile02",
      "actions": [
        {
          "at": 0,
          "cast": "tomori",
          "expression": "exp_smile02"
        },
        {
          "at": 0,
          "cast": "soyo",
          "expression": "exp_smile02"
        }
      ]
    },
    {
      "action": "tomori",
      "expression": "exp_smile02",
      "lookAt": "anon",
      "duration": 0.3
    }
  ]
}
```

这份脚本与仓库自带的 `host/fixtures/director-demo.json` **同源但不完全相同**（仓库里的 fixture 是 16 拍：9 句台词、1 个 `scene`、3 个独立 `positions`、2 个 `action`、1 个 `pause`，`focus` 用 `3/5/7` 和 `"tomori"`，`camera` 只用 `near`/`middle` 和开场 `{distance, focus, track}` 对象，没有 `zoom`；上面这份为了演示字段改写了部分机位并保留了 `at: 0.5` 与双 `actions` 示例）。两者都可以用 `host:site-story` + `host:render-story` 渲染成本地 MP4（命令见下文[云端运行时](#云端运行时站点格式与-ai-管线)）。它只用一个
stage：先两人对话，`positions` 引入第三人，再让一人退场、最后重新进场，镜头始终跟着当前组。

## beat 一览

每种 beat 都由 `scripts/lib/story-author/grammar.js` 的 `BEAT_KEYS` 定义字段白名单（共 **28** 种 `KINDS`，所有 beat 都可额外带 `id`），不在白名单里的键会报 `unknownKey`（特别是 `cameraDuration` **只允许**出现在 `camera` beat 上）：

| beat | 允许的字段（不含 `id`） | 说明 |
| --- | --- | --- |
| `scene` | `scene`、`music`、`bgmFade`、`bgmVolume`、`bgmStart`、`location`、`positions`、`transition`、`transitionDuration`、`fadeRule`、`fadeColor`、`duration`、`moveDuration`、`camera`、`focus`、`track`、`focusDuration`、`trackDuration`、`pedestal`、`pedestalDuration`、`pan`、`panDuration`、`panFocusSlide`、`dof`、`dofDuration`、`dofLayers`、`dofTarget`、`ease`、`cameraDelay`、`focusSharp`、`focusTargetHead`、`role`、`roleDuration`、`tilt`、`tiltDuration`、`stageEnv`、`frame`、`frameAction`、`frameDuration`、`postEffect`、`postEffectDuration`、`brightness`、`talkWindow`、`se`、`seDuration`、`seDelay`、`seStop`、`motionFadeIn`、`motionWait` | 换舞台（`scene` 值是舞台 id）。支持 `transition: "dissolve"`（交叉叠化 `0.8~2.0` 秒）或 `fadeRule`（`"0001"`~`"0005"`）/ `fadeColor` 转场。不支持 `hideTalk` 或 `zoom`。第二个及以后的 `scene`：非 dissolve 时除非紧邻前一个 beat 已是 `fade: "out"` 否则自动补 `FadeOut`（时长默认 `transitionDuration ?? duration ?? 1` 秒），随后在黑场里执行 `closeSceneEffects({dur:0, gazeDur:0})` 与换组进出，再补 `FadeIn`；dissolve 时用 `0.3s`/`0.2s` 收回并叠化 `Stage`（默认 `1.2s`）。 |
| `positions` | `positions`、`camera`、`focus`、`track`、`focusDuration`、`trackDuration`、`moveDuration`、`ease`、`cameraDelay`、`focusSharp`、`focusTargetHead`、`dof`、`dofDuration`、`dofLayers`、`dofTarget`、`motionFadeIn`、`motionWait`、`hideTalk` | 改变站位（值可写位置字符串或 `{ "at", "dx", "dy", "dz", "motion", "expression" }`）；未列出角色退场，新角色进场。`positions` 上的 Focus 默认移动 `0.5` 秒。 |
| `say` | `say`、`text`、`thought`、`ignoreLipSync`、`hideTalk`、`motion`、`expression`、`lookAt`、`focus`、`camera`、`track`、`zoom`、`zoomDuration`、`focusDuration`、`trackDuration`、`pedestal`、`pedestalDuration`、`pan`、`panDuration`、`panFocusSlide`、`dof`、`dofDuration`、`dofLayers`、`dofTarget`、`ease`、`cameraDelay`、`focusSharp`、`focusTargetHead`、`role`、`roleDuration`、`tilt`、`tiltDuration`、`look`、`lookY`、`lookDuration`、`move`、`angle`、`bgm`、`bgmFade`、`bgmVolume`、`bgmStart`、`frame`、`frameAction`、`frameDuration`、`frameStop`、`postEffect`、`postEffectDuration`、`postEffectStop`、`brightness`、`shake`、`cameraShake`、`cameraShakeFade`、`cameraShakeStrength`、`flash`、`talkWindow`、`se`、`seDuration`、`seDelay`、`seStop`、`motionFadeIn`、`motionWait`、`actions`、`emotion`、`ttsText`、`ttsCaption`、`ttsSpeed`、`specialScene` | 一句台词。纯省略号或设 `thought: true` / `ignoreLipSync: true` 时自动编译 `IgnoreLipSync: 1`。`look`/`lookAt` 支持 `"stop"` 收回（`actions` 里的 `lookAt: "stop"` 只允许 `at: 0`）。末尾 5 个 TTS 字段见下方说明。 |
| `narrate` | `narrate`、`thought`、`ignoreLipSync`、`hideTalk`、`focus`、`camera`、`track`、`zoom`、`zoomDuration`、`focusDuration`、`trackDuration`、`pedestal`、`pedestalDuration`、`pan`、`panDuration`、`panFocusSlide`、`dof`、`dofDuration`、`dofLayers`、`dofTarget`、`ease`、`cameraDelay`、`focusSharp`、`focusTargetHead`、`role`、`roleDuration`、`tilt`、`tiltDuration`、`talkWindow`、`actions` | 无说话者的台词（`narrate` 值是文本字符串）；`actions` 必须写 `cast`。顶层不允许 `motion`/`expression`/`lookAt`。 |
| `camera` | `camera`、`focus`、`track`、`zoom`、`zoomDuration`、`cameraDuration`、`focusDuration`、`trackDuration`、`pedestal`、`pedestalDuration`、`pan`、`panDuration`、`panFocusSlide`、`dof`、`dofDuration`、`dofLayers`、`dofTarget`、`ease`、`cameraDelay`、`focusSharp`、`focusTargetHead`、`role`、`roleDuration`、`tilt`、`tiltDuration`、`se`、`seDuration`、`seDelay`、`seStop`、`duration`、`hideTalk` | 只移动镜头，不改变站位；`cameraDuration` 是各运镜的统一时长，`duration` 是旧别名（两键同写报 `conflict` warning，`cameraDuration` 生效）。 |
| `fade` | `fade`（`out`/`in`）、`duration`、`fadeRule`、`fadeColor`、`hideTalk` | 黑/白屏或遮罩规则转场（`fadeRule` 只收 `"0001"`~`"0005"`，`fadeColor` 取 `FADE_COLORS` 中的颜色），用于时间/地点跳跃。 |
| `pause` | `pause`（秒）、`hideTalk` | 无台词留白，编译成 `Delay`；`pause >= 0.6` 自动先关闭对话框。 |
| `action` | `action`、`motion`、`expression`、`lookAt`、`look`、`lookY`、`lookDuration`、`move`、`angle`、`dof`、`dofDuration`、`dofLayers`、`dofTarget`、`duration`、`se`、`seDuration`、`seDelay`、`seStop`、`motionFadeIn`、`motionWait`、`hideTalk` | 没有台词的角色反应镜头；`motion`/`expression`/`lookAt` 至少写一个（否则报 `empty`）；`duration` 会追加一个 `Delay`。 |
| 特效与声音独立 beat（19 种） | `move`（`move`/`duration`/`hideTalk`）、`angle`（`angle`/`duration`/`hideTalk`）、`bgm`（`bgm`/`bgmFade`/`bgmVolume`/`bgmStart`/`hideTalk`）、`bgmFade`（`bgmFade`/`bgmVolume`/`hideTalk`）、`bgmVolume`（`bgmVolume`/`bgmFade`/`hideTalk`）、`stageEnv`（`stageEnv`/`hideTalk`）、`frame`（`frame`/`frameAction`/`frameDuration`/`hideTalk`）、`frameStop`（`frameStop`/`frame`/`frameDuration`/`hideTalk`）、`postEffect`（`postEffect`/`postEffectDuration`/`hideTalk`）、`postEffectStop`（`postEffectStop`/`postEffect`/`postEffectDuration`/`hideTalk`）、`brightness`（`brightness`/`duration`/`hideTalk`）、`shake`（`shake`/`duration`/`hideTalk`）、`cameraShake`（`cameraShake`/`cameraShakeFade`/`cameraShakeStrength`/`hideTalk`）、`flash`（`flash`/`duration`/`hideTalk`）、`talkWindow`（`talkWindow`/`hideTalk`）、`se`（`se`/`seDuration`/`seDelay`/`hideTalk`）、`seStop`（`seStop`/`seDuration`/`seDelay`/`hideTalk`）、`still`（`still`/`duration`/`hideTalk`，`still` 是对象 `{asset?, fade?, alpha?, screenAlpha?, index?, stop?}`，不是裸字符串）、`subtitles`（`subtitles`/`duration`/`hideTalk`）；另有 `hideTalk` 独立 beat（仅 `hideTalk` 与 `id`） | 走位/蹲起、倾斜、音乐与音量切换、遮罩与滤镜、压暗、震动、闪光、对话框切换、CG 与屏幕字幕等。**自动收回范围以编译器实际追踪的状态为准**（见下方说明，含 `Hide_anime` 已知例外）。 |

`fadeRule` 与 `transition` 的精确口径：
- `fadeRule` 字段在 `parseScript` 里只接受 `FADE_RULES = ["0001", "0002", "0003", "0004", "0005"]` 这 5 个四位字符串（写 `adv_transition_0005` 或 `"0006"` 会报 `unknownFadeRule`）；`scene.transition` 只接受 `"fade"` 或 `"dissolve"`（其它值报 `unknownTransition`）。`fadeRule`/`fadeColor` 与 `transition: "dissolve"` 同写会报 `exclusive`。
- `compileScript` 把 `fadeRule` 编译成 `TargetAssetName: "adv_transition_000X/adv_transition_000X"`（双段地址；没写 `fadeRule` 则不写 `TargetAssetName`，运行时回退播放器 `_defaultTransitionAssetAddress`）。
- **AI 提示词与合并器的已知缝隙**：AI 可用转场清单来自资源池（`BUILTIN_TRANSITIONS` 与云端 donor 包含 `0006` 和 `dissolve`），标题写“`fadeRule` 或 `transition`”，模型可能照着清单写 `fadeRule: "0006"`、`fadeRule: "dissolve"` 或 `transition: "0002"`。staged 合并（`transitionRuleOf` + `FADE_RULES.includes`）只会把落在 `0001..0005` 里的路径/前缀形式规范化回四位编号；对 `0006` 等不在列表里的值**不删除也不告警**，留给 `parseScript` 报 `unknownFadeRule`/`unknownTransition` 去消耗修复轮次。云端 donor 池因此也能拉到 `adv_transition_0006` 素材，但 DSL 的 `fadeRule` 语法本身不收它。
- AI `validateAndFixStory` / 手写 `script` 中涉及转场的云端资源提取（`cloudSite.js` 的 `extractRequestedAssets`，只看原始 beat 对象的 `fadeRule`/`transition`/`in`/`out` 字段）会做另一层 `normalizeTransitionTarget`：跳过空串与精确小写 `"dissolve"`/`"fade"`（`"Dissolve"` 大小写不符不会被跳过）；取最后一个 `/` 后尾段，匹配 `/^(?:adv_transition_)?(\d{4})$/i` 时统一成单段 `adv_transition_XXXX`（**只认 4 位数字**，裸 `5` 不会补零），其余原样保留。缺失规则的打包回退见下文[云端运行时](#云端运行时站点格式与-ai-管线)。

`say` 上的 5 个 TTS 字段（`emotion`、`ttsText`、`ttsCaption`、`ttsSpeed`、`specialScene`）：
- `emotion`（非空字符串）：情绪标签，映射到 `voices[].emotions` 或全局 `tts.emotion.presets`（与 `tts.emotion.enabled` 开关无关）。
- `ttsText`（非空字符串）：指定实际朗读文本，跳过 `llm.translateForTts` 的 LLM 翻译，并在 Irodori 行级判定中作为可信文本。
- `ttsCaption`（非空字符串）：行级 Irodori `caption`（优先级最高）。会经过身份词剥离与 120 字/4 分句清洗；AI 生成路径上还有“含汉字但无假名”过滤（以及已知的下游中文改写缺口，见 [TTS 文档](tts.md#ttscaption-清洗与非日文过滤)）。
- `ttsSpeed`（数字 `0.25`~`4`）：行级语速，最高优先级；Irodori 下仍按 `0.92~1.08`（或 `specialScene` 的 `0.85~1.18`）夹紧。
- `specialScene`（布尔）：Irodori 特殊高潮句标记（解锁情绪参考音、放宽语速夹紧、提高 CFG 下限），受 `max(1, ...)` / 15% 配额限制（说话行数 `n >= 7` 时最多 `floor(n*0.15)` 句，`n` 在 `1..6` 时最多 1 句）。

`camera` 可以写 `full` / `near` / `middle` / `far` / `close` / `very-close` / `macro`，也可以写
`{ "distance": "close", "focus": 2, "track": 0.4 }`。它们对应官方的 `CameraDistance` 和 focus data 的变焦：

| 名字 | CameraDistance | 视场 | 用法 |
|---|---:|---:|---|
| `full` | 0 | 1.0× | 最广全境开场 / 全景建筑空镜 / 4~5 人全景 |
| `near` | 1 | 1.2× | 宽全景与三人群像默认机位（三人 `1/5/9` 默认用 `near`；双人戏开场/收尾 0~1 次） |
| `middle` | 2 | 1.4× | 双人中景，默认（不用于三人 `1/5/9` 群像） |
| `far` | 3 | 1.8× | 紧中景（只用于单人中近景或 `left`/`right` 紧双人；会裁切 `1/5/9` 两侧角色） |
| `close` | 4 | 2.8× | 单人情绪近景；约占 22.9% 的有文本行，1~3 句内回到 `middle`（双人）/ `near`（三人）（除非直接收场） |
| `very-close` | 5 | 4× | 大特写，最多 1 次 |
| `macro` | 6 | 6× | 极近眼部/物品特写 |

`focus` 是站在台上的 cast id、位置名（`far-left` / `left` / `center` / `right` / `far-right`），或 1~9 的构图点：
1/3/5/7/9 是站位，2/4/6/8 是两人中间的构图点。`Focus` 行始终带 `PositionType`；`TargetName`（锁定目标角色头部高度，`focusTargetHead`）在显式 `focusTargetHead: true` 时输出，或者当 `focusTargetHead !== false` 且机位 `distance >= CAMERAS.close`（`close`/`very-close`/`macro`）时自动带上——即近景默认锁头，显式 `focusTargetHead: false` 才关闭。`track` 编译成官方 `Track` 行，表示镜头相对焦点的横向偏移（`-4..4`，`close` 即 `CameraDistance === 4` 自动限幅 `±0.25`、`very-close`/`macro`（`distance >= 5`）强制为 `0`；被钳幅改变数值时 `checkScript` 会给出 warning `trackClamped`）。

镜头切换时长在 **`compileScript` 编译层**默认平滑过渡（对 `siteEngine: true` 和 `false` 两条渲染路径都生效）：
- `say` / `narrate` / `camera` 的自动 Focus 时长（`auto: true`）：首镜（无上一镜头）`0` 秒；推近（`distance > lastShot.distance`，即更近的任意景别）**`0.35` 秒**；拉回（`distance < lastShot.distance`，任意更远景别，不限于中景/群像）**`0.55` 秒**；同距离但 `PositionType` 或 `TargetName` 改变（横移/换焦）**`0.5` 秒**（近景档 `distance >= CAMERAS.close` 之间横移为 **`0.4` 秒**）；机位未变则时长为 `0`（不写 `Duration`、`IsNoWait: 1`）。
- `positions` 的 Focus 不走上面的自动表：默认 `FOCUS_MOVE = 0.5` 秒（`focusDuration` 可覆盖），`IsNoWait: 1` 除非上一镜已是近景档（`lastShot.distance >= close`）或上一镜未框住全部当前同台角色（此时 `focusNoWait = false`、Focus 阻塞）。
- `scene` 的 Focus 默认 `0` 秒直接就位（只有显式写 `focusDuration` 才有正时长；`scene` 不接受 `cameraDuration`）。
- Focus `move` 优先级：`focusDuration`（只要 `!== undefined`，含显式 `0` 硬切）> `cameraDuration`（**只有 `camera` beat 接受**；`duration` 是它的别名，同写 `cameraDuration` 优先并报 `conflict` warning）> 上述自动时长。
- 阻塞条件（Focus 带 `move > 0` 时 `focusNoWait` 变为 `false`，`IsNoWait` 省略）：`say` 说话者在上一镜画面外（`!speakerVisible`，先平滑移到位再出对话）、`camera` beat 拉回（拉远）机位、以及上面提到的 `positions` 情况。其余情况 `IsNoWait: 1`（Focus 在台词前几帧上边动边出字）。
- 编译层同 beat 的 `zoom`/`pan`/`pedestal`/`track` **不再强制 Focus 硬切**（旧的 `hasSameBeatTweenOp` 特判已在 `1ccb04e` 删除）。

`trackDuration`（`0..20` 秒，需写 `track`，否则报 `empty`）的精确规则（`script.js:1724-1741`）：
1. 显式 `trackDuration` 优先（`!== undefined` 即生效）；
2. 否则有 Focus 行时：`trackMove = move > 0 ? move : (keepZeroTrack ? 0 : 0.5)`——`keepZeroTrack` 为 `b.kind === "scene" || !lastShot || explicitZeroFocus`（`explicitZeroFocus` = `focusDuration === 0` 或（未写 `focusDuration` 且 `cameraDuration === 0`））。即：**Focus 移动为正时 Track 跟随同一时长；`scene` 或显式 0 时为 0；但 Focus 因“机位未变”算出 `move === 0` 时，Track 默认是 `0.5` 秒（`TRACK_DEFAULT`）而不是 0**；
3. 无 Focus 行（只写了 `track` 没带 `focus`/`camera` 的独立 `track`）：用 `cameraDuration`（仅 `camera` beat 可写）否则 `keepZeroTrack ? 0 : 0.5`。`trackMove === 0` 时不写 `Duration`。Track 的阻塞条件 `trackBlocking = !focusNoWait && trackMove > 0 && hasFocusRow`（当 Focus 与 Track 同时阻塞且都为正时长时，编译器按顺序先后发出 Focus、Track 两行阻塞行，台词会等两者之和）。

`ease`（`OutQuad` / `OutSine` / `Linear` / `OutQuint` / `InOutSine` / `InOutQuad`）显式优先；未写时 `easeFor` 对 `duration >= 4.0` 秒默认 `Linear`，对 `Zoom`/`PanV2` 且 `duration >= 0.8` 默认 `OutSine`（其余不输出 `Parameter2`，Focus 用播放器 `_focusEase`）。`PanV2` 等运镜 `IsNoWait: 1` 不阻塞台词。

**AI staged 管线的额外时长改写（与手写脚本/编译器行为区分）**：上面是 `compileScript` 对**任何**输入脚本的编译规则；但 AI `staged` 分镜合并后还有两层后处理会改动显式时长——
1. `staged.js:2037-2045`：当同一 beat 的 Focus 正时长（`focusDuration > 0`）与 `zoom`/`pan`/`pedestal`/`track`（`track` 仅当 `trackDuration !== focusDuration`）重叠时，**静默 `delete beat.focusDuration`（不写 warning）**，让它回退到自动时长；`track` + `pan` 同时有正 `trackDuration` 时也会 `delete beat.trackDuration`。
2. `enforceCameraAndGazeBudgets`（`staged.js:2185-2214`）：对非 `say`/`narrate`/`pause` 且含 `positions`/`camera`/`focus`/`track` 的 beat，如果后面紧跟另一个含运镜 tween 的 beat、而中间没有任何推进时间轴的 beat（`say`/`narrate`/`pause`/`fade`/无 `to` 的 `move`/`duration > 0` 的 `action`），会强制 `cur.focusDuration = 0`（有 `track` 时 `cur.trackDuration = 0`）——甚至会给本身没写 `camera`/`track` 的纯 `positions` beat 注入 `focusDuration: 0`，覆盖它默认的 0.5 秒移动。
3. `injectCloseUps` 注入的特写/回拉对仍硬编码 `focusDuration: 0`（仅 `evaluateDraft`/测试 agent 路径，`mergeStagedScript` 传了 `injectCloseUps: false` 不触发）。

`zoom` 是一个可选的慢推/慢拉，编译成官方 `Zoom` 行：`zoom: 0.7~2.5`（官方常见 0.9/1.1/1.2/1.5），
`zoomDuration` 0.2~20 秒，省略时 1.5 秒（camera beat 先取 `cameraDuration`）。一个机位只写一次，一场约 2~5
次；不写就保持静止。`zoom` 在 `Focus` 之后执行，所以要先写 `focus`/`camera` 再写 `zoom`。

扩展运镜与声音字段编译成独立的官方行，顺序为 `Pedestal` → `PanV2` → `Role` → `Tilt` → `DoF` → `Zoom` → `Se` → `Look`：
`pedestal`（-4~5）、`pan`/`panFocusSlide`（-30~30 / 0~1）、`role`（-30~30）、`tilt`（-15~15）、`dof`/`dofLayers`（0~1，0 或 2 层）的 duration 默认 1.5 秒（`dofDuration` 范围 `0.5~10`）；
**`DoF` 的精确极性与 `dofTarget` 规则**（编译器本身不按说话者/焦点猜目标，`checkScript` 才负责校验）：
- 编译器（`dofRow`）：只要没写非空 `dofTarget` **或** `dofLayers === 0`，就编译成**背景虚化**（`background = true`，`CanvasLayers: [dofLayers ?? 0]`，不带 `TargetName`/`PositionType`）；只有写了非空 `dofTarget` 且 `dofLayers !== 0`（即 `2`）时才把目标的 `TargetName` 和 `PositionType` 写进 `DoF` 行。所以写 `dof` 不加 `dofTarget` 且 `dofLayers` 留空时，出来的是背景景深而不是自动对焦角色。
- `checkScript` 校验（`checkDofTarget`）：`dofLayers: 2` 没写 `dofTarget` 报 **`missingDofTarget`**（error）；`dofTarget` 与 `dofLayers: 0` 同写报 **`exclusive`**（`parseScript`）；`dofTarget` 字符串不是合法位置名/数字槽位也不是 `cast` 里的 id 报 **`unknownDofTarget`**；`dofTarget` 是数字槽位/位置名但该位置没人、或是 `cast` id 但该角色不在台上，报 **`offStage`**；`dofTarget` 指向当前焦点角色/槽位（`focus` 省略时，`say` 默认焦点是说话者、`action` 默认焦点是 `action` 角色）报 **`dofFocusedSpeaker`**。因此角色虚化（`dofLayers: 2`）一定要显式给一个**非当前焦点角色**的 `dofTarget`。
`look`/`lookY`（-1~1）与 `lookAt` 同一 beat 二选一（`exclusive`），均可用 `"stop"` 收回（`look: "stop"` 时不能带 `lookY`）；`se` 只能用声音清单里已有的 cue，
`seStop` 与 `se` 互斥；`motionFadeIn`（-1~2）和 `motionWait` 允许写在 `scene`/`positions`/`say`/`action` 上（写到对应 `Motion` 行）。静态双人对话不强制 `PanV2`/`Pedestal` 最低配额，只在情绪转折、蹲起、环绕多句倾诉、闪回或惊呼等有明确剧情动机时使用。

**编译器自动收回的精确范围与例外**（`closeSceneEffects`）：
- 编译器追踪的状态有：`activeDof`、`activeRole`、`activeTilt`、`bgBrightness`/`charBrightness`、`activeFrame`（单值非 null 且跟踪到显示状态）、`activePostEffects`（Set）、`activeCameraShake`（指 `CameraShake` 命令，不含 `Shake` 时长震动——`shake` 字段的震动是自身有时长的 `Shake` 行会自行衰减）、`activeTalkWindow`、`activeStill`、`activeSubtitles`、`activeGaze`/`LookTarget`、`activeAngles`。
- 触发时机与默认时长：
  - **非 dissolve 的第二个及以后 `scene`**：若紧邻前一个 beat 不是 `fade: "out"`，先补 `FadeOut`（时长 `b.duration ?? b.transitionDuration ?? SCENE_FADE(1)`，`TargetAssetName` 来自 `b.fadeRule`），随后调用 `closeSceneEffects({ dur: 0, gazeDur: 0 })`（在黑场里瞬时 0 秒收回）再换 `Stage`/进出角色并补 `FadeIn`（除非紧邻下一个是 `fade: "in"`）。
  - **`scene` 且 `transition: "dissolve"`**：调 `closeSceneEffects({ dur: 0.3, gazeDur: 0.2 })`，不走 `FadeOut`/`FadeIn`，发 `Stage`（`Duration = transitionDuration ?? 1.2`）。
  - **剧本末尾**：无条件调 `closeSceneEffects({ dur: 0.3, gazeDur: 0.2 })` 再收尾（即使最后一个是 `fade: "out"` 也不会补 `FadeIn`）。
  - 独立 `frameStop`/`postEffectStop` beat 只在目标仍在编译器的 `activeFrame`/`activePostEffects` 里时才发出对应关闭行（`postEffect` 运行时命令是 **toggle**，编译器只关自己跟踪为开启的资产，避免把关着的滤镜又点开），默认 `Duration` 为 `0`（`0` 秒时省略 `Duration` 字段）。
- **重要已知例外（并非“所有开关都一定收回”）**：
  - **`frameAction: "Hide_anime"` 的遮罩框漏关**：`script.js:2089-2090` 处理 `Hide_anime` 时把它记入 `hiddenByHideAnime` 并把 `activeFrame` 置回 `null`（注释说明在 `0.1.8` 里画面 `isShowing` 仍为 true），而 `closeSceneEffects` 和 `emitEffects` 的 `frameStop` **只操作 `activeFrame`**（`hiddenByHideAnime` 从不被清理）——所以用 `Hide_anime` 关过的 frame 在切场和剧终都不会被关掉！普通 `Show_anime` 或默认 toggle 打开且 `activeFrame` 仍跟踪的 frame 才会被正常关闭。
  - 手写 `frameStop: false` 编译器忽略（`else if (b.frameStop)` 判真值），但 AI `syncBeatEmotionContinuity` 用 `if ("frameStop" in b)` 判存在（见下节，状态判定与编译器不一致）。

`MotionFadeIn` 与动作淡入：独立 `Motion` / `Expression` 行（说话者 `say.motion`/`expression`、`action` beat、以及 **`at: 0` 的 `actions` 行**）编译时默认带 **`MotionFadeIn: -1`**（`MOTION_FADE`；`motionFadeIn` 字段显式设置时覆盖）：播放器使用动作自带的淡入（动作数据里通常是 1 秒），换动作时从当前姿势交叉淡入，不会突然跳到新动作第一帧。缺少这个字段时游戏按 0 秒处理，这正是自行拼 `Motion` 行时动作看起来“跳一下”的原因。**只有 `at > 0` 的 `actions`（编译进 `Talk.HostActions`）才用 `0.15` 秒的快速淡入**。

## `actions`：台词前 / 台词中的定时演出

```json
"actions": [
  { "at": 0, "cast": "soyo", "expression": "exp_smile02" },
  { "at": 0, "cast": "tomori", "motion": "mtn_nod01" },
  { "at": 0.5, "cast": "anon", "lookAt": "tomori" }
]
```

- `at` 是 0..1，表示台词正文的百分比；省略为 0。
- **`at: 0` 的动作在台词开始前执行**，编译成独立的 `Motion` / `Expression` / `LookTarget` 行（默认 `MotionFadeIn: -1`）。官方大多数听者反应都是这样发生的。
- `at > 0` 的动作由 `Talk` 的 `HostActions` 扩展在虚拟时钟上调度（`MotionFadeIn: 0.15`）；正文长度取“语音时长，或按字数估算的显示时长”，至少 `_minTalkDisplayTime`。只用于确实需要压住长句后半段的反应。30 部官方样本都没有 `at > 0` 的句中动作，所以 AI 提示词要求听者反应一律写 `at: 0`；`HostActions` 仍保留给手工脚本。代码不会强制把 `at > 0` 改写成 `0`（只有 `actions` 里的 `lookAt: "stop"` 限制必须在 `at: 0`）。
- `cast` 省略时默认说话者；`narrate` 必须写。
- 每条至少写 `motion`、`expression`、`lookAt` 之一（否则报 `emptyAction`）。**解析器上限是 `MAX_ACTIONS = 12` 条**（超过报 error `tooManyActions`）；**AI 提示词建议最多 1 条听者反应**（加上 `say.motion` 共 2 个动作）；**staged 合并**裁剪到最多 1 条（多出的裁掉并记 `tooManyActions` warning），但**导演终审补丁**（`applyDirectorReviewPatches`）允许写回最多 **2** 条（`slice(0, 2)`）且不会再次按 1 条裁剪；`single` 管线不经过 staged 合并，保留最多 12 条。
- 目标必须在台上，动作/表情必须是该模型真实存在的名称。

## 官方风格的演出规则

1. **一场戏一个 stage**：先建立空间，之后用 `positions` 换组，不要为每次换人新开 scene。只有真正换时间/地点才 `fade`。开场先放 1 人（最多 2 人），2~4 句后让下一人进场；一场最多 2 次 `positions` 变化。换组时让已有人物保持原位，只让角色退场/进场；把同一角色从 `left` 改到 `center` 会编译成 `Out` + `In`，画面会闪一下。
2. **镜头按组**：双人戏用“二人同框（`middle`，`focus: 5`）↔ 说话者近景（`close`，`focus` 该角色）”交替，每个机位保持 3~4 句；三人同台默认用 `near`（1.2×）+ `focus: 5` + `track: 0` 群像，近景只给单人特写（`close`/`very-close` + `focus` 指向一个角色），不要三人 `middle`/`far` 中景（1.4×/1.8× 会裁掉两侧角色）或群像 `zoom` 推近。`Focus` 约 0.45/有文本行（官方 Talk 行 0.397）：一场 30 句约 13 次 `Focus` 变化，不要只写 4 个就停。双人戏 `near` 全场最多 1 次，`close` 约占 22.9% 的有文本行（30 句约 7 次），近景停 1~2 句后回到 `middle`（双人）/ `near`（三人）+ `focus: 5`；不要连续两句 `close`，也不要停在同一个 `close` 上直到结尾。推近时保持同一侧 `focus`，只改 `camera.distance`，不要换焦点；单人情绪镜头可以加一次 `zoom` 慢推。
3. **两人分站两侧与动作朝向**：两人同台用 `left` / `right`（3/7 槽位），`focus: 5` 框住两人；不要用 `center+right` 或 `center+left`，两个角色会叠在一起。
   官方底本的两人镜头绝大多数就是 3/7 这一对；`far-left` / `far-right` 是更宽的变体，对话戏会显得中间空太多。三人群像用 `far-left` / `center` / `far-right`（1/5/9 槽位）、`camera: near`、`focus: 5`、`track: 0`（可用 `positions` 的 `{ "at": ..., "dz": 0.6..1.5 }` 做景深错位），
   并且三人同台非单人特写镜头默认保持 `near`（`enforceGroupShots` 会把三人 `middle`/`far` 群像与非特写 `zoom` 改回 `near` 群像）
   （AI 默认 `story.maxOnStage: 3`；要严格两人可设 2，第三人换组进出）。`focus` 优先写位置；角色 `focus` 只给
   情绪最重的 1~2 句。**动作方向后缀按 `SIDE = { 1: "L", 3: "L", 5: "C", 7: "R", 9: "R" }` 解析**：左侧槽位（1/3，`far-left`/`left`）用 `_L`（面向屏幕右侧/搭档），居中（5，`center`）用 `_C`，右侧槽位（7/9，`right`/`far-right`）用 `_R`（面向屏幕左侧/搭档）；写 stem（如 `mtn_smile01`）即自动对齐朝向，只有刻意转头避开或正对镜头时才写完整 `_L`/`_C`/`_R`。
4. **听者先反应**：听者的表情/动作写 `actions` 的 `at: 0`；说话者的主动作写 `say.motion`。一句最多一个说话者动作、一个听者反应。官方样本没有句中动作，`at` 一律写 0。
5. **表情跟动作**：表情和 `motion` 写在同一条 `say` 上；默认 `idle`，不要每句都笑。官方独立 `Expression` 约 0.07 条/集（默认 0），确有必要一场最多 1 次。
6. **动作预算**：`Motion` 约 1.30/句；约 6% 的句子没有 Motion；约 44.7% 的有文本行有 2 个以上表演动作 (Motion + Expression + Look + LookTarget)（518/1158；有动作的行中 47.3%；恰好 2 个 Motion 23.8%）。不要给同一角色同一句叠 2 个动作，也不要每句都动；staged merge 的 `maxStatic`（约 12%）只是参考上限，修剪仍以达到 `motionMax` 为准。
7. **台词长短**：约 38% 的台词分两行，三行及以上不足 1%；约 22% 是 2~6 字的短反应；不同角色要有不同的句长和语气。
8. **留白克制**：`pause` 只用于 0.1~0.5 秒的呼吸；`fade` 只用于真正的时间/地点跳跃。

这些规则同时写进了 AI 的提示词。`staged` 管线里，台词轮负责句长、语气和短反应，分镜轮负责镜头、动作预算和
`lookAt`；`single` 管线则把两部分合在一份提示词里（`host/ai/prompt.js`）。两种管线都会给出每个动作 stem 的语义
说明（例如 `mtn_nod01` = 点头、`mtn_question01` = 歪头疑问），让模型按台词选动作，而不是猜名字。`single` 下开启
`llm.directorPlan` 时，AI 会先写一份分镜计划，再写完整脚本；该步骤默认关闭，因为规则已经写进主提示词，两次生成
反而容易让第二遍偏离计划。

## 校验与自动修复

### 1. `parseScript` / `checkScript` 与 `prepareScript`（所有路径共用）

`parseScript`（结构解析）与 `checkScript`（结合底本/模型/资产清单的检查）检查：

- 舞台、BGM、SE、模型、动作、表情、frame/postEffect/still 等是否在站点或合并目录里；
- `focus` / `lookAt` / `dofTarget` 是否是台上的角色、合法位置或 1~9 的构图点，以及 DoF 极性规则（`missingDofTarget`/`dofFocusedSpeaker`/`exclusive` 等）；
- `actions` 的 `at` 范围（0..1）、`lookAt: "stop"` 必须在 `at: 0`、目标是否在台上、动作/表情/lookAt 是否至少写一个（`emptyAction`）、单句是否超过 12 条（`tooManyActions`）；
- `track` 是否在 -4..4（并被近景钳幅给出 `trackClamped` warning）；
- 站位冲突、重复 `id`、字段互斥（`exclusive`）、修饰字段缺主字段（`empty`）等。

完整的 28 种 beat 白名单、错误码与 warning 码全集（含 `fix` 能力范围）见 [剧情编写工具 · Error and warning codes](story-author.md#error-and-warning-codes)。带 `fix` 的问题返回 JSON Patch（`replace`/`add`/同对象内 `move`），`host/ai/storyWriter.js` 或 CLI 可以套用后重新校验。

**HTTP API 上的用户自带 `script`**（`/api/v1/render` 或 `/generate` 带 `script`、`/api/v1/script/check`）走 `prepareScript`：执行 `normalize`（其中包含 `ttsCaption` 的 `{ requireKanaForCjk: true }` 清洗——**手写脚本只要含汉字无假名的 `ttsCaption` 也会被这里静默 `delete`**）、`enforceGroupShots`（三人机位归一），以及最多 6 轮的 `parseScript`/`checkScript` + checker JSON Patch 修复循环。它**不会**运行下文 staged 专属的 `validateAndFixStory` / `lintOfficialScript` / acting hygiene，也不会产出 `actingReport`；不过最终编译时仍会执行编译器 `closeSceneEffects`（除了 `Hide_anime` 例外）。

### 2. AI 各管线的校验分层（关键：只有 staged 系跑 hygiene）

| 管线 / 入口 | `parseScript`/`checkScript` + JSON Patch + `llm.repairRounds`（默认 2，`0..4`） | `validateAndFixStory(..., { fix: true })`（acting hygiene 自动改写） | `lintOfficialScript` / `actingReport` |
| --- | --- | --- | --- |
| `staged`（默认） | 是；分镜修复轮只重发分镜提示词，台词稿固定不改；分镜修不好退回默认走位+无动作演出 | **是**。在分镜校验循环内、候选通过基础检查（`parseScript`/`checkScript` 无错、无 `speakerOffStage`/`onStageProblems`、句数 >=2）并拿到配音导演阶段输出的 `vd.doc` 后执行（`storyWriter.js:1066`）——**无论 `llm.voiceDirection` 是否开启或配音导演是否成功都会跑**。若 `directorReview` 开启（默认 `false`，或请求 `directorReview: true`）且终审补丁有生效条数（`applied > 0`），会再执行一次 `postFix`（`storyWriter.js:1089`） | **是**（`validateAndFixStory` 内部末尾重跑只读 lint 与 audit；`storyWriter` 另外在结果里给 `actingReport`） |
| `hybrid` / `agent` | 是（它们内部就是 `generateStaged({ explore: true, ... })`） | **是**（与 `staged` 完全相同） | **是** |
| `single` / 请求 `mode: "chat"`（强制 `single`） | 是（在同一会话追加上一轮输出与问题清单做定向修复） | **否**！`generateSingle` 从不调用 `validateAndFixStory` / `repairActingHygieneInvariants`（不走表情连续性、nod hygiene、淡出补关等自动改写） | **否**（`single` 结果没有 `actingReport`） |
| 测试专用的 `runAgenticStoryGeneration`（`agentTools.js`） | 工具循环内部 | 仅在该测试入口的草稿评估/`submit_director_review`/终审阶段按各自 `fix` 参数调用（生产 HTTP `/generate` 与队列从不调用它） | 同该测试入口内部 |

`validateAndFixStory(doc, { catalog, prompt, personaMap, fix: true })`（`host/ai/validate.js`）按顺序返回 `{ doc, fixed, fixes, lint, audit }`，其中 `fixes` 是**字符串数组**（描述每条改动的纯文本，不带结构化规则 ID/严重级别字段）。`fixes` 的来源包括：

1. `harmonizeCastCostumes`（有 `catalog` 时）：把同一乐队角色间不一致的服装组变体向多数服装组统一；
2. `sanitizeNumericFields`：清理/纠正数值字段类型（如布尔 `dof: true` 被强转为 `0.5`、非法非数值删除）；
3. `sanitizeBeatFocusTargets`：纠正幻觉数值 `focus` 目标（如不在台上的数字构图点改为说话者槽位或 `5`）；
4. `repairActingHygieneInvariants`：下文详述的表演卫生规则（`hygiene.fixes` 全部并入）；
5. 台词与旁白换行/空白规范化；
6. 逐拍动作/表情目录合法性与角色专属动作兼容检查：非法、模型不存在或不兼容的 `motion`/`expression`（包括 `say`、`b.actions` 和独立 `action` 上的）替换为按语境推荐的安全动作（`safePickMotion`/`resolveMotion`）/表情或直接删除未知项。

最后调用只读的 `lintOfficialScript` 得到 `lint`（不修改 beat），再计算 `auditStoryActingAndFidelity`（`score = max(0, 100 - 15 * errors.length - 4 * warnings.length)`，`ok = errors.length === 0`）。

**修复结果怎么报告（不刷屏 `warnings`）**：`storyWriter` 不会把逐条 `fixes` 文本塞进返回结果的 `warnings`；当 `validated.fixes.length > 0` 时只在结果的 `normalization` 对象里写入 `actingFixes: validated.fixes.length`（条数；`postFix` 轮次的条数不并入该字段），`actingReport` 则是最终文档重新跑 `auditStoryActingAndFidelity` 的分数与 lint 结果。唯一与这类修复相关但走 `warnings`（`stageWarnings`）的是配音导演阶段 `normalizeVoiceDirection` 的 `{ code: "nonJapaneseTtsCaption", ... }` 结构化 warning（见 [TTS 文档](tts.md#ttscaption-清洗与非日文过滤)），以及合并时的 `tooManyActions`/`performanceBudget`/`narrateField`/`storyboardField` 等合并 warnings。

### 3. `repairActingHygieneInvariants` 的精确规则（按执行顺序）

该函数（`host/ai/officialLinter.js:693-816`）依次做四块事：

#### A. 基础清理与三处“说话者/动作”规则

- **标题零宽字符**：`doc.title` 含零宽字符时剥除。
- **零时长 `action` 紧邻同角色 `say` 冲突折叠**（`isZeroTimeActionBeat`：`"action" in cur` 且 `!(Number(cur.duration) > 0)`；`cur` 与下一拍 `next` 紧邻、`next` 有 `"say"` 且 `cur.action === next.say`，从后往前遍历避免下标位移）：
  - 仅当 `cur.expression` 与 `next.expression` **都存在**时删 `cur.expression`（若 `next` 没有 `expression`，保留 `cur.expression`）；
  - 仅当两者 `motion` 都存在，且 stem 相同（去 `mtn_` 与方向后缀后相同）**或两者都是 nod 系**（stem 匹配 `/^nod\d*(?:$|_)/i`，故 `mtn_nod01` 后接 `mtn_nod02` 也算冲突）时删 `cur.motion`；
  - 若这拍被改动过、删完后既没有 `motion` 也没有 `expression`，且不含 `hasExtraActionDirective` 认定的额外指令（**该辅助函数只检查 `lookAt`、`angle`、`move`、`zoom`、`brightness` 5 个键**——如果这拍还带了 `se`、`look`、`dof`、`bgm` 等它们不在名单里，整拍会被 `splice` 删掉，连同 `se`/`look`/`dof` 一起丢，见下方已知问题）。
- **逐拍文本/动作/说话人连续 nod 循环**（`prevSayBeat` 初始 `null`）：
  - `scene` 拍把 `prevSayBeat` 重置为 `null`；`narrate` 拍做 `repairSpokenStageDirections` 文本清理并把 `prevSayBeat` 重置为 `null`。
  - `say` 拍：对 `text` 跑 `normalizeLineEscapes` + `repairSpokenStageDirections`（修字面 `\n`/`\r` 反斜杠转义、零宽字符、混入台词的括号舞台指示）。
    - 说话者 `b.motion` 若是角色专属且不属于该角色的动作（`isCharacterSignatureMotionAllowed` 为假）：替换为模型动作列表里第一个 `/^mtn_idle/i` 动作，或 `defaultMotion`，或删掉。
    - 说话者 `b.motion` 是长收尾动作（`LONG_TRAILING_STEMS`：`haruhikage`/`maskoff`/`mal_rampage`/`spin`/`jitabata`/`sing`/`scream`/`confrict` 等 stem）且台词 trim 后 `<= 4` 字：替换为模型动作里第一个匹配 `/^mtn_(?:nod|idle)/i` 的项（注意是正则交替 `.find`，谁排在 `model.motions` 数组前面就取谁，并不保证优先取 `nod`）或 `defaultMotion`，没有则删掉。
    - **同说话人背靠背 nod 抑制**：若 `prevSayBeat` 存在、`prevSayBeat.say === b.say`，且 `prevSayBeat.motion` 与 `b.motion` 都是 `isNodMotion`（stem `/^nod\d*(?:$|_)/i`）：把 `b.motion` 换成 `model.motions` 里第一个匹配 `/^mtn_(?:idle|look)/i` 的完整动作名（`.find` 返回什么后缀就是什么后缀——**不做槽位对齐**，可能拿到 `_C` 而说话人站 `left`，编译器对带显式后缀的名字会原样保留导致人物转头朝向错边），找不到则删 `b.motion`。
    - 每次 `say` 后把 `prevSayBeat` 设为当前 `b`。**非 `say` 拍（`positions`/`action`/`pause`/`fade` 等，除 `scene`/`narrate` 外）不会重置 `prevSayBeat`**：所以“角色 A nod 台词 → 角色 B 做独立 `action` → 角色 A 又 nod 台词”中间隔了一拍独立动作仍会触发这条替换（若中间隔的是 B 的 `say`，`prevSayBeat` 被替换成 B 的 `say` 才会断链）。
  - 独立 `action` 拍的 `motion`：同样做角色专属动作拦截替换。

#### B. `alignScriptTtsEmotionsAndCaptions`（TTS 情绪与 caption 对齐）

调用 `host/ai/ttsText.js` 的 `alignScriptTtsEmotionsAndCaptions(doc, { prompt })`，对齐行级 TTS 情绪/标签、零宽字符与 `specialScene` 配额降级（有更新时合并成一条汇总 `fixes` 字符串）。**注意这里就是已知的下游中文 caption 改写缺口来源**（它会在判定情绪矛盾时用默认参数清洗并把 caption 改成中文短语，绕过前面的假名过滤，详见 [TTS 文档专节](tts.md#ttscaption-清洗与非日文过滤)）。

#### C. `syncBeatEmotionContinuity`（状态连续性、DoF/遮罩收回与听者 hygiene）

维护跨拍状态：
- `sceneTense`（紧张度；`scene` 拍重置为 `0`/`neutral`，每次 `say` 后由 `updateSceneTenseAfterTalk` 更新）；
- `slotByCast`（槽位表：`scene.positions`、**非 `say` beat 上**的 `positions`（`"positions" in b && !("say" in b)`，`say` 上附带的 `positions` 不更新它）、`move` 带 `to` 时更新；`updateSlots` 清空整个 map 后重建）；
- `lastListenerMotionByCast`（每个听者的上一次非空 `actions` 动作名，**整份剧本只建一次，从不在 `scene` 或 `positions` 时清空**）；
- `frameOpen` / `postEffectOpen` / `dofOpen` 三个**布尔标志**（只跟踪“有框开着/有后期开着/有景深开着”，不按具体资产名集合区分：任意一个 `frame` 开着就把 `frameOpen` 置 true；`if ("frameStop" in b) frameOpen = false` 只看键存在——**即使写的是 `frameStop: false` 也会把标志清成 false**，而编译器 `else if (b.frameStop)` 忽略 `false`，造成 AI 以为关了而编译器没关；`postEffectOpen` 除 `b.postEffect` 外还多看一个非 DSL 字段 `b.effect`）。

遍历中的处理：
1. **DoF 生命周期**：`scene` 前若 `dofOpen` 先插 `{ camera: (同台数>=3?"near":当前camera), dof: 0 }`；任何 `fade` beat（`fade: in` 或 `fade: out` 都算，`"fade" in b`）前若 `dofOpen` 也插 `dof: 0` 拍；`dofOpen` 时若遇到 `isDofCapableBeat` 且未带 `dof` 字段的后续拍直接把 `b.dof = 0`，否则插 `dof: 0` 关闭拍（所以一次 `dof` 通常只维持当前镜头段落而不是跨镜常驻）；`dof > 0` 时若 `dofTarget === b.say`（虚化对象是自己台词的说话者）删 `dofTarget` 并设 `dofLayers = 0`，若没写 `dofTarget` 却写了 `dofLayers: 2` 则把 `dofLayers` 改成 `0`（因为候选在前面已过 `checkScript`，这些主要是防御性兜底）。
2. **切场（`scene`）前关闭残留**：若 `frameOpen` 在 `scene` 前插 `{ frameStop: true }`，若 `postEffectOpen` 插 `{ postEffectStop: true }`（连同前面的 DoF 插入，顺序为 `dof:0` → `frameStop` → `postEffectStop` → `scene`）。
3. **非末尾 `fade: "out"` 后插入关闭行**（`c9e1bdf` 新增）：当 `"fade" in b && b.fade === "out"` 且 `i < doc.beats.length - 1`（**不是最后一拍**）时，若 `frameOpen` 紧接着 `i + 1` 位置插 `{ frameStop: true }`、若 `postEffectOpen` 再插 `{ postEffectStop: true }`，并清掉对应标志。**不设置 `frameDuration`/`postEffectDuration`**（编译成默认 0 秒关闭行）、不修改 `fade` 自身的 `duration`/`fadeRule`/`fadeColor`、也**不自动补 `fade: "in"`**。最后一拍的 `fade: "out"` 不由本分支处理，而由循环结束后的 tail 收尾处理。
4. **重复 BGM 去重**：`b.bgm` 等于跟踪的 `currentBgm` 时 `delete b.bgm`（并记录 fix；若删完后 beat 变空对象才 splice）。`currentBgm` 只在有 `"bgmFade"` 键或 `bgmVolume === 0` 时清空——`bgm: "stop"` 会把 `currentBgm` 设成 `"stop"` 而不是 `""`。
5. **独立 `action` beat**：若 `b.expression` 是 `happy` 类别且 `sceneTense.tension >= 2`（下一拍不是喜剧 `say` 语境）则替换为缓和表情（`pickListenerFallbackFacial`）；**这条独立 `action` 分支没有 `speakerIsShyOnly` 豁免，也不检查 `action` beat 的 nod 或 listener 动作**。独立 `action` beat 遇到 `continue` 直接跳过后续 `say` 分支。
6. **`say` 拍内处理**：
   - `b.lookAt` 存在时经 `fixOrphanLookAt` 修正或删除孤儿视线目标。
   - **`b.actions` 里的听者条目**（只对 `say` beat 的 `actions` 数组生效，且只处理 `actorId = act.cast || cid` 不等于说话者 `cid` 的条目——**说话者自己写在 `actions` 里的条目不做这里的动作卫生检查**）：
     - 局部判定：`isNod` 是对**原始字符串** `/^mtn_nod/i.test(act.motion)`（要求带 `mtn_` 前缀，与上面说话者用的 stem 正则不同）；`at = Number(act.at || 0)`；`isHeavyMismatch = !isNeutralOrSubtleMotion(act.motion) && ((at === 0 && speakerHasHeavyMotion) || (at > 0 && HEAVY_MOTION_CATS.has(mCat)))`（`isNeutralOrSubtleMotion` 认 `idle`/`ide`/`nod`/`look` stem，所以 **nod 本身永远不算重动作**，不会触发 `isHeavyMismatch`）；`isRepeatedNod = isNod && /^mtn_nod/i.test(prevListenerMtn)`（`prevListenerMtn` 取自 `lastListenerMotionByCast`）。
     - 命中 `isHeavyMismatch || isRepeatedNod` 时：换成 `pickSlotIdleMotion(safeMotions, actorSlot)`（槽位名含 `left` 取后缀 `_l`——`left` 和 `far-left` 都算；含 `right` 取 `_r`——含 `far-right`；其余取 `_c`。优先在 `safeMotions` 里找大小写不敏感的 `mtn_idle01<suffix>`（保留找到项原大小写），其次找 `mtn_idle01`（大小写不敏感），再次找列表里第一个 `/^mtn_idle/i`（这一项可能带别的方向的 `_L`/`_R` 后缀）；都找不到时 **`delete act.motion`**——`0760040` 之前旧代码会退回 `mtn_(nod|idle)` 导致把重动作换成点头造成点头通胀，现在不再退回 nod）。
       - 修复后 `lastListenerMotionByCast.set(actorId, act.motion || "")` 记录新动作（换成 idle 后，下一次 nod 不会紧接着被判重复 nod；若删光了成 `""`，下一次也不会被判重复）。只含 `expression` 或 `lookAt` 而没有 `motion` 的听者 `actions` 项**不会**更新该 map（所以跨多句纯表情反应后点头仍会被视为“重复上次点头”）。
     - **未命中上面替换时的点头朝向对齐**（`else if (isNod && /_[LRC]$/i.test(act.motion))`）：只处理**已经带 `_L`/`_R`/`_C` 后缀**的点头动作（不带后缀的 stem 如 `mtn_nod01` 跳过此步，留给编译器 `resolveMotion` 按槽位选朝向）。目标后缀 `desired`：槽位含 `left` 为 `"_L"`、含 `right` 为 `"_R"`、其余（含 `center`）为 `""`——**`center` 槽位永远不会被改成 `_C`**。只有 `desired` 非空、当前后缀不同、且 `safeMotions.includes(aligned)`（**大小写敏感精确包含**）时才改 `act.motion`。
     - 听者表情紧张误笑修正：当 `act.expression` 是 `happy` 类别、`effectiveTenseState.tension >= 2`（若本句 `lineTone` 判定为 angry/sad 会把有效 tension 提到至少 2）、非喜剧语境时替换为缓和表情，**但有 `speakerIsShyOnly` 豁免**（`lineTone.sad` 且说话者自身 `b.expression` 属于 `shy` 类别且先前 `sceneTense.tension < 2`——害羞道歉时保留听者的温和微笑如 `exp_smile02`）。注意只读 linter `lintOfficialScript` 的 `listener_tense_forced_smile` **没有同步加这个豁免**，所以修复后 lint 仍可能对被刻意保留的微笑报 warning。
   - 说话者自身 `b.expression` 若与台词不兼容（`isFacialCompatibleWithLine`）替换为中性表情 `pickNeutralFacial`。
7. **剧本末尾 tail 收尾**：若循环结束后 `frameOpen` 仍为真 `push({ frameStop: true })`，`postEffectOpen` 为真 `push({ postEffectStop: true })`，`dofOpen` 为真 `push({ camera..., dof: 0 })`。**若最后一拍本身是 `fade: "out"` 且之前有未关的 `frame`/`postEffect`**，这里的 push 会把 stop 拍追加到最终 `fade: "out"` **之后**。

### 4. 当前已知副作用与已复现 Bug（重要，业务代码未改）

以下第 1～3 条已由本次文档核查用真实 `validateAndFixStory` + `parseScript` + `compileScript` 在内存中复现；其余也逐行核对了源码位置。这些 bug 已列入最终报告，建议修代码时优先处理：

1. **`fade: "out"` 后插 `frameStop`/`postEffectStop` 破坏 `fade: out -> scene` 相邻判定，导致双重 `FadeOut` 闪回旧场景并丢失 `fadeRule`/`fadeColor`（回归，`c9e1bdf` 引入）**
   - 编译器 `compileScript` 判断“上一个 `scene` 前是否已经黑场”用的是 `hasAdjacentFadeOut`（紧邻的前一个解析后 beat 必须是 `fade: "out"`，`script.js:2258,2278`），并据此继承 `inRule`/`inColor`/`nextScene` 时长。在它前面/中间插入任何 beat 都会打断这种紧邻关系。
   - 用底本真实结构复现（`scene s1` → 带 `frame`+`postEffect` 的 `say` → `{fade:"out", fadeRule:"0005", fadeColor:"#FFFFFF"}` → `scene s2`）：
     - **跑 `validateAndFixStory` 之前**，编译行已是干净的一次切场：`FadeOut(0005, #FFFFFF, 1s)` → `Frame`/`PostEffect` 关闭（`closeSceneEffects({dur:0})` **本来就在第一次 `FadeOut` 后、`Stage` 前关掉了它们**）→ `Stage` → `FadeIn(0005, #FFFFFF, 1s)`。
     - **跑 `validateAndFixStory` 之后**，beats 在 `fade: out` 与 `scene` 之间多了 `frameStop`、`postEffectStop`，编译行变成：`FadeOut(0005, #FFFFFF, 1s)` → `Frame`/`PostEffect` 关闭 → **第二个 `FadeOut`（无 `TargetAssetName` → 走默认转场地址；无 `Parameter1` → `htmlColor(undefined)` = 不透明黑 `#000000`；`Duration: 1`）** → `Stage` → **`FadeIn`（同样丢成默认转场、默认黑色）**。
   - 画面后果（对照 `ui-transition.js` 的 `animate`：`FadeOut` 区间是 `start=1, end=-1`，首帧 `t=0` 时 `curve(0)=0` 故 `_Val = 1`）：第一个白场 `FadeOut` 结束 `_Val = -1`（完全盖住画面）后，第二个默认黑场 `FadeOut` 第一帧立即把 `_Val` 拉回 `1`（**瞬间全透明、重新露出旧场景**），再花 1 秒淡到黑色；随后 `FadeIn` 也不再使用你指定的 `0005` 白规则与 `#FFFFFF` 颜色。
   - 同样地，`fade: "out"` 与紧邻 `fade: "in"` 之间插入 stop 拍也会破坏编译器对相邻 fade 时长继承（`inheritedIn`）的判断。
   - 在代码修好前，脚本编写者手写导演脚本时可留意：不要让带 `frame`/`postEffect` 的场景收尾同时用 `fade: out` 紧跟下一个 `scene` 再指望 AI hygiene 帮你补（编译器本身已处理了这种切场）。真正需要闭场而不触发相邻破坏的，是 `fade: out` 后接非 `scene` 内容（如直接 `positions`/`say` 回到亮场，或显式 `fade: in`——不过后者也有继承注意点）。

2. **剧终 `fade: "out"` 被 tail 补关触发 linter 自己的 `unclosed_effect` 误报（已复现）**
   - 剧本以 `... { fade: "out" }` 结尾且之前开着 `frame`/`postEffect` 时，`syncBeatEmotionContinuity` 的 tail 追加 2 个 stop beat。随后 `validateAndFixStory` 内部跑 `lintOfficialScript`，其中 fade 未闭合判定为 `lastFadeIdx >= 0 && lastFadeIdx < doc.beats.length - 2`（且 `fadeOutOpen` 不会被 `frameStop`/`postEffectStop` 清除）——**正好因为末尾多了这 2 个 stop 拍，使 `lastFadeIdx < len - 2` 从不成立变成成立**！
   - 实测结果：`lint.warnings` 里多出一条 `{ code: "unclosed_effect", beatIndex: <fade拍索引>, message: "fade: out left screen black before trailing beats" }`，尽管这两拍是 linter 自己放在谢幕黑幕后面看不见的收尾。副作用是 `audit.score` 白白扣 4 分、`actingReport` 出现误导性 warning。

3. **连续听者 nod 在无 idle 候选时被删成空 `actions` 项，引发 `emptyAction` 导致整个任务失败（`0760040` 新暴露的回归，已复现）**
   - 当 `pickSlotIdleMotion` 返回 `""`（例如 `catalog` 为 `null` 或缺该模型的动作清单使 `safeMotions = []`，或者模型动作里没有任何 `mtn_idle*`）时，代码执行 `delete act.motion`，**却不检查 `act` 是否还有 `expression` 或 `lookAt`，也不把变空的条目从 `actions` 数组里移除**。
   - 若该条目原本只有 `motion`（如 `{ cast: "b", motion: "mtn_nod02_R" }`），删完就变成 `{ cast: "b" }`。实测随后 `parseScript(r.doc)` 报 `{ code: "emptyAction", message: "an action needs a motion, an expression or a lookAt" }` 错误。
   - 为什么会变成回归：`0760040` 之前的外层 `if` 只在 `!isNeutralOrSubtleMotion(act.motion)` 时进入，**nod 属于 neutral/subtle 所以以前根本不会进入删除分支**；`0760040` 把 `isRepeatedNod` 加进了条件，让连续点头第一次暴露给 `delete act.motion` 路径。而 `pipeline` 编译的是 `validateAndFixStory` 返回的 `doc`（`pipeline.js` 把 `doc` 传给 `buildSiteStory`/`Site.compose`），一旦 `parseScript` 报 `emptyAction` 就抛 400 `invalid_script` 让整个生成任务失败。`validateAndFixStory` 不会在校验循环里把这个新产生的 `emptyAction` 当作需要重试的失败（因为它是在 `parseScript`/`checkScript` 已通过之后才被插入的）。
   - 相关代码问题（源码核实）：`applyDirectorReviewPatches` 的 `cleanActs` 只过滤 `cast` id 合法性、`slice(0, 2)`，不检查条目是否有 `motion`/`expression`/`lookAt` 或 `at` 是否合法；且 `storyWriter.js:1098-1104` 在终审后 `finalParsed = parseScript(finalDoc)` 若有错误只保留旧 `finalScript`、却仍返回被改坏的 `finalDoc`，而 `pipeline` 编译用的是 `doc`——坏的终审补丁可以把原本已通过校验的稿子变成 400 失败而不是回滚。

4. **其它已核实的 hygiene 边缘问题（源码核实）**
   - `lastListenerMotionByCast` 跨 `scene`/`positions` 不清、跨任意多句沉默/纯表情不更新：第 1 句 nod 一次，中间隔 10 句或跨一幕都没有动作，第 12 句再 nod（哪怕换用 `mtn_nod02` 不同 clip）都会被判 `isRepeatedNod` 改成 idle，与提示词里“同一个温和动作可以重复 5~8 次”的建议相冲突。
   - `isRepeatedNod` 的替代 idle 若前两条精确项都没有、落到通用 `/^mtn_idle/i` 兜底，可能拿到后缀方向不对的 `_C`/`_L`（例如 `left` 槽位拿到 `_R`）；说话人连续 nod 替代用 `.find(/^mtn_(?:idle|look)/i)` 更是不挑后缀（可能给 `left` 槽位说话人换成显式 `mtn_idle01_C` 导致转头朝向屏幕正中）。
   - `hasExtraActionDirective` 只认 5 个键，导致带 `se`/`look`/`dof`/`duration` 的零时长 `action` 拍在冲突折叠删掉 `motion`/`expression` 后被整拍 `splice` 删除，把音效/视线/景深一起吞掉。
   - `frameOpen` 遇 `frameStop: false` 键存在就清 false（编译器却忽略 `false`），而且即使插了 `frameStop` 编译器也无法关闭 `frameAction: "Hide_anime"` 留下的框（编译器 `activeFrame` 已是 null），这类框依然会漏过切场与剧终。
   - 修复器与 linter 自相矛盾：害羞道歉豁免只加在自动修复器里，`lintOfficialScript` 的 `listener_tense_forced_smile` 没有豁免会照常告警。

### 5. 只读 linter（`lintOfficialScript`）规则码与注意点

`lintOfficialScript`（`officialLinter.js:51-399`）只返回 `{ errors, warnings, stats }`，从不修改 `doc`。动作 nod 本身被 `isNeutralOrSubtleMotion` 算作温和动作，因此**没有任何专门针对 nod 的 lint 警告码**（nod 改动全部只发生在上面的静默 `fixes` 中）。

- **`errors`（error 级）**：`invalid_script`（`doc`/`beats` 非数组）、`character_exclusive_motion`（独立 `action` beat 用了他人专属动作）、`invalid_say_cast`（说话者不在 `doc.cast`）、`empty_spoken_line`（`say` 文本全空白）、`motion_line_mismatch`（动态级别：不匹配原因命中 `/belongs to another character|Haruhikage|mask-off/i` 时是 **error**，其余情况是 **warning**）。
- **`warnings`（warning 级）**：`zero_width_chars`、`unclosed_effect`（切场/剧终有未关 frame/postEffect/dof/talkWindow，或 `fade: out` 后遗留黑屏）、`duplicate_bgm`、`close_burst`、`trailing_short_action_motion`、`listener_tense_forced_smile`、`stage_direction_leak`、`literal_backslash_escape`、`facial_line_mismatch`、`tts_emotion_mismatch`、`simultaneous_body_motion_collision`（仅 `say` 的 `actions` 里听者非温和动作 `at === 0` 与说话者重动作同时）、`staggered_listener_body_motion`（听者 `at > 0` 重动作类别）、`orphan_look_target`、`listener_frozen`（某同台角色连续第 4 句无反应时恰好报一次，第 5 句起不累加直到重置后再次满 4 句）、`missing_bgm`（目录有音乐但全场无 `bgm`/`music`）、`zero_motion_cast`（句数 >=8 时，某说话者台词 >=3 句却 0 个非温和动作且不同表情 <=1 种）、`camera_restraint` / `shake_restraint`（来自 `recommendDramaRestraint`）。
- **部分 lint 规则自身的已知误报/口径偏差（源码核实）**：
  - `unclosed_effect` 的淡出判定：`fadeOutOpen` 在 `scene` 分支里**不会被重置**（`scene` 分支提前 `continue`，而编译器明明在 `scene` 里发了 `FadeIn`），所以 `{fade:"out"} -> {scene} -> 台词1 -> 台词2` 会误报黑屏未闭合；而阈值 `lastFadeIdx < len - 2` 又让只有 1 个后续 beat 时永远不报。`talkHidden` 被 `hideTalk: true` 置真后不会被普通 `say`（会重新打开对话框）清回 false，剧末常误报 `talkWindow left hidden`（且 `syncBeatEmotionContinuity` 的 tail 只收 frame/postEffect/dof，从不补关 `talkHidden`）。
  - `close_burst` 统计的是连续写 `camera === "near"`（**1.2× 宽景/三人群像机位**，不是近景特写 `close`，尽管消息文案写 `Consecutive close-up camera ("near") burst`）达到 3 次告警；没写 `camera` 键的中间对话拍不会重置计数。
  - `duplicate_bgm` 把 `bgm: "stop"` 视为 `currentBgm = "stop"` 而非清空。
  - `simultaneous_body_motion_collision` / `staggered_listener_body_motion` 只在 `say` 的 `b.actions` 里检查听者（独立 `action` beat 不报这两码）；`shake_restraint` 的阈值取决于是否有戏剧高潮 `tension || urgent`，非平静日常但无高潮标记的场景出现第一次 `shake`/`cameraShake` 也会告警（阈值 `0`）。

## 多轮生成：选角 → 台词 → 分镜（以及 `hybrid` / `agent` 的真实结构）

角色提示词很长时，把“选角色 + 写台词 + 写分镜”塞进一个提示词会让模型同时背三套规则。角色卡放在 `story.personaDirs` 指向的目录里（每个 `*.md` 一位角色，省略时自动加载内置 `personas/` 的 29 份卡）。

### `staged`（默认）的核心三轮

`llm.pipeline` 默认 `staged`，拆成三次独立上下文调用：

1. **选角**（`buildCastMessages`）：只给模型清单、舞台清单和用户要求，提示词要求输出标题、开头一句话、一个小事件、2~3 名角色及各自作用与大纲（提示词建议 4~6 条大纲，解析规范化 `outline` 每条截 200 字、最多保留 8 条）。这一轮只看到角色名字、所属组和一句身份摘要，不读完整角色卡。
   - **确定性点名锁与 fallback（`1ccb04e`/`50a9b56` 后的真实逻辑）**：`extractPromptMentionedModels` 先用角色名与清洗后的 `p.aliases` 扫描用户提示词（排除 `ABSENT_MENTION_PREFIX_RE` 命中的“聊起某人/回想起某人”等非出场提及，并处理 `EXPLICIT_OUTFIT_RULES` 明确服装指定），`applyDeterministicPlanLocks` 会把被明确点名的模型锁进 `plan.cast`（上限 `limit = clamp(round(story.maxOnStage ?? 3), 2, 3)`，满员时替换掉未被点名的原有成员）。选角结果里没有可用已知模型时，`fallbackCastPlan` 也**优先使用这批提示词点名的模型**（`mentioned`），不足目标人数（`mentioned.length >= 2` 时取 `min(limit, mentioned.length)`，否则取 2）时再从可出演角色池 `castableModels` 补齐——**不是**回退到站点 `story.cast` 列表顺序（`story.cast` 不参与 `fallbackCastPlan`）。这也是为什么队友别名污染（`50a9b56` 修复前 20 张角色卡串入了队友罗马音/别名）会直接导致锁错人上台。
2. **写台词**（`buildDialogueMessages`）：只带**选中角色**的人设段落（`personaDirs`，或同名 `story.personas` 覆盖）、官方句式参考和大纲，用 `turns` 结构输出台词。看不到动作、表情、镜头、BGM 清单；句数或总字数不足目标时最多补写两次（低于固定下限 `28 句 / 300 字` 才判失败，达到下限但低于目标字数按短场接受并记 `dialogueShort` stageWarning）。默认还会跑对白润色（`llm.polishDialogue: true`）和配音导演（`llm.voiceDirection: true`）。
3. **写分镜**（`buildStoryboardMessages`）：输入定稿台词、选中角色的动作/表情清单（带语义说明）、舞台和 BGM，输出只引用 `line` id 的演出 beat；镜头/视线/动作预算按台词条数经 `directionBudgetFor` 从官方率换算（`Focus` 约 0.40/`Talk` 行、`lookAt` 约 0.31/有文本行、`Motion` 约 1.30/行、`close` 约 20%）。

合并由 `mergeStagedScript` 完成，不是让模型再输出一遍完整剧本：

- 台词逐字来自第二轮；第三轮即使写了 `say`/`text` 也只取演出字段，改不动台词。
- 每个 `line` id 必须出现且只出现一次（未知 id / 重复 id / 缺分镜分别记 `unknownLine`/`duplicateLine`/`missingDirection` warning，缺的分镜按“无动作”补上）。
- 每句 `say` 的 `actions` 裁剪到最多 **1** 条（多出的裁掉并记 `tooManyActions` warning）；独立 `Expression` 最多保留 1 条（多出的记 warning）。但之后的 `directorReview` 补丁可再写入最多 2 条 `actions`（不会被重裁回 1）。
- **表演行数预算修剪**：合并统计每句说话者（有 `motion` 或 `expression` 计 1）加上每个带 `motion`/`expression` 的 `actions` 项（各计 1）的总行数，若超过本场 `motionMax`，按优先级给台词排序（超短句/`?`/`!`/省略号/镜头特效加分保护，同角色刚做过动作扣分），先删说话者的 `motion`+`expression` 再从后往前弹掉听者 `actions` 直到满足 `motionMax`，并记 `performanceBudget` warning。`maxStatic`（约 12%）**只出现在提示词文本里作参考数字，合并器代码不读它、不按静止句比例摘句**。
- 旁白（`narrate`）只保留运镜与 `actions` 字段，发言人字段丢弃并记 `narrateField` warning；非 `line` beat 按各自类型白名单保留字段，多写的字段丢弃记 `storyboardField` warning。另缺 line/字段归属问题记 `orphanField` warning。
- 合并还会把 `fadeRule` 里能识别成四位编号且属于 `FADE_RULES`（`0001`..`0005`）的值归一成四位字符串（非法值不删不告警），按**分段同台人数**归一化站位与镜头（2 人 `left`/`right`，3 人同台段落展开为 `far-left`/`center`/`far-right` + `near`/`focus:5`/`track:0`，1 人退场后收窄回 `left`/`right`），并把换行比例调整到官方约 38% 两行（只在现有标点处移动换行，不改字词）。
- 第一条不是 `scene` 时补一个默认 `scene`（1 人站 `left` 或 `center`，2 人站 `left`/`right`，3 人站 `far-left`/`center`/`far-right`）。

校验失败时，修复轮只重发**分镜**提示词（`label: "storyboard-repair"`，显式 `stage: "storyboard"`——配 `stageModels` 时请用 `storyboard` 键），台词稿固定不会被改坏。台词稿本身没有可用 lines 时只重试台词轮一次。`llm.directorPlan` 只对 `pipeline: single` 有意义（默认 `false`）。

### `hybrid` 与 `agent`：当前是同一个统一探索管线

```yaml
llm:
  pipeline: staged   # 可选 staged（默认）| single | hybrid | agent；请求体 pipeline 字段也可覆盖（chat 模式强制 single）
```

`generateScript`（`storyWriter.js`）里 `hybrid` 和 `agent` **都调用同一个 `generateUnifiedExplore(args, requestedPipeline)` = `generateStaged({ ...args, explore: true, requestedPipeline })`**，二者除了结果元数据里 `pipeline` 字段名（`hybrid` 或 `agent`）不同外，**执行流程完全一致**：

- **Phase 1 探索（`runPhase1Exploration`）**：只开放 **3 个只读工具**：`lookup_character`（查角色人设/信息）、`search_official_corpus`（搜官方语料范例）、`search_assets`（查舞台/BGM/SE 等资源）。**不是** 14 工具——`createStoryAgentToolkit` 总共定义了 14 个工具，但 Phase 1 白名单只放行这 3 个；包含写草稿/改稿的 14 工具循环 `runAgenticStoryGeneration`（带 `agent-step-N`/`agent-react-N` 等标签）生产从不调用，仅 `host/tests/` 测试 import。
  - 轮数：`maxToolTurns` 可来自请求 `maxToolTurns`（或 `agentMaxSteps`）或配置 `llm.agentMaxSteps`（env `OURNOTES_LLM_AGENT_MAX_STEPS`，config 夹 `4..32` 默认 `10`），但函数内部强制 `maxTurns = Math.min(4, Math.max(2, Math.round(Number(maxToolTurns) || 4)))` ——所以**正常配置下永远最多 4 轮**！前几轮可以原生 `toolCalls` 并行调用多个工具（不支持 native tools 时 `switchToReact` 回退 ReAct 文本格式），**最后一轮 `isLast` 强制改用 `llm.json` 总结并禁用工具**。调用 stage/label 为 `"hybrid-explore"`，固定温度 `0.3`（配 `stageModels["hybrid-explore"]` 的 `temperature` 不会生效）。
  - 探索产物整理成简报（人物关系、可用服装/舞台/语气参考等）进入与 `staged` 相同的选角/台词/分镜/配音导演与校验循环（Phase 1 的搜索记录/统计随结果元数据返回）。
- **回退开关 `llm.agentFallbackToStaged`（默认 `true`）只针对 Phase 1**：只有当 Phase 1 探索抛错/失败（进入 `modeUsed: "staged-fallback"` 且带 `error`）时，`true` 记一条 stageWarning 并退回不带探索简报的普通 `staged` 继续把剧本写完；设 `false` 则直接抛 `StoryWriterError` 让整个生成失败。**它不管后续台词或分镜阶段的失败**——后续阶段失败仍走各自的 `repairRounds`、补写与「默认走位 + 无动作演出」分镜兜底。
- 导演终审 `llm.directorReview` 默认仍是 `false`（`staged`/`hybrid`/`agent` 都一样），只有显式开启才会跑 `director-review` 终审 LLM 调用与补丁回写（并在补丁生效时触发第二次 `validateAndFixStory`）。

### `single` 与 `chat` 模式

角色提示词很短、或想省 LLM 调用轮次时设 `pipeline: single`：一次输出完整的 `ournotes.story-script/1`，可选 `llm.directorPlan: true`（默认 `false`）先写短计划（stage `"plan"`）再写整本。注意它与 `staged` 的几个真实差异：
- 快速选角 `resolveFastCast`（角色池大于同台人数时）只做简单的 `m.name`/`m.character` 子串 `prompt.includes` 匹配（stage `"quick-cast"`，失败保留完整池），**不使用** staged 的 `extractPromptMentionedModels`（不排除“聊起某人”这种非出场提及，“让 A 和 B 聊聊 C 以前的趣事”可能把 C 也窄化进候选）。
- 首轮生成 label 是 `"story"`，第 2 轮起的 LLM 修复 label 是 **`"repair"`**（不是 `story-repair`，配 `stageModels` 时写 `story` 不会覆盖 `repair`，`story` 只覆盖首轮或 `story-retry`）。
- `single` 同样使用共享提示词里的平滑运镜建议、同样经 `compileScript` 的平滑默认时长与切场收回；但**不跑** `validateAndFixStory`（无 `frameStop` 后插、无 listener nod hygiene 自动改写、无 `actingFixes`/`actingReport`）。
- 请求里 `mode: "chat"`（日常短对话）会强制按 `single` 运行，目标时长上限 **1.5 分钟**，并把 `history` 注入提示词。

## 云端运行时、站点格式与 AI 管线

各路径共用同一个 `ournotes.story-script/1` 脚本格式，但编译产物的落盘位置和运行时引擎不同：

- **零本地站点云端运行时（默认）**：`paths.site` 与 `paths.siteFormat` 均留空时，`siteEngine: true`。宿主启动会自动从 `https://storage.bdon.moe/moenotes` 初始化轻量云端底座到 `paths.cache/cloud-site`（`assets.cloudOnly: true` / `OURNOTES_ASSETS_CLOUD_ONLY=true` 时强制忽略本地站点路径），并在生成/编译时调用 `materializeSiteStoryAssets()` 按需从 `storage.bdon.moe/moenotes` 与 `assets.bdon.moe` 拉取所用模型、舞台、BGM/SE、遮罩、滤镜、粒子特效、CG 与规则转场。
- **全量云端中文语义目录与筛选**：`host/story/cloud-catalog.json` + `host/story/site-resources.yaml`（由 `node host/tools/build-cloud-catalog.mjs` 离线构建）提供 **343** 张舞台（含室内/室外/时段标签，过滤 `adv_bkg_stage_000217`/`000218`/`000333` 标题黑屏）、**91** 首 BGM、**345** 条 SE、**209 TW + 58 JP = 267** 套 Live2D 模型及 **53** 遮罩 / **14** 后期滤镜 / **10** 粒子特效 / **349** CG / **6** 转场规则的 donor 索引（6 个转场 donor 是 `adv_transition_0001`~`0006`，但**注意 `fadeRule` 语法只收 `0001`~`0005`**，`0006` 只在目录/资源池里存在而不能直接当 `fadeRule` 值）。`host/ai/catalogSelection.js` 用 CJK 二字切片与语义/情绪/乐队打分做分类精选，`readSiteCatalog()` 默认 `castOnly = false` 接收全部合法云端资源 ID。
- **站点格式**（`ournotes.story-manifest/2`，bdon.moe 剧情播放器格式）：`siteEngine: true`，运行时从 `/site-engine/` 加载 npm 别名包 `ournotes-player-site`（`npm:ournotes-player@0.1.8`）里的 `StorySession` 渲染。
  - `host/tools/site-story.mjs` 用本地 `scripts/lib/story-author` 编译器和 `site-story` 打包逻辑把脚本编译成 `episode` 与 `storyIndex`：以内容寻址 gzip 形式写入站点 `assets/<sha>.json.gz`，把未压缩的剧情 manifest 写到 `stories/<adv>.json`（含 `files["episode.json"]`、`requires.commands` 与 `story.commands`），并更新 `stories.json`；同时把字体切换为 browser-font 模式，让新台词不会因字体图集缺字变方块。`site-story.mjs` 本身不用 `ournotes-player-site/story` 加载剧集，加载发生在渲染时（`render-story` 或 HTTP 渲染页）。
  - `host/tools/ai-site-story.mjs` 进一步把站点目录交给 AI 写作器：生成导演脚本，默认 `tts: true` 用内置 TTS 逐句合成（写回 WAV、`ournotes_tts` cue sheet 与 `VoiceIDs`/`voiceCues`；**没有 TTS 服务时必须加 `--no-tts`**，或用 `--script` 配合 `--no-tts`），调用 `materializeSiteStoryAssets()` 补齐云端资源后编译进站点。`ai-site-story` 走 `loadConfig`（默认读 `<仓库根>/config.yaml`），并在 `loadConfig` 前自动读取 `<仓库根>/.env`（OS 环境变量优先），裸机密钥放在 `.env` 即可自动生效。
  - **缺失规则转场的打包回退（`5aa5fd4`）**：素材池给 `adv_transition_XXXX` 同时注册四位数字短别名（如 `"0005"`）方便匹配 donor；`bundleSiteEpisodeAssets` 打包时解析 `FadeIn`/`FadeOut` 行里非空 `TargetAssetName` 对应的转场规则，找不到且基础 UI 里原本也没有该 key 的记入 `missingTransitions`，最后**把所有对应 `FadeIn`/`FadeOut` 行的 `TargetAssetName` 原地改为 `""`**。播放时 `FadeOut`/`FadeIn` 对空地址回退到 `player._defaultTransitionAssetAddress`，从而避免 `UIError: transition <addr> not in the data` 中断整场渲染（保留原编译的 `Duration` 和 `Parameter1` 颜色）。
    - 注意 4 点边界（源码核实）：
      1. 这个回退**完全静默**——不往 `checked.warnings` 或任何 `warnings` 里写提示，用户不会被告知指定转场被换成了默认转场；
      2. 打包器判断“缺失”只看 `!item?.transition`，不检查 `item.transition._texture.texture` 对应的贴图是否进了 `nextTextures`——若缺贴图 metadata，不会触发回退，运行时仍抛 `UIError: <addr>: rule texture not in the data`；
      3. 回退假定基础 `ui.json` 的 `transitions` 里一定有 `_defaultTransitionAssetAddress`（打包器不额外校验它），若基础 UI 也缺默认地址则仍会报 `transition ... not in the data`；
      4. 云端物化层 `materializeSiteStoryAssets` 拉 donor 时，只有 `donorIds.size === 0` 才会在队列末尾做全量 `stories.json` 索引扫描（`scanIndex`），若 donor 找到了但这些 donor 集里恰好没有你要的转场，缺失项会留在 `missing` 里（而 `materializeSiteStoryAssets` 仍返回 `ok: true`），随后交给上述打包回退处理。非转场类资源（如 `Frame` 遮罩）缺失时**没有**这种回退（`Frame` 运行时找不到资产照样抛错）。
- **产品站点**（`nnnotes.product/1`）：`paths.site` 指向本地 nnnotes 产品站点时 `siteEngine: false`，运行本仓库 `src/story/` 引擎，走 `Site.compose` 编译进底本 `story.json`/`episode.json`，TTS 会生成语音并注入 `VoiceIDs`；口型按 **MotionSync > Rust 预计算 60 Hz 包络 > 文本定时伪口型（`airlipsync_voice`）** 优先级驱动（有预计算包络时不再默认强写 `airlipsync_voice`，`IgnoreLipSync`/`thought` 行始终闭嘴）。

```sh
# 列出站点（含合并后的云端目录）可用的舞台、BGM、音效（sounds）、遮罩、滤镜、转场、模型、动作、表情
npm run host:site-story -- --site resources/site --base stories/10610.json --list --lang ja

# 把导演脚本编译成站点里的新剧情（adv 90001）
npm run host:site-story -- --site resources/site --base stories/10610.json \
  --script host/fixtures/director-demo.json --adv 90001 --lang ja --title "ライブのあとで"

# 或者让 AI 从一句话写一份（默认带 TTS；没有 TTS 服务时加 --no-tts。需要 LLM，自动读取仓库根 .env 中的密钥）
npm run host:ai-site-story -- --site resources/site --base stories/10610.json --lang ja \
  --prompt "ライブのあと、灯と愛音と爽世が次の演奏について話す" --adv 90002 --minutes 2 --no-tts

# 已经有脚本时只做物化云端资产 + 编译（或加上 --no-tts 明确不跑配音；不加 --no-tts 会尝试 TTS）
npm run host:ai-site-story -- --site resources/site --base stories/10610.json \
  --script output/90002.script.json --lang ja --adv 90002 --title "ライブのあとで" --no-tts

# 渲染
npm run host:render-story -- --site resources/site --story stories/90001.json --lang ja \
  --core resources/site/vendor/live2dcubismcore.min.js \
  --motionsync resources/site/vendor/live2dcubismmotionsynccore.min.js \
  --out output --job director-demo
```

## 能力边界

- 只暴露经命令审计与抽帧验证的白名单：`Focus`（含 `TargetName` 头部对焦与 `Sharp`）、`Track`、`Zoom`、`Pedestal`、`PanV2`、`Role`、`Tilt`、`DoF`（`dofTarget` 极性校验）、`Look`/`LookTarget`（含 `Stop` 清除）、`Se`、`SoundVolume`（`bgmVolume` 字段编译成 `SoundVolume` 行调整 BGM 总线）、`Motion`、`Expression`、`In`/`Out`、`MoveToDirection`/`MoveToLeft/Right/Up/Down/Forward/Back`、`Angle`、`Stage`、`StageEnv`、`Bgm`、`FadeIn`/`FadeOut`（含 `fadeRule`/`fadeColor`）、`Frame`、`PostEffect`、`Brightness`、`Shake`（UI `[9]` 与舞台，时长自动衰减）、`CameraShake`（开关型，切场/剧终发停止行）、`Flash`、`TalkWindow`、`Still`、`Subtitles`、`Location`、`Talk`（含 `IgnoreLipSync: 1`）、`Delay` 以及编译所需的 `Character`。
  - **自动收回以编译器追踪的状态为限**：非 dissolve 切场在黑场里 0s 收回、剧末 0.3s（gaze `0.2s`）收回编译器跟踪到的 DoF/Role/Tilt/背景与角色亮度/activeFrame/activePostEffects/CameraShake/Look/Angle/Still/Subtitles/TalkWindow；**例外**：`frameAction: "Hide_anime"` 产生的框不会被 `activeFrame` 跟踪、`closeSceneEffects` 与 `frameStop` 都关不到它（已知漏关），`talkWindow` 在 `say` 正常显示后仍会被 linter 误记为隐藏。底本 initialize/finalize 自带的行（如底本自带的收尾淡出）仍照常执行。
- 不支持逐参数面部曲线；表情必须使用模型自带的 expression。`actions` 每条只组合 `motion`/`expression`/`lookAt`。
- 站点格式路径的 TTS 会写成站点内的真实 WAV cue（`ournotes_tts` sheet），云端模式也是同样物化到站点 cue sheet。情绪方面：**剧本/配音导演给出的 `emotion` 标签始终参与 `voices[].emotions` 和全局 `presets` 匹配**（`tts.emotion.enabled` 只控制无标签时的 LLM 自动判情绪，默认配音导演已有标签时即使有 `enabled` 也跳过该 LLM 调用）；GPT-SoVITS 可直接用情绪条目的参考音频换参考音，Irodori 默认 `timbreLockMode: normal` 锁定基础参考音、普通句主要靠情绪 `caption` 与夹紧后的 `speed`（以及 `loraAdapter`/`cfgScale`）改变语气，`specialScene: true`（配额限制内）或 `timbreLockMode: "off"` 才解锁情绪参考音。没有匹配的情绪条目或参考音时角色仍正常说话（用基础参考音 + 角色 caption 或默认 caption）。
- AI 负责“写”，不保证文学质量；格式、名称、站位和镜头目标由 `parseScript`/`checkScript` 兜底。额外注意：`staged`/`hybrid`/`agent` 跑 `validateAndFixStory` 自动修复（含上文列出的已知副作用），而 `single`/`chat` 与用户自带 `script` **不跑**那层 acting hygiene（只跑基础 checker 修复与编译期收回）。
