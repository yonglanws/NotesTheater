import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { test } from "node:test";
import { buildTtsProduct, injectVoices } from "../render/compile.js";
import {
  GptSovitsClient, IrodoriClient, VoiceBook, createTtsClient, isJapaneseSpeechText,
  normalizeIrodoriSpeechText, sanitizeIrodoriCaption, smoothEmotions, synthesizeStory, translateLines,
} from "../tts/tts.js";
import { quietLogger, sineWav, tmpDir } from "./helpers.mjs";
import { alignScriptTtsEmotionsAndCaptions } from "../ai/ttsText.js";
import { classifyLineTone } from "../ai/actingSemantics.js";

const wav = (file) => sineWav(file, { seconds: 1 });

test("the TTS sound product has a manifest, cues.json and one WAV per line", () => {
  const dir = tmpDir();
  const file = path.join(dir, "line0.wav");
  wav(file);
  const voices = new Map([[0, { file, sampleRate: 48000, samples: 48000, channels: 1, cueName: "tts_line_0" }]]);
  const product = buildTtsProduct(voices);
  assert.equal(product.productPath, "cuesheets/ournotes_tts.json");
  const manifest = JSON.parse(product.files.get(product.productPath).toString("utf8"));
  assert.equal(manifest.schema, "nnnotes.product/1");
  assert.equal(manifest.product, "story.sound");
  assert.ok(manifest.files["tts_line_0.wav"]);
  assert.ok(manifest.files["cues.json"]);
  assert.ok(product.files.has(manifest.files["tts_line_0.wav"].asset));
  const cues = JSON.parse(product.files.get(manifest.files["cues.json"].asset).toString("utf8"));
  assert.equal(cues["tts_line_0.wav"].sampleRate, 48000);
  assert.equal(cues["tts_line_0.wav"].samples, 48000);
  assert.deepEqual(cues["tts_line_0.wav"].categories, ["Voice"]);
});

test("voice injection writes VoiceIDs and air lip sync into the compiled rows", () => {
  const dir = tmpDir();
  const a = path.join(dir, "a.wav"), b = path.join(dir, "b.wav");
  wav(a); wav(b);
  const voices = new Map([
    [0, { file: a, sampleRate: 48000, samples: 48000, channels: 1, cueName: "tts_line_0" }],
    [1, { file: b, sampleRate: 48000, samples: 48000, channels: 1, cueName: "tts_line_1" }],
  ]);
  const compiled = {
    story: { parts: { sounds: { base_sheet: "cuesheets/base.json" } } },
    episode: {
      sounds: {}, cuesheets: {},
      commands: [
        { i: 0, cmd: "Talk", AdvTextID: "custom_line_0", TargetName: "a" },
        { i: 1, cmd: "Talk", AdvTextID: "custom_line_1" },
      ],
    },
  };
  const product = injectVoices({ compiled, voices });
  assert.equal(compiled.story.parts.sounds.ournotes_tts, "cuesheets/ournotes_tts.json");
  assert.equal(compiled.episode.cuesheets[900001]._cueSheetName, "ournotes_tts");
  assert.deepEqual(compiled.episode.commands[0].VoiceIDs, [900000]);
  assert.equal(compiled.episode.commands[0].Parameter1, "airlipsync_voice");
  assert.deepEqual(compiled.episode.commands[1].VoiceIDs, [900001]);
  assert.equal(compiled.episode.commands[1].Parameter1, undefined);
  assert.equal(compiled.episode.sounds[900000]._cueName, "tts_line_0");
  assert.equal(compiled.episode.sounds[900000]._category, 2);
  assert.ok(product.files.size >= 3);
});

test("character voices match by full or short name", () => {
  const book = new VoiceBook({ voices: [{ name: "高松燈", refAudioPath: "/tomori.wav" },
                                        { name: "長崎そよ", refAudioPath: "/soyo.wav" }],
                               defaultVoice: { refAudioPath: "/default.wav" }, promptLang: "ja" });
  assert.equal(book.resolve("燈").refAudioPath, "/tomori.wav");
  assert.equal(book.resolve("高松燈").refAudioPath, "/tomori.wav");
  assert.equal(book.resolve("そよ").refAudioPath, "/soyo.wav");
  assert.equal(book.resolve("unknown").refAudioPath, "/default.wav");
  assert.equal(book.resolve("unknown").matched, false);
  assert.equal(book.resolve("燈").matched, true);
});

test("an emotion mapping can override the reference or only pacing", () => {
  const book = new VoiceBook({
    voices: [{ name: "灯", refAudioPath: "/base.wav", promptText: "base",
               emotions: [{ label: "开心", refAudioPath: "/happy.wav", promptText: "happy", speedFactor: 1.1 }] }],
    defaultVoice: { refAudioPath: "/default.wav" }, promptLang: "ja", speedFactor: 1, temperature: 1,
    emotion: { presets: [{ label: "低落", speedFactor: 0.9, temperature: 0.8 }] },
  });
  const happy = book.resolveFor("开心", ["灯"]);
  assert.equal(happy.refAudioPath, "/happy.wav");
  assert.equal(happy.promptText, "happy");
  assert.equal(happy.speedFactor, 1.1);
  const sad = book.resolveFor("低落", ["灯"]);
  assert.equal(sad.refAudioPath, "/base.wav", "a preset without a reference keeps the character's reference");
  assert.equal(sad.speedFactor, 0.9);
  assert.equal(sad.temperature, 0.8);
  assert.equal(book.resolve("灯").refAudioPath, "/base.wav", "no emotion uses the normal voice");
});

test("the GPT-SoVITS client sends api_v2 fields and caches by text and voice", async () => {
  const dir = tmpDir();
  const src = path.join(dir, "src.wav");
  wav(src);
  const bytes = fs.readFileSync(src);
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    calls.push({ url: String(url), body: JSON.parse(opts.body) });
    return new Response(bytes, { status: 200, headers: { "content-type": "audio/wav" } });
  };
  try {
    const client = new GptSovitsClient({
      enabled: true, baseUrl: "http://127.0.0.1:9880", textLang: "ja", promptLang: "ja", speedFactor: 1,
      topK: 5, topP: 1, temperature: 1, repetitionPenalty: 1.35, mediaType: "wav", timeoutMs: 5000,
    }, { logger: quietLogger() });
    client.setCacheDir(dir);
    const voice = { name: "tomori", refAudioPath: "/ref/tomori.wav", promptText: "hello", promptLang: "ja",
                    gptWeightsPath: "", sovitsWeightsPath: "", key: "tomori" };
    const a = await client.synthesize("こんにちは", voice);
    assert.equal(a.sampleRate, 48000);
    assert.equal(a.samples, 48000);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "http://127.0.0.1:9880/tts");
    assert.equal(calls[0].body.text, "こんにちは");
    assert.equal(calls[0].body.text_lang, "ja");
    assert.equal(calls[0].body.ref_audio_path, "/ref/tomori.wav");
    assert.equal(calls[0].body.prompt_text, "hello");
    const b = await client.synthesize("こんにちは", voice);
    assert.equal(b.file, a.file);
    assert.equal(calls.length, 1, "the second synthesis came from the cache");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("synthesis reports which voice spoke, which lines fell back, and which are silent", async () => {
  const script = {
    language: "ja",
    cast: [{ id: "a", model: "m_tomori", name: "灯" }, { id: "b", model: "m_anon", name: "爱音" }],
    beats: [
      { kind: "say", index: 0, speaker: "a", text: "こんにちは" },
      { kind: "say", index: 1, speaker: "b", text: "やあ" },
      { kind: "say", index: 2, speaker: "b", text: "またね" },
    ],
  };
  const catalog = { language: "ja", models: [{ id: "m_tomori", name: "高松灯" }, { id: "m_anon", name: "千早爱音" }] };
  const calls = [];
  const client = { synthesize: async (text, voice) => {
    calls.push({ text, voice: voice.name || "default" });
    return { file: `${text}.wav`, sampleRate: 48000, samples: 48000, channels: 1 };
  } };
  const base = {
    enabled: true, textLang: "ja", promptLang: "ja", concurrency: 1, retries: 0, translateForTts: false,
    voices: [{ name: "高松灯", refAudioPath: "/tomori.wav" }],
  };
  const logger = quietLogger();
  const withDefault = await synthesizeStory({
    script, catalog, client, llm: null, logger,
    config: { ...base, defaultVoice: { refAudioPath: "/default.wav" } },
    voiceBook: new VoiceBook({ ...base, defaultVoice: { refAudioPath: "/default.wav" } }),
  });
  assert.equal(withDefault.size, 3);
  assert.deepEqual(withDefault.report.voices, { default: 2, "高松灯": 1 });
  assert.equal(withDefault.report.fallbackLines, 2);
  assert.deepEqual(withDefault.report.fallbackSpeakers, ["爱音"]);
  assert.equal(withDefault.report.silentLines, 0);
  assert.deepEqual(calls.map((c) => c.voice), ["高松灯", "default", "default"], "the unknown character used the default");

  const silent = await synthesizeStory({
    script, catalog, client, llm: null, logger, config: { ...base, defaultVoice: {} },
    voiceBook: new VoiceBook({ ...base, defaultVoice: {} }),
  });
  assert.equal(silent.size, 1);
  assert.equal(silent.report.silentLines, 2);
  assert.deepEqual(silent.report.silentSpeakers, ["爱音"]);
});

test("thought and ignoreLipSync beats send zero TTS HTTP requests and report intentional silence", async () => {
  const dir = tmpDir("ournotes-thought-tts-");
  const wavFile = path.join(dir, "spoken.wav");
  wav(wavFile);
  const wavBytes = fs.readFileSync(wavFile);
  let httpRequests = 0;
  const server = http.createServer((req, res) => {
    httpRequests++;
    res.writeHead(200, { "content-type": "audio/wav" });
    res.end(wavBytes);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    const config = {
      enabled: true, provider: "gpt-sovits", baseUrl, textLang: "ja", promptLang: "ja", mediaType: "wav",
      timeoutMs: 5000, concurrency: 1, retries: 0, translateForTts: false,
      voices: [{ name: "灯", refAudioPath: "/tomori.wav" }],
      defaultVoice: { refAudioPath: "/default.wav" },
    };
    const client = new GptSovitsClient(config, { logger: quietLogger() });
    client.setCacheDir(path.join(dir, "cache"));
    const voiceBook = new VoiceBook(config);
    const script = {
      language: "ja",
      cast: [{ id: "a", model: "m_tomori", name: "灯" }],
      beats: [
        { kind: "say", index: 0, speaker: "a", text: "こんにちは" },
        { kind: "say", index: 1, speaker: "a", text: "（本当は全部知っている）", thought: true },
        { kind: "say", index: 2, speaker: "a", text: "唇は閉じたまま", ignoreLipSync: true },
        { kind: "say", index: 3, speaker: "a", text: "声に出す独白", thought: true, ignoreLipSync: false },
        { kind: "say", index: 4, speaker: "a", text: "……", thought: true },
      ],
    };
    const catalog = { language: "ja", models: [{ id: "m_tomori", name: "高松灯" }] };
    const voices = await synthesizeStory({
      script, catalog, config, client, voiceBook, llm: null, logger: quietLogger(),
    });
    assert.equal(httpRequests, 2, "only normal spoken line and explicit ignoreLipSync:false override hit TTS HTTP");
    assert.deepEqual([...voices.keys()].sort(), [0, 3]);
    assert.equal(voices.report.voiced, 2);
    assert.equal(voices.report.thoughtSilentLines, 3);
    assert.deepEqual(voices.report.thoughtSilentSpeakers, ["灯"]);
    assert.equal(voices.report.silentLines, 0);
    assert.equal(voices.report.failedLines, 0);
    assert.equal(voices.report.nonJapaneseLines, 0);

    const disabled = await synthesizeStory({
      script, catalog, config: { ...config, enabled: false }, client, voiceBook, llm: null, logger: quietLogger(),
    });
    assert.equal(disabled.size, 0);
    assert.equal(disabled.report.thoughtSilentLines, 3);
    assert.equal(disabled.report.silentLines, 2, "non-thought lines still counted as silent when TTS is off");
    assert.equal(disabled.report.failedLines, 0);

    const compiled = {
      story: { parts: {} },
      episode: {
        commands: [
          { cmd: "Talk", AdvTextID: "custom_line_1", TargetName: "a", IgnoreLipSync: 1 },
          { cmd: "Talk", AdvTextID: "custom_line_0", TargetName: "a" },
          { cmd: "Talk", AdvTextID: "custom_line_2", TargetName: "a", IgnoreLipSync: 1 },
        ],
      },
    };
    const withManualClosedLip = new Map(voices);
    withManualClosedLip.set(2, voices.get(0));
    injectVoices({ compiled, voices: withManualClosedLip });
    assert.equal(compiled.episode.commands[0].VoiceIDs, undefined);
    assert.equal(compiled.episode.commands[2].Parameter1, undefined,
      "IgnoreLipSync row never gets forced airlipsync_voice even if a voice map entry is supplied");
    assert.equal(compiled.episode.commands[1].Parameter1, "airlipsync_voice");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("Irodori non-Japanese skip warning names llm.translateForTts (not tts.translateForTts)", async () => {
  const warns = [];
  const logger = { ...quietLogger(), warn: (m) => warns.push(String(m)) };
  let synthCalls = 0;
  const config = {
    enabled: true, provider: "irodori", textLang: "ja", retries: 0, concurrency: 1,
    translateForTts: false, defaultVoice: { refAudioPath: "/default.wav" },
  };
  const script = {
    language: "zh",
    cast: [{ id: "a", model: "m_a", name: "灯" }],
    beats: [{ kind: "say", index: 0, speaker: "a", text: "Hello world, English only" }],
  };
  const voices = await synthesizeStory({
    script, catalog: { language: "zh", models: [] }, config, client: { synthesize: async () => { synthCalls++; } },
    voiceBook: new VoiceBook(config), logger,
  });
  assert.equal(synthCalls, 0);
  assert.equal(voices.report.nonJapaneseLines, 1);
  const lineWarn = warns.find((w) => w.includes("has no Japanese text and is silent"));
  assert.ok(lineWarn, `expected per-line nonJapanese warn, got: ${JSON.stringify(warns)}`);
  assert.ok(lineWarn.includes("llm.translateForTts"), lineWarn);
  assert.ok(!lineWarn.includes("tts.translateForTts"), lineWarn);
});

test("a voice with GPT/SoVITS weights switches them through the server before TTS", async () => {
  const dir = tmpDir();
  const src = path.join(dir, "src.wav");
  wav(src);
  const bytes = fs.readFileSync(src);
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    if (String(url).includes("/set_")) return new Response('{"message":"success"}', { status: 200 });
    return new Response(bytes, { status: 200, headers: { "content-type": "audio/wav" } });
  };
  try {
    const client = new GptSovitsClient({
      enabled: true, baseUrl: "http://127.0.0.1:9880", textLang: "ja", promptLang: "ja", speedFactor: 1,
      topK: 5, topP: 1, temperature: 1, repetitionPenalty: 1.35, mediaType: "wav", timeoutMs: 5000,
    }, { logger: quietLogger() });
    client.setCacheDir(dir);
    const voice = { name: "tomori", refAudioPath: "/ref.wav", promptText: "hello", promptLang: "ja",
                    gptWeightsPath: "/g.ckpt", sovitsWeightsPath: "/s.pth", key: "tomori-weights" };
    await client.synthesize("こんにちは", voice);
    assert.deepEqual(calls.map((u) => u.split("/").pop().split("?")[0]),
                     ["set_gpt_weights", "set_sovits_weights", "tts"]);
    await client.synthesize("こんにちは", voice);
    assert.equal(calls.length, 3, "the cached line does not switch weights again");
  } finally {
    globalThis.fetch = realFetch;
  }
});

const irodoriDefaults = {
  model: "irodori-tts", responseFormat: "wav", numSteps: 40, cfgScaleText: 3, cfgScaleCaption: 3,
  cfgScaleSpeaker: 5, durationScale: 1, chunkingEnabled: true, chunkMinChars: 80, seed: -1,
  defaultLoraAdapter: "", defaultCaption: "", emotionLabels: [],
};

test("the Irodori client sends an OpenAI speech request with per-request voice settings", async () => {
  const dir = tmpDir();
  const src = path.join(dir, "src.wav");
  wav(src);
  const bytes = fs.readFileSync(src);
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    calls.push({ url: String(url), body: JSON.parse(opts.body) });
    return new Response(bytes, { status: 200, headers: { "content-type": "audio/wav" } });
  };
  try {
    const client = new IrodoriClient({
      enabled: true, provider: "irodori", baseUrl: "http://127.0.0.1:8088", speedFactor: 1, timeoutMs: 5000,
      irodori: irodoriDefaults,
    }, { logger: quietLogger() });
    client.setCacheDir(dir);
    const voice = {
      name: "晓山瑞希", refAudioPath: "/refs/main.wav", refAudioPaths: ["/refs/a.wav"], loraAdapter: "/lora/mizuki",
      caption: "明るく話している。", speed: 0.95, numSteps: 32, key: "mizuki",
    };
    const a = await client.synthesize("こんにちは", voice);
    assert.equal(a.sampleRate, 48000);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "http://127.0.0.1:8088/v1/audio/speech");
    // ref_wavs wins over ref_wav; the inference parameters live under `irodori`.
    assert.deepEqual(calls[0].body, {
      model: "irodori-tts", input: "こんにちは", response_format: "wav", speed: 0.95,
      irodori: {
        ref_wavs: ["/refs/a.wav"], lora_adapter: "/lora/mizuki", caption: "明るく話している。", num_steps: 32,
        cfg_scale_text: 3, cfg_scale_caption: 3, cfg_scale_speaker: 5, duration_scale: 1,
        chunking_enabled: true, chunk_min_chars: 80,
      },
    });
    const b = await client.synthesize("こんにちは", voice);
    assert.equal(b.file, a.file);
    assert.equal(calls.length, 1, "the second synthesis came from the cache");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("an Irodori emotion overrides caption and speed but keeps the character LoRA", () => {
  const book = new VoiceBook({
    voices: [{
      name: "晓山瑞希", refAudioPath: "/main.wav", loraAdapter: "/lora/mizuki", caption: "普通", speed: 1, numSteps: 40,
      emotions: [{ label: "开心", refAudioPath: "/happy.wav", caption: "嬉しそうに話している。", speed: 1.15 }],
    }],
    defaultVoice: {}, speedFactor: 1, provider: "irodori",
    irodori: { ...irodoriDefaults, emotionLabels: ["平静", "开心"] },
  });
  const happy = book.resolveFor("开心", ["瑞希"]);
  assert.equal(happy.refAudioPath, "/happy.wav");
  assert.equal(happy.caption, "嬉しそうに話している。");
  assert.equal(happy.speed, 1.15);
  assert.equal(happy.loraAdapter, "/lora/mizuki", "a field the emotion does not name keeps the character value");
  assert.deepEqual(book.labelsFor("瑞希"), ["开心", "平静"], "irodori.emotionLabels joins the label list");
});

test("the provider switch builds the matching client", () => {
  assert.ok(createTtsClient({ provider: "irodori", baseUrl: "http://127.0.0.1:8088" }) instanceof IrodoriClient);
  assert.ok(createTtsClient({ provider: "gpt-sovits", baseUrl: "http://127.0.0.1:9880" }) instanceof GptSovitsClient);
  assert.ok(createTtsClient({ baseUrl: "http://127.0.0.1:9880" }) instanceof GptSovitsClient,
    "the default provider stays GPT-SoVITS");
});

test("Irodori skips lines without Japanese text instead of reading them in the wrong language", async () => {
  const script = {
    language: "zh-Hans",
    cast: [{ id: "a", model: "m_mizuki", name: "瑞希" }],
    beats: [
      { kind: "say", index: 0, speaker: "a", text: "你好，今天过得怎么样？" },
      { kind: "say", index: 1, speaker: "a", text: "こんにちは、今日はどうだった？" },
    ],
  };
  const catalog = { language: "zh-Hans", models: [{ id: "m_mizuki", name: "晓山瑞希" }] };
  const client = { calls: [], async synthesize(text) {
    this.calls.push(text);
    return { file: `${text}.wav`, sampleRate: 48000, samples: 48000, channels: 1 };
  } };
  const config = {
    enabled: true, provider: "irodori", textLang: "ja", promptLang: "ja", concurrency: 2, retries: 0,
    translateForTts: false, voices: [{ name: "晓山瑞希", refAudioPath: "/ref.wav" }], defaultVoice: {},
  };
  const voices = await synthesizeStory({
    script, catalog, config, client, llm: null, logger: quietLogger(), voiceBook: new VoiceBook(config),
  });
  assert.deepEqual(client.calls, ["こんにちは、今日はどうだった？"], "the Chinese line was never sent");
  assert.equal(voices.size, 1);
  assert.equal(voices.report.nonJapaneseLines, 1);
  assert.deepEqual(voices.report.nonJapaneseSpeakers, ["瑞希"]);
  await assert.rejects(() => synthesizeStory({
    script, catalog, config: { ...config, required: true }, client, llm: null, logger: quietLogger(),
    voiceBook: new VoiceBook(config),
  }), /Irodori reads Japanese only/);
  assert.equal(isJapaneseSpeechText("……"), false, "punctuation-only lines count as non-Japanese");
  assert.equal(isJapaneseSpeechText("こんにちは"), true);
});

test("Irodori judges emotions only from labels that have an Irodori reference", async () => {
  const script = {
    language: "ja",
    cast: [{ id: "a", model: "m_mizuki", name: "瑞希" }],
    beats: [{ kind: "say", index: 0, speaker: "a", text: "こんにちは" }],
  };
  const catalog = { language: "ja", models: [{ id: "m_mizuki", name: "晓山瑞希" }] };
  const prompts = [];
  const llm = {
    available: true,
    async json(messages) {
      prompts.push(messages[0].content);
      return { content: JSON.stringify({ emotions: ["开心"] }) };
    },
  };
  const config = {
    enabled: true, provider: "irodori", textLang: "ja", promptLang: "ja", concurrency: 1, retries: 0,
    translateForTts: false, defaultVoice: {}, irodori: { ...irodoriDefaults, emotionLabels: ["开心"] },
    emotion: { enabled: true, labels: ["日常平静", "开心喜悦"], presets: [] },
    voices: [{ name: "晓山瑞希", refAudioPath: "/ref.wav",
               emotions: [{ label: "开心", refAudioPaths: ["/happy.wav"], caption: "明るい口調。" }] }],
  };
  const client = { async synthesize() {
    return { file: "x.wav", sampleRate: 48000, samples: 48000, channels: 1 };
  } };
  const voices = await synthesizeStory({
    script, catalog, config, client, llm, logger: quietLogger(), voiceBook: new VoiceBook(config),
  });
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /- 开心/);
  assert.doesNotMatch(prompts[0], /- 日常平静|- 开心喜悦/,
    "a label that resolves to no Irodori caption/reference is not offered to the judge");
  assert.equal(voices.size, 1);
});

test("Irodori accepts kanji-only Japanese lines but still skips untranslated Chinese", async () => {
  assert.equal(isJapaneseSpeechText("了解。"), true, "kanji-only Japanese is still Japanese");
  assert.equal(isJapaneseSpeechText("無理。"), true);
  const script = {
    language: "ja",
    cast: [{ id: "a", model: "m_mizuki", name: "瑞希" }],
    beats: [{ kind: "say", index: 0, speaker: "a", text: "了解。" }],
  };
  const catalog = { language: "ja", models: [{ id: "m_mizuki", name: "晓山瑞希" }] };
  const calls = [];
  const client = { async synthesize(text) {
    calls.push(text);
    return { file: `${text}.wav`, sampleRate: 48000, samples: 48000, channels: 1 };
  } };
  const config = {
    enabled: true, provider: "irodori", textLang: "ja", promptLang: "ja", concurrency: 1, retries: 0,
    translateForTts: false, voices: [{ name: "晓山瑞希", refAudioPath: "/ref.wav" }], defaultVoice: {},
  };
  const voices = await synthesizeStory({
    script, catalog, config, client, llm: null, logger: quietLogger(), voiceBook: new VoiceBook(config),
  });
  assert.deepEqual(calls, ["了解。"]);
  assert.equal(voices.size, 1);
  assert.equal(voices.report.nonJapaneseLines, 0);
});

test("TTS clients enforce timeout while reading a stalled response.arrayBuffer() body", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (_url, opts) => ({
    ok: true,
    status: 200,
    headers: new Headers({ "content-type": "audio/wav" }),
    arrayBuffer: () => new Promise((_, reject) => {
      opts.signal.addEventListener("abort", () => reject(opts.signal.reason || new Error("aborted")), { once: true });
    }),
  });
  try {
    const gsv = createTtsClient({
      enabled: true, provider: "gpt-sovits", baseUrl: "http://127.0.0.1:9880",
      textLang: "ja", promptLang: "ja", timeoutMs: 1000, retries: 0,
    }, { logger: quietLogger() });
    const irodori = createTtsClient({
      enabled: true, provider: "irodori", baseUrl: "http://127.0.0.1:8088",
      textLang: "ja", promptLang: "ja", timeoutMs: 1000, retries: 0,
    }, { logger: quietLogger() });
    const voice = { name: "灯", refAudioPath: "/ref.wav", promptText: "hi", promptLang: "ja", key: "tomori" };
    await assert.rejects(() => gsv.synthesize("こんにちは", voice), /timed out/);
    await assert.rejects(() => irodori.synthesize("こんにちは", voice), /timed out/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("smoothEmotions damps A-B-A single-beat timbre jitter while keeping genuine emotional peaks", () => {
  const lines = [
    { castId: "a", voiceName: "灯", speakerName: "灯", text: "……そうだね。" },
    { castId: "b", voiceName: "爱音", speakerName: "爱音", text: "うん！" },
    { castId: "a", voiceName: "灯", speakerName: "灯", text: "練習を続けよう。" },
    { castId: "a", voiceName: "灯", speakerName: "灯", text: "明日は大丈夫。" },
    { castId: "a", voiceName: "灯", speakerName: "灯", text: "えっ、本当に！？" },
    { castId: "a", voiceName: "灯", speakerName: "灯", text: "……よかった。" },
  ];
  const raw = ["日常平静", "开心喜悦", "开心喜悦", "日常平静", "焦急紧张", "低落犹豫"];
  const smoothed = smoothEmotions(lines, raw);
  // Line 2 ("練習を続けよう。") has no !/? and sits between two "日常平静" beats from speaker a -> smoothed.
  assert.equal(smoothed[2], "日常平静");
  // Line 4 ("えっ、本当に！？") has sharp !/? and line 5 transitions to another emotion -> preserved.
  assert.equal(smoothed[4], "焦急紧张");
  assert.equal(smoothed[5], "低落犹豫");
});

test("sanitizeIrodoriCaption strips speaker-identity/age/gender/timbre words and caps length", () => {
  assert.equal(
    sanitizeIrodoriCaption("若い女性の低い声で、少し照れながら早口で話している。"),
    "少し照れながら早口で話している。",
  );
  assert.equal(
    sanitizeIrodoriCaption("アニメ声の少女が、怯えたように震える口調で話す。"),
    "怯えたように震える口調で話す。",
  );
  assert.equal(
    sanitizeIrodoriCaption("幼い声で、元気いっぱいに笑っている。"),
    "元気いっぱいに笑っている。",
  );
  assert.equal(
    sanitizeIrodoriCaption("おばさんの声で、おじさんみたいに優しく話している。"),
    "みたいに優しく話している。",
  );
  assert.equal(sanitizeIrodoriCaption("若い女性"), "");
  assert.equal(sanitizeIrodoriCaption("声音低沉轻缓地", { requireKanaForCjk: true }), "");
  assert.equal(
    sanitizeIrodoriCaption("少し照れながら話している。", { requireKanaForCjk: true }),
    "少し照れながら話している。",
  );
  assert.equal(
    sanitizeIrodoriCaption("calm and warm delivery", { requireKanaForCjk: true }),
    "calm and warm delivery",
  );
  const longCap = "一、二、三、四、五、六。";
  assert.equal(sanitizeIrodoriCaption(longCap, { maxClauses: 4 }), "一、二、三、四、");
});

test("normalizeIrodoriSpeechText guards against non-verbal hallucinations/0ms drops and unsafe ASMR emojis", () => {
  // Non-verbal / bare punctuation / lone sokuon lines map to safe Japanese paralinguistic cues.
  assert.equal(normalizeIrodoriSpeechText("……っ", "驚いて息をのむ", "惊讶"), "😮 あっ……");
  assert.equal(normalizeIrodoriSpeechText("…………っ！！", "泣き出しそう", "伤心"), "😭 うっ……");
  assert.equal(normalizeIrodoriSpeechText("……！", "", ""), "😮 あっ……");
  assert.equal(normalizeIrodoriSpeechText("……", "ほっと溜息をつく", "安堵"), "😮‍💨 ふぅ……");
  assert.equal(normalizeIrodoriSpeechText("……", "息切れして走る", ""), "🌬️ はっ……");

  // Strips unsafe ASMR emojis and caps curated PJSK/Bandori-safe emojis to max 2 per line.
  assert.equal(
    normalizeIrodoriSpeechText("あははっ🥵🤭👅、それ本当？😮‍💨💋😆🥺"),
    "あははっ🤭、それ本当？😮‍💨",
  );
  // Untranslated Chinese text is NOT turned into Japanese.
  assert.equal(normalizeIrodoriSpeechText("你好，今天过得怎么样？"), "你好，今天过得怎么样？");
});

test("Irodori timbre-lock keeps base ref locked on normal lines and unlocks on specialScene with speaker KV scaling", () => {
  const config = {
    enabled: true, provider: "irodori", baseUrl: "http://127.0.0.1:8088", speedFactor: 1, timeoutMs: 5000,
    voices: [{
      name: "晓山瑞希",
      refAudioPath: "/refs/base.wav",
      refAudioPaths: ["/refs/base1.wav", "/refs/base2.wav"],
      loraAdapter: "/lora/mizuki",
      caption: "穏やかに話す。",
      emotions: [{ label: "伤心", refAudioPath: "/refs/sad.wav", refAudioPaths: ["/refs/sad1.wav"], caption: "悲しそうに話す。", speed: 0.88 }],
    }],
    irodori: {
      ...irodoriDefaults,
      speakerKvScale: 1.15,
      speakerKvMinT: 0.9,
      speakerKvMaxLayers: 12,
      timbreLockMode: "normal",
      specialSceneCfgScaleCaption: 3.6,
    },
  };
  const book = new VoiceBook(config);
  const client = new IrodoriClient(config, { logger: quietLogger() });

  // Normal line: base ref_wavs stays LOCKED, per-line caption sanitized, speed clamped to [0.92, 1.08].
  const normalVoice = book.resolveFor("伤心", ["瑞希"], {
    ttsCaption: "若い女性の声で、少し寂しそうに呟く。",
    ttsSpeed: 0.85,
    specialScene: false,
  });
  const normalBody = client.requestBody("ごめんね。", normalVoice);
  assert.deepEqual(normalBody.irodori.ref_wavs, ["/refs/base1.wav", "/refs/base2.wav"], "normal line locks base ref_wavs");
  assert.equal(normalBody.irodori.caption, "少し寂しそうに呟く。", "identity words stripped");
  assert.equal(normalBody.speed, 0.92, "normal line speed clamped to 0.92");
  assert.equal(normalBody.irodori.cfg_scale_caption, 3);
  assert.equal(normalBody.irodori.cfg_scale_speaker, 5);
  assert.equal(normalBody.irodori.speaker_kv_scale, 1.15);
  assert.equal(normalBody.irodori.speaker_kv_min_t, 0.9);
  assert.equal(normalBody.irodori.speaker_kv_max_layers, 12);

  // specialScene line: unlocks emotion ref_wavs, allows wider speed [0.85, 1.18], boosts cfg_scale_caption to 3.6 while keeping cfg_scale_speaker >= 4.5.
  const specialVoice = book.resolveFor("伤心", ["瑞希"], {
    ttsCaption: "涙声で必死に叫ぶ。",
    ttsSpeed: 0.86,
    specialScene: true,
  });
  const specialBody = client.requestBody("😭 どうしてもダメなんだ……！！", specialVoice);
  assert.deepEqual(specialBody.irodori.ref_wavs, ["/refs/sad1.wav"], "specialScene unlocks emotion ref_wavs");
  assert.equal(specialBody.speed, 0.86, "specialScene allows speed down to 0.85");
  assert.equal(specialBody.irodori.cfg_scale_caption, 3.6, "specialScene boosts cfg_scale_caption");
  assert.ok(specialBody.irodori.cfg_scale_speaker >= 4.5, "cfg_scale_speaker stays >= 4.5");

  // Direct IrodoriClient.requestBody calls guard bare sokuon and unsafe ASMR emojis even outside synthesizeStory.
  const gaspBody = client.requestBody("……っ", specialVoice);
  assert.equal(gaspBody.input, "😭 うっ……", "direct requestBody guards bare sokuon");
  const emojiBody = client.requestBody("あははっ🥵💋🤭、本当？", normalVoice);
  assert.equal(emojiBody.input, "あははっ🤭、本当？", "direct requestBody strips unsafe ASMR emojis");
});

test("Irodori emotion judge accepts single-clip entry.refAudioPath without caption (line 581 bugfix)", async () => {
  const script = {
    language: "ja",
    cast: [{ id: "a", model: "m_mizuki", name: "瑞希" }],
    beats: [{ kind: "say", index: 0, speaker: "a", text: "こんにちは" }],
  };
  const catalog = { language: "ja", models: [{ id: "m_mizuki", name: "晓山瑞希" }] };
  const prompts = [];
  const llm = {
    available: true,
    async json(messages) {
      prompts.push(messages[0].content);
      return { content: JSON.stringify({ emotions: ["伤心"] }) };
    },
  };
  const config = {
    enabled: true, provider: "irodori", textLang: "ja", promptLang: "ja", concurrency: 1, retries: 0,
    translateForTts: false, defaultVoice: {}, irodori: { ...irodoriDefaults, emotionLabels: ["伤心"] },
    emotion: { enabled: true, labels: ["日常平静"], presets: [] },
    voices: [{
      name: "晓山瑞希", refAudioPath: "/ref.wav",
      // Singular refAudioPath with NO caption and NO refAudioPaths array
      emotions: [{ label: "伤心", refAudioPath: "/sad.wav" }],
    }],
  };
  const client = { async synthesize() {
    return { file: "x.wav", sampleRate: 48000, samples: 48000, channels: 1 };
  } };
  const voices = await synthesizeStory({
    script, catalog, config, client, llm, logger: quietLogger(), voiceBook: new VoiceBook(config),
  });
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /- 伤心/, "single-clip entry.refAudioPath must be offered to emotion judge");
  assert.equal(voices.size, 1);
});

test("synthesizeStory uses beat-level Harness voice direction and context-aware translateLines", async () => {
  const script = {
    language: "zh-Hans",
    cast: [{ id: "a", model: "m_mizuki", name: "瑞希" }],
    beats: [
      {
        kind: "say", index: 0, speaker: "a", text: "……对不起。",
        emotion: "伤心", ttsCaption: "声が震えて弱々しく話す。", ttsSpeed: 0.93, specialScene: false,
      },
      {
        kind: "say", index: 1, speaker: "a", text: "……っ",
        emotion: "伤心", ttsText: "……っ", ttsCaption: "泣きそう。", specialScene: true,
      },
    ],
  };
  const catalog = { language: "zh-Hans", models: [{ id: "m_mizuki", name: "晓山瑞希" }] };
  const llmCalls = [];
  const llm = {
    available: true,
    async json(messages, opts) {
      llmCalls.push({ label: opts?.label, system: messages[0].content, user: messages[1].content });
      return { content: JSON.stringify(["🥺 ……ごめんね。"]) };
    },
  };
  const synthCalls = [];
  const client = {
    async synthesize(text, voice) {
      synthCalls.push({ text, voice });
      return { file: `${synthCalls.length}.wav`, sampleRate: 48000, samples: 48000, channels: 1 };
    },
  };
  const config = {
    enabled: true, provider: "irodori", textLang: "ja", promptLang: "ja", concurrency: 1, retries: 0,
    translateForTts: true, defaultVoice: {},
    emotion: { enabled: true, labels: ["平静", "伤心"], presets: [] },
    irodori: { ...irodoriDefaults, timbreLockMode: "normal" },
    voices: [{
      name: "晓山瑞希", refAudioPath: "/base.wav",
      emotions: [{ label: "伤心", refAudioPath: "/sad.wav" }],
    }],
  };
  const voices = await synthesizeStory({
    script, catalog, config, client, llm, logger: quietLogger(), voiceBook: new VoiceBook(config),
    personas: [{ name: "晓山瑞希", summary: "温柔俏皮，内心敏感" }],
  });
  // Only translateLines was called (NOT judgeEmotions, because beat-level emotion/ttsCaption exist),
  // and only beat 0 was translated (beat 1 already had ttsText).
  assert.equal(llmCalls.length, 1);
  assert.equal(llmCalls[0].label, "tts-translate");
  assert.match(llmCalls[0].user, /瑞希/);
  assert.match(llmCalls[0].user, /emotion=伤心/);
  assert.match(llmCalls[0].user, /direction=声が震えて弱々しく話す。/);
  assert.match(llmCalls[0].user, /persona=温柔俏皮/);
  assert.match(llmCalls[0].system, /Irodori-TTS/);

  assert.equal(voices.size, 2);
  assert.equal(synthCalls[0].text, "🥺 ……ごめんね。");
  assert.equal(synthCalls[0].voice.refAudioPath, "/base.wav", "normal line locks base ref");
  assert.equal(synthCalls[0].voice.caption, "声が震えて弱々しく話す。");
  assert.equal(synthCalls[0].voice.speed, 0.93);
  assert.equal(synthCalls[1].text, "😭 うっ……", "non-verbal ……っ normalized to 😭 うっ……");
  assert.equal(synthCalls[1].voice.refAudioPath, "/sad.wav", "specialScene unlocks emotion ref");

  // Direct test of translateLines fallback on invalid LLM output
  const fallback = await translateLines({
    llm: { available: true, async json() { return { content: "not json" }; } },
    texts: ["你好"], from: "zh", to: "ja", logger: quietLogger(),
  });
  assert.deepEqual(fallback, ["你好"]);

  // translateLines injects pairwiseAddress (JP honorifics) and official JP voice exemplars when provided
  let capturedSys = "";
  const grounded = await translateLines({
    llm: {
      available: true,
      async json(messages) {
        capturedSys = messages[0].content;
        return { content: JSON.stringify(["燈ちゃん、帰ろう。"]) };
      },
    },
    texts: ["小灯，我们回去吧。"],
    lines: [{ speakerName: "爽世", emotion: "温柔" }],
    from: "zh",
    to: "ja",
    provider: "irodori",
    pairwiseAddress: [{ from: "soyo", to: "tomori", zh: "小灯", ja: "燈ちゃん" }],
    jpExemplars: ["[雨夜 | 爽世, 燈]\n爽世: 燈ちゃん、無理しないでね。"],
    logger: quietLogger(),
  });
  assert.deepEqual(grounded, ["燈ちゃん、帰ろう。"]);
  assert.match(capturedSys, /soyo -> tomori: 燈ちゃん/);
  assert.match(capturedSys, /無理しないでね/);
});

test("alignScriptTtsEmotionsAndCaptions replaces conflicting captions with kana-bearing Japanese and drops Chinese-only ones", () => {
  const happyText = "太好啦，今天真的特别开心！";
  const teaseText = "刚才其实是开玩笑的啦，反应好可爱。";
  const angryText = "闭嘴！别再拿我开玩笑了！";
  const sadText = "好难过……眼泪根本停不下来。";
  const tHappy = classifyLineTone(happyText), tTease = classifyLineTone(teaseText);
  const tAngry = classifyLineTone(angryText), tSad = classifyLineTone(sadText);
  assert.ok(!tHappy.sad && !tHappy.angry && (tHappy.isPositive || tHappy.happy));
  assert.ok(tTease.lightTease && !tTease.sad && !tTease.angry);
  assert.ok(tAngry.angry && !tAngry.sad);
  assert.ok(tSad.sad && !tSad.angry);

  const doc = {
    beats: [
      // Happy beat with kana-bearing negative caption containing 怒 -> conflict branch -> 自然で柔らかく.
      { say: "a", text: happyText, emotion: "开心", ttsCaption: "少し怒りながら、抑え気味に話している。" },
      // Teasing beat -> 軽快で、少し茶化すように.
      { say: "a", text: teaseText, emotion: "开心", ttsCaption: "声が震えて怒り気味" },
      // Angry beat with happy Japanese caption -> やや速めのテンポで.
      { say: "b", text: angryText, emotion: "生气", ttsCaption: "楽しそうに笑いながら" },
      // Sad beat with happy Japanese caption -> 低めの声で、ゆっくり.
      { say: "b", text: sadText, emotion: "悲伤", ttsCaption: "明るく朗らかな口調" },
      // Pure Chinese caption has no kana -> cleared entirely (deleted) so fallbackCaption takes over.
      { say: "a", text: happyText, emotion: "开心", ttsCaption: "声音低沉轻缓地" },
      // Pure Japanese kanji+kana caption 静かに is preserved as-is.
      { say: "b", text: "静かに聞いて。", emotion: "平静", ttsCaption: "静かに" },
      // Pure English caption without Han characters is preserved as-is.
      { say: "b", text: "Okay.", emotion: "平静", ttsCaption: "calm and warm delivery" },
    ],
  };
  alignScriptTtsEmotionsAndCaptions(doc);
  const hasKanaStrict = (s) => /[ぁ-んァ-ヶ]/u.test(s);
  assert.equal(doc.beats[0].ttsCaption, "自然で柔らかく");
  assert.equal(doc.beats[1].ttsCaption, "軽快で、少し茶化すように");
  assert.equal(doc.beats[2].ttsCaption, "やや速めのテンポで");
  assert.equal(doc.beats[3].ttsCaption, "低めの声で、ゆっくり");
  for (const i of [0, 1, 2, 3]) {
    const cap = doc.beats[i].ttsCaption;
    assert.ok(hasKanaStrict(cap), `caption ${cap} contains Japanese kana`);
    assert.ok(!(/[\p{Script=Han}]/u.test(cap) && !hasKanaStrict(cap)), "never Han-without-kana");
  }
  assert.equal(doc.beats[4].ttsCaption, undefined, "Chinese-only caption removed rather than rewritten to Chinese");
  assert.equal(doc.beats[5].ttsCaption, "静かに");
  assert.equal(doc.beats[6].ttsCaption, "calm and warm delivery");

  // When a Chinese-only line caption is cleared, VoiceBook falls back to Japanese fallbackCaption with kana.
  const book = new VoiceBook({
    provider: "irodori", irodori: { ...irodoriDefaults, timbreLockMode: "normal", defaultCaption: "自然な口調。" },
    voices: [{ name: "瑞希", refAudioPath: "/ref.wav", caption: "柔らかく話す。" }],
  });
  const resolved = book.resolveFor("平静", ["瑞希"], { ttsCaption: doc.beats[4].ttsCaption || "" });
  assert.equal(resolved.caption, "柔らかく話す。");
  assert.ok(hasKanaStrict(resolved.caption));
});

test("IrodoriClient HTTP send omits non-Japanese captions, falls back to kana fallbackCaption, and keeps 静かに / English", async (t) => {
  const dir = tmpDir("ournotes-irodori-http-");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const wavFile = path.join(dir, "ok.wav");
  wav(wavFile);
  const wavBuf = fs.readFileSync(wavFile);
  const received = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      received.push(JSON.parse(body));
      res.writeHead(200, { "content-type": "audio/wav" });
      res.end(wavBuf);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const makeConfig = (extra = {}) => ({
    enabled: true, provider: "irodori", baseUrl, textLang: "ja", promptLang: "ja",
    concurrency: 1, retries: 0, translateForTts: false, timeoutMs: 5000,
    defaultVoice: { refAudioPath: "/ref.wav" },
    voices: [{ name: "瑞希", refAudioPath: "/ref.wav", caption: "柔らかく話す。" }],
    ...extra,
    irodori: { ...irodoriDefaults, timbreLockMode: "normal", defaultCaption: "", ...(extra.irodori || {}) },
  });
  const catalog = { language: "ja", models: [{ id: "m_a", name: "瑞希" }] };
  const scriptWithCaption = (ttsCaption) => ({
    language: "ja", cast: [{ id: "a", model: "m_a", name: "瑞希" }],
    beats: [{ kind: "say", index: 0, speaker: "a", text: "静かに聞いて。", ttsCaption }],
  });

  // 1. End-to-end synthesizeStory with handwritten Chinese line ttsCaption -> fallbackCaption (kana Japanese).
  const cfg1 = makeConfig();
  const client1 = new IrodoriClient(cfg1, { logger: quietLogger() });
  client1.setCacheDir(path.join(dir, "cache1"));
  const res1 = await synthesizeStory({
    script: scriptWithCaption("压低声音、轻轻地说"), catalog, config: cfg1, client: client1,
    logger: quietLogger(), voiceBook: new VoiceBook(cfg1),
  });
  assert.equal(res1.size, 1);
  assert.equal(received.length, 1);
  assert.equal(received[0].irodori.caption, "柔らかく話す。", "Chinese line caption replaced by Japanese fallbackCaption");

  // 2. Both line ttsCaption and fallback voice.caption/defaultCaption are Chinese -> caption field omitted on wire.
  const cfg2 = makeConfig({
    voices: [{ name: "瑞希", refAudioPath: "/ref.wav", caption: "声音低沉" }],
    irodori: { defaultCaption: "语速略紧地" },
  });
  const client2 = new IrodoriClient(cfg2, { logger: quietLogger() });
  client2.setCacheDir(path.join(dir, "cache2"));
  const res2 = await synthesizeStory({
    script: scriptWithCaption("压低声音、轻轻地说"), catalog, config: cfg2, client: client2,
    logger: quietLogger(), voiceBook: new VoiceBook(cfg2),
  });
  assert.equal(res2.size, 1);
  assert.equal(received.length, 2);
  assert.ok(received[1].irodori, "irodori object still carries ref_wav etc.");
  assert.equal("caption" in received[1].irodori, false, "caption key omitted from HTTP JSON when all candidates filtered");

  // 3. Direct requestBody call (bypassing VoiceBook) also strips Chinese caption and omits caption key.
  const directBody = client1.requestBody("静かに聞いて。", {
    refAudioPath: "/ref.wav", baseRefAudioPath: "/ref.wav", caption: "压低声音、轻轻地说", specialScene: false, speed: 1,
  });
  assert.equal("caption" in (directBody.irodori || {}), false);

  // 4. Japanese 静かに and English caption without Han are preserved end-to-end.
  for (const cap of ["静かに", "calm and warm delivery"]) {
    const c = new IrodoriClient(cfg1, { logger: quietLogger() });
    c.setCacheDir(path.join(dir, `cache-${Buffer.from(cap).toString("hex").slice(0, 8)}`));
    await c.synthesize("静かに聞いて。", new VoiceBook(cfg1).resolveFor("平静", ["瑞希"], { ttsCaption: cap }));
  }
  assert.equal(received[2].irodori.caption, "静かに");
  assert.equal(received[3].irodori.caption, "calm and warm delivery");
});
