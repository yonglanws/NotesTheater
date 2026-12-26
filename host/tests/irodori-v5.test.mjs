import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { loadConfig } from "../config.js";
import {
  IrodoriClient,
  VoiceBook,
  synthesizeStory,
  translateLines,
} from "../tts/tts.js";
import {
  DEFAULT_V5_CLARITY_STYLE_CAPTION,
  EMOTION_DEFAULT_V5_TAGS,
  IRODORI_V5_VARIANTS,
  SAFE_SCOPED_V5_TAGS,
  UNSAFE_V5_TAG_RE,
  V5_MF_TRANSLATE_RULES,
  V5_MF_VOICE_DIRECTION_RULES,
  V5_RF_TRANSLATE_RULES,
  V5_RF_VOICE_DIRECTION_RULES,
  buildV5MfPromptRule,
  defaultV5TagForEmotion,
  estimateV5CaptionTokens,
  isIrodoriV5,
  isIrodoriV5Mf,
  isIrodoriV5Rf,
  pickNonVerbalCueV5,
  resolveV5StyleCaption,
  sanitizeV5TaggedText,
} from "../tts/irodoriV5.js";
import {
  repairSpokenStageDirections,
  hasSpokenStageDirectionLeak,
} from "../ai/ttsText.js";
import {
  buildVoiceDirectionMessages,
  normalizeVoiceDirection,
} from "../ai/staged.js";
import { quietLogger, sineWav, tmpDir } from "./helpers.mjs";

test("isIrodoriV5Mf matches v5 aliases and rejects v4 or unknown variants", () => {
  assert.deepEqual([...IRODORI_V5_VARIANTS], ["v5-mf", "v5_mf", "v5-small-mf"]);
  for (const v of ["v5-mf", "v5_mf", "v5-small-mf", "V5-MF", " v5_mf "])
    assert.equal(isIrodoriV5Mf(v), true, v);
  for (const v of ["v4", "", undefined, null, "v5", "v5-large"])
    assert.equal(isIrodoriV5Mf(v), false, String(v));
});

test("defaultV5TagForEmotion maps Chinese and English emotions to safe tags", () => {
  assert.equal(defaultV5TagForEmotion("平静"), "[calm, composed]");
  assert.equal(defaultV5TagForEmotion("calm"), "[calm, composed]");
  assert.equal(defaultV5TagForEmotion("开心"), "[cheerful, energetic]");
  assert.equal(defaultV5TagForEmotion("happy"), "[cheerful, energetic]");
  assert.equal(defaultV5TagForEmotion("生气"), "[irritated, firm]");
  assert.equal(defaultV5TagForEmotion("angry"), "[irritated, firm]");
  assert.equal(defaultV5TagForEmotion("伤心"), "[dejected, breathy]");
  assert.equal(defaultV5TagForEmotion("难过"), "[dejected, breathy]");
  assert.equal(defaultV5TagForEmotion("sad"), "[dejected, breathy]");
  assert.equal(defaultV5TagForEmotion("害羞"), "[shy, hesitant]");
  assert.equal(defaultV5TagForEmotion("shy"), "[shy, hesitant]");
  assert.equal(defaultV5TagForEmotion("惊讶"), "[startled, breathy]");
  assert.equal(defaultV5TagForEmotion("surprised"), "[startled, breathy]");
  assert.equal(defaultV5TagForEmotion(""), "[calm, composed]");
  assert.deepEqual(
    EMOTION_DEFAULT_V5_TAGS["难过"],
    EMOTION_DEFAULT_V5_TAGS["伤心"],
  );
});

test("sanitizeV5TaggedText strips ASMR tags, Chinese brackets, and keeps max 4 safe ASCII tags", () => {
  assert.ok(
    UNSAFE_V5_TAG_RE.test("moaning") &&
      UNSAFE_V5_TAG_RE.test("ear blowing") &&
      UNSAFE_V5_TAG_RE.test("nsfw"),
  );
  const s = sanitizeV5TaggedText(
    "【轻笑】[moaning] [asmr] [轻笑] [cheerful] [soft] [warm] [bright] [extra] こんにちは",
  );
  assert.ok(
    !s.includes("moan") &&
      !s.includes("asmr") &&
      !s.includes("【") &&
      !s.includes("轻笑"),
    s,
  );
  const bracketCount = (s.match(/\[[^\]]*\]/g) || []).length;
  assert.equal(bracketCount, 4, `kept 4 bracket tags in ${s}`);
  assert.ok(s.includes("こんにちは"));

  const prepend = sanitizeV5TaggedText("こんにちは。", { emotion: "开心" });
  assert.equal(prepend, "[cheerful, energetic] こんにちは。");
  assert.equal(
    sanitizeV5TaggedText("こんにちは", { ensureLeadingTag: false }),
    "こんにちは",
  );
  // `<soft>` alone is not a delivery tag: delivery tag goes inside `<soft>`.
  assert.equal(
    sanitizeV5TaggedText("<soft>こんにちは</soft>", { emotion: "开心" }),
    "<soft>[cheerful, energetic] こんにちは</soft>",
  );
});

test("sanitizeV5TaggedText preserves only balanced safe scoped tags and drops unknown/unclosed ones", () => {
  assert.ok(SAFE_SCOPED_V5_TAGS.includes("whisper"));
  const balanced = sanitizeV5TaggedText(
    "<soft>やさしく <emphasis>ここ</emphasis> だよ</soft>",
    { ensureLeadingTag: false },
  );
  assert.equal(
    balanced,
    "<soft>やさしく <emphasis>ここ</emphasis> だよ</soft>",
  );

  const unclosed = sanitizeV5TaggedText("<soft>あ <slow>い</slow>", {
    ensureLeadingTag: false,
  });
  assert.equal(unclosed, "あ <slow>い</slow>");

  const unknownAndUnsafe = sanitizeV5TaggedText(
    "<moan>あ</moan><laugh>はは</laugh><script>x</script>うん",
    { ensureLeadingTag: false },
  );
  assert.ok(
    !unknownAndUnsafe.includes("<") && !unknownAndUnsafe.includes(">"),
    unknownAndUnsafe,
  );
  assert.ok(
    unknownAndUnsafe.includes("あ") &&
      unknownAndUnsafe.includes("はは") &&
      unknownAndUnsafe.includes("うん"),
  );
  assert.equal(
    sanitizeV5TaggedText("<whisper>内緒</soft>", { ensureLeadingTag: false }),
    "内緒",
  );
});

test("pickNonVerbalCueV5 returns safe English-tagged cues with no panting", () => {
  for (const cue of [
    pickNonVerbalCueV5("……っ", "泣きそう", "伤心"),
    pickNonVerbalCueV5("……", "ため息", "平静"),
    pickNonVerbalCueV5("……！", "驚いて", "惊讶"),
    pickNonVerbalCueV5("……", "息切れして走る", "平静"),
    pickNonVerbalCueV5("……", "", ""),
  ]) {
    assert.match(cue, /^\[[^\]]+\] /u, cue);
    assert.equal(UNSAFE_V5_TAG_RE.test(cue), false, cue);
    assert.equal(/pant|喘/iu.test(cue), false, cue);
  }
  assert.equal(
    pickNonVerbalCueV5("……っ", "泣きそう", "伤心"),
    "[choked sob] うっ……",
  );
  assert.equal(pickNonVerbalCueV5("……", "ため息", ""), "[soft sigh] ふぅ……");
  assert.equal(pickNonVerbalCueV5("……！", "", ""), "[sharp gasp] あっ……");
});

test("IrodoriClient.requestBody keeps v4 unchanged and shapes v5-mf for MeanFlow", () => {
  const baseIrodori = {
    model: "irodori-tts",
    responseFormat: "wav",
    numSteps: 40,
    cfgScaleText: 3,
    cfgScaleCaption: 3,
    cfgScaleSpeaker: 5,
    durationScale: 1,
    speakerKvScale: 1.15,
    speakerKvMinT: 0.9,
    speakerKvMaxLayers: 12,
    timbreLockMode: "off",
    specialSceneCfgScaleCaption: 3.6,
    chunkingEnabled: true,
    chunkMinChars: 80,
    seed: -1,
  };
  const voice = {
    refAudioPath: "/ref.wav",
    loraAdapter: "/lora/a.safetensors",
    caption: "少し寂しそうに呟く。",
    speed: 1,
    numSteps: 12,
    emotion: "伤心",
    specialScene: false,
    speakerKvScale: 1.2,
    speakerKvMinT: 0.8,
    speakerKvMaxLayers: 8,
  };

  const v4Body = new IrodoriClient(
    { irodori: { ...baseIrodori, variant: "v4" } },
    { logger: quietLogger() },
  ).requestBody("ごめんね。", voice);
  assert.equal(v4Body.irodori.caption, "少し寂しそうに呟く。");
  assert.equal(v4Body.irodori.style_caption, undefined);
  assert.equal(v4Body.irodori.lora_adapter, "/lora/a.safetensors");
  assert.equal(v4Body.irodori.num_steps, 12);
  assert.equal(v4Body.irodori.cfg_scale_text, 3);
  assert.equal(v4Body.irodori.cfg_scale_caption, 3);
  assert.equal(v4Body.irodori.cfg_scale_speaker, 5);
  assert.equal(v4Body.irodori.speaker_kv_scale, 1.2);
  assert.equal(v4Body.irodori.speaker_kv_min_t, 0.8);
  assert.equal(v4Body.irodori.speaker_kv_max_layers, 8);
  assert.equal(v4Body.input, "ごめんね。");

  const v5Client = new IrodoriClient(
    { irodori: { ...baseIrodori, variant: "v5-small-mf" } },
    { logger: quietLogger() },
  );
  const v5Body = v5Client.requestBody("【悲しむ】……っ [moan]", {
    ...voice,
    numSteps: 40,
  });
  assert.equal(v5Body.irodori.style_caption, "少し寂しそうに呟く。");
  assert.equal(v5Body.irodori.caption, undefined);
  assert.equal(v5Body.irodori.num_steps, 4);
  for (const k of [
    "lora_adapter",
    "cfg_scale_text",
    "cfg_scale_caption",
    "cfg_scale_speaker",
    "speaker_kv_scale",
    "speaker_kv_min_t",
    "speaker_kv_max_layers",
  ]) {
    assert.ok(!(k in v5Body.irodori), `v5 must omit ${k}`);
  }
  assert.equal(v5Body.irodori.ref_wav, "/ref.wav");
  assert.equal(
    v5Body.input,
    "[choked sob][dejected, breathy] うっ……",
    `non-verbal guard cue: ${v5Body.input}`,
  );

  const v5Tagged = v5Client.requestBody("[sad] どうしてなの……", {
    ...voice,
    numSteps: 2,
  });
  assert.equal(v5Tagged.input, "[sad] どうしてなの……");
  assert.equal(v5Tagged.irodori.num_steps, 4, "v5-mf num_steps is fixed at 4");
});

test("config.js parses tts.irodori.variant with aliases, env override, and default v4", () => {
  const dir = tmpDir("ournotes-v5-cfg-");
  const writeYaml = (name, body) => {
    const f = path.join(dir, name);
    fs.writeFileSync(f, body, "utf8");
    return f;
  };
  const prevEnv = process.env.OURNOTES_IRODORI_VARIANT;
  try {
    delete process.env.OURNOTES_IRODORI_VARIANT;
    const def = loadConfig({
      file: writeYaml("default.yaml", "tts:\n  irodori: {}\n"),
      logger: quietLogger(),
    });
    assert.equal(def.tts.irodori.variant, "v4");
    assert.equal(
      def.issues.errors.filter((e) => e.path.startsWith("tts.irodori")).length,
      0,
    );

    for (const [input, expected] of [
      ["v5-mf", "v5-mf"],
      ["v5_mf", "v5-mf"],
      ["v5-small-mf", "v5-mf"],
      ["v5", "v5-rf"],
      ["v5-rf", "v5-rf"],
      ["v5_rf", "v5-rf"],
      ["v5-small", "v5-rf"],
      ["V5-RF", "v5-rf"],
      ["v4", "v4"],
    ]) {
      const cfg = loadConfig({
        file: writeYaml(
          `v-${input}.yaml`,
          `tts:\n  irodori:\n    variant: "${input}"\n`,
        ),
        logger: quietLogger(),
      });
      assert.equal(cfg.tts.irodori.variant, expected, input);
      if (expected === "v5-rf")
        assert.equal(cfg.tts.irodori.numSteps, 40, `${input} default numSteps`);
      if (expected === "v5-mf")
        assert.equal(cfg.tts.irodori.numSteps, 4, `${input} default numSteps`);
    }

    const bad = loadConfig({
      file: writeYaml(
        "bad.yaml",
        'tts:\n  irodori:\n    variant: "v9-turbo"\n',
      ),
      logger: quietLogger(),
    });
    assert.equal(bad.tts.irodori.variant, "v4");
    assert.ok(
      bad.issues.warnings.some((w) => w.path === "tts.irodori.variant"),
    );

    const nonStr = loadConfig({
      file: writeYaml("num.yaml", "tts:\n  irodori:\n    variant: 5\n"),
      logger: quietLogger(),
    });
    assert.equal(nonStr.tts.irodori.variant, "v4");

    process.env.OURNOTES_IRODORI_VARIANT = "v5-small-mf";
    const viaEnv = loadConfig({
      file: path.join(dir, "missing.yaml"),
      logger: quietLogger(),
    });
    assert.equal(viaEnv.tts.irodori.variant, "v5-mf");
  } finally {
    if (prevEnv === undefined) delete process.env.OURNOTES_IRODORI_VARIANT;
    else process.env.OURNOTES_IRODORI_VARIANT = prevEnv;
  }
});

test("translateLines uses v5 tag prompt for v5-mf and emoji prompt for v4, and ttsText leaves tags intact", async () => {
  const systems = [];
  const llm = {
    available: true,
    json: async (msgs) => {
      systems.push(msgs[0].content);
      return { content: '["[calm, composed] こんにちは"]' };
    },
  };
  const v5Out = await translateLines({
    llm,
    texts: ["你好"],
    from: "zh",
    to: "ja",
    provider: "irodori",
    variant: "v5-mf",
    logger: quietLogger(),
  });
  assert.deepEqual(v5Out, ["[calm, composed] こんにちは"]);
  assert.ok(systems[0].includes(buildV5MfPromptRule()));
  assert.ok(!systems[0].includes("curated inline emoji"));

  await translateLines({
    llm,
    texts: ["你好"],
    from: "zh",
    to: "ja",
    provider: "irodori",
    variant: "v4",
    logger: quietLogger(),
  });
  assert.ok(systems[1].includes("curated inline emoji"));

  const tagged = "[cheerful] うれしい！<soft>ほんと</soft>";
  assert.equal(repairSpokenStageDirections(tagged), tagged);
  assert.equal(hasSpokenStageDirectionLeak(tagged), false);
});

test("expanded emotion buckets, Chinese negations, leading scoped tags, and bracket cap all hold", () => {
  const buckets = [
    [["温柔", "gentle"], "[gentle, warm]"],
    [["紧张", "焦虑", "nervous", "anxious"], "[nervous, hesitant]"],
    [["害怕", "恐惧", "fearful", "scared"], "[fearful, trembling]"],
    [["担忧", "担心", "worried"], "[worried, soft]"],
    [["得意", "骄傲", "proud", "smug"], "[smug, playful]"],
    [["疲惫", "累", "tired", "weary"], "[weary, soft]"],
    [["激动", "兴奋", "excited"], "[excited, energetic]"],
    [["认真", "严肃", "serious"], "[serious, calm]"],
    [["调侃", "戏谑", "playful", "teasing"], "[playful, teasing]"],
    [["失落", "低落", "dejected", "down"], "[dejected, quiet]"],
    [["困惑", "疑惑", "confused"], "[confused, hesitant]"],
    [["安堵", "安心", "relieved"], "[relieved, soft]"],
    [["委屈", "hurt"], "[hurt, trembling]"],
  ];
  for (const [keys, tag] of buckets) {
    for (const key of keys) assert.equal(defaultV5TagForEmotion(key), tag, key);
  }
  assert.equal(defaultV5TagForEmotion("不开心"), "[dejected, breathy]");
  assert.equal(defaultV5TagForEmotion("有点不高兴"), "[dejected, breathy]");
  assert.equal(defaultV5TagForEmotion("我不生气"), "[calm, composed]");
  assert.equal(defaultV5TagForEmotion("一点也不害羞"), "[calm, composed]");

  for (const scoped of ["soft", "whisper"]) {
    assert.equal(
      sanitizeV5TaggedText(`<${scoped}>こんにちは</${scoped}>`, {
        emotion: "开心",
      }),
      `<${scoped}>[cheerful, energetic] こんにちは</${scoped}>`,
    );
  }
  for (const scoped of ["slow", "fast", "forceful"]) {
    assert.equal(
      sanitizeV5TaggedText(`<${scoped}>こんにちは</${scoped}>`, {
        emotion: "开心",
      }),
      `[cheerful, energetic]<${scoped}>こんにちは</${scoped}>`,
    );
  }
  const capped = sanitizeV5TaggedText(
    "こんにちは [sad] [soft] [warm] [bright] 世界 [fast]",
    { emotion: "温柔" },
  );
  assert.equal((capped.match(/\[[^\]]*\]/g) || []).length, 4, capped);
  assert.ok(capped.startsWith("[gentle, warm]"), capped);

  const stray = sanitizeV5TaggedText("こんにちは ] 世界 [unclosed", {
    emotion: "平静",
    ensureLeadingTag: false,
  });
  assert.ok(!stray.includes("[") && !stray.includes("]"), stray);
});

test("V5 translation and voice-direction rule constants cover tags, Tier-1 events, and clarity", () => {
  for (const tag of SAFE_SCOPED_V5_TAGS)
    assert.ok(V5_MF_TRANSLATE_RULES.includes(`<${tag}>`), tag);
  for (const tag of [
    "[pause]",
    "[brief pause]",
    "[soft inhalation]",
    "[soft exhale]",
    "[soft breathy chuckle]",
    "[soft breathy giggle]",
    "[sharp gasp]",
    "[soft breathy sigh]",
    "[gentle, reassuring]",
    "[calm narrative tone]",
  ])
    assert.ok(V5_MF_TRANSLATE_RULES.includes(tag), tag);
  assert.match(V5_MF_TRANSLATE_RULES, /ASMR\/NSFW/);
  assert.match(
    V5_MF_TRANSLATE_RULES,
    /ワンダーランズ×ショウタイム -> ワンダーランズかけるショウタイム/,
  );
  assert.match(V5_MF_TRANSLATE_RULES, /rare kanji|tricky or rare kanji/);
  assert.match(V5_MF_TRANSLATE_RULES, /acronyms and numbers/);

  assert.match(V5_MF_VOICE_DIRECTION_RULES, /style_caption/);
  assert.match(V5_MF_VOICE_DIRECTION_RULES, /pace/);
  assert.match(V5_MF_VOICE_DIRECTION_RULES, /clear articulation/);
  assert.match(V5_MF_VOICE_DIRECTION_RULES, /ttsText/);
  assert.match(V5_MF_VOICE_DIRECTION_RULES, /mood emoji/);
  for (const tag of SAFE_SCOPED_V5_TAGS)
    assert.ok(V5_MF_VOICE_DIRECTION_RULES.includes(`<${tag}>`), tag);
  assert.equal(buildV5MfPromptRule(), V5_MF_TRANSLATE_RULES);
});

test("resolveV5StyleCaption merges clarity into EN/JP captions when enabled and caps within 256 tokens", () => {
  assert.equal(
    DEFAULT_V5_CLARITY_STYLE_CAPTION,
    "steady, even delivery at a moderate pace, clear articulation",
  );
  assert.equal(
    resolveV5StyleCaption("  warm, calm delivery  ", { clarityEnabled: false }),
    "warm, calm delivery",
  );
  assert.equal(
    resolveV5StyleCaption("warm and friendly delivery", { clarityEnabled: true }),
    "warm and friendly delivery, steady, even delivery at a moderate pace, clear articulation",
  );
  assert.equal(
    resolveV5StyleCaption("", { clarityEnabled: true }),
    DEFAULT_V5_CLARITY_STYLE_CAPTION,
  );
  assert.equal(
    resolveV5StyleCaption("   ", {
      clarityEnabled: true,
      defaultStyleCaption: "custom clear delivery",
    }),
    "custom clear delivery",
  );
  const jp = "少し寂しそうに、ゆっくりと語るように話している。";
  const combined = resolveV5StyleCaption(jp, { clarityEnabled: true });
  assert.ok(
    combined.includes(jp) && combined.includes("clear articulation, natural phrasing"),
    combined,
  );
  assert.ok(estimateV5CaptionTokens(combined) <= 256 && combined.length <= 1000);
  const longCombined = resolveV5StyleCaption(jp.repeat(10), {
    clarityEnabled: true,
  });
  assert.ok(
    longCombined.length <= 1000 &&
      estimateV5CaptionTokens(longCombined) <= 256 &&
      !/[,、，\s]$/.test(longCombined),
    `${longCombined.length} / ${estimateV5CaptionTokens(longCombined)}`,
  );
});

test("v5 requestBody supports continuation, numCandidates, per-line durationScale, and clarity caption only in v5", () => {
  const baseIrodori = {
    model: "irodori-tts",
    responseFormat: "wav",
    numSteps: 4,
    durationScale: 1.05,
    timbreLockMode: "off",
    chunkingEnabled: true,
    variant: "v5-mf",
    numCandidates: 3,
    clarityStyleEnabled: false,
  };
  const voice = {
    refAudioPath: "/ref.wav",
    caption: "少し寂しそうに呟く。",
    speed: 1,
    emotion: "伤心",
    continuationWav: "/cont.wav",
    originalText: "前のセリフ。",
    durationScale: 0.88,
  };
  const body = new IrodoriClient({ irodori: baseIrodori }).requestBody(
    "[sad] またね。",
    voice,
  );
  assert.equal(body.irodori.continuation_wav, "/cont.wav");
  assert.equal(body.irodori.original_text, "前のセリフ。");
  assert.equal(body.irodori.num_candidates, 1);
  assert.equal(body.irodori.duration_scale, 0.88);
  assert.equal(
    body.irodori.style_caption,
    "少し寂しそうに呟く。",
    "clarity disabled leaves v5 caption unchanged",
  );

  const onlyContinuation = new IrodoriClient({
    irodori: baseIrodori,
  }).requestBody("こんにちは", {
    ...voice,
    originalText: "",
    durationScale: undefined,
  });
  assert.ok(
    !("continuation_wav" in onlyContinuation.irodori) &&
      !("original_text" in onlyContinuation.irodori),
  );
  assert.equal(onlyContinuation.irodori.duration_scale, 1.05);
  assert.equal(
    new IrodoriClient({
      irodori: { ...baseIrodori, numCandidates: 1 },
    }).requestBody("こんにちは", voice).irodori.num_candidates,
    1,
  );

  const clarityClient = new IrodoriClient({
    irodori: { ...baseIrodori, clarityStyleEnabled: true },
  });
  assert.equal(
    clarityClient.requestBody("こんにちは", { ...voice, caption: "" }).irodori
      .style_caption,
    DEFAULT_V5_CLARITY_STYLE_CAPTION,
  );
  assert.equal(
    clarityClient.requestBody("こんにちは", {
      ...voice,
      caption: "warm and clear delivery",
    }).irodori.style_caption,
    "warm and clear delivery, clear articulation, natural phrasing",
  );
  const jpStyle = clarityClient.requestBody("こんにちは", voice).irodori
    .style_caption;
  assert.ok(
    jpStyle.includes("少し寂しそう") && jpStyle.includes("clear articulation") && jpStyle.length <= 1000,
    jpStyle,
  );

  const v4 = new IrodoriClient({
    irodori: { ...baseIrodori, variant: "v4", clarityStyleEnabled: true },
  }).requestBody("こんにちは", voice);
  assert.ok(
    !("continuation_wav" in v4.irodori) && !("original_text" in v4.irodori),
  );
  assert.ok(
    !("num_candidates" in v4.irodori) && !("style_caption" in v4.irodori),
  );
  assert.equal(
    v4.irodori.duration_scale,
    1.05,
    "per-line durationScale never alters v4",
  );
  assert.equal(v4.irodori.caption, "少し寂しそうに呟く。");
});

test("end-to-end v5 non-verbal synthesis bypasses v4 emoji normalization in synthesizeStory and client.synthesize", async () => {
  const dir = tmpDir("ournotes-v5-nonverbal-");
  const wavPath = path.join(dir, "src.wav");
  sineWav(wavPath, { seconds: 0.1 });
  const wavBytes = fs.readFileSync(wavPath);
  const requests = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (_url, opts) => {
    requests.push(JSON.parse(opts.body));
    return new Response(wavBytes, {
      status: 200,
      headers: { "content-type": "audio/wav" },
    });
  };
  try {
    const config = {
      enabled: true,
      provider: "irodori",
      textLang: "ja",
      speedFactor: 1,
      concurrency: 1,
      retries: 0,
      translateForTts: false,
      defaultVoice: {},
      voices: [
        { name: "灯", refAudioPath: "/ref.wav", caption: "穏やかに話す。" },
      ],
      irodori: {
        variant: "v5-mf",
        model: "irodori-tts",
        responseFormat: "wav",
        timbreLockMode: "off",
        durationScale: 1,
      },
    };
    const client = new IrodoriClient(config, { logger: quietLogger() });
    client.setCacheDir(path.join(dir, "cache"));
    const script = {
      language: "ja",
      cast: [{ id: "tomori", model: "m_tomori", name: "灯" }],
      beats: [
        {
          kind: "say",
          index: 0,
          speaker: "tomori",
          text: "……っ",
          emotion: "惊讶",
        },
        {
          kind: "say",
          index: 1,
          speaker: "tomori",
          text: "…………",
          ttsCaption: "深いため息をつく",
        },
      ],
    };
    const result = await synthesizeStory({
      script,
      catalog: { language: "ja", models: [{ id: "m_tomori", name: "灯" }] },
      config,
      client,
      voiceBook: new VoiceBook(config),
      logger: quietLogger(),
    });
    assert.equal(result.size, 2);
    assert.equal(requests.length, 2);
    assert.equal(requests[0].input, "[sharp gasp][startled, breathy] あっ……");
    assert.equal(requests[1].input, "[soft sigh][calm, composed] ふぅ……");
    assert.ok(
      requests.every((r) => !/\p{Extended_Pictographic}/u.test(r.input)),
    );

    const direct = await client.synthesize("……っ", {
      refAudioPath: "/ref.wav",
      emotion: "伤心",
      caption: "泣きそう",
    });
    assert.ok(direct.file);
    assert.equal(requests[2].input, "[choked sob][dejected, breathy] うっ……");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("v5-aware Voice Direction prompts, ttsText sanitization, and v4 defaults stay separated", () => {
  const doc = { beats: [{ say: "a", text: "大丈夫だよ。" }] };
  const v4Msgs = buildVoiceDirectionMessages({ doc });
  const explicitV4 = buildVoiceDirectionMessages({ doc, ttsVariant: "v4" });
  assert.deepEqual(v4Msgs, explicitV4);
  assert.ok(!v4Msgs[0].content.includes(V5_MF_VOICE_DIRECTION_RULES));
  assert.ok(!v4Msgs[1].content.includes('"ttsText"'));

  const v5Msgs = buildVoiceDirectionMessages({ doc, ttsVariant: "v5-mf" });
  assert.ok(v5Msgs[0].content.includes(V5_MF_VOICE_DIRECTION_RULES));
  assert.match(v5Msgs[1].content, /"ttsText"/);
  assert.match(v5Msgs[1].content, /clear articulation/);

  const rawTts = "[soft] こんにちは <slow>ゆっくり</slow> ね";
  const v5Norm = normalizeVoiceDirection({
    raw: {
      lines: [
        {
          id: "v1",
          emotion: "温柔",
          ttsCaption:
            "gentle delivery at a moderate pace with clear articulation",
          ttsText: rawTts,
        },
      ],
    },
    doc,
    ttsVariant: "v5-mf",
  });
  assert.equal(
    v5Norm.entries[0].ttsText,
    sanitizeV5TaggedText(rawTts, { emotion: "温柔" }),
  );
  assert.equal(
    v5Norm.entries[0].ttsCaption,
    "gentle delivery at a moderate pace with clear articulation",
  );

  const v4Norm = normalizeVoiceDirection({
    raw: { lines: [{ id: "v1", emotion: "伤心", ttsText: "……っ" }] },
    doc,
  });
  assert.match(v4Norm.entries[0].ttsText, /😭/);
});

test("isIrodoriV5Rf and isIrodoriV5 cover RF and MeanFlow variants without changing MF detection", () => {
  for (const v of ["v5", "v5-rf", "v5_rf", "v5-small", " V5_RF "]) {
    assert.equal(isIrodoriV5Rf(v), true, v);
    assert.equal(isIrodoriV5(v), true, v);
    assert.equal(isIrodoriV5Mf(v), false, v);
  }
  for (const v of ["v5-mf", "v5_mf", "v5-small-mf"]) {
    assert.equal(isIrodoriV5(v), true, v);
    assert.equal(isIrodoriV5Rf(v), false, v);
    assert.equal(isIrodoriV5Mf(v), true, v);
  }
  for (const v of ["v4", "v5-large", "", undefined, null]) {
    assert.equal(isIrodoriV5(v), false, String(v));
    assert.equal(isIrodoriV5Rf(v), false, String(v));
  }
});

test("v5-rf requestBody keeps full CFG, schedule mode and num_steps while sharing v5 tag behavior", () => {
  const baseIrodori = {
    model: "irodori-tts",
    responseFormat: "wav",
    timbreLockMode: "off",
    cfgScaleText: 2.6,
    cfgScaleCaption: 3.1,
    cfgScaleSpeaker: 4.8,
    cfgScaleStyle: 1.9,
    tScheduleMode: "sway",
    clarityStyleEnabled: true,
    numCandidates: 2,
  };
  const voice = {
    refAudioPath: "/ref.wav",
    loraAdapter: "/lora/a.safetensors",
    caption: "穏やかに話す。",
    continuationWav: "/cont.wav",
    originalText: "前のセリフ。",
    emotion: "伤心",
  };
  const rfClient = new IrodoriClient(
    { irodori: { ...baseIrodori, variant: "v5-rf" } },
    { logger: quietLogger() },
  );
  const defaultBody = rfClient.requestBody("……っ", voice);
  assert.equal(defaultBody.irodori.num_steps, 40);
  assert.equal(defaultBody.irodori.cfg_scale_text, 2.6);
  assert.equal(defaultBody.irodori.cfg_scale_caption, 3.1);
  assert.equal(defaultBody.irodori.cfg_scale_speaker, 4.8);
  assert.equal(defaultBody.irodori.cfg_scale_style, 1.9);
  assert.equal("cfg_scale_tag" in defaultBody.irodori, false);
  assert.equal(defaultBody.irodori.t_schedule_mode, "sway");
  assert.equal(
    defaultBody.irodori.style_caption,
    "穏やかに話す。 clear articulation, natural phrasing",
  );
  assert.equal(defaultBody.irodori.continuation_wav, "/cont.wav");
  assert.equal(defaultBody.irodori.num_candidates, 1);
  assert.equal(defaultBody.input, "[choked sob] うっ……");
  assert.equal(defaultBody.irodori.lora_adapter, "/lora/a.safetensors");
  assert.ok(
    !(
      "cfg_scale_style" in
      new IrodoriClient({ irodori: { variant: "v4" } }).requestBody(
        "こんにちは",
        voice,
      ).irodori
    ),
  );

  const tagged = rfClient.requestBody("[calm] だいじょうぶ。", {
    ...voice,
    numSteps: 64,
    cfgScaleStyle: 2.2,
    cfgScaleTag: 1.3,
    tScheduleMode: "nonuniform",
  });
  assert.equal(tagged.input, "[calm] だいじょうぶ。");
  assert.equal(tagged.irodori.num_steps, 40);
  assert.equal(tagged.irodori.cfg_scale_style, 2.2);
  assert.equal(tagged.irodori.cfg_scale_tag, 1.3);
  assert.equal(tagged.irodori.t_schedule_mode, "nonuniform");
  assert.equal(
    rfClient.requestBody("こんにちは", { ...voice, numSteps: 18 }).irodori
      .num_steps,
    18,
  );

  for (const mode of ["linear", "sway", "nonuniform"]) {
    const modeBody = new IrodoriClient({
      irodori: { variant: "v5_rf", numSteps: 4, tScheduleMode: mode },
    }).requestBody("こんにちは", { refAudioPath: "/ref.wav" });
    assert.equal(modeBody.irodori.t_schedule_mode, mode);
    assert.equal(modeBody.irodori.num_steps, 4);
    assert.equal(modeBody.irodori.cfg_scale_style, 3);
  }
  const invalidMode = new IrodoriClient({
    irodori: { variant: "v5-small", tScheduleMode: "bad" },
  }).requestBody("こんにちは", { refAudioPath: "/ref.wav" });
  assert.equal(invalidMode.irodori.t_schedule_mode, "linear");

  const mfBody = new IrodoriClient({
    irodori: { variant: "v5-mf", numSteps: 30, cfgScaleStyle: 2 },
  }).requestBody("こんにちは", {
    refAudioPath: "/ref.wav",
    loraAdapter: "/lora/a.safetensors",
  });
  assert.equal(mfBody.irodori.num_steps, 4);
  assert.ok(!("lora_adapter" in mfBody.irodori));
  assert.ok(
    !("cfg_scale_style" in mfBody.irodori) &&
      !("t_schedule_mode" in mfBody.irodori),
  );
});

test("v5-rf uses RF-specific translation/voice-direction prompts without MF model name or v4 emoji injection", async () => {
  const systems = [];
  const llm = {
    available: true,
    json: async (msgs) => {
      systems.push(msgs[0].content);
      return { content: '["[calm, composed] こんにちは"]' };
    },
  };
  await translateLines({
    llm,
    texts: ["你好"],
    from: "zh",
    to: "ja",
    provider: "irodori",
    variant: "v5-small",
    logger: quietLogger(),
  });
  assert.ok(systems[0].includes(V5_RF_TRANSLATE_RULES));
  assert.ok(!systems[0].includes("v5-Small-MF"));
  assert.ok(!systems[0].includes("curated inline emoji"));

  const doc = { beats: [{ say: "a", text: "……っ" }] };
  const msgs = buildVoiceDirectionMessages({ doc, ttsVariant: "v5_rf" });
  assert.ok(msgs[0].content.includes(V5_RF_VOICE_DIRECTION_RULES));
  assert.ok(!msgs[0].content.includes("v5-Small-MF"));
  assert.match(msgs[1].content, /"ttsText"/);
  const norm = normalizeVoiceDirection({
    raw: { lines: [{ id: "v1", emotion: "伤心", ttsText: "……っ" }] },
    doc,
    ttsVariant: "v5-small",
  });
  assert.equal(norm.entries[0].ttsText, "[dejected, breathy] ……っ");
  assert.ok(!/\p{Extended_Pictographic}/u.test(norm.entries[0].ttsText));
});

test("config.js defaults and clamps v5 clarity and numCandidates settings", () => {
  const dir = tmpDir("ournotes-v5-clarity-cfg-");
  const defaults = loadConfig({
    file: path.join(dir, "missing.yaml"),
    logger: quietLogger(),
  });
  assert.equal(defaults.tts.irodori.clarityStyleEnabled, false);
  assert.equal(defaults.tts.irodori.defaultStyleCaption, "");
  assert.equal(defaults.tts.irodori.numCandidates, 1);

  const file = path.join(dir, "custom.yaml");
  fs.writeFileSync(
    file,
    [
      "tts:",
      "  irodori:",
      "    clarityStyleEnabled: true",
      "    defaultStyleCaption: 'clear and even'",
      "    numCandidates: 99",
      "",
    ].join("\n"),
    "utf8",
  );
  const custom = loadConfig({ file, logger: quietLogger() });
  assert.equal(custom.tts.irodori.clarityStyleEnabled, true);
  assert.equal(custom.tts.irodori.defaultStyleCaption, "clear and even");
  assert.equal(custom.tts.irodori.numCandidates, 16);

  fs.writeFileSync(file, "tts:\n  irodori:\n    numCandidates: -4\n", "utf8");
  assert.equal(
    loadConfig({ file, logger: quietLogger() }).tts.irodori.numCandidates,
    1,
  );
});
