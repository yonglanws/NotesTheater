# Story author (experimental)

`scripts/story-author.mjs` makes dialogue stories from the assets of a story site: an author writes a JSON script that
names a base story (its backgrounds, music, talk window and player settings), Live2D models of the site and the beats
of the story; the tool checks the script, draws it with the story player into PNG pictures, and builds it into the
site as a story the player plays. It is made for programs and agents: every command prints one JSON object on
stdout, progress goes to stderr, and the pictures are files whose paths the JSON names.

The tool is experimental: the script format and the commands may change between versions.

For an agent, [skills/story-author/SKILL.md](../skills/story-author/SKILL.md) is the same loop as a short working
procedure (an Agent Skills `SKILL.md`; copy or link the folder to where your agent reads skills).

## Requirements

- Node.js 22 or later.
- A story site with stories in the story product format (`nnnotes.product/1`) and its `models.json`
  ([story-data-format.md](story-data-format.md)). Pass it with `--site <dir>` or set `OURNOTES_SITE`.
- For pictures (`render`, `base --out`, `model --out`): Chrome, Chromium or Edge. The tool starts a headless browser
  of its own with a temporary profile and ends it when the command ends. It draws with SwiftShader (WebGL2 on the
  CPU), so the pictures are the same on machines with and without a GPU; `--gpu` uses the GPU instead. `--chrome
  <path>` or `CHROME_PATH` names the browser.
- Live2D Cubism Core, which this package does not include: by default the page loads Live2D's distribution
  (network access); `--core <file or URL>` names another copy.

Scope notes:
- This CLI works on **`nnnotes.product/1` product sites** (`paths.site` layout). For compiling/rendering site-format
  `ournotes.story-manifest/2` episodes (and the default cloud-site runtime), use `host:site-story` / `host:render-story`
  documented in [host.md](host.md) and [story-director.md](story-director.md).
- `story-author.mjs` reads flags, `--site` / `OURNOTES_SITE` and `CHROME_PATH` / `--chrome` directly; it does **not**
  go through `loadConfig`, so it does not read `config.yaml` or `.env` on its own. Pass `--key=value` or `--key value`
  (both accepted) and set env vars in your shell if needed.
- Preview commands (`render`, `base --out`, `model --out`) use standalone `Browser.launch` from
  `scripts/lib/story-author/chrome.js`, which on Linux automatically adds `--disable-dev-shm-usage` when `/dev/shm` total
  size is under 512 MiB (or unreadable) unless already present in `extraArgs`. The HTTP API render pool (`BrowserPool`)
  uses a separate 256 MiB check plus small cache caps.

## The loop

```sh
S=--site=path/to/site
node scripts/story-author.mjs bases $S                             # 1. stories to take the scene from
node scripts/story-author.mjs base stories/10002.json $S --out shots   # 2. its stages (stages.png), music, characters
node scripts/story-author.mjs models $S --search soyo              # 3. models
node scripts/story-author.mjs model <model id> $S --out shots      #    a model's motions and expressions, with pictures
node scripts/story-author.mjs new stories/10002.json $S > story.json   # 4. a starter script
#    edit story.json
node scripts/story-author.mjs check story.json $S                  # 5. errors and warnings with JSON pointers
node scripts/story-author.mjs render story.json $S --out shots     # 6. one picture per line, and a contact sheet
#    look at shots/sheet.png (and shots/line-*.png), fix, repeat 5-6
#    (--fix <file> on check and render writes the script with the fixes the tool knows applied)
node scripts/story-author.mjs build story.json $S --name my-story  # 7. into the site
```

Look at the pictures after each render: the contact sheet shows every line with its speaker and text, and each
`line-<n>.png` is the whole frame at the size given by `--width`. `--from` and `--to` render a part of a long story.

## Commands

All commands take `--site <dir>`. The commands that draw pictures take `--chrome`, `--gpu` and `--core` (see
[Requirements](#requirements)) and give up a picture job that has not finished after `--timeout <s>` seconds (default
600). Exit status: 0 done, 1 the script has errors or the job failed (the JSON has `"ok": false` and the errors, or
`error`), 2 a usage error (message on stderr).

### bases

`bases [--search <text>] [--limit <n>] [--lang <language>]`: the stories of `stories.json` a script can take its scene
from (Normal episodes; home spot talks and live result talks cannot be bases).

```json
{ "count": 1, "bases": [{ "manifest": "stories/10002.json", "title": "…", "languages": ["zh-Hans"], "groups": ["…"] }] }
```

### base

`base <manifest> [--lang <language>] [--out <dir>]`: what a script can use from that base story.

```json
{
  "manifest": "stories/10002.json", "language": "zh-Hans", "languages": ["zh-Hans"],
  "stages": [{ "id": "adv_bkg_stage_000139", "caption": "…" }, "…"],
  "music": [{ "cue": "sound_bgm_adv_…", "label": "…" }],
  "sounds": [{ "cue": "sound_se_adv_…", "label": "…" }],
  "cast": ["adv_live2d_…", "…"],
  "fonts": ["sans", "serif", "rounded"],
  "sheets": ["shots/stages.png"]
}
```

- `stages[].id` is what a scene's `scene` names: the last segment of the stage key (the whole key where two stages
  end alike). `name`, `description`, `indoor`, `timeOfDay`, `band`, and `tags` come from the site resource guide
  ([`host/story/site-resources.yaml`](../host/story/site-resources.yaml), generated alongside
  [`host/story/cloud-catalog.json`](../host/story/cloud-catalog.json) covering 343 stages, 91 BGMs, 345 SEs, and
  209 TW + 58 JP = 267 Live2D models); `caption` is the location caption the base story shows on that stage, empty
  when it has none. Title-card backdrops (`kind: title`, such as `adv_bkg_stage_000217`, `000218`, `000333`) are
  never offered as a scene.
- `music[].cue` is what a scene's `music` names; `name`, `mood`, `tempo` and `use` come from the guide. The AI writer's
  prompt tells it to match the cue's mood and purpose to the scene's overall tone (e.g. no comedy cue under a serious
  talk); there is no automatic replacement.
- `sounds[].cue` is what a beat's `se` names (a sheet may hold several); `name`, `category` and `use` come from the guide.
- In the host/site-format pipeline (`host/tools/site-story.mjs` and the default zero-local-site `cloud-site` runtime),
  stages, music, SEs, frames, post-effects, particle effects, stills, rule transitions and Live2D models are pooled
  from every local story and merged with the full cloud semantic catalog (`castOnly: false` by default, so all valid
  cloud assets and cross-band venues are accepted unless `castOnly: true` is passed). Title-card backdrops (`kind: title`)
  are always filtered out of scene pools.
- A site may ship its own `<site>/story-resources.yaml` (same shape as the bundled file) to describe a different
  site's ids; without one, unknown ids fall back to the story's caption and label.
- `cast`: the models the base story itself uses (any model of `models.json` or the merged cloud catalog can be cast).
- With `--out`: `stages.png`, the background picture of each stage with its id and caption.

### models

`models [--search <text>]`: the models of `models.json`, with their character names where the site has them.

### model

`model <id> [--out <dir>]`: a model's motions (by stem, with the sides it has: `L` left, `C` centre, `R` right) and
expressions. With `--out`: `<id>-expressions.png` (the face with each expression) and `<id>-motions.png` (the
model 0.8 s into each motion, its centre variant).

```json
{ "id": "adv_live2d_…", "motions": [{ "stem": "mtn_smile01", "sides": "LCR" }, "…"],
  "expressions": ["exp_idle01", "exp_smile01", "…"], "defaultMotion": "mtn_idle01_C", "defaultExpression": "exp_idle01",
  "sheets": ["shots/adv_live2d_…-expressions.png", "shots/adv_live2d_…-motions.png"] }
```

### new

`new <manifest> [--lang <language>]`: prints a starter script on that base story (two of its characters, its first
stage, three lines). Redirect it to a file and edit it.

### check

`check <script> [--fix <file>]`: the script's errors and warnings. A script without errors also reports its number of
lines and scenes and the CSS font family its text is drawn with.

```json
{
  "ok": false, "language": "zh-Hans",
  "errors": [{ "path": "/beats/2/motion", "code": "unknownMotion",
               "message": "motion \"mtn_nodd01\" does not exist in adv_live2d_…; did you mean \"mtn_nod01\"?",
               "expected": ["mtn_angry01", "…"], "suggestion": "mtn_nod01",
               "fix": [{ "op": "replace", "path": "/beats/2/motion", "value": "mtn_nod01" }] }],
  "warnings": [{ "path": "/beats/0/say", "code": "speakerOffStage", "message": "tomori speaks from off stage" }]
}
```

Every problem has `path`, a JSON pointer to the value in the script, `code` and `message`. A name that does not exist
comes with `expected` (the names that do, or `expectedCount` when there are more than 40) and, when one is close,
`suggestion`.

### Fixes

A problem whose fix is known has `fix`: [JSON Patch](https://www.rfc-editor.org/rfc/rfc6902) operations on the script
document (`replace`, `add`, and `move` within one object to rename a key, which keeps the key's place). The fixes:

| Code | Fix |
|---|---|
| `unknownKey` | The key renamed to the nearest key of the format (JSON Patch `move` within the object), when the object does not have that key already. |
| All `unknown*` name codes emitted through `unknown()` / `named()` when a near match exists — including `unknownLanguage`, `unknownFont`, `unknownPosition`, `unknownCamera`, `unknownFade`, `unknownFadeRule`, `unknownFadeColor`, `unknownTransition`, `unknownTalkWindow`, `unknownFrameAction`, `unknownCameraShake`, `unknownEase`, `unknownMoveDirection`, `unknownStageEnvType`, `unknownDofTarget`, `unknownModel`, `unknownStage`, `unknownMusic`, `unknownMotion`, `unknownExpression`, `unknownFocus`, `unknownLookAt`, `unknownSe`, and the site-existence checks for `unknownFrame`, `unknownPostEffect`, `unknownStill` | The nearest name (`suggestion`) written in with `replace` (or key `move` for `fix: "rename"` call sites such as `positions` keys), only when `nearest()` finds a suggestion within edit-distance threshold `max(2, floor(len/3))`. Without a near suggestion the problem has `expected`/`suggestion` absent and **no `fix`**. Note `unknownFrame`/`unknownPostEffect` also have a `parseScript` format check (`err`) that carries **no** `fix`; the `fix` comes from `checkScript` site checks. `unknownBase` is a plain `errors.push` without `fix`. |
| `unknownCast` | The nearest cast id written in; in `positions`, the key renamed, when the beat does not place that cast member already. |
| `duplicateId` | The id with the first free `_<n>` after it (`promise_2`). |
| `positionTaken` | The free position nearest the taken one (`suggestion`), the left one of two as near. |
| `textTooWide`, `textTooTall` | `render`: the text broken where the game's text engine wraps it in the talk window, and, where the window holds fewer lines, spread over beats after it (the same speaker, or narration), as evenly as fits. `suggestion` holds the texts. A line with both warnings has the fix on the first. |

`--fix <file>` on `check` and `render` writes the script with every fix applied to `<file>` (it may be the script
itself; the fixes of later beats go in first, so the beats a fix adds do not move the others) and checks it again:

```json
"fixed": { "file": "story.fixed.json", "applied": [{ "path": "/beats/2/motion", "code": "unknownMotion" }],
           "failed": [], "ok": true, "errors": 0, "warnings": 1 }
```

`applied` and `failed` (with `message`) list the problems whose fixes went in or could not; `ok`, `errors` and
`warnings` are how the written script checks (`render` does not render it again). A problem without `fix` needs the
author: it has no near name, or its fix is a choice of story (who stands where, who speaks).

### render

`render <script> --out <dir> [--from <line>] [--to <line>] [--width <px>] [--settle <frames>] [--columns <n>]
[--fix <file>]`: plays the script in the story player (manual advance, no sound) and saves a picture of each line from
`--from` to `--to` (line numbers from 0; default every line) once its text is fully shown and `--settle` more frames
have passed (default 8, at 30 frames per second): `line-<n>.png` at `--width` × width × 6 / 13 pixels (default 1300 ×
600), and `sheet.png` (`sheet-<n>.png` for more than 12 lines) with every line, its speaker and its text. Earlier
pictures of a render in `--out` are replaced. A start line after 0 is reached the way the game's shortcut reaches it:
the rows before it run without being shown.

```json
{
  "ok": true, "out": "shots", "sheets": ["shots/sheet.png"],
  "frames": [{ "line": 0, "path": "/beats/1", "speaker": "soyo", "text": "…", "image": "shots/line-000.png",
               "talk": { "lines": 1, "fontSize": 36, "width": 431.2, "widthLimit": 1200, "height": 41.6,
                         "heightLimit": 200, "overflow": false },
               "timing": { "characters": 11, "typing": 1.1, "autoHold": 1.6 } }],
  "warnings": [{ "path": "/beats/7", "code": "textTooWide", "message": "line 4 runs past the talk window …",
                 "suggestion": ["……", "……"], "fix": [{ "op": "replace", "path": "/beats/7/text", "value": "……" }] }],
  "seconds": 7.7
}
```

`talk` is the layout of the line's text in the talk window, in the window's units: the number of text lines, the
point size, the widest line and the height of the text against the room the window has. The talk window does not
wrap text: a line wider than the window runs past its edge (warning `textTooWide`; break it with `\n`), and more text
lines than fit run below it (`textTooTall`; split it into two lines of the script). Both come with a fix (see
[Fixes](#fixes)) when breaking the text at the game's word wrap makes it fit.

`timing` is the line's pacing in seconds of story time: `characters`, the characters the typewriter types; `typing`,
from the line's start until its text is fully shown (the game's ADV frame rate, 30 frames per second); `autoHold`, how
long auto mode then keeps the line before the next one (`_waitTalkTextUnitTime` per character, at least
`_minTalkDisplayTime`, from the base story's player settings). A line takes `typing` + `autoHold` in auto mode.

### build

`build <script> --name <name>` writes `custom-stories/<name>.json`, a `story` product manifest
(`nnnotes.product/1`, subject `0`) for the script's language. It adds the compiled `story.json`, `episode.json` and
browser-font `fonts.json` to `assets/`, plus a content-addressed font product manifest under `storyfonts/`.
The part index refers to the base story's reusable scene, UI, stages and cue sheets, and the cast's model manifests.
A script with errors is not built.

## Script format

```json
{
  "format": "ournotes.story-script/1",
  "base": "stories/10002.json",
  "language": "zh-Hans",
  "title": "放学后的约定",
  "font": "sans",
  "cast": {
    "soyo":   { "model": "adv_live2d_soyo_004_school_winter_hs", "name": "爽世" },
    "tomori": { "model": "adv_live2d_tomori_001_school_winter_hs_1st", "name": "灯" }
  },
  "beats": [
    { "scene": "adv_bkg_stage_000135", "location": "放学后的教室", "camera": "middle",
      "positions": { "soyo": "left", "tomori": { "at": "right", "expression": "exp_sad01" } } },
    { "say": "soyo", "text": "小灯，今天也要去练习吗？", "motion": "mtn_smile01", "expression": "exp_smile01" },
    { "say": "tomori", "text": "嗯……\n我想再试试那首歌。", "motion": "mtn_nod01" },
    { "narrate": "窗外的夕阳把桌椅的影子拉得很长。" },
    { "positions": { "soyo": "center" } },
    { "id": "promise", "say": "soyo", "text": "那我陪你一起去吧。", "expression": "exp_shy01" },
    { "scene": "adv_bkg_stage_000153", "location": "RiNG 咖啡厅", "camera": "near", "positions": { "soyo": "center" } },
    { "say": "soyo", "text": "到了。" }
  ]
}
```

| Key | Meaning |
|---|---|
| `format` | `"ournotes.story-script/1"`. |
| `base` | The path of the base story's manifest in the site (`bases`). Its stages, music, talk window and player settings are used. |
| `language` | Optional. The language of the texts, one of the base story's languages (default: its default language). |
| `title` | Optional. Shown when the story starts. |
| `font` | Optional. The font family the text is drawn with: `"sans"` (default), `"serif"`, `"rounded"` (each a list of common fonts for the language), or `{"family": "<CSS font-family list>"}` for fonts installed on the machine that draws. |
| `cast` | Cast id → `{model, name}`: a model id of `models.json` and the name shown in the talk window. A cast id is a letter followed by letters, digits or `_`. |
| `beats` | The story in order. The first beat is a scene. |

Beats (each has exactly one of the **28** beat-kind keys in `KINDS = Object.keys(BEAT_KEYS)` from
`scripts/lib/story-author/grammar.js`: `scene`, `positions`, `say`, `narrate`, `action`, `fade`, `pause`, `move`,
`camera`, `bgm`, `bgmFade`, `bgmVolume`, `angle`, `still`, `subtitles`, `frame`, `frameStop`, `postEffect`,
`postEffectStop`, `brightness`, `shake`, `cameraShake`, `flash`, `stageEnv`, `talkWindow`, `se`, `seStop`, `hideTalk`).
Any beat may also carry an `id` (reported with its lines by `render`). Below are the exact non-`id` keys accepted by
`BEAT_KEYS` per beat kind — any other key is rejected with `unknownKey` (and note that `cameraDuration` is accepted
**only** on `camera` beats, not `say`/`scene`/`positions`/`narrate`). The director fields' semantics are described in
[Story director](story-director.md):

| Beat kind | Allowed keys (besides `id`) and notes |
|---|---|
| `scene` | `scene` (stage id), `music` (cue, `"stop"`, or omitted to keep current BGM), `bgmFade`, `bgmVolume`, `bgmStart`, `location`, `positions` (who stands here; absent = nobody on stage), `transition` (`"fade"` or `"dissolve"`), `transitionDuration`, `fadeRule` (`"0001"`..`"0005"` only — not `"0006"`), `fadeColor`, `duration`, `moveDuration`, `camera` (`full`/`near`/`middle`/`far`/`close`/`very-close`/`macro` or `{distance, focus, track}`), `focus`, `track`, `focusDuration`, `trackDuration`, `pedestal`, `pedestalDuration`, `pan`, `panDuration`, `panFocusSlide`, `dof`, `dofDuration`, `dofLayers`, `dofTarget`, `ease`, `cameraDelay`, `focusSharp`, `focusTargetHead`, `role`, `roleDuration`, `tilt`, `tiltDuration`, `stageEnv`, `frame`, `frameAction`, `frameDuration`, `postEffect`, `postEffectDuration`, `brightness`, `talkWindow`, `se`, `seDuration`, `seDelay`, `seStop`, `motionFadeIn`, `motionWait`. Note `scene` does **not** accept `hideTalk` or `zoom`. |
| `positions` | `positions` (slot name or `{"at", "dx", "dy", "dz", "motion", "expression"}`; unlisted cast leave, moved cast Out+In with short fade), `camera`, `focus`, `track`, `focusDuration`, `trackDuration`, `moveDuration`, `ease`, `cameraDelay`, `focusSharp`, `focusTargetHead`, `dof`, `dofDuration`, `dofLayers`, `dofTarget`, `motionFadeIn`, `motionWait`, `hideTalk`. |
| `say` | `say` (cast id), `text`, `thought`, `ignoreLipSync`, `hideTalk`, `motion`, `expression`, `lookAt`, `focus`, `camera`, `track`, `zoom`, `zoomDuration`, `focusDuration`, `trackDuration`, `pedestal`, `pedestalDuration`, `pan`, `panDuration`, `panFocusSlide`, `dof`, `dofDuration`, `dofLayers`, `dofTarget`, `ease`, `cameraDelay`, `focusSharp`, `focusTargetHead`, `role`, `roleDuration`, `tilt`, `tiltDuration`, `look`, `lookY`, `lookDuration`, `move`, `angle`, `bgm`, `bgmFade`, `bgmVolume`, `bgmStart`, `frame`, `frameAction`, `frameDuration`, `frameStop`, `postEffect`, `postEffectDuration`, `postEffectStop`, `brightness`, `shake`, `cameraShake`, `cameraShakeFade`, `cameraShakeStrength`, `flash`, `talkWindow`, `se`, `seDuration`, `seDelay`, `seStop`, `motionFadeIn`, `motionWait`, `actions`, plus the 5 TTS fields `emotion`, `ttsText`, `ttsCaption`, `ttsSpeed`, `specialScene` (explained below). |
| `narrate` | `narrate` (line text; a string, not a cast id), `thought`, `ignoreLipSync`, `hideTalk`, `focus`, `camera`, `track`, `zoom`, `zoomDuration`, `focusDuration`, `trackDuration`, `pedestal`, `pedestalDuration`, `pan`, `panDuration`, `panFocusSlide`, `dof`, `dofDuration`, `dofLayers`, `dofTarget`, `ease`, `cameraDelay`, `focusSharp`, `focusTargetHead`, `role`, `roleDuration`, `tilt`, `tiltDuration`, `talkWindow`, `actions` (each entry must name `cast`). Does not accept `motion`/`expression`/`lookAt` at beat top level. |
| `camera` | `camera` (distance name or `{distance, focus, track}`), `focus`, `track`, `zoom`, `zoomDuration`, `cameraDuration` (`0..20` seconds; `duration` is its alias), `focusDuration`, `trackDuration`, `pedestal`, `pedestalDuration`, `pan`, `panDuration`, `panFocusSlide`, `dof`, `dofDuration`, `dofLayers`, `dofTarget`, `ease`, `cameraDelay`, `focusSharp`, `focusTargetHead`, `role`, `roleDuration`, `tilt`, `tiltDuration`, `se`, `seDuration`, `seDelay`, `seStop`, `duration`, `hideTalk`. Moves camera without changing positions. |
| `fade` | `fade` (`"out"` or `"in"`), `duration` (seconds, default 1), `fadeRule` (`"0001"`..`"0005"`), `fadeColor` (`#000000` / `#FFFFFF` etc. from `FADE_COLORS`), `hideTalk`. |
| `pause` | `pause` (seconds of silence, compiled to `Delay`; `>= 0.6` auto-closes talk window first), `hideTalk`. |
| `action` | `action` (cast id), `motion`, `expression`, `lookAt` (at least one required, else `empty` — note timed `actions` use `emptyAction` for this), `look`, `lookY`, `lookDuration`, `move`, `angle`, `dof`, `dofDuration`, `dofLayers`, `dofTarget`, `duration` (appends a `Delay`), `se`, `seDuration`, `seDelay`, `seStop`, `motionFadeIn`, `motionWait`, `hideTalk`. |
| Standalone FX/audio/UI beats | `move`: `move`, `duration`, `hideTalk`; `angle`: `angle`, `duration`, `hideTalk`; `bgm`: `bgm`, `bgmFade`, `bgmVolume`, `bgmStart`, `hideTalk`; `bgmFade`: `bgmFade`, `bgmVolume`, `hideTalk`; `bgmVolume`: `bgmVolume`, `bgmFade`, `hideTalk`; `still`: `still`, `duration`, `hideTalk` (`still` is an **object** `{asset?, fade?, alpha?, screenAlpha?, index?, stop?}` — `stop: true` or non-empty `asset` required, not a bare string); `subtitles`: `subtitles`, `duration`, `hideTalk`; `frame`: `frame`, `frameAction`, `frameDuration`, `hideTalk`; `frameStop`: `frameStop`, optional `frame`, `frameDuration`, `hideTalk`; `postEffect`: `postEffect`, `postEffectDuration`, `hideTalk`; `postEffectStop`: `postEffectStop`, optional `postEffect`, `postEffectDuration`, `hideTalk`; `brightness`: `brightness`, `duration`, `hideTalk`; `shake`: `shake`, `duration`, `hideTalk`; `cameraShake`: `cameraShake`, `cameraShakeFade`, `cameraShakeStrength`, `hideTalk`; `flash`: `flash`, `duration`, `hideTalk`; `stageEnv`: `stageEnv`, `hideTalk`; `talkWindow`: `talkWindow`, `hideTalk`; `se`: `se`, `seDuration`, `seDelay`, `hideTalk`; `seStop`: `seStop`, `seDuration`, `seDelay`, `hideTalk`; `hideTalk`: `hideTalk` (plus `id`). |

The 5 TTS fields on `say` beats (consumed by the host TTS pipeline; see [tts.md](tts.md)):
- `emotion`: non-empty string emotion label (e.g. `"开心"`), matched against `voices[].emotions` and global presets regardless of `tts.emotion.enabled`. Empty strings are ignored by `parseScript` (`text(..., { empty: true })` skips empty values).
- `ttsText`: non-empty string override of the spoken text — skips LLM `translateForTts` translation and is treated as trusted text for Irodori's line check.
- `ttsCaption`: non-empty string line-level Irodori caption (highest caption priority when it survives `sanitizeIrodoriCaption`). AI `ttsCaption` is subject to the Han-without-kana filter on staged normalization paths; hand-written scripts also pass through `prepareScript` → `normalize` (which uses `requireKanaForCjk: true` and deletes disallowed `ttsCaption` keys).
- `ttsSpeed`: number `0.25` ~ `4` (`TTS_SPEED_MIN`/`MAX`), line-level speed override (highest priority for `speed`; on Irodori still subject to normal `0.92..1.08` / special `0.85..1.18` clamping, and also enters GSV `speed_factor` when no explicit `speedFactor` is set).
- `specialScene`: boolean. On Irodori unlocks emotion reference audio, widens speed clamp to `0.85..1.18` and raises caption/speaker CFG minimums; capped at 15% of spoken lines (`<7` lines: at most 1) by quota normalization.

An `actions` entry is `{"at": 0..1, "cast": optional, "motion": optional, "expression": optional, "lookAt":
optional}` (each entry must have at least one of `motion`/`expression`/`lookAt`, else error `emptyAction`). `at` is the
fraction of the line's body (`0..1`, voice length if voice exists, else the typed text's display time). An action at
`0` plays before the line starts as standalone rows (compiled with `MotionFadeIn: -1`), which is how the game stages
listener reactions; a later one (`at > 0`) is written into the `Talk` row's `HostActions` extension and scheduled by the
story engine's `Talk` command on the virtual clock (with `MotionFadeIn: 0.15` fast fade-in). The target must be on stage
(`offStageAction` otherwise). `parseScript` allows up to `MAX_ACTIONS = 12` actions per line (`at` in `0..1`; more than
12 is **error** `tooManyActions`). For AI-generated scripts, prompts and staged merge are stricter: merge caps `say`
`actions` to **1** entry (extra entries dropped with `tooManyActions` merge warning), whereas director review patches
can write up to **2** and `single` does not run staged merge.

`focus` is a cast id, a position, or a focus point `1..9`: `1/3/5/7/9` are the character slots, `2/4/6/8` sit
between two slots and frame a pair. A cast id compiles to its slot as the Focus row's `PositionType`, the same shape
as the official solo close-ups. `track` is the camera's horizontal offset from the focus point (`-4..4`, `0`
centred; `close` (`CameraDistance` exactly `4`) clamps `track` to `±0.25` and `very-close`/`macro` (`>= 5`) force it to
`0` — clamping emits warning `trackClamped` when it changes your value); it compiles to the game's `Track` row.

Camera move times are **smoothly eased by default** at the compiler level (`script.js` `cameraRows`), shared by product
and site-format renders:
- `say` / `narrate` / `camera` beats with `auto: true` pick `autoDuration` when neither `focusDuration` nor (on `camera`)
  `cameraDuration` is given: **first shot** (`!lastShot`) is instant (`0 s`); **push-in** (larger `CameraDistance` than
  previous shot, i.e. closer — larger distance number means closer framing: `full:0 < near:1 < middle:2 < far:3 <
  close:4 < very-close:5 < macro:6`) eases over **`0.35 s`**; **pull-back** (any wider distance than previous, not only
  to middle/group) eases over **`0.55 s`**; **same-distance lateral/target change** (changed `PositionType` or
  `TargetName`) eases over **`0.5 s`** — or **`0.4 s`** when the shot is close-tier (`distance >= CAMERAS.close`, i.e.
  `close`/`very-close`/`macro`); otherwise unchanged shot duration is `0` (no `Duration`, `IsNoWait: 1`).
- `positions` beats are **not** `auto: true`: their default Focus move is `0.5 s` (`FOCUS_MOVE`, overridable by
  `focusDuration`), `IsNoWait: 1` unless the previous shot was already close-tier (`lastShot.distance >= close`) or not
  all staged members were visible in the previous frame (then `focusNoWait = false` so Focus blocks).
- `scene` beats always emit a Focus row with `move = 0` unless `focusDuration` is explicitly set (so `scene` Focus is
  instant by default). `scene` Focus is not given `cameraDuration` (`cameraDuration` is rejected on `scene`).
- Priority for Focus `move` on `say`/`narrate`/`camera`: `focusDuration` (if `!== undefined`, including `0` hard cut) >
  `cameraDuration` (`camera` beats only; `duration` is its older alias — both together emit `conflict` warning and
  `cameraDuration` wins) > `autoDuration`. On `positions`/`scene`, `focusDuration` overrides `FOCUS_MOVE`/`0`.
- Blocking (`IsNoWait`) for Focus with `move > 0`: `focusNoWait` is `false` (so `IsNoWait` is omitted and Focus blocks
  before Talk/following rows) when a `say` speaker was **not visible** in the previous frame (`!speakerVisible` —
  off-screen speaker auto move finishes before dialogue rather than hard-cutting), or on a `camera` beat pull-back
  (`kind === "camera"`, wider distance than previous), or on `positions` under the conditions above. Otherwise
  `IsNoWait: 1` (Focus runs concurrently over early frames of the dialogue).
- Same-beat `zoom`/`pan`/`pedestal`/`track` **no longer force Focus to hard-cut at compiler level** (the old
  `hasSameBeatTweenOp` override was removed in `1ccb04e`), and `Focus` also resets `fieldRotation` on product `src/`
  engine. However, **AI staged post-processing still deletes or zeroes some explicit durations** (see the AI pipeline
  note below).

`trackDuration` (`0..20` s, needs `track`) exact rule:
- Explicit `b.trackDuration` wins whenever present (even if `track` is paired with `pan`).
- Otherwise, when the beat emits a Focus row: `trackMove = move > 0 ? move : (keepZeroTrack ? 0 : 0.5)`, where
  `explicitZeroFocus = b.focusDuration === 0 || (b.focusDuration === undefined && b.cameraDuration === 0)` and
  `keepZeroTrack = b.kind === "scene" || !lastShot || explicitZeroFocus`. In plain terms: positive Focus move → Track
  follows it; `scene` or explicit `0` → Track `0`; **Focus `move === 0` from an unchanged `autoDuration` (neither
  `scene` nor explicit zero) gives Track `0.5 s` (`TRACK_DEFAULT`), not `0`**.
- Otherwise (standalone `track` with no Focus row — only happens when only `track` is written without `focus`/`camera`):
  `trackMove = b.cameraDuration !== undefined ? b.cameraDuration : (keepZeroTrack ? 0 : 0.5)` (`cameraDuration` only
  possible on `camera` beats). `trackMove === 0` omits `Duration`. `trackBlocking` (Track omits `IsNoWait`) is
  `!focusNoWait && trackMove > 0 && hasFocusRow` — note when both Focus and Track are blocking (`focusNoWait: false`,
  positive durations) the compiler emits Focus then Track sequentially, so Talk waits for both durations.

`ease` (`OutQuad`/`OutSine`/`Linear`/`OutQuint`/`InOutSine`/`InOutQuad`) is explicit when set; otherwise `easeFor` defaults
to `"Linear"` for durations `>= 4.0 s` and `"OutSine"` for `Zoom`/`PanV2` with duration `>= 0.8 s` (otherwise omitted, and
Focus uses the player settings' `_focusEase`). `cameraDelay` (`DelaySeconds`) applies to camera rows.

`zoom` (0.7..2.5) compiles to a `Zoom` row after Focus/Track: values above 1 push in, below 1 pull out; `zoomDuration` is
0.2..20 seconds and defaults to `zoomDuration` > (camera beat's `cameraDuration` or `duration`) > `1.5` s. One slow zoom
per shot is the official habit; leave it out for a static shot.

### Camera, gaze and sound fields

These fields compile to their own official ADV rows after the Focus/Track rows of a beat (in `officialRows` order):
`Pedestal`, `PanV2`, `Role`, `Tilt`, `DoF`, `Zoom`, `Se`, `Look`. They are optional; a beat without them compiles without
those rows. The `Beats` column below lists **all** beat kinds where `BEAT_KEYS` accepts that key.

| Field | Beats | Row | Range and default |
|---|---|---|---|
| `cameraDuration` | `camera` | Duration fallback of Focus/Track/`Pedestal`/`PanV2`/`DoF`/`Zoom` | 0..20; `duration` is its alias on `camera` (`cameraDuration` wins with `conflict` warning); on non-`camera` beats `cameraDuration` is `unknownKey` |
| `focusDuration` | `scene`, `positions`, `say`, `narrate`, `camera` | `Focus` `Duration` | 0..20; needs a `focus` or `camera` unless `scene`/`positions` (`track` alone does **not** satisfy it — error `empty`). Explicit `0` = hard cut; **absent is no longer a hard cut** (auto smooth duration on `say`/`narrate`/`camera`, `0.5 s` default on `positions`, `0 s` on `scene`) |
| `trackDuration` | `scene`, `positions`, `say`, `narrate`, `camera` | `Track` `Duration` | 0..20; needs `track` (error `empty` otherwise); own wins, else Focus `move` rules (see above) |
| `pedestal` / `pedestalDuration` | `scene`, `say`, `narrate`, `camera` | `Pedestal` | `-4..5`; duration 0..20, default `1.5` (`DEFAULT_OFFICIAL_DURATION`, or `cameraDuration`/`duration` on `camera`); duration needs `pedestal` |
| `pan` / `panDuration` / `panFocusSlide` | `scene`, `say`, `narrate`, `camera` | `PanV2` | angle `-30..30`; duration 0..20, default 1.5 (or `cameraDuration`/`duration`); slide 0..1 (`Parameter3`); duration/slide need `pan` |
| `role` / `roleDuration` | `scene`, `say`, `narrate`, `camera` | `Role` | `-30..30`; duration 0..20, default 1.5 (or `cameraDuration`/`duration`); duration needs `role` |
| `tilt` / `tiltDuration` | `scene`, `say`, `narrate`, `camera` | `Tilt` | `-15..15`; duration 0..20, default 1.5 (or `cameraDuration`/`duration`); duration needs `tilt` |
| `dof` / `dofDuration` / `dofLayers` / `dofTarget` | `scene`, `positions`, `say`, `narrate`, `action`, `camera` | `DoF` | intensity 0..1; duration `0.5..10`, default `1.5` (`cameraDuration`/`duration` on `camera`); `dofLayers` is `0` (background), `2` (characters) or absent; `dofDuration`/`dofLayers`/`dofTarget` need `dof`; `dofTarget` incompatible with `dofLayers: 0` |
| `zoom` / `zoomDuration` | `say`, `narrate`, `camera` (not `positions`/`scene`) | `Zoom` | 0.7..2.5; duration 0.2..20, default 1.5 (or `cameraDuration`/`duration` on `camera`) |
| `look` / `lookY` / `lookDuration` | `say`, `action` | `Look` | x and y `-1..1`; duration `0.2..10`, default `0.5` (or `cameraDuration` on `camera` — not in `look` beats); y/duration need `look` and cannot combine with `look: "stop"` |
| `se` / `seDuration` / `seDelay` | `scene`, `say`, `action`, `camera` (plus standalone `se` beat) | `Se` | a cue of the site's SE sheets; duration 0.5..10, delay 0..10; duration/delay need `se` |
| `seStop` | `scene`, `say`, `action`, `camera` (plus standalone `seStop` beat) | `Se` with `Parameter1: "Stop"` | boolean; cannot be combined with `se` |
| `motionFadeIn` / `motionWait` | `scene`, `positions`, `say`, `action` (not `narrate`/`camera`) | `Motion` | fade `-1..2` (compiler default `-1` unless explicitly set); wait boolean (or the official seconds when written into an episode) |

For `Pedestal`/`PanV2`/`Role`/`Tilt`/`DoF`, a field's own duration (`b[ownDuration]`) wins over `cameraDuration` (where
`cameraDuration` is allowed — `camera` beats only; on other beats `durationOf` also checks `b.duration` where present on
that beat kind), which wins over `DEFAULT_OFFICIAL_DURATION` (`1.5` s, or `dofDuration` min `0.5`, `lookDuration` default
`0.5`). `Track` and `Focus` follow the specific rules above rather than generic `durationOf`. `look` and `lookAt` cannot
be used on the same beat: `look` is a direction, `lookAt` an official `LookTarget`. Every modifier needs the field it
modifies (violations are **error `empty`**, not `range`): `panDuration`/`panFocusSlide` need `pan`,
`dofDuration`/`dofLayers`/`dofTarget` need `dof`, `lookY`/`lookDuration` need `look`, `trackDuration` needs `track`,
`pedestalDuration` needs `pedestal`, `roleDuration` needs `role`, `tiltDuration` needs `tilt`,
`focusDuration`/`focusSharp`/`focusTargetHead` need `focus` or `camera` (unless `scene`/`positions`), and
`seDuration`/`seDelay` need `se`. A `se` that is not one of the site's SE cues (error `unknownSe`) is refused; the cue
list is what `site-story.mjs --list` prints as `sounds` and what the AI prompt shows as 可用音效.

**DoF polarity and `dofTarget` rules (exact)**:
- The compiler **never infers a character target from speaker, `action` cast or `focus`**. In `dofRow` / `nextDofSpec`,
  `background = !hasTarget || b.dofLayers === 0`: whenever `dofTarget` is absent/empty **or** `dofLayers: 0`, it compiles
  a **background** DoF row (`CanvasLayers: [dofLayers ?? 0]`, no `TargetName`/`PositionType`). Only with an explicit
  `dofTarget` and `dofLayers` not `0` (i.e. `2`) does it emit character DoF with the target's `TargetName` and
  `PositionType` (`dofTargetOf` resolves position name/slot number to the staged member at that slot, or cast id to its
  stage slot). Both the local `src/` engine and the `0.1.8` site engine read `PositionType` first, then `TargetName`.
- `checkScript` validation (`checkDofTarget`, runs in `checkScript` after `parseScript`):
  - `dofLayers: 2` without `dofTarget` → **error `missingDofTarget`**;
  - `dofTarget` combined with `dofLayers: 0` → **error `exclusive`** (from `parseScript`);
  - `dofTarget` string that is not a cast id, position name or slot number in expected forms → `unknownDofTarget` via
    `unknown` on names not in positions/cast (slot numbers not on stage fall through to `offStage` check);
  - `dofTarget` position/slot number with nobody standing there, or cast id not on stage → **error `offStage`**;
  - `dofTarget` resolves to the **currently focused character/slot** — where focus target defaults to the `say` speaker
    (on `say` beats) or the `action` cast (on `action` beats) when `focus` is omitted — → **error `dofFocusedSpeaker`**
    ("blurring the focused character leaves them out of focus"). Always give `dofLayers: 2` a non-focused listener's
    `dofTarget`, or use background DoF (`dofLayers: 0` / omit `dofTarget` with `dofLayers` omitted or `0`).
- Separately, AI `validateAndFixStory` (`syncBeatEmotionContinuity`, only on staged/hybrid/agent validation loop after
  `parseScript`/`checkScript` already passed) tracks open DoF (`dof > 0`) and auto-resets `dof: 0` before `scene`, before
  any `fade` beat, after the previous DoF shot, and at script tail, and downgrades un-targeted `dofLayers: 2` to `0` if
  such a beat gets there. See [Story director](story-director.md#校验与自动修复).

The default AI prompt asks for `at: 0` listener reactions (`prompt.js`); this is a prompt/staged-merge convention, not
a parser rewrite — code does not forcibly rewrite hand-written or `at > 0` `actions` to `0` (`at > 0` heavy motions are
only warned on via `staggered_listener_body_motion` in `lintOfficialScript` or softened by hygiene). Independent `Look`
rows come from the `look` field (`story-director.md` has the command whitelist).

Positions: `far-left` (slot 1), `left` (slot 3), `center` (slot 5), `right` (slot 7), `far-right` (slot 9). A position is a
slot name, or `{"at": <name>, "dx", "dy", "dz", "motion", "expression"}` to enter (or, staying where it is, to act)
with a motion, an expression, or a position offset. Two characters cannot share a position. Two-person scenes use
`left` / `right` (slots 3/7) with `camera: "middle"` (1.4x) and `focus: 5`; three-person groups use `far-left` / `center` /
`far-right` (slots 1/5/9) with `camera: "near"` (1.2x), `focus: 5`, and `track: 0` (saving `close` for single-speaker
close-ups).

Motions are named by stem (`mtn_smile01`): per `SIDE = { 1: "L", 3: "L", 5: "C", 7: "R", 9: "R" }`, left slots (`1, 3`)
use `_L` (facing screen-right/inward toward the partner), center (`5`) uses `_C`, and right slots (`7, 9`) use `_R`
(facing screen-left/inward toward the partner), falling back to `_C` or the stem where the model has no such variant.
A full clip name (`mtn_smile01_L`) plays as it is (`resolveMotion` keeps an explicit suffix present in the model's clip
list verbatim; stem names try `${motion}_${SIDE[slot]}`, `${motion}_C`, bare stem, then first model clip matching
`motionStem`). A motion or an expression needs the speaker on stage; a speaker off stage still talks (warning
`speakerOffStage`). Standalone `Motion` / `Expression` rows (speaker's beat motion/expression, `action` beat rows, and
`at: 0` pre-line `actions` rows) default to **`MotionFadeIn: -1`** (`MOTION_FADE`), so the player uses the clip's own
fade-in (1 s in the game's motion data) and cross-fades from the pose on screen instead of cutting to the new clip's
first frame — explicit `motionFadeIn` on the beat overrides this (`-1..2`). Only `at > 0` `HostActions` entries use
`MotionFadeIn: 0.15`.

Text is shown as written: `<` and `\` are characters, not rich text tags or escapes, and `\n` in the JSON string
breaks the line. Keep each text line within the talk window's width; `render` reports lines that do not fit.

## Error and warning codes

All error codes below are pushed into `errors` (`parseScript` or `checkScript` unless noted); warnings are pushed into
`warnings`. `parseScript` stops/collects structural errors while `checkScript` adds site/model/catalog checks on the
parsed script. Complete list from `scripts/lib/story-author/script.js` and `scripts/story-author.mjs`:

| Code | Severity / source | Meaning |
|---|---|---|
| `json` | error (`story-author.mjs` CLI) | The script file is not valid JSON (`parseError`). |
| `unknownBase` | error (`story-author.mjs` CLI check/compile) | The base story is missing from the site or cannot be a base (no `fix`). |
| `noLines` | error (`render`) | `render`: the script has no line. |
| `format`, `type`, `missing` | error (`parseScript`) | A value has the wrong format or type, or a required key is missing. |
| `empty` | error (`parseScript`) | A string value is empty where non-empty is required (including `dofTarget: ""`), **or** a modifier field lacks its base field (`seDuration`/`seDelay` without `se`, `panDuration`/`panFocusSlide` without `pan`, `dofDuration`/`dofLayers`/`dofTarget` without `dof`, `lookY`/`lookDuration` without `look`, `pedestalDuration` without `pedestal`, `trackDuration` without `track`, `roleDuration` without `role`, `tiltDuration` without `tilt`, `focusDuration`/`focusSharp`/`focusTargetHead` without `focus` or `camera` outside `scene`/`positions`), or `cameraShakeStrength` without a non-`stop` `cameraShake` (when `cameraShake` is not `"stop"`). |
| `unknownKey` | error (`parseScript`) | A key not in `BEAT_KEYS[kind]` (or root/cast/positions/action keys) — carries a rename `fix` when near a valid key. Includes `cameraDuration` on non-`camera` beats. |
| `castId` | error (`parseScript`) | A cast id (or `positions` key / `move` `target` / `shake` `target` where cast id expected) is not a letter followed by letters, digits or `_` (or valid enum for that `target`). |
| `beatKind` | error (`parseScript`) | None of the **28 `KINDS`** keys (`Object.keys(BEAT_KEYS)`, not just the 8 main kinds) is present on the beat object. When several beat-kind keys coexist, `kind` is chosen by `KINDS.find(k => k in b)` (the first key in `BEAT_KEYS` declaration order), and the remaining keys are then checked against `BEAT_KEYS[kind]` (an extra key not allowed for that `kind` gives `unknownKey`). `expected` lists all 28 kinds. |
| `duplicateId` | error (`parseScript`) | Two beats with the same `id`. |
| `unknownLanguage`, `unknownFont`, `unknownPosition`, `unknownCamera`, `unknownFade`, `unknownFadeRule`, `unknownFadeColor`, `unknownTransition`, `unknownTalkWindow`, `unknownFrameAction`, `unknownCameraShake`, `unknownEase`, `unknownMoveDirection`, `unknownStageEnvType` | error (`parseScript` enum/named checks) | A value outside that field's fixed named table (e.g. `fadeRule` not in `"0001"`..`"0005"`, `scene.transition` not `"fade"`/`"dissolve"`, `frameAction` not in `FRAME_ACTIONS`, `ease` not in `EASES`). Carries `fix` if a near match exists. |
| `unknownFrame`, `unknownPostEffect` | error (`parseScript` format `err` without fix; `checkScript` `unknown` with fix when near match) | At `parseScript` time the frame/postEffect string fails its required `adv_frame_*` / `adv_effect_posteffect_*` pattern; at `checkScript` time it is not in the known frames/postEffects lists. |
| `unknownModel`, `unknownCast`, `unknownStage`, `unknownMusic`, `unknownMotion`, `unknownExpression`, `unknownFocus`, `unknownLookAt`, `unknownSe`, `unknownStill`, `unknownDofTarget` | error (`checkScript`) | A name the site, base story, script cast, model, or SE list does not have (`unknownDofTarget` only for string `dofTarget` not matching a position name or cast id; numeric/position targets unoccupied give `offStage`). `unknownStill` points at `/beats/N/still/asset` for `still` objects. `expected` lists up to 40 candidates (or `expectedCount`). |
| `exclusive` | error (`parseScript`) | Mutually exclusive combinations on one beat/object: `move` `to` with `dir` or `distance`, `dir` mixed with off-axis `dx`/`dy`/`dz`, `distance` with axis offset; `subtitles` cleared with empty text plus `duration`; `look` with `lookAt`; `se` with `seStop`; `dofTarget` with `dofLayers: 0`; `lookY` with `look: "stop"`; `frameAction` with `frameStop`; `cameraShakeStrength` with `cameraShake: "stop"`; `actions[].lookAt: "stop"` with `at > 0` (`lookAt: "stop"` only supported at `at: 0`); `fadeRule` or `fadeColor` with `transition: "dissolve"`. |
| `range` | error (`parseScript`) | Numeric out of range: `at` outside 0..1, `track` outside -4..4, a focus point outside 1..9, `pause`/`duration` out of range, or `zoom`, `pedestal`, `pan`, `role`, `tilt`, `dof`/`dofDuration`/`dofLayers`, `look`/`lookY`/`lookDuration`, `seDuration`/`seDelay`, `motionFadeIn`, `ttsSpeed` (0.25..4), etc. outside their documented range. |
| `missingDofTarget` | error (`checkScript`) | `dofLayers: 2` (character DoF) without a non-empty `dofTarget`. |
| `dofFocusedSpeaker` | error (`checkScript`) | `dofTarget` resolves to the currently focused character/slot (explicit `focus`, or default focus = speaker on `say` / action cast on `action`). |
| `emptyAction`, `tooManyActions` | error (`parseScript`) | A timed `actions[]` entry has none of `motion`/`expression`/`lookAt` (`emptyAction`), or a `say`/`narrate` has more than `MAX_ACTIONS` (12) `actions` (`tooManyActions`). |
| `offStageAction` | error (`checkScript`) | A character target for an action is not on stage: either a timed `actions[]` entry's `cast` (or default speaker `cast` when omitted) is not on stage, or a standalone `action` beat's `action` cast is not on stage. |
| `beforeScene` | error (`checkScript`) | A beat other than the first beat comes before the first `scene` (`the first beat must be a scene`). |
| `positionTaken` | error (`checkScript`) | Two characters occupy the same position slot. |
| `offStage` | error (`checkScript`) | `focus` names a cast/position not on stage (`camera cannot focus on it`); `motion`/`expression`/`look`/`lookAt` invalid for off-stage target or action target; or `dofTarget` position/slot is empty or cast `dofTarget` is not on stage. |
| warning `speakerOffStage` | warning (`checkScript`) | A character speaks without standing on stage. |
| warning `unusedCast` | warning (`checkScript`) | A cast member never comes on stage or speaks. |
| warning `conflict` | warning (`parseScript`) | A `camera` beat has both `duration` and `cameraDuration` keys present (regardless of whether their values are equal); `cameraDuration` wins. |
| warning `trackClamped` | warning (`checkScript`) | `track` offset was clamped by the close-shot framing rules (`close` clamped to `±0.25`, `very-close`/`macro` forced to `0`) and differs from what you wrote. |
| warning `textTooWide`, `textTooTall` | warning (`render`) | `render`: a line does not fit the talk window width or line count (has fix). |

Codes with a known fix are listed under [Fixes](#fixes).

## What the story is made of

The tool compiles a script into the story player's data ([story-data-format.md](story-data-format.md)): an
`episode.json` of the game's command rows (Character, Stage, Bgm, In, Out, Focus, Track, Zoom, Pedestal, PanV2, DoF,
Look, LookTarget, Se, FadeOut, FadeIn, Location, Motion, Expression, Talk, Delay) with the texts in its text table, a
`story.json` naming the models, music and SE cue sheets it plays, and the base story's font product with every font
asset drawn by the browser
([browser fonts](story-data-format.md#browser-fonts)): every character of the font family shows, laid out by
TextMeshPro's rules with the base story's font settings. A stage, music cue or SE sheet the base story never used is
copied in as well: its prefab and texture go into the new `scene.json` and file map, its cue sheet and audio files
into `story.json`. The other files (talk window, shaders, the player settings, the base story's own stages and cue
sheets) come from the base story; the media of its own rows (frames, stills, effects, chat, videos) are left out.
