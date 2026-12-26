import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { composeWithVoices } from "../render/compile.js";
import { computeVoiceLipSyncTracks } from "../render/lipSyncTracks.js";
import { StoryCatalog } from "../story/catalog.js";
import { VoiceBook, synthesizeStory } from "../tts/tts.js";
import { parseScript } from "../../scripts/lib/story-author/script.js";
import { quietLogger, sineWav, tmpDir } from "./helpers.mjs";

const MODEL_KEY = "Character/Live2D/g/m_a/model/m_a";

const BASE = {
  language: "en", languages: ["en"],
  stages: [{ id: "garden", key: "st/garden", caption: "Garden" }],
  music: [{ cue: "sound_bgm_adv_quiet", label: "Quiet", sound: 11, sheet: "sound_bgm_adv_quiet" }],
  sounds: [{ cue: "sound_se_adv_door_knock", label: "Door Knock", sound: 12, sheet: "sound_se_adv_door_knock" }],
  story: { format: 1, advId: 9, episode: "episode.json", parts: {
    scene: "storyscenes/default.json", ui: { en: "storyui/en.json" }, fonts: { en: "storyfonts/9_en.json" },
    models: { [MODEL_KEY]: "models/m_a.json" }, assets: { "Adv/Stage/st/garden": "storyassets/garden.json" },
    sounds: { sound_bgm_adv_quiet: "cuesheets/quiet.json", sound_se_adv_door_knock: "cuesheets/se.json" },
  } },
  episode: {
    advId: 9, commands: [{ i: 0, cmd: "Stage", TargetAssetName: "st/garden" }], text: {},
    sounds: { 11: { _soundCueSheetID: 5, _cueName: "sound_bgm_adv_quiet" },
              12: { _soundCueSheetID: 6, _cueName: "sound_se_adv_door_knock" } },
    cuesheets: { 5: { _cueSheetName: "sound_bgm_adv_quiet" }, 6: { _cueSheetName: "sound_se_adv_door_knock" } },
  },
};

const ACTIONS = { motions: ["mtn_idle01_C", "mtn_smile01_C"], expressions: ["exp_idle01", "exp_smile01"],
                  defaultMotion: "mtn_idle01_C", defaultExpression: "exp_idle01" };

const makeCatalog = () => {
  const cat = new StoryCatalog({ dir: tmpDir("ournotes-compose-"), logger: quietLogger() });
  cat._catalog = {
    manifest: "stories/9.json", language: "en", languages: ["en"],
    stages: BASE.stages, music: BASE.music.map((m) => ({ cue: m.cue, label: m.label })),
    sounds: BASE.sounds.map((s) => ({ cue: s.cue, label: s.label })),
    models: [{ id: "m_a", name: "Ann", character: "ann", group: "g", motions: ACTIONS.motions,
               expressions: ACTIONS.expressions, defaultMotion: ACTIONS.defaultMotion,
               defaultExpression: ACTIONS.defaultExpression, actionsKnown: true }],
  };
  cat.catalog = async () => cat._catalog;
  cat.site = {
    base: () => BASE,
    models: () => [{ id: "m_a", key: MODEL_KEY }],
    model: () => ({ actions: ACTIONS }),
    compose: async (base, compiled) => ({ manifest: { schema: "nnnotes.product/1", files: {}, parts: compiled.story.parts },
                                          assets: new Map() }),
  };
  return cat;
};

test("composeWithVoices compiles the raw script and attaches the TTS sound product", async () => {
  const dir = tmpDir();
  const wav = path.join(dir, "line.wav");
  sineWav(wav, { seconds: 1 });
  const voices = new Map([[1, { file: wav, sampleRate: 48000, samples: 48000, channels: 1, cueName: "tts_line_1" }]]);
  const script = {
    format: "ournotes.story-script/1", base: "stories/9.json", language: "en", title: "T",
    cast: { a: { model: "m_a", name: "Ann" } },
    beats: [
      { scene: "garden", music: "sound_bgm_adv_quiet", positions: { a: "center" } },
      { say: "a", text: "Hello.", motion: "mtn_smile01" },
      { narrate: "The garden is quiet." },
    ],
  };
  const result = await composeWithVoices({ catalog: makeCatalog(), script, voices, language: "en", font: "sans-serif" });
  assert.deepEqual(result.errors, undefined);
  assert.equal(result.manifest.parts.sounds.ournotes_tts, "cuesheets/ournotes_tts.json");
  assert.ok(result.assets.has("cuesheets/ournotes_tts.json"));
  const talk = result.compiled.episode.commands.find((c) => c.cmd === "Talk" && c.AdvTextID === "custom_line_1");
  assert.deepEqual(talk.VoiceIDs, [900001]);
  assert.equal(talk.Parameter1, "airlipsync_voice");
  assert.equal(result.compiled.episode.sounds[900001]._category, 2);
});

test("composeWithVoices compiles SE rows and attaches their sound parts", async () => {
  const script = {
    format: "ournotes.story-script/1", base: "stories/9.json", language: "en", title: "T",
    cast: { a: { model: "m_a", name: "Ann" } },
    beats: [
      { scene: "garden", positions: { a: "center" } },
      { say: "a", text: "Hello.", se: "sound_se_adv_door_knock", seDuration: 0.7, seDelay: 0.2 },
    ],
  };
  const result = await composeWithVoices({ catalog: makeCatalog(), script, voices: new Map(), language: "en",
                                           font: "sans-serif" });
  assert.deepEqual(result.errors, undefined);
  const se = result.compiled.episode.commands.find((c) => c.cmd === "Se");
  assert.equal(se.SeID, 12);
  assert.equal(se.Duration, 0.7);
  assert.equal(se.DelaySeconds, 0.2);
  assert.deepEqual(result.compiled.episode.sounds[se.SeID], BASE.episode.sounds[12]);
  assert.ok(result.compiled.episode.cuesheets[6]);
  assert.equal(result.compiled.story.parts.sounds.sound_se_adv_door_knock, BASE.story.parts.sounds.sound_se_adv_door_knock);
});

test("composeWithVoices leaves thought and ignoreLipSync beats without VoiceIDs or airlipsync_voice", async () => {
  const dir = tmpDir("ournotes-compose-thought-");
  const wav = path.join(dir, "spoken.wav");
  sineWav(wav, { seconds: 0.5 });
  const rawScript = {
    format: "ournotes.story-script/1", base: "stories/9.json", language: "en", title: "Thoughts",
    cast: { a: { model: "m_a", name: "Ann" } },
    beats: [
      { scene: "garden", positions: { a: "center" } },
      { say: "a", text: "Hello out loud." },
      { say: "a", text: "(I knew it all along.)", thought: true },
      { say: "a", text: "Lips stay closed.", ignoreLipSync: true },
    ],
  };
  const parsed = parseScript(rawScript);
  assert.deepEqual(parsed.errors, []);
  const catalog = { language: "en", models: [{ id: "m_a", name: "Ann" }] };
  const ttsConfig = {
    enabled: true, provider: "gpt-sovits", textLang: "en", translateForTts: false, retries: 0, concurrency: 1,
    defaultVoice: { refAudioPath: "/default.wav" },
  };
  let calls = 0;
  const client = { synthesize: async () => {
    calls++;
    return { file: wav, sampleRate: 48000, samples: 24000, channels: 1 };
  } };
  const voices = await synthesizeStory({
    script: parsed.script, catalog, config: ttsConfig, client, voiceBook: new VoiceBook(ttsConfig), logger: quietLogger(),
  });
  assert.equal(calls, 1);
  assert.deepEqual([...voices.keys()], [1]);
  assert.equal(voices.report.thoughtSilentLines, 2);
  assert.equal(voices.report.failedLines, 0);

  const result = await composeWithVoices({ catalog: makeCatalog(), script: rawScript, voices, language: "en",
                                           font: "sans-serif" });
  assert.deepEqual(result.errors, undefined);
  const talks = result.compiled.episode.commands.filter((c) => c.cmd === "Talk");
  const byTextId = (id) => talks.find((c) => c.AdvTextID === id);
  assert.deepEqual(byTextId("custom_line_1").VoiceIDs, [900001]);
  assert.equal(byTextId("custom_line_1").Parameter1, "airlipsync_voice");
  assert.equal(byTextId("custom_line_1").IgnoreLipSync, undefined);
  for (const id of ["custom_line_2", "custom_line_3"]) {
    assert.equal(byTextId(id).IgnoreLipSync, 1, `${id} keeps mouth closed`);
    assert.equal(byTextId(id).VoiceIDs, undefined, `${id} has no VoiceIDs`);
    assert.notEqual(byTextId(id).Parameter1, "airlipsync_voice", `${id} has no forced airlipsync_voice`);
  }
});

test("composeWithVoices omits airlipsync_voice for voiced rows with precomputed tracks, keeps opt-in and fallback", async () => {
  const dir = tmpDir("ournotes-compose-liptrack-");
  const wav = path.join(dir, "spoken.wav");
  sineWav(wav, { seconds: 1.5, sampleRate: 48000 });
  const voices = new Map([
    [1, { file: wav, sampleRate: 48000, samples: 72000, channels: 1, cueName: "tts_line_1" }],
    [3, { file: wav, sampleRate: 48000, samples: 72000, channels: 1, cueName: "tts_line_3" }],
  ]);
  // Only beat 1 gets a precomputed track (computed with real Rust computeLipSync via computeVoiceLipSyncTracks).
  const tracks = await computeVoiceLipSyncTracks(new Map([[1, voices.get(1)]]));
  assert.equal(tracks.size, 1);
  const rawScript = {
    format: "ournotes.story-script/1", base: "stories/9.json", language: "en", title: "T",
    cast: { a: { model: "m_a", name: "Ann" } },
    beats: [
      { scene: "garden", positions: { a: "center" } },
      { say: "a", text: "Tracked spoken line." },
      { say: "a", text: "(thought stays silent)", thought: true },
      { say: "a", text: "Untracked spoken line." },
    ],
  };
  const findTalks = (r) => Object.fromEntries(r.compiled.episode.commands.filter((c) => c.cmd === "Talk")
    .map((c) => [c.AdvTextID, c]));

  const result = await composeWithVoices({
    catalog: makeCatalog(), script: rawScript, voices, language: "en", font: "sans-serif", lipSyncTracks: tracks,
  });
  assert.deepEqual(result.errors, undefined);
  const talks = findTalks(result);
  assert.deepEqual(talks.custom_line_1.VoiceIDs, [900001]);
  assert.equal(talks.custom_line_1.Parameter1, undefined, "tracked voiced line has no forced airlipsync_voice");
  assert.notEqual(talks.custom_line_1.Parameter1, "airlipsync_voice");
  assert.equal(talks.custom_line_2.IgnoreLipSync, 1);
  assert.equal(talks.custom_line_2.VoiceIDs, undefined);
  assert.notEqual(talks.custom_line_2.Parameter1, "airlipsync_voice");
  assert.equal(talks.custom_line_3.Parameter1, "airlipsync_voice", "voiced row without track keeps pseudo fallback");

  const forced = await composeWithVoices({
    catalog: makeCatalog(), script: rawScript, voices, language: "en", font: "sans-serif",
    lipSyncTracks: tracks, forceAirLipSync: true,
  });
  const forcedTalks = findTalks(forced);
  assert.equal(forcedTalks.custom_line_1.Parameter1, "airlipsync_voice", "explicit forceAirLipSync opt-in still works");
  assert.notEqual(forcedTalks.custom_line_2.Parameter1, "airlipsync_voice", "IgnoreLipSync never forced even on opt-in");
});

test("composeWithVoices without voices leaves the story untouched", async () => {
  const script = {
    format: "ournotes.story-script/1", base: "stories/9.json", language: "en", title: "T",
    cast: { a: { model: "m_a", name: "Ann" } },
    beats: [{ scene: "garden", positions: { a: "center" } }, { say: "a", text: "Hi." }],
  };
  const result = await composeWithVoices({ catalog: makeCatalog(), script, voices: new Map(), language: "en",
                                           font: "sans-serif" });
  assert.equal(result.manifest.parts.sounds.ournotes_tts, undefined);
  assert.deepEqual(result.compiled.episode.sounds, {});
  assert.deepEqual(result.compiled.episode.cuesheets, {});
});
