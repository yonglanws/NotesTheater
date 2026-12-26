import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { loadConfig } from "../config.js";
import * as v5 from "../tts/irodoriV5.js";
import * as ttsMod from "../tts/tts.js";
import * as control from "../tts/irodoriControl.js";
import * as voicesMod from "../tts/voices.js";
import * as ttsTextMod from "../ai/ttsText.js";
import * as staged from "../ai/staged.js";
import { quietLogger, sineWav, tmpDir } from "./helpers.mjs";

const EMOJI_ANY_RE =
  /(?:\p{Extended_Pictographic}|\p{Emoji_Presentation}|\p{Regional_Indicator}|[\u{1F3FB}-\u{1F3FF}\u{E0020}-\u{E007F}\u2669-\u266C]|\uFE0F|\u20E3|\u200D)/u;

const assertNoV5Emoji = (s) => {
  assert.equal(EMOJI_ANY_RE.test(s), false, `unexpected emoji/music symbol in ${s}`);
};

const assertWellNestedScoped = (s) => {
  const re = /<\s*(\/?)\s*([a-zA-Z]+)\s*>/g;
  const stack = [];
  let m;
  while ((m = re.exec(s)) !== null) {
    const name = m[2].toLowerCase();
    assert.ok(v5.SAFE_SCOPED_V5_TAGS.includes(name), `non-whitelisted tag ${name}`);
    if (!m[1]) stack.push(name);
    else {
      assert.equal(stack.pop(), name, `crossing/unbalanced </${name}> in ${s}`);
    }
  }
  assert.equal(stack.length, 0, `unclosed scoped tags in ${s}: ${stack.join(",")}`);
};

const countOccurrences = (haystack, needle) =>
  haystack.toLowerCase().split(needle.toLowerCase()).length - 1;

const spokenOnly = (s) => s.replace(/\[[^\]]*\]/g, "").replace(/<\/?[^>]+>/g, "").trim();

// Conservative estimator required for style_caption: CJK 1 token, ASCII max(chars/3.5, words*1.3).
const estimateTokens = (s) => {
  const cjk = (s.match(/[぀-ヿ㐀-鿿]/g) || []).length;
  const ascii = s.replace(/[぀-ヿ㐀-鿿]/g, " ");
  const chars = ascii.replace(/\s+/g, "").length;
  const words = ascii.split(/\s+/).filter((w) => /[a-zA-Z0-9]/.test(w)).length;
  return cjk + Math.max(chars / 3.5, words * 1.3);
};

// Verified tier-1 descriptors from upstream docs/tags.csv.
const TIER1_DESCRIPTORS = new Set([
  "calm", "composed", "irritated", "firm", "nervous", "anxious", "worried", "smug",
  "playful", "confused", "hurt", "quiet", "relieved", "indignant", "furious", "shouting",
  "exasperated", "tense", "urgent", "panicked", "determined", "serious", "gentle", "warm",
  "tender", "breathy", "soft", "dejected", "weary", "tearful", "trembling", "excited",
  "energetic", "cheerful", "curious", "animated", "surprised", "startled", "shy", "hesitant",
  "flustered", "stammering", "defensive", "hushed", "fearful", "teasing", "reassuring",
]);

test("P0-4 v5 input strips ALL emoji, ZWJ, VS16, tag chars, regional indicators and music notes", () => {
  const dirty =
    "🎵おはよう😊、🙂‍↔️ 聴いて♪♫♬ 👍🏽🇯🇵❤️#️⃣ 🏳️‍🌈\u{E0067}\u{E007F}！？…ー〜・ #12 * 3時";
  const out = v5.sanitizeV5TaggedText(dirty, { emotion: "平静", ensureLeadingTag: false });
  assertNoV5Emoji(out);
  assert.equal(out.includes("\u200D"), false, "no ZWJ left behind");
  assert.equal(/ {2,}/.test(out), false, `no double spaces left: ${JSON.stringify(out)}`);
  for (const keep of ["おはよう", "聴いて", "！？", "…", "ー", "〜", "・", "#12", "*", "3時"]) {
    assert.ok(out.includes(keep), `kept ${keep} in ${out}`);
  }

  // Emoji inside brackets is stripped before tag validation so the tag itself survives.
  assert.equal(
    v5.sanitizeV5TaggedText("[cheerful 🎵] うれしい！", { ensureLeadingTag: false }),
    "[cheerful] うれしい！",
  );

  // Emoji-only lines are non-verbal and map to a tagged vocal cue with zero emoji.
  for (const pureEmoji of ["🎵", "♪", "😀🎶♪", "🎵✨"]) {
    assert.equal(v5.isNonVerbalV5Input(pureEmoji), true, pureEmoji);
    const body = new ttsMod.IrodoriClient({
      irodori: { variant: "v5-mf", timbreLockMode: "off" },
    }).requestBody(pureEmoji, { refAudioPath: "/ref.wav" });
    assertNoV5Emoji(body.input);
    assert.match(body.input, /^\[[^\]]+\](?:\[[^\]]+\])? .+……$/u, body.input);
  }

  // Both MF and RF HTTP payloads are emoji-free while v4 keeps its curated emoji palette.
  for (const variant of ["v5-mf", "v5-rf"]) {
    const body = new ttsMod.IrodoriClient({
      irodori: { variant, timbreLockMode: "off" },
    }).requestBody("[CALM, Composed] 聴いて♪ 🎵 一緒に歌おう！😊", { refAudioPath: "/ref.wav" });
    assertNoV5Emoji(body.input);
    assert.ok(body.input.includes("聴いて"), body.input);
    assert.ok(body.input.includes("一緒に歌おう！"), body.input);
  }
  const v4Body = new ttsMod.IrodoriClient({
    irodori: { variant: "v4", timbreLockMode: "off" },
  }).requestBody("聴いて🎵", { refAudioPath: "/ref.wav" });
  assert.ok(v4Body.input.includes("🎵"), "v4 curated emoji behavior unchanged");
});

test("P1-6 fallback and emotion tags are tier-1, never natural/scared/downcast/bare sad", () => {
  assert.equal(v5.defaultV5TagForEmotion(""), "[calm, composed]");
  assert.equal(v5.defaultV5TagForEmotion("平静"), "[calm, composed]");
  assert.equal(v5.defaultV5TagForEmotion("unknown-label"), "[calm, composed]");

  for (const key of Object.keys(v5.EMOTION_DEFAULT_V5_TAGS)) {
    const tag = v5.defaultV5TagForEmotion(key);
    assert.match(tag, /^\[[a-z, ]+\]$/, `${key} -> ${tag}`);
    assert.equal(tag, tag.toLowerCase());
    for (const banned of ["natural", "scared", "downcast", "tired", "low-energy", "emotional"]) {
      assert.equal(tag.includes(banned), false, `${key} -> ${tag} contains ${banned}`);
    }
    const inner = tag.slice(1, -1);
    assert.notEqual(inner, "sad", `${key} -> bare [sad]`);
    for (const part of inner.split(/\s*(?:,|\band\b)\s*/)) {
      assert.ok(TIER1_DESCRIPTORS.has(part), `${key} -> ${tag}: "${part}" must be tier-1`);
    }
  }
  for (const key of ["scared", "downcast", "tired", "low-energy", "emotional", "sad", "难过", "不开心"]) {
    const tag = v5.defaultV5TagForEmotion(key);
    assert.notEqual(tag, "[sad]", key);
    assert.notEqual(tag, "[sad, soft]", key);
    for (const part of tag.slice(1, -1).split(",")) {
      assert.ok(TIER1_DESCRIPTORS.has(part.trim()), `${key} -> ${tag}: ${part} not tier-1`);
    }
  }
});

test("P1-6 lowercase tags, delivery predicate and canonical leading order", () => {
  // Lowercase bracket tag contents and scoped tag names.
  assert.equal(
    v5.sanitizeV5TaggedText("[CALM, Composed] <Soft>やあ</Soft>", { ensureLeadingTag: false }),
    "[calm, composed] <soft>やあ</soft>",
  );
  assert.equal(
    v5.sanitizeV5TaggedText("<Soft > 内緒 </soft >", { ensureLeadingTag: false }),
    "<soft> 内緒 </soft>",
  );

  // <soft>/<whisper> alone or <slow>/<fast>/<forceful> do NOT satisfy leading delivery tag.
  assert.equal(
    v5.sanitizeV5TaggedText("<soft>こんにちは</soft>", { emotion: "温柔" }),
    "<soft>[gentle, warm] こんにちは</soft>",
  );
  assert.equal(
    v5.sanitizeV5TaggedText("<slow>ゆっくり</slow>", { emotion: "平静" }),
    "[calm, composed]<slow>ゆっくり</slow>",
  );
  assert.equal(
    v5.sanitizeV5TaggedText("<soft><slow>ゆっくり</slow></soft>", { emotion: "平静" }),
    "<soft>[calm, composed]<slow>ゆっくり</slow></soft>",
  );
  assert.equal(
    v5.sanitizeV5TaggedText("<forceful>ふざけるな</forceful>", { emotion: "生气" }),
    "[irritated, firm]<forceful>ふざけるな</forceful>",
  );

  // Event/sound tags do not satisfy delivery; [laughing] is sound, [laughing through speech] is delivery.
  assert.equal(
    v5.sanitizeV5TaggedText("[pause] こんにちは", { emotion: "平静" }),
    "[pause][calm, composed] こんにちは",
  );
  assert.equal(
    v5.sanitizeV5TaggedText("[laughing] あはは", { emotion: "平静" }),
    "[laughing][calm, composed] あはは",
  );
  assert.equal(
    v5.sanitizeV5TaggedText("[soft breathy sigh] ふぅ", { emotion: "平静" }),
    "[soft breathy sigh][calm, composed] ふぅ",
  );
  assert.equal(
    v5.sanitizeV5TaggedText("[laughing through speech] あはは", { emotion: "平静" }),
    "[laughing through speech] あはは",
  );

  // Misordered leading tags reordered into canonical order; canonical ones untouched.
  assert.equal(
    v5.sanitizeV5TaggedText("[soft breathy exhale]<soft>[teasing, breathy]ふふ</soft>", {
      emotion: "平静",
    }),
    "[soft breathy exhale]<soft>[teasing, breathy]ふふ</soft>",
  );
  assert.equal(
    v5.sanitizeV5TaggedText("<soft>[soft breathy exhale][teasing, breathy]ふふ</soft>", {
      emotion: "平静",
    }),
    "[soft breathy exhale]<soft>[teasing, breathy] ふふ</soft>",
  );
  assert.equal(
    v5.sanitizeV5TaggedText("<slow>[calm, composed]ゆっくり</slow>", { emotion: "开心" }),
    "[calm, composed]<slow>ゆっくり</slow>",
  );
  assert.equal(
    v5.sanitizeV5TaggedText("[gentle, warm] 大丈夫。<soft>ゆっくり</soft>", { emotion: "平静" }),
    "[gentle, warm] 大丈夫。<soft>ゆっくり</soft>",
  );
});

test("P1-6 cleanup edge cases: unclosed XML, Chinese stage directions, numeric tags, crossing tags", () => {
  // Unclosed `<soft` / `<soft ` and stray unclosed `<tag` fragments stripped.
  for (const raw of [
    "こんにちは <soft",
    "こんにちは <soft ",
    "こんにちは <tag",
    "こんにちは </soft",
  ]) {
    const out = v5.sanitizeV5TaggedText(raw, { ensureLeadingTag: false });
    assert.ok(!out.includes("<") && !out.includes(">"), `${raw} -> ${out}`);
    assert.ok(out.includes("こんにちは"), out);
  }
  assert.equal(
    v5.sanitizeV5TaggedText("<soft>残す</soft> <soft 世界", { ensureLeadingTag: false }),
    "<soft>残す</soft>",
  );

  // Half-width / full-width / unclosed CJK stage directions never leave raw Chinese or parens behind.
  for (const raw of [
    "(轻笑)これでいいの",
    "（轻笑）これでいいの",
    "【轻笑】これでいいの",
    "【轻笑\nこれでいいの",
    "(点头)これでいいの",
    "（深呼吸）これでいいの",
    "(laughs)これでいいの",
    "(sighs)これでいいの",
  ]) {
    const out = v5.sanitizeV5TaggedText(raw, { ensureLeadingTag: false });
    assert.ok(!out.includes("轻笑") && !out.includes("点头") && !out.includes("深呼吸"), out);
    assert.ok(!out.includes("(") && !out.includes("）") && !out.includes("【"), out);
    assert.ok(out.includes("これでいいの"), `${raw} -> ${out}`);
    for (const b of out.match(/\[[^\]]*\]/g) || []) {
      assert.ok(/^[\x20-\x7e]+$/.test(b), `mapped tag must be ASCII: ${b}`);
    }
  }

  // Pure numeric / meaningless bracket tags are forbidden.
  assert.equal(
    v5.sanitizeV5TaggedText("[2026][123][-]こんにちは", { ensureLeadingTag: false }),
    "こんにちは",
  );

  // Crossing tags never survive as broken/crossing XML; only properly nested whitelisted pairs remain.
  for (const raw of [
    "<soft><whisper>こんにちは</soft></whisper>",
    "<soft>a<whisper>b</soft>c</whisper>",
    "<soft><whisper>a</soft>b</whisper>",
    "<emphasis><slow>x</emphasis></slow>",
  ]) {
    const out = v5.sanitizeV5TaggedText(raw, { ensureLeadingTag: false });
    assertWellNestedScoped(out);
    assert.ok(out.includes("こんにちは") || /[abcx]/.test(out), out);
  }
});

test("P1-6 continuation never auto-prepends delivery tag or [pause] anywhere in request path", async () => {
  assert.equal(
    v5.sanitizeV5TaggedText("その続きだよ。", { emotion: "开心", ensureLeadingTag: false }),
    "その続きだよ。",
  );
  assert.equal(
    v5.sanitizeV5TaggedText("[playful, teasing] その続きだよ。", { ensureLeadingTag: false }),
    "[playful, teasing] その続きだよ。",
  );

  const voice = {
    refAudioPath: "/ref.wav",
    continuationWav: "/cont.wav",
    originalText: "前のセリフ。",
    emotion: "开心",
  };
  for (const variant of ["v5-mf", "v5-rf"]) {
    const client = new ttsMod.IrodoriClient({
      enabled: true,
      baseUrl: "http://127.0.0.1:8088",
      irodori: { variant, timbreLockMode: "off" },
    });
    const body = client.requestBody("その続きだよ。", voice);
    assert.equal(body.input, "その続きだよ。", `${variant} continuation input`);
    assert.equal(body.irodori.continuation_wav, "/cont.wav");
    assert.equal(body.irodori.original_text, "前のセリフ。");

    // Explicit tags in new text remain, without prepending fallback delivery.
    assert.equal(
      client.requestBody("[playful] その続きだよ。", voice).input,
      "[playful] その続きだよ。",
    );

    // End-to-end synthesize() must also avoid re-prepending on second normalization.
    const dir = tmpDir("ournotes-v5-cont-");
    try {
      const wavPath = path.join(dir, "s.wav");
      sineWav(wavPath, { seconds: 0.1 });
      const bytes = fs.readFileSync(wavPath);
      const sent = [];
      const prevFetch = globalThis.fetch;
      globalThis.fetch = async (_url, opts) => {
        sent.push(JSON.parse(opts.body));
        return new Response(bytes, {
          status: 200,
          headers: { "content-type": "audio/wav" },
        });
      };
      try {
        client.setCacheDir(path.join(dir, "cache"));
        await client.synthesize("その続きだよ。", voice);
        assert.equal(sent.length, 1);
        assert.equal(sent[0].input, "その続きだよ。", `${variant} synthesize() input`);
      } finally {
        globalThis.fetch = prevFetch;
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("P1-8 resolveV5StyleCaption merges EN and JP, dedupes case-insensitively, buckets emotion", () => {
  assert.equal(
    v5.DEFAULT_V5_CLARITY_STYLE_CAPTION,
    "steady, even delivery at a moderate pace, clear articulation",
  );

  // Calm / neutral EN and JP both receive calm clarity.
  const enCalm = v5.resolveV5StyleCaption("warm and friendly conversational delivery", {
    clarityEnabled: true,
  });
  assert.ok(enCalm.includes("warm and friendly conversational delivery"), enCalm);
  assert.ok(enCalm.includes("steady, even delivery at a moderate pace, clear articulation"), enCalm);
  assert.equal(countOccurrences(enCalm, "clear articulation"), 1, enCalm);

  const jpCalm = v5.resolveV5StyleCaption("落ち着いた穏やかな語り。", { clarityEnabled: true });
  assert.ok(jpCalm.includes("落ち着いた穏やかな語り。"), jpCalm);
  assert.ok(jpCalm.includes("clear articulation"), jpCalm);

  // High-energy buckets: ONLY articulation clarity; never moderate pace / steady / gentle natural tone.
  for (const base of [
    "angry, fast and forceful delivery",
    "furious, shouting",
    "excited, energetic and animated",
    "panicked and urgent delivery",
    "fearful, trembling delivery",
    "nervous, anxious delivery",
  ]) {
    const out = v5.resolveV5StyleCaption(base, {
      clarityEnabled: true,
      defaultStyleCaption:
        "steady, even delivery at a moderate pace, clear articulation, gentle natural tone",
    });
    assert.ok(out.includes(base), out);
    assert.ok(out.includes("clear articulation"), out);
    assert.ok(out.includes("intelligible diction"), out);
    assert.doesNotMatch(out, /moderate pace|steady|even delivery|gentle natural tone/i, out);
    assert.equal(countOccurrences(out, "clear articulation"), 1, out);
  }
  // Chinese emotion / Japanese high-energy base also map to high-energy bucket.
  const zhHigh = v5.resolveV5StyleCaption("delivery", {
    clarityEnabled: true,
    emotion: "生气",
  });
  assert.doesNotMatch(zhHigh, /moderate pace|steady|gentle natural tone/i, zhHigh);
  const jpHigh = v5.resolveV5StyleCaption("怒って早口で話している。", { clarityEnabled: true });
  assert.doesNotMatch(jpHigh, /moderate pace|steady|gentle natural tone/i, jpHigh);
  assert.ok(jpHigh.includes("clear articulation"), jpHigh);

  // Sad / weary / soft / whisper bucket avoids forcing moderate pace.
  for (const base of ["sad and weary delivery", "soft whispering voice", "dejected, quiet delivery"]) {
    const out = v5.resolveV5StyleCaption(base, { clarityEnabled: true });
    assert.ok(out.includes("clear articulation, natural phrasing"), out);
    assert.doesNotMatch(out, /moderate pace/i, out);
  }

  // Dedupe case-insensitively inside base and against appended clarity clauses.
  const dup = v5.resolveV5StyleCaption(
    "Clear Articulation, calm delivery, clear articulation",
    { clarityEnabled: true },
  );
  assert.equal(countOccurrences(dup, "clear articulation"), 1, dup);

  // clarity disabled leaves non-empty captions alone (capped only).
  assert.equal(
    v5.resolveV5StyleCaption("  angry, fast delivery  ", { clarityEnabled: false }),
    "angry, fast delivery",
  );
});

test("P1-8 style_caption caps at 256 tokens and 1000 chars on word/clause boundaries", () => {
  const longEn = Array.from({ length: 90 }, (_, i) => `phrase${i} wonderful delivery`).join(", ");
  const out = v5.resolveV5StyleCaption(longEn, { clarityEnabled: true });
  assert.ok([...out].length <= 1000, `chars ${out.length}`);
  assert.ok(estimateTokens(out) <= 256, `estimated tokens ${estimateTokens(out)}`);
  const lastWord = out.split(/\s+/).pop().replace(/[,;.]+$/, "");
  assert.match(lastWord, /^(?:phrase\d+|wonderful|delivery|clear|articulation|intelligible|diction)$/u, lastWord);

  const longCjk = "穏やかで優しい語りかけ。".repeat(200);
  const outCjk = v5.resolveV5StyleCaption(longCjk, { clarityEnabled: true });
  assert.ok([...outCjk].length <= 1000, `cjk chars ${outCjk.length}`);
  assert.ok(estimateTokens(outCjk) <= 256, `cjk estimated tokens ${estimateTokens(outCjk)}`);
});

test("P2-11 defaultStyleCaption is independent fallback; clarity appends to non-empty captions", () => {
  const def = "crisp, warm default narration";
  assert.equal(
    v5.resolveV5StyleCaption("explicit line style", { clarityEnabled: false, defaultStyleCaption: def }),
    "explicit line style",
  );
  assert.equal(
    v5.resolveV5StyleCaption("", { clarityEnabled: false, defaultStyleCaption: def }),
    def,
  );
  assert.equal(
    v5.resolveV5StyleCaption("   ", { clarityEnabled: true, defaultStyleCaption: def }),
    def,
  );
  const nonEmptyClarity = v5.resolveV5StyleCaption("explicit calm line", {
    clarityEnabled: true,
    defaultStyleCaption: def,
  });
  assert.ok(nonEmptyClarity.includes("explicit calm line"), nonEmptyClarity);
  assert.ok(nonEmptyClarity.includes("clear articulation"), nonEmptyClarity);

  // Same four combinations through IrodoriClient.requestBody for v5 (and no style_caption when all empty & clarity off).
  const makeClient = (clarityStyleEnabled) =>
    new ttsMod.IrodoriClient({
      irodori: {
        variant: "v5-rf",
        timbreLockMode: "off",
        clarityStyleEnabled,
        defaultStyleCaption: def,
      },
    });
  assert.equal(
    makeClient(false).requestBody("こんにちは", { refAudioPath: "/r.wav", caption: "explicit" }).irodori
      .style_caption,
    "explicit",
  );
  assert.equal(
    makeClient(false).requestBody("こんにちは", { refAudioPath: "/r.wav", caption: "" }).irodori
      .style_caption,
    def,
  );
  assert.equal(
    makeClient(true).requestBody("こんにちは", { refAudioPath: "/r.wav", caption: "" }).irodori
      .style_caption,
    def,
  );
  assert.ok(
    makeClient(true).requestBody("こんにちは", { refAudioPath: "/r.wav", caption: "explicit" }).irodori
      .style_caption.includes("explicit"),
  );
  assert.ok(
    !("style_caption" in new ttsMod.IrodoriClient({
      irodori: { variant: "v5-rf", clarityStyleEnabled: false, defaultStyleCaption: "" },
    }).requestBody("こんにちは", { refAudioPath: "/r.wav", caption: "" }).irodori),
  );
});

test("v5 no-reference requestBody sends voice=none so server no_ref path resolves", () => {
  const rf = new ttsMod.IrodoriClient({
    irodori: { variant: "v5-rf", voiceCaption: "young female voice, clear tone" },
  });
  const noRef = rf.requestBody("こんにちは", { voiceCaption: "young female voice, clear tone" });
  assert.equal(noRef.voice, "none");
  assert.ok(!("ref_wav" in noRef.irodori) && !("ref_wavs" in noRef.irodori));
  assert.ok(noRef.irodori.voice_caption, "voice_caption preserved");

  const withRef = rf.requestBody("こんにちは", { refAudioPath: "/r.wav" });
  assert.notEqual(withRef.voice, "none");
  assert.equal(withRef.irodori.ref_wav, "/r.wav");

  const mf = new ttsMod.IrodoriClient({ irodori: { variant: "v5-mf" } });
  assert.equal(mf.requestBody("こんにちは", {}).voice, "none");

  const v4 = new ttsMod.IrodoriClient({ irodori: { variant: "v4" } });
  assert.equal("voice" in v4.requestBody("こんにちは", { refAudioPath: "/r.wav" }), false);
});

test("P1-8 defaultStyleCaption fallback is bucket-filtered for high-energy emotion when base is empty", () => {
  const prodDefault =
    "steady, even delivery at a moderate pace, clear articulation, gentle natural tone";
  const angry = v5.resolveV5StyleCaption("", {
    emotion: "生气",
    clarityEnabled: true,
    defaultStyleCaption: prodDefault,
  });
  assert.ok(!angry.startsWith(","), `no leading separator: ${angry}`);
  assert.ok(!/moderate pace|gentle natural tone|steady, even delivery/i.test(angry), angry);
  assert.ok(angry.includes("clear articulation"), angry);
  assert.equal(countOccurrences(angry, "clear articulation"), 1, angry);
  assert.ok(v5.estimateV5CaptionTokens(angry) <= 256, angry);

  const calm = v5.resolveV5StyleCaption("", {
    emotion: "平静",
    clarityEnabled: true,
    defaultStyleCaption: prodDefault,
  });
  assert.ok(calm.includes("clear articulation"), calm);
});

test("P1-9 sanitizeIrodoriCaption and alignScriptTtsEmotionsAndCaptions have English v5 branch; v4 byte-identical", () => {
  const en =
    "soft, hesitant delivery... trailing off gently into a warm pause before the final phrase with careful and unhurried articulation throughout";
  assert.ok(en.length > 120);
  assert.equal(control.sanitizeIrodoriCaption(en, { variant: "v5-rf" }), en);
  assert.equal(control.sanitizeIrodoriCaption(en, { variant: "v5-mf" }), en);
  const v4Out = control.sanitizeIrodoriCaption(en);
  assert.ok(v4Out.length <= 120, `v4 still caps at 120 chars: ${v4Out.length}`);

  // Identity words still stripped in v5 style_caption; long English never hard-cut mid-word at 120.
  assert.equal(
    control.sanitizeIrodoriCaption("young female voice, gentle and warm delivery", { variant: "v5-rf" }),
    "gentle and warm delivery",
  );
  const wordsLong = Array.from({ length: 80 }, (_, i) => `clause${i}`).join(" and ");
  const capped = control.sanitizeIrodoriCaption(wordsLong, { variant: "v5-rf" });
  assert.ok(estimateTokens(capped) <= 256 && capped.length <= 1000);
  assert.ok(wordsLong.includes(capped.split(/\s+/).pop()), `ends on whole word: ${capped.slice(-40)}`);

  // alignScriptTtsEmotionsAndCaptions v5 branch writes English style_caption on conflict; v4 writes JP templates.
  const mkDoc = (cap) => ({
    beats: [
      {
        say: "tomori",
        text: "うるさい！黙って！",
        emotion: "开心",
        ttsCaption: cap,
      },
    ],
  });
  const v5Doc = mkDoc("bright, cheerful and happy delivery");
  ttsTextMod.alignScriptTtsEmotionsAndCaptions(v5Doc, { ttsVariant: "v5-mf" });
  assert.ok(v5Doc.beats[0].ttsCaption, "v5 caption retained");
  assert.doesNotMatch(v5Doc.beats[0].ttsCaption, /[ぁ-んァ-ヶ]/u, v5Doc.beats[0].ttsCaption);
  assert.doesNotMatch(v5Doc.beats[0].ttsCaption, /やや速めのテンポで|低めの声で/u);

  const v4Doc = mkDoc("楽しそうで明るい口調");
  ttsTextMod.alignScriptTtsEmotionsAndCaptions(v4Doc);
  assert.equal(v4Doc.beats[0].ttsCaption, "やや速めのテンポで");

  // Pure ASCII v5 caption is not deleted by kana-only gate in align.
  const pureEn = { beats: [{ say: "a", text: "こんにちは", emotion: "平静", ttsCaption: "calm narration" }] };
  ttsTextMod.alignScriptTtsEmotionsAndCaptions(pureEn, { ttsVariant: "v5-rf" });
  assert.equal(pureEn.beats[0].ttsCaption, "calm narration");
});

test("P1-9 prompts branch by v5-mf vs v5-rf, no bad tag examples, no emoji or emoji conversion", async () => {
  const badExamples = ["[sighs]", "[laughs]", "[breath]", "[soft]", "[calm, natural]"];
  for (const variant of ["v5-mf", "v5-rf"]) {
    const msgs = staged.buildVoiceDirectionMessages({
      doc: { beats: [{ say: "a", text: "大丈夫だよ。" }] },
      ttsVariant: variant,
    });
    const all = msgs.map((m) => m.content).join("\n");
    for (const bad of badExamples) assert.equal(all.includes(bad), false, `${variant} contains ${bad}`);
    assertNoV5Emoji(all);
    assert.ok(!all.includes("🎵"), "no music emoji in prompt");
    assert.ok(all.includes("[soft breathy sigh]"), variant);
    assert.ok(all.includes("[laughing]"), variant);
    assert.ok(all.includes("[soft breathy giggle]"), variant);
    assert.ok(all.includes("[soft inhalation]"), variant);
    assert.ok(all.includes("<soft>...</soft>") || all.includes("<soft>"), variant);
    assert.ok(all.includes("style_caption"), variant);

    if (variant === "v5-rf") {
      assert.equal(all.includes("v5-Small-MF"), false, "RF must not see MF model name");
      assert.equal(all.includes("4 steps"), false, "RF must not see 4 steps");
      assert.equal(all.includes("without CFG or LoRA"), false);
    }
  }

  const systems = {};
  const llm = {
    available: true,
    json: async (ms) => {
      systems[llm.current] = ms[0].content;
      return { content: '["[calm, composed] こんにちは"]' };
    },
  };
  for (const variant of ["v5-mf", "v5-rf", "v4"]) {
    llm.current = variant;
    await ttsMod.translateLines({
      llm,
      texts: ["你好"],
      from: "zh",
      to: "ja",
      provider: "irodori",
      variant,
      logger: quietLogger(),
    });
  }
  for (const bad of [...badExamples, "curated inline emoji"]) {
    assert.equal(systems["v5-mf"].includes(bad), false, `MF translate contains ${bad}`);
    assert.equal(systems["v5-rf"].includes(bad), false, `RF translate contains ${bad}`);
  }
  assertNoV5Emoji(systems["v5-mf"]);
  assertNoV5Emoji(systems["v5-rf"]);
  assert.ok(systems["v5-rf"].includes("[soft breathy sigh]"));
  assert.equal(systems["v5-rf"].includes("v5-Small-MF"), false);
  assert.equal(systems["v5-rf"].includes("4 steps"), false);
  assert.equal(systems["v5-rf"].includes("without CFG or LoRA"), false);
  assert.ok(systems["v4"].includes("curated inline emoji"), "v4 emoji prompt intact");

  // v5-MF vs v5-RF normalizeVoiceDirection keeps English style_caption without 120-char JP kana gate.
  const longEn = "warm, gentle delivery with soft pacing and clear articulation throughout the whole sentence";
  const norm = staged.normalizeVoiceDirection({
    raw: { lines: [{ id: "v1", emotion: "温柔", ttsCaption: longEn, ttsText: "ただいま。" }] },
    doc: { beats: [{ say: "a", text: "ただいま。" }] },
    ttsVariant: "v5-rf",
  });
  assert.equal(norm.entries[0].ttsCaption, longEn);
});

test("P1-9 director review handles ttsText consistency in all three cases and v5 prompts", () => {
  const doc = {
    cast: { tomori: { name: "高松燈", model: "m1" } },
    beats: [
      {
        say: "tomori",
        text: "元のセリフだよ。",
        ttsText: "[calm, composed] 元のセリフだよ。",
        emotion: "平静",
      },
      {
        say: "tomori",
        text: "怒らないでね。",
        ttsText: "[calm, composed] 怒らないでね。",
        emotion: "平静",
      },
      {
        say: "tomori",
        text: "古い文だよ。",
        ttsText: "[calm, composed] 古い文だよ。",
        emotion: "生气",
      },
    ],
  };
  const msgs = staged.buildDirectorReviewMessages({
    doc,
    ttsVariant: "v5-rf",
    catalog: { models: [] },
  });
  const joined = msgs.map((m) => m.content).join("\n");
  assert.ok(joined.includes("[calm, composed] 元のセリフだよ。"), "review context includes ttsText");

  const review = {
    patches: [
      // 1. text unchanged (even with other field changed) -> keeps original ttsText.
      { beatIndex: 0, action: "update", fields: { text: "元のセリフだよ。", ttsSpeed: 1.0 } },
      // 2. new text + new ttsText -> sanitized (preserve valid tags, drop unsafe, lowercase), key order independent.
      {
        beatIndex: 1,
        action: "update",
        fields: {
          ttsText: "<Soft>[Gentle, Warm] 新しい言葉だよ。</Soft><moan>[moaning]",
          text: "新しい言葉だよ。",
        },
      },
      // 3. new text without ttsText -> rebuilt with valid leading delivery tag + matching spoken text.
      { beatIndex: 2, action: "update", fields: { text: "もう知らない！" } },
    ],
  };
  const res = staged.applyDirectorReviewPatches({
    doc,
    review,
    catalog: { models: [] },
    warnings: [],
    ttsVariant: "v5-rf",
  });
  const b0 = res.doc.beats[0];
  assert.equal(b0.ttsText, "[calm, composed] 元のセリフだよ。", `unchanged text keeps ttsText: ${b0.ttsText}`);

  const b1 = res.doc.beats[1];
  assert.equal(b1.text, "新しい言葉だよ。");
  assert.equal(b1.ttsText.includes("moan"), false, b1.ttsText);
  assert.ok(b1.ttsText.includes("<soft>"), b1.ttsText);
  assert.ok(b1.ttsText.includes("[gentle, warm]"), b1.ttsText);
  assert.equal(spokenOnly(b1.ttsText), "新しい言葉だよ。", b1.ttsText);

  const b2 = res.doc.beats[2];
  assert.equal(b2.text, "もう知らない！");
  assert.notEqual(b2.ttsText, undefined, "rebuilt ttsText must exist");
  assert.equal(b2.ttsText.includes("古い文"), false);
  assert.equal(spokenOnly(b2.ttsText), "もう知らない！", b2.ttsText);
  assert.ok(/^\[[a-z, ]+\]/.test(b2.ttsText), `starts with delivery tag: ${b2.ttsText}`);

  // Also when supplied ttsText has no leading delivery tag, sanitizer supplies one.
  const doc2 = structuredClone(doc);
  const res2 = staged.applyDirectorReviewPatches({
    doc: doc2,
    review: { patches: [{ beatIndex: 1, action: "update", fields: { text: "追加", ttsText: "新しいだけ。" } }] },
    catalog: { models: [] },
    ttsVariant: "v5-mf",
  });
  assert.ok(/^\[[a-z, ]+\] /.test(res2.doc.beats[1].ttsText), res2.doc.beats[1].ttsText);
  assert.equal(spokenOnly(res2.doc.beats[1].ttsText), "新しいだけ。");

  // v4 behavior preserved: changing text drops ttsText and ttsText patch field is not applied.
  const v4Doc = {
    beats: [{ say: "a", text: "旧文", ttsText: "旧文😊", emotion: "平静" }],
  };
  const v4Res = staged.applyDirectorReviewPatches({
    doc: v4Doc,
    review: {
      patches: [
        { beatIndex: 0, action: "update", fields: { text: "新文", ttsText: "新文😊" } },
      ],
    },
    catalog: { models: [] },
    warnings: [],
  });
  assert.equal(v4Res.doc.beats[0].ttsText, undefined);
});

test("P1-9 durationScale is never pre-divided by speed on client", () => {
  const client = new ttsMod.IrodoriClient({
    irodori: { variant: "v5-mf", timbreLockMode: "off", durationScale: 1.1 },
  });
  const body = client.requestBody("こんにちは", {
    refAudioPath: "/r.wav",
    speed: 1.2,
    durationScale: 1.1,
  });
  assert.equal(body.speed, 1.2);
  assert.equal(body.irodori.duration_scale, 1.1);
});

test("P2-10 v5-mf fixed 4 steps, no voice_caption/cfg/lora/speaker_kv; v5-rf defaults 40 and pass-through", () => {
  for (const ns of [1, 2, 3, 12, 24, 40, 80]) {
    const b = new ttsMod.IrodoriClient({
      irodori: { variant: "v5-mf", numSteps: ns, voiceCaption: "a female voice", timbreLockMode: "off" },
    }).requestBody("こんにちは", {
      refAudioPath: "/r.wav",
      numSteps: ns,
      voiceCaption: "a female voice",
      loraAdapter: "/lora/a",
      cfgScaleText: 4,
      cfgScaleStyle: 6,
      cfgScaleTag: 5,
      cfgScaleVoice: 3,
      cfgScaleCaption: 4,
      cfgScaleSpeaker: 5,
      speakerKvScale: 1.3,
      speakerKvMinT: 0.8,
      speakerKvMaxLayers: 10,
    });
    assert.equal(b.irodori.num_steps, 4, `MF numSteps=${ns}`);
    for (const k of [
      "voice_caption",
      "lora_adapter",
      "speaker_kv_scale",
      "speaker_kv_min_t",
      "speaker_kv_max_layers",
      "cfg_scale_text",
      "cfg_scale_style",
      "cfg_scale_tag",
      "cfg_scale_voice",
      "cfg_scale_caption",
      "cfg_scale_speaker",
    ]) {
      assert.ok(!(k in b.irodori), `MF must omit ${k}`);
    }
  }

  // v5-rf default num_steps = 40 (code + loadConfig + YAML default), nonuniform default 24 when unset.
  const rfDefault = new ttsMod.IrodoriClient({
    irodori: { variant: "v5-rf", timbreLockMode: "off" },
  }).requestBody("こんにちは", { refAudioPath: "/r.wav" });
  assert.equal(rfDefault.irodori.num_steps, 40);

  const rfNonuniform = new ttsMod.IrodoriClient({
    irodori: { variant: "v5-rf", tScheduleMode: "nonuniform", timbreLockMode: "off" },
  }).requestBody("こんにちは", { refAudioPath: "/r.wav" });
  assert.equal(rfNonuniform.irodori.num_steps, 24);

  const dir = tmpDir("ournotes-v5-rf-steps-");
  try {
    const yml = path.join(dir, "c.yaml");
    fs.writeFileSync(yml, "tts:\n  irodori:\n    variant: v5-rf\n", "utf8");
    const cfg = loadConfig({ file: yml, logger: quietLogger() });
    assert.equal(cfg.tts.irodori.numSteps, 40);
    assert.equal(
      new ttsMod.IrodoriClient({ irodori: cfg.tts.irodori }).requestBody("こんにちは", {
        refAudioPath: "/r.wav",
      }).irodori.num_steps,
      40,
    );
    fs.writeFileSync(yml, "tts:\n  irodori:\n    variant: v5-mf\n", "utf8");
    assert.equal(loadConfig({ file: yml, logger: quietLogger() }).tts.irodori.numSteps, 4);
    fs.writeFileSync(
      yml,
      "tts:\n  irodori:\n    variant: v5-rf\n    tScheduleMode: nonuniform\n",
      "utf8",
    );
    assert.equal(loadConfig({ file: yml, logger: quietLogger() }).tts.irodori.numSteps, 24);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // v5-rf LoRA, speaker_kv, CFG pass through (no client-side strip for RF).
  const rfFull = new ttsMod.IrodoriClient({
    irodori: {
      variant: "v5-rf",
      timbreLockMode: "off",
      speakerKvScale: 1.2,
      speakerKvMinT: 0.85,
      speakerKvMaxLayers: 16,
      cfgScaleTag: 4.5,
      cfgScaleVoice: 3.5,
    },
  }).requestBody("こんにちは", {
    refAudioPath: "/r.wav",
    loraAdapter: "/lora/rf.safetensors",
    cfgScaleText: 2.8,
    cfgScaleStyle: 4.2,
    cfgScaleCaption: 3.3,
    cfgScaleSpeaker: 4.4,
  });
  assert.equal(rfFull.irodori.lora_adapter, "/lora/rf.safetensors");
  assert.equal(rfFull.irodori.speaker_kv_scale, 1.2);
  assert.equal(rfFull.irodori.speaker_kv_min_t, 0.85);
  assert.equal(rfFull.irodori.speaker_kv_max_layers, 16);
  assert.equal(rfFull.irodori.cfg_scale_text, 2.8);
  assert.equal(rfFull.irodori.cfg_scale_style, 4.2);
  assert.equal(rfFull.irodori.cfg_scale_tag, 4.5);
  assert.equal(rfFull.irodori.cfg_scale_voice, 3.5);
  assert.equal(rfFull.irodori.cfg_scale_caption, 3.3);
  assert.equal(rfFull.irodori.cfg_scale_speaker, 4.4);
});

test("P2-10 v5 num_candidates forced to 1 over HTTP regardless of config/voice", () => {
  for (const variant of ["v5-mf", "v5-rf"]) {
    for (const numCandidates of [undefined, 1, 3, 8]) {
      const b = new ttsMod.IrodoriClient({
        irodori: { variant, numCandidates, timbreLockMode: "off" },
      }).requestBody("こんにちは", { refAudioPath: "/r.wav", numCandidates: numCandidates ?? 4 });
      assert.equal(b.irodori.num_candidates, 1, `${variant} numCandidates=${numCandidates}`);
    }
  }
});

test("P2-10 mutual exclusions: ref_wav vs ref_wavs, voice_caption vs ref, continuation pair", () => {
  // ref_wav vs ref_wavs never both.
  const multi = new ttsMod.IrodoriClient({
    irodori: { variant: "v5-rf", timbreLockMode: "off" },
  }).requestBody("こんにちは", {
    refAudioPath: "/single.wav",
    refAudioPaths: ["/a.wav", "/b.wav"],
    voiceCaption: "a calm voice",
  });
  assert.ok("ref_wavs" in multi.irodori && !("ref_wav" in multi.irodori));
  assert.ok(!("voice_caption" in multi.irodori), "ref_wavs wins over voice_caption");

  const single = new ttsMod.IrodoriClient({
    irodori: { variant: "v5-rf", timbreLockMode: "off" },
  }).requestBody("こんにちは", {
    refAudioPath: "/single.wav",
    voiceCaption: "a calm voice",
  });
  assert.ok("ref_wav" in single.irodori && !("ref_wavs" in single.irodori));
  assert.ok(!("voice_caption" in single.irodori), "ref_wav wins over voice_caption");

  // v5-rf voice_caption without reference audio is sent.
  const vcOnly = new ttsMod.IrodoriClient({
    irodori: { variant: "v5-rf", timbreLockMode: "off" },
  }).requestBody("こんにちは", { refAudioPath: "", refAudioPaths: [], voiceCaption: "a soft voice" });
  assert.equal(vcOnly.irodori.voice_caption, "a soft voice");
  assert.ok(!("ref_wav" in vcOnly.irodori) && !("ref_wavs" in vcOnly.irodori));

  // continuation_wav requires original_text (and vice versa).
  for (const v of [
    { continuationWav: "/c.wav", originalText: "" },
    { continuationWav: "", originalText: "前の文。" },
  ]) {
    const b = new ttsMod.IrodoriClient({
      irodori: { variant: "v5-mf", timbreLockMode: "off" },
    }).requestBody("つづき。", { ...v, refAudioPath: "/r.wav" });
    assert.ok(!("continuation_wav" in b.irodori) && !("original_text" in b.irodori));
  }
});

test("P2-10 VoiceBook.resolveFor and voices.js carry v5 options through to snake_case irodori payload", () => {
  const issues = { errors: [], warnings: [] };
  const table = voicesMod.normalizeVoiceTable(
    {
      voices: [
        {
          name: "灯",
          refAudioPath: "/r.wav",
          voiceCaption: "a clear voice",
          continuationWav: "/c.wav",
          originalText: "前の文。",
          numCandidates: 4,
          durationScale: 1.08,
          cfgScaleText: 2.5,
          cfgScaleSpeaker: 4.5,
          cfgScaleVoice: 2.7,
          cfgScaleStyle: 4.1,
          cfgScaleTag: 4.8,
          cfgScaleCaption: 3.2,
          speakerKvScale: 1.25,
          speakerKvMinT: 0.88,
          speakerKvMaxLayers: 14,
          tScheduleMode: "sway",
          loraAdapter: "/lora/x",
        },
      ],
    },
    "tts",
    issues,
  );
  assert.equal(issues.errors.length, 0, JSON.stringify(issues.errors));
  assert.equal(issues.warnings.filter((w) => w.message.includes("unknown voice field")).length, 0, JSON.stringify(issues.warnings));

  const vb = new ttsMod.VoiceBook({
    provider: "irodori",
    voices: table.voices,
    defaultVoice: {},
    irodori: { variant: "v5-rf", timbreLockMode: "off" },
  });
  const resolved = vb.resolveFor("", ["灯"]);
  assert.equal(resolved.continuationWav, "/c.wav");
  assert.equal(resolved.originalText, "前の文。");
  assert.equal(resolved.durationScale, 1.08);
  assert.equal(resolved.cfgScaleText, 2.5);
  assert.equal(resolved.cfgScaleVoice, 2.7);
  assert.equal(resolved.cfgScaleStyle, 4.1);
  assert.equal(resolved.cfgScaleTag, 4.8);
  assert.equal(resolved.tScheduleMode, "sway");

  const body = new ttsMod.IrodoriClient({
    irodori: { variant: "v5-rf", timbreLockMode: "off" },
  }).requestBody("つづきの文。", resolved);
  const ir = body.irodori;
  assert.equal(ir.continuation_wav, "/c.wav");
  assert.equal(ir.original_text, "前の文。");
  assert.equal(ir.num_candidates, 1);
  assert.equal(ir.duration_scale, 1.08);
  assert.equal(ir.cfg_scale_text, 2.5);
  assert.equal(ir.cfg_scale_speaker, 4.5);
  assert.equal(ir.cfg_scale_voice, 2.7);
  assert.equal(ir.cfg_scale_style, 4.1);
  assert.equal(ir.cfg_scale_tag, 4.8);
  assert.equal(ir.cfg_scale_caption, 3.2);
  assert.equal(ir.speaker_kv_scale, 1.25);
  assert.equal(ir.speaker_kv_min_t, 0.88);
  assert.equal(ir.speaker_kv_max_layers, 14);
  assert.equal(ir.t_schedule_mode, "sway");
  assert.equal(ir.lora_adapter, "/lora/x");
});

test("P2-12 Irodori cache key hashes all effective v5 request-affecting params (mocked HTTP)", async () => {
  const dir = tmpDir("ournotes-v5-cache-");
  try {
    const wavPath = path.join(dir, "s.wav");
    sineWav(wavPath, { seconds: 0.1 });
    const wavBytes = fs.readFileSync(wavPath);
    let fetches = 0;
    const prevFetch = globalThis.fetch;
    globalThis.fetch = async () => {
      fetches += 1;
      return new Response(wavBytes, {
        status: 200,
        headers: { "content-type": "audio/wav" },
      });
    };
    try {
      const baseCfg = {
        enabled: true,
        baseUrl: "http://127.0.0.1:8088",
        irodori: {
          variant: "v5-rf",
          model: "irodori-tts",
          timbreLockMode: "off",
          numSteps: 40,
          durationScale: 1,
          cfgScaleText: 3,
          cfgScaleSpeaker: 5,
          cfgScaleStyle: 5,
          clarityStyleEnabled: true,
          defaultStyleCaption: "",
        },
      };
      const client = new ttsMod.IrodoriClient(baseCfg, { logger: quietLogger() });
      client.setCacheDir(path.join(dir, "cache"));
      const baseVoice = { refAudioPath: "/r.wav", caption: "calm delivery", speed: 1, emotion: "平静" };

      await client.synthesize("こんにちは。", baseVoice);
      await client.synthesize("こんにちは。", { ...baseVoice });
      assert.equal(fetches, 1, "identical effective request hits cache");

      // Each effective param change must produce a distinct cache key.
      const mutations = [
        { caption: "sad, quiet delivery" },
        { durationScale: 1.1 },
        { speed: 1.1 },
        { continuationWav: "/c.wav", originalText: "前の文" },
        { cfgScaleStyle: 6.5 },
        { tScheduleMode: "sway" },
        { refAudioPath: "/other.wav" },
      ];
      for (const m of mutations) {
        const before = fetches;
        await client.synthesize("こんにちは。", { ...baseVoice, ...m });
        assert.equal(fetches, before + 1, `cache miss expected for ${JSON.stringify(m)}`);
      }

      // Text differences that survive sanitization change the key.
      const beforeText = fetches;
      await client.synthesize("さようなら。", baseVoice);
      assert.equal(fetches, beforeText + 1);

      // Irrelevant config drift that does NOT change effective HTTP payload (numCandidates 3 -> 5, forced 1) reuses cache.
      const client2 = new ttsMod.IrodoriClient(
        {
          ...baseCfg,
          irodori: { ...baseCfg.irodori, numCandidates: 5 },
        },
        { logger: quietLogger() },
      );
      client2.setCacheDir(path.join(dir, "cache"));
      const beforeIrrelevant = fetches;
      await client2.synthesize("こんにちは。", baseVoice);
      assert.equal(fetches, beforeIrrelevant, "numCandidates ignored on HTTP must not split cache");

      // Changing defaultStyleCaption when line has no caption changes resolved style_caption -> cache miss.
      const emptyCapVoice = { ...baseVoice, caption: "" };
      await client.synthesize("こんにちは。", emptyCapVoice);
      const fBeforeDef = fetches;
      const client3 = new ttsMod.IrodoriClient(
        {
          ...baseCfg,
          irodori: { ...baseCfg.irodori, defaultStyleCaption: "soft and intimate whisper style" },
        },
        { logger: quietLogger() },
      );
      client3.setCacheDir(path.join(dir, "cache"));
      await client3.synthesize("こんにちは。", emptyCapVoice);
      assert.equal(fetches, fBeforeDef + 1, "resolved defaultStyleCaption affects cache key");
    } finally {
      globalThis.fetch = prevFetch;
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("E2E behavioral: synthesizeStory translates via variant prompt and sends emoji-free v5 HTTP payloads", async () => {
  const dir = tmpDir("ournotes-v5-e2e-");
  try {
    const wavPath = path.join(dir, "s.wav");
    sineWav(wavPath, { seconds: 0.1 });
    const wavBytes = fs.readFileSync(wavPath);

    for (const variant of ["v5-mf", "v5-rf"]) {
      const systemPrompts = [];
      const llm = {
        available: true,
        json: async (msgs) => {
          systemPrompts.push(msgs[0].content);
          return {
            content: JSON.stringify([
              "[Cheerful, Energetic] やった♪ 🎵 できたよ！😊",
            ]),
          };
        },
      };
      const sent = [];
      const prevFetch = globalThis.fetch;
      globalThis.fetch = async (_url, opts) => {
        sent.push(JSON.parse(opts.body));
        return new Response(wavBytes, {
          status: 200,
          headers: { "content-type": "audio/wav" },
        });
      };
      try {
        const config = {
          enabled: true,
          provider: "irodori",
          baseUrl: "http://127.0.0.1:8088",
          textLang: "ja",
          speedFactor: 1,
          concurrency: 1,
          retries: 0,
          translateForTts: true,
          defaultVoice: {},
          voices: [
            {
              name: "灯",
              refAudioPath: "/ref.wav",
              caption: "bright, cheerful delivery",
              loraAdapter: "/lora/a.safetensors",
            },
          ],
          irodori: {
            variant,
            model: "irodori-tts",
            responseFormat: "wav",
            timbreLockMode: "off",
            numCandidates: 6,
          },
        };
        const client = new ttsMod.IrodoriClient(config, { logger: quietLogger() });
        client.setCacheDir(path.join(dir, `cache-${variant}`));
        const script = {
          language: "zh",
          cast: [{ id: "tomori", model: "m_tomori", name: "灯" }],
          beats: [
            {
              kind: "say",
              index: 0,
              speaker: "tomori",
              text: "太好了，做到了！",
              emotion: "开心",
            },
          ],
        };
        const result = await ttsMod.synthesizeStory({
          script,
          catalog: { language: "zh", models: [{ id: "m_tomori", name: "灯" }] },
          config,
          client,
          voiceBook: new ttsMod.VoiceBook(config),
          llm,
          logger: quietLogger(),
        });
        assert.equal(result.size, 1, result.report?.failedLines);
        assert.equal(systemPrompts.length, 1);
        const sys = systemPrompts[0];
        assert.ok(!sys.includes("curated inline emoji"), "v5 never uses v4 emoji prompt");
        if (variant === "v5-mf") assert.ok(sys.includes("v5-Small-MF"));
        else assert.ok(!sys.includes("v5-Small-MF"));

        assert.equal(sent.length, 1);
        const payload = sent[0];
        assertNoV5Emoji(payload.input);
        assert.equal(payload.input.includes("🎵"), false);
        assert.equal(payload.input.includes("♪"), false);
        assert.ok(payload.input.includes("[cheerful, energetic]"), payload.input);
        assert.ok(payload.input.includes("やった"), payload.input);
        assert.equal(payload.irodori.num_candidates, 1);
        assert.equal(payload.irodori.style_caption, "bright, cheerful delivery");
        if (variant === "v5-mf") {
          assert.equal(payload.irodori.num_steps, 4);
          assert.ok(!("lora_adapter" in payload.irodori));
          assert.ok(!("voice_caption" in payload.irodori));
        } else {
          assert.equal(payload.irodori.num_steps, 40);
          assert.equal(payload.irodori.lora_adapter, "/lora/a.safetensors");
        }
      } finally {
        globalThis.fetch = prevFetch;
      }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
