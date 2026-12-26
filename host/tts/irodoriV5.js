// Irodori-TTS v5-Small helpers (MeanFlow `v5-mf` and full-CFG rectified-flow `v5-rf`):
//   - variant detection (`v5-mf` / `v5_mf` / `v5-small-mf` and `v5` / `v5-rf` / `v5_rf` / `v5-small`)
//   - inline English square-bracket emotion/delivery tags + safe scoped XML tags
//   - full emoji / music-note and Chinese stage-direction stripping for model input (v5 never takes emoji)
//   - emotion-bucketed `style_caption` clarity merging within upstream's 256-token limit
//   - v5-safe non-verbal vocal cues (no panting) and translation prompt rules

export const IRODORI_V5_VARIANTS = Object.freeze([
  "v5-mf",
  "v5_mf",
  "v5-small-mf",
]);
export const IRODORI_V5_RF_VARIANTS = Object.freeze([
  "v5",
  "v5-rf",
  "v5_rf",
  "v5-small",
]);

export const isIrodoriV5Mf = (variant) =>
  IRODORI_V5_VARIANTS.includes(
    String(variant ?? "")
      .trim()
      .toLowerCase(),
  );

export const isIrodoriV5Rf = (variant) =>
  IRODORI_V5_RF_VARIANTS.includes(
    String(variant ?? "")
      .trim()
      .toLowerCase(),
  );

export const isIrodoriV5 = (variant) =>
  isIrodoriV5Mf(variant) || isIrodoriV5Rf(variant);

// Every default tag below combines Tier-1 descriptors from upstream docs/tags.csv.
// Never emit `natural` (absent), `scared`, `downcast` (tier 3), `tired`/`low-energy`/`emotional` (tier 2)
// or bare `[sad]` (tier-2 bare noun).
export const EMOTION_DEFAULT_V5_TAGS = Object.freeze({
  平静: "[calm, composed]",
  calm: "[calm, composed]",
  natural: "[calm, composed]",
  neutral: "[calm, composed]",
  composed: "[calm, composed]",
  开心: "[cheerful, energetic]",
  高兴: "[cheerful, energetic]",
  快乐: "[cheerful, energetic]",
  happy: "[cheerful, energetic]",
  cheerful: "[cheerful, energetic]",
  joyful: "[cheerful, energetic]",
  生气: "[irritated, firm]",
  愤怒: "[irritated, firm]",
  angry: "[irritated, firm]",
  anger: "[irritated, firm]",
  irritated: "[irritated, firm]",
  furious: "[furious, shouting]",
  伤心: "[dejected, breathy]",
  难过: "[dejected, breathy]",
  悲伤: "[dejected, breathy]",
  sad: "[dejected, breathy]",
  sadness: "[dejected, breathy]",
  upset: "[dejected, breathy]",
  害羞: "[shy, hesitant]",
  羞涩: "[shy, hesitant]",
  shy: "[shy, hesitant]",
  bashful: "[shy, hesitant]",
  embarrassed: "[shy, hesitant]",
  惊讶: "[startled, breathy]",
  吃惊: "[startled, breathy]",
  surprised: "[startled, breathy]",
  surprise: "[startled, breathy]",
  startled: "[startled, breathy]",
  shocked: "[startled, breathy]",
  温柔: "[gentle, warm]",
  gentle: "[gentle, warm]",
  紧张: "[nervous, hesitant]",
  焦虑: "[nervous, hesitant]",
  nervous: "[nervous, hesitant]",
  anxious: "[nervous, hesitant]",
  害怕: "[fearful, trembling]",
  恐惧: "[fearful, trembling]",
  fearful: "[fearful, trembling]",
  scared: "[fearful, trembling]",
  担忧: "[worried, soft]",
  担心: "[worried, soft]",
  worried: "[worried, soft]",
  得意: "[smug, playful]",
  骄傲: "[smug, playful]",
  proud: "[smug, playful]",
  smug: "[smug, playful]",
  疲惫: "[weary, soft]",
  累: "[weary, soft]",
  tired: "[weary, soft]",
  weary: "[weary, soft]",
  "low-energy": "[weary, quiet]",
  emotional: "[trembling, breathy]",
  激动: "[excited, energetic]",
  兴奋: "[excited, energetic]",
  excited: "[excited, energetic]",
  认真: "[serious, calm]",
  严肃: "[serious, calm]",
  serious: "[serious, calm]",
  调侃: "[playful, teasing]",
  戏谑: "[playful, teasing]",
  playful: "[playful, teasing]",
  teasing: "[playful, teasing]",
  失落: "[dejected, quiet]",
  低落: "[dejected, quiet]",
  dejected: "[dejected, quiet]",
  down: "[dejected, quiet]",
  downcast: "[dejected, quiet]",
  困惑: "[confused, hesitant]",
  疑惑: "[confused, hesitant]",
  confused: "[confused, hesitant]",
  安堵: "[relieved, soft]",
  安心: "[relieved, soft]",
  relieved: "[relieved, soft]",
  委屈: "[hurt, trembling]",
  hurt: "[hurt, trembling]",
});

// Chinese negations must win over substring containment ("不开心" is not "开心").
const NEGATED_EMOTION_V5_TAGS = Object.freeze([
  ["不开心", "[dejected, breathy]"],
  ["不高兴", "[dejected, breathy]"],
  ["不快乐", "[dejected, breathy]"],
  ["不生气", "[calm, composed]"],
  ["没生气", "[calm, composed]"],
  ["不害羞", "[calm, composed]"],
  ["不紧张", "[calm, composed]"],
  ["不焦虑", "[calm, composed]"],
  ["不害怕", "[calm, composed]"],
  ["不恐惧", "[calm, composed]"],
  ["不担忧", "[calm, composed]"],
  ["不担心", "[calm, composed]"],
  ["不难过", "[dejected, breathy]"],
]);

export const DEFAULT_V5_CLARITY_STYLE_CAPTION =
  "steady, even delivery at a moderate pace, clear articulation";
export const DEFAULT_V5_HIGH_ENERGY_STYLE_CAPTION =
  "clear articulation, intelligible diction";
export const DEFAULT_V5_SOFT_STYLE_CAPTION =
  "clear articulation, natural phrasing";

export const V5_CLARITY_BUCKET_CLAUSES = Object.freeze({
  high: Object.freeze(["clear articulation", "intelligible diction"]),
  soft: Object.freeze(["clear articulation", "natural phrasing"]),
  calm: Object.freeze([
    "steady",
    "even delivery at a moderate pace",
    "clear articulation",
  ]),
});

export const SAFE_SCOPED_V5_TAGS = Object.freeze([
  "soft",
  "whisper",
  "emphasis",
  "stress",
  "slow",
  "fast",
  "forceful",
]);

// Blocks ASMR / NSFW / intimate vocal directions inside inline tags and captions.
export const UNSAFE_V5_TAG_RE =
  /\b(?:nsfw|asmr|erotic|sexual|sensual|seductive|aroused|arousal|orgasm|climax|moan(?:ing|s)?|groan(?:ing|s)?|pant(?:ing|s)?|kiss(?:ing|es)?|lick(?:ing|s)?|slurp(?:ing|s)?|saliva|wet(?:ness)?|mouth\s*sounds?|lip[-\s]*smack(?:ing|s)?|suck(?:ing|s)?|ear\s*(?:clean(?:ing)?|teas(?:e|ing)|blowing)|nibble(?:ing|s)?|coaxing|intimate|overwhelmed|pleading|fetish(?:es)?|lewd|horny|whimper(?:ing|s)?|spank(?:ing|s)?|bdsm)\b/i;

const SAFE_SCOPED_SET = new Set(SAFE_SCOPED_V5_TAGS);

// v5 takes NO emoji: `\p{Extended_Pictographic}` + `\p{Emoji_Presentation}` + `\p{Regional_Indicator}`
// plus modifiers, VS16, keycap combining char, emoji tag characters and ZWJ.
// Do NOT use `\p{Emoji}` here: ASCII digits `0-9`, `#` and `*` have Emoji=Yes (for keycaps) and must be kept.
// `♪`/`♫`/`♬` (and `♩`) are music text symbols (not Extended_Pictographic) and are stripped explicitly.
const V5_EMOJI_STRIP_RE =
  /\p{Extended_Pictographic}|\p{Emoji_Presentation}|\p{Regional_Indicator}|[\u{1F3FB}-\u{1F3FF}\u{1F1E6}-\u{1F1FF}\u{E0020}-\u{E007F}]|[\u2669-\u266C]|\uFE0F|\u20E3|\u200D/gu;

export const stripV5Emoji = (text) => String(text ?? "").replace(V5_EMOJI_STRIP_RE, "");

// Explicit event/sound tags that NEVER count as a leading delivery tag by themselves.
export const V5_EVENT_TAGS = Object.freeze([
  "audible breath",
  "audible inhalation",
  "breathy chuckle",
  "breathy gasp",
  "breathy giggle",
  "breathy laugh",
  "breathy sigh",
  "breathy sigh and inhalation",
  "brief hesitation",
  "brief pause",
  "brief vocalized hesitation",
  "choked sob",
  "chuckle",
  "coughing",
  "drawn-out contemplative hum",
  "gasp",
  "high-pitched squeal",
  "laughing",
  "light breathy chuckle",
  "light chuckle",
  "long breathy sigh",
  "long breathy yawn",
  "long pause",
  "long shaky exhalation",
  "pause",
  "quick breath",
  "quick gasp",
  "quick inhale",
  "shaky breath",
  "shaky gasp",
  "shaky inhale",
  "sharp gasp",
  "sharp inhale",
  "short pause",
  "sigh",
  "sighs",
  "sniff",
  "sniffle",
  "soft breath",
  "soft breath intake",
  "soft breathy chuckle",
  "soft breathy exhalation",
  "soft breathy exhale",
  "soft breathy giggle",
  "soft breathy sigh",
  "soft exhale",
  "soft gasp",
  "soft inhale",
  "soft inhalation",
  "soft nasal hum",
  "soft sigh",
  "tense pause",
  "throat clear",
  "trailing breathy sigh",
  "weak breathy exhale",
  "weak breathy sigh",
  "yawning",
]);
const V5_EVENT_SET = new Set(V5_EVENT_TAGS);

// Sound nouns inside a multi-word tag (e.g. `[soft breathy sigh]`, `[tense pause]`) mark an event tag.
// `[laughing through speech]` is explicitly delivery, so "through speech" wins first.
const V5_SOUND_NOUN_RE =
  /\b(?:sigh|sighs|sighing|gasp|gasps|gasping|inhale|inhalation|inhaling|exhale|exhalation|exhaling|breath|breaths|breathing|laugh|laughs|laughing|giggle|giggles|giggling|chuckle|chuckles|chuckling|sob|sobs|sobbing|cough|coughs|coughing|pause|pauses|pausing|sniff|sniffs|sniffle|sniffles|yawn|yawns|yawning|hiccup|hiccups|squeal|squeals)\b/;

export const isV5DeliveryTagInner = (innerRaw) => {
  const inner = String(innerRaw ?? "")
    .trim()
    .toLowerCase();
  if (!inner || !/^[a-z][a-z ,'-]*$/.test(inner)) return false;
  if (inner.includes("through speech")) return true;
  if (V5_EVENT_SET.has(inner)) return false;
  if (V5_SOUND_NOUN_RE.test(inner)) return false;
  return true;
};

// Accepts either `[...]` or bare inner text.
export const isV5DeliveryTag = (tagOrInner) => {
  const s = String(tagOrInner ?? "").trim();
  const inner = s.startsWith("[") && s.endsWith("]") ? s.slice(1, -1) : s;
  return isV5DeliveryTagInner(inner);
};

const V5_ESTIMATE_CJK_CLASS =
  "\\u3040-\\u30ff\\u31f0-\\u31ff\\u3400-\\u9fff\\uff01-\\uff60\\u3000-\\u303f";
const V5_CJK_COUNT_RE = new RegExp(`[${V5_ESTIMATE_CJK_CLASS}]`, "g");
const V5_CJK_STRIP_RE = new RegExp(`[${V5_ESTIMATE_CJK_CLASS}]`, "g");

// Conservative token estimator: CJK chars ~1 token each; ASCII max(chars/3.5, words*1.3).
export const estimateV5CaptionTokens = (text) => {
  const s = String(text ?? "");
  if (!s) return 0;
  const cjk = (s.match(V5_CJK_COUNT_RE) || []).length;
  const rest = s.replace(V5_CJK_STRIP_RE, " ");
  const asciiChars = [...rest.replace(/\s+/g, "")].length;
  const words = rest.split(/\s+/).filter((w) => /[a-zA-Z0-9]/.test(w)).length;
  return cjk + Math.max(asciiChars / 3.5, words * 1.3);
};

// Truncate on clause (`, `) then word boundaries (codepoint boundary for unspaced CJK), never mid-word.
export const capV5StyleCaption = (text, { maxTokens = 256, maxChars = 1000 } = {}) => {
  const clean = String(text ?? "")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return "";
  const fits = (s) =>
    [...s].length <= maxChars && estimateV5CaptionTokens(s) <= maxTokens;
  const tidy = (s) => s.replace(/[\s,，、;；]+$/u, "").trim();
  if (fits(clean)) return tidy(clean);

  const clauses = clean.split(/,\s*/);
  let acc = "";
  for (const clause of clauses) {
    const next = acc ? `${acc}, ${clause}` : clause;
    if (!fits(next)) break;
    acc = next;
  }
  if (acc) return tidy(acc);

  // Even the first clause exceeds the budget: cut on whole words / codepoints.
  const codepoints = [...clauses[0]];
  let lo = 1;
  let hi = codepoints.length;
  let best = 0;
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const slice = codepoints.slice(0, mid).join("");
    if (fits(slice)) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  let out = codepoints.slice(0, best).join("");
  // Never leave a partial trailing ASCII word when we cut inside one.
  const lastSpace = out.lastIndexOf(" ");
  const tail = out.slice(lastSpace + 1);
  if (lastSpace >= 0 && /^[a-zA-Z'-]+$/.test(tail)) {
    const origTailStart = clauses[0].indexOf(tail);
    const nextChar = clauses[0][origTailStart + tail.length];
    if (nextChar && /[a-zA-Z'-]/.test(nextChar)) out = out.slice(0, lastSpace);
  }
  return tidy(out);
};

// High-energy / tense / angry / fearful / excited / panicked buckets.
const HIGH_ENERGY_V5_RE =
  /(?:生气|愤怒|气愤|暴怒|激动|兴奋|恐惧|害怕|紧张|焦虑|慌张|惊慌|惊恐|急切|焦急|怒吼|喊叫|怒り|怒っ|憤怒|興奮|恐怖|恐れ|怯え|緊張|焦り|焦っ|不安|パニック|慌て)|\b(?:angry|anger|angrily|furious|rage|mad|irritated|indignant|exasperated|excited|excitement|energetic|hyper|hyped|fearful|fear|afraid|scared|frightened|terrified|panic|panicked|panicking|tense|tension|nervous|nervously|anxious|anxiety|urgent|urgently|frantic|hasty|hurried|fast|brisk|rapid|loud|shouting|yelling|yell|shout)\b/i;

const SOFT_SAD_V5_RE =
  /(?:悲伤|伤心|难过|低落|失落|沮丧|委屈|疲惫|疲倦|疲劳|温柔|温和|轻柔|轻缓|轻声|小声|耳语|囁|安堵|安心|沉静|安静|忧郁|哀伤|悲し|寂し|切な|泣|涙|疲|優し|柔らか|静か|ささや|癒し|眠た|眠い)|\b(?:sad|sadness|sorrow|sorrowful|weary|tired|exhausted|fatigue|fatigued|soft|softly|whisper|whispers|whispered|whispering|gentle|gently|tender|tenderly|quiet|quietly|hushed|relaxed|serene|tranquil|soothing|mellow|melancholy|melancholic|tearful|teary|crying|cry|dejected|downcast|downhearted|grief|lonely|wistful|subdued|delicate|sleepy|drowsy|relieved|relief)\b/i;

const v5ClarityBucket = (text) => {
  const withoutLowEnergy = String(text || "").replace(/\blow[- ]energy\b/gi, "");
  if (HIGH_ENERGY_V5_RE.test(withoutLowEnergy)) return "high";
  if (SOFT_SAD_V5_RE.test(withoutLowEnergy)) return "soft";
  return "calm";
};

const isBucketCompatibleCustomClause = (clauseLower, bucket) => {
  if (/moderate pace|fast pace|brisk pace|speed up|slow down/.test(clauseLower)) return false;
  if (bucket === "high") {
    // High energy accepts ONLY articulation/diction clauses, never pace or gentle tone clauses.
    return /articulat|diction|pronunciat|enunciat/.test(clauseLower);
  }
  if (bucket === "soft") {
    return !/steady|even delivery|energetic|loud|forceful/.test(clauseLower);
  }
  return !/whisper only|no articulation/.test(clauseLower);
};

/**
 * Resolve the v5 `style_caption`.
 * - `defaultStyleCaption` is the fallback `style_caption` used when the line has no explicit
 *   `baseCaption`, independent of `clarityEnabled`. Only when neither is set does
 *   `clarityEnabled: true` fall back to the default calm clarity caption.
 * - `clarityEnabled: true` appends emotion-bucketed clarity clauses to non-empty captions
 *   (deduped case-insensitively) for BOTH English and Japanese captions:
 *     high: `clear articulation, intelligible diction`
 *     soft/sad/weary/whisper: `clear articulation, natural phrasing`
 *     calm/neutral: `steady, even delivery at a moderate pace, clear articulation`
 * - Always bounded by 256 estimated tokens and 1000 chars on clause/word boundaries.
 */
export const resolveV5StyleCaption = (
  baseCaption,
  {
    clarityEnabled = false,
    defaultStyleCaption = "",
    emotion = "",
  } = {},
) => {
  const base = String(baseCaption ?? "")
    .replace(/\s+/g, " ")
    .trim();
  const fallback = String(defaultStyleCaption ?? "")
    .replace(/\s+/g, " ")
    .trim();

  if (!clarityEnabled) return capV5StyleCaption(base || fallback);

  if (!base) {
    if (fallback) {
      // Empty-base fallback substitutes the line caption; clarity is not prepended,
      // but high-energy lines must never inherit calm/moderate pace/gentle conflicts.
      const fallbackBucket = v5ClarityBucket(emotion);
      if (fallbackBucket === "high") {
        const kept = [];
        const seenKept = new Set();
        for (const rawClause of fallback.split(/[,;]+/)) {
          const c = rawClause.trim();
          const key = c.toLowerCase();
          if (!c || seenKept.has(key)) continue;
          if (!isBucketCompatibleCustomClause(key, fallbackBucket)) continue;
          seenKept.add(key);
          kept.push(c);
        }
        if (kept.length > 0) return capV5StyleCaption(kept.join(", "));
        return capV5StyleCaption(
          V5_CLARITY_BUCKET_CLAUSES.high.join(", "),
        );
      }
      return capV5StyleCaption(fallback);
    }
    return capV5StyleCaption(
      V5_CLARITY_BUCKET_CLAUSES.calm.join(", "),
    );
  }

  // Dedupe clauses inside base case-insensitively (preserving base wording/casing).
  const seenBase = new Set();
  const baseParts = [];
  for (const part of base.split(",")) {
    const p = part.trim();
    if (!p) continue;
    const key = p.toLowerCase();
    if (seenBase.has(key)) continue;
    seenBase.add(key);
    baseParts.push(p);
  }
  const cleanBase = baseParts.join(", ");
  const baseLower = cleanBase.toLowerCase();
  const baseClauses = new Set(
    cleanBase
      .split(/[,;、，。]+/u)
      .map((c) => c.trim().toLowerCase())
      .filter(Boolean),
  );

  const bucket = v5ClarityBucket(`${cleanBase} ${emotion}`);
  const candidates = [...V5_CLARITY_BUCKET_CLAUSES[bucket]];
  if (fallback) {
    for (const rawClause of fallback.split(/[,;]+/)) {
      const c = rawClause.trim();
      if (!c) continue;
      if (!isBucketCompatibleCustomClause(c.toLowerCase(), bucket)) continue;
      candidates.push(c);
    }
  }

  const accepted = [];
  const seen = new Set();
  for (const c of candidates) {
    const key = c.toLowerCase();
    if (seen.has(key)) continue;
    if (baseClauses.has(key) || baseLower.includes(key)) continue;
    seen.add(key);
    accepted.push(c);
  }

  const suffix = accepted.join(", ");
  if (!suffix) return capV5StyleCaption(cleanBase);
  const separator = /[。.!?！？]$/u.test(cleanBase) ? " " : ", ";
  return capV5StyleCaption(`${cleanBase}${separator}${suffix}`);
};

export const defaultV5TagForEmotion = (emotion) => {
  const raw = String(emotion ?? "").trim();
  if (!raw) return "[calm, composed]";
  for (const [negated, tag] of NEGATED_EMOTION_V5_TAGS) {
    if (raw.includes(negated)) return tag;
  }
  const lower = raw.toLowerCase();
  if (EMOTION_DEFAULT_V5_TAGS[raw]) return EMOTION_DEFAULT_V5_TAGS[raw];
  if (EMOTION_DEFAULT_V5_TAGS[lower]) return EMOTION_DEFAULT_V5_TAGS[lower];
  // Containment fallback for compound labels such as "日常平静" or "开心喜悦".
  for (const [key, tag] of Object.entries(EMOTION_DEFAULT_V5_TAGS)) {
    if (/[\u3040-\u9fff]/.test(key) && raw.includes(key)) return tag;
  }
  return "[calm, composed]";
};

const cleanAsciiBracketTag = (innerRaw) => {
  const t = stripV5Emoji(innerRaw)
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  // Printable ASCII English words starting with a letter (rejects `[2026]`, `[123]`, `[-]`).
  if (!/^[a-z][a-z ,'-]*$/.test(t) || t.length < 2) return "";
  if (UNSAFE_V5_TAG_RE.test(t)) return "";
  return `[${t}]`;
};

// Known Chinese stage-direction cues -> safe Tier-1 v5 event tags. Unrecognized CJK cues are stripped.
const CHINESE_CUE_MAP_V5 = [
  [/轻笑|偷笑|窃笑|含笑/u, "[soft breathy chuckle]"],
  [/苦笑|冷笑|坏笑|干笑/u, "[soft breathy chuckle]"],
  [/抽泣|哽咽|啜泣/u, "[choked sob]"],
  [/叹气|叹息|轻叹|叹了口气/u, "[soft breathy sigh]"],
  [/深呼吸|吸气/u, "[soft inhalation]"],
  [/笑出声|大笑|微笑|发笑|笑/u, "[laughing]"],
  [/沉默|停顿|顿了顿|停了一下/u, "[pause]"],
];

const EN_STAGE_CUE_EXACT_V5_RE =
  /^(?:laugh|laughs|laughing|chuckle|chuckles|giggle|giggles|sigh|sighs|sighing|pause|pauses|breath|inhale|inhaling|exhale|exhaling|gasp|gasps|sob|sobbing|whisper|whispers)$/i;

const mapStageCueInnerV5 = (innerRaw) => {
  const inner = String(innerRaw ?? "").trim();
  if (!inner || inner.length > 24) return "";
  for (const [re, tag] of CHINESE_CUE_MAP_V5) {
    if (re.test(inner)) return tag;
  }
  if (EN_STAGE_CUE_EXACT_V5_RE.test(inner)) {
    const w = inner.toLowerCase();
    if (w.startsWith("sigh")) return "[soft breathy sigh]";
    if (w.startsWith("inhale") || w.startsWith("breath")) return "[soft inhalation]";
    if (w.startsWith("exhale")) return "[soft breathy exhale]";
    if (w.startsWith("gasp")) return "[sharp gasp]";
    if (w.startsWith("sob")) return "[choked sob]";
    if (w.startsWith("chuckle") || w.startsWith("giggle")) return "[soft breathy chuckle]";
    if (w.startsWith("pause")) return "[pause]";
    return "[laughing]";
  }
  return "";
};

const stripChineseStageDirectionsV5 = (input) => {
  let s = String(input ?? "");
  // Full-width 【...】 and unclosed 【... to end of line.
  s = s.replace(/【([^】\n]*)(?:】|$)/gm, (full, inner) =>
    mapStageCueInnerV5(inner) || " ",
  );
  // Full-width （...） and unclosed （... to end of line.
  s = s.replace(/（([^（）\n]*)(?:）|$)/gm, (full, inner) =>
    mapStageCueInnerV5(inner) || " ",
  );
  // Half-width (...): map/strip Chinese cues (any Han inside half-width parens is a stage cue) and English stage cues.
  s = s.replace(/\(([^()\n]{1,60})\)/g, (full, inner) => {
    const mapped = mapStageCueInnerV5(inner);
    if (mapped) return ` ${mapped} `;
    if (/\p{Script=Han}/u.test(inner) || EN_STAGE_CUE_EXACT_V5_RE.test(inner.trim())) return " ";
    return full;
  });
  // Half-width unclosed leading CJK cue like `(轻笑` at end of line.
  s = s.replace(/\(([^()\n]*\p{Script=Han}[^()\n]*?)(?=\n|$)/gu, (full, inner) =>
    mapStageCueInnerV5(inner) || " ",
  );
  // Square-bracket CJK cues such as [轻笑] are handled by bracket tag filtering (non-ASCII rejected);
  // strip `*sighs*` / `*laughs*` asterisk stage cues as well.
  s = s.replace(/\*\s*(?:laughs?|sighs?|gasps?|coughs?)\s*\*/gi, " ");
  return s;
};

const tidyV5Whitespace = (s) =>
  s
    .replace(/[ \t]{2,}/g, " ")
    .replace(/[ \t]+(?=[、。！？])/g, "")
    .replace(/[ \t]*\n[ \t]*/g, "\n")
    .replace(/\n{2,}/g, "\n")
    .trim();

/**
 * Canonical leading tag placement:
 * - leading sound tags OUTSIDE `<soft>`/`<whisper>`: `[sound]<soft>[delivery]...`
 * - delivery tag INSIDE `<soft>`/`<whisper>` and BEFORE `<slow>`/`<fast>`/`<forceful>`:
 *   `<soft>[delivery]...` or `[delivery]<slow>...`
 * Returns `s` untouched when leading tags are already canonical.
 */
const normalizeLeadingV5Delivery = (s, emotion) => {
  const tokens = [];
  let pos = 0;
  while (pos < s.length) {
    const m = /^(?:\[([^\]]*)\]|<\s*(\/?)\s*([a-zA-Z]+)\s*>)/.exec(s.slice(pos));
    if (!m) break;
    if (m[1] !== undefined) {
      tokens.push({ type: "bracket", inner: m[1] });
    } else {
      tokens.push({
        type: m[2] ? "close" : "open",
        name: m[3].toLowerCase(),
      });
    }
    pos += m[0].length;
    const ws = /^\s+/.exec(s.slice(pos));
    if (ws) pos += ws[0].length;
  }
  const restBody = s.slice(pos).trim();

  const scopeStack = [];
  for (const t of tokens) {
    if (t.type === "open") scopeStack.push(t.name);
    else if (t.type === "close") {
      const idx = scopeStack.lastIndexOf(t.name);
      if (idx !== -1) scopeStack.splice(idx, 1);
    }
  }

  const leadingBrackets = tokens.filter((t) => t.type === "bracket").map((t) => t.inner);
  const deliveries = leadingBrackets.filter((inner) => isV5DeliveryTagInner(inner)).map((inner) => `[${inner}]`);
  let sounds = leadingBrackets.filter((inner) => !isV5DeliveryTagInner(inner)).map((inner) => `[${inner}]`);
  const deliveryParts = deliveries.length
    ? deliveries
    : [defaultV5TagForEmotion(emotion)];
  if (!deliveries.length) sounds = sounds.slice(0, Math.max(0, 4 - deliveryParts.length));

  let desiredParts;
  if (
    scopeStack.length &&
    (scopeStack[0] === "soft" || scopeStack[0] === "whisper")
  ) {
    const innerOpens = scopeStack.slice(1).map((n) => `<${n}>`);
    desiredParts = [
      ...sounds,
      `<${scopeStack[0]}>`,
      ...deliveryParts,
      ...innerOpens,
    ];
  } else {
    desiredParts = [
      ...sounds,
      ...deliveryParts,
      ...scopeStack.map((n) => `<${n}>`),
    ];
  }

  const actualParts = tokens
    .filter((t) => t.type !== "close")
    .map((t) => (t.type === "bracket" ? `[${t.inner}]` : `<${t.name}>`));

  if (
    actualParts.length === desiredParts.length &&
    actualParts.every((part, i) => part === desiredParts[i])
  ) {
    return s;
  }

  const prefix = desiredParts.join("");
  if (!restBody) return prefix;
  return `${prefix}${prefix.endsWith("]") ? " " : ""}${restBody}`;
};

/**
 * Sanitize tagged speech text for Irodori v5:
 * - Strips ALL emoji (incl. inside brackets, ZWJ, VS16, music notes) and Chinese stage directions.
 * - Keeps max 4 lowercase ASCII English `[...]` tags with real words (no numeric-only tags) and no ASMR tags.
 * - Keeps ONLY properly nested whitelisted `<soft>/<whisper>/<emphasis>/<stress>/<slow>/<fast>/<forceful>`
 *   pairs (case-insensitive input, canonical lowercase output) via a single-stack match.
 * - With `ensureLeadingTag: true`, guarantees a leading delivery tag in canonical position (never counts
 *   event tags or `<soft>` alone as delivery). With `ensureLeadingTag: false` (continuation), leaves
 *   existing tags in place and never auto-prepends a delivery tag or `[pause]`.
 */
export const sanitizeV5TaggedText = (
  text,
  { emotion = "", ensureLeadingTag = true } = {},
) => {
  let s = String(text ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\uE000\uE001]/g, "");
  if (!s.trim()) return "";

  s = tidyV5Whitespace(stripV5Emoji(stripChineseStageDirectionsV5(s)));
  if (!s) return "";

  // Protect kept square-bracket tags with private-use placeholders; drop unsafe/invalid tags.
  const bracketTags = [];
  s = s.replace(/\[([^[\]\n]{1,80})\]/g, (full, inner) => {
    const tag = cleanAsciiBracketTag(inner);
    if (!tag || bracketTags.length >= 4) return " ";
    const idx = bracketTags.length;
    bracketTags.push(tag);
    return `\uE000B${idx}\uE001`;
  });
  // Drop leftover unclosed square brackets (e.g. `[whisper`).
  s = s.replace(/\[|\]/g, "");

  // Single-stack scoped tag matching: inner opens left unclosed before an outer close are discarded
  // so kept tags are always properly nested (crossing `<soft><whisper>..</soft></whisper>` never survives).
  const xmlTokens = [];
  const tokenRe = /<\s*(\/?)\s*([a-zA-Z]+)\s*>/g;
  let m;
  while ((m = tokenRe.exec(s)) !== null) {
    const name = m[2].toLowerCase();
    if (!SAFE_SCOPED_SET.has(name)) continue;
    xmlTokens.push({
      start: m.index,
      end: tokenRe.lastIndex,
      close: m[1] === "/",
      name,
    });
  }
  const keepToken = new Array(xmlTokens.length).fill(false);
  const stack = [];
  xmlTokens.forEach((tok, i) => {
    if (!tok.close) {
      stack.push(i);
      return;
    }
    const matchPos = stack.findLastIndex((openIdx) => xmlTokens[openIdx].name === tok.name);
    if (matchPos !== -1) {
      const openIdx = stack[matchPos];
      stack.length = matchPos;
      keepToken[openIdx] = true;
      keepToken[i] = true;
    }
  });

  const cleanNonKeptSegment = (seg) =>
    seg
      .replace(/<[^<>\n]*>/g, " ")
      .replace(/<[^<>\n]*$/gm, " ")
      .replace(/[<>]/g, " ");

  let rebuilt = "";
  let cursor = 0;
  for (let i = 0; i < xmlTokens.length; i++) {
    const tok = xmlTokens[i];
    rebuilt += cleanNonKeptSegment(s.slice(cursor, tok.start));
    if (keepToken[i]) rebuilt += tok.close ? `</${tok.name}>` : `<${tok.name}>`;
    cursor = tok.end;
  }
  rebuilt += cleanNonKeptSegment(s.slice(cursor));

  rebuilt = tidyV5Whitespace(
    rebuilt
      .replace(/\uE000B(\d+)\uE001/g, (_, idx) => bracketTags[Number(idx)] || "")
      .replace(/[ \t]{2,}/g, " "),
  );

  if (!rebuilt) return "";
  // Enforce total square-bracket tag budget (<= 4 anywhere in the line, keeping the leading ones first).
  const capTotalBrackets = (str) => {
    let count = 0;
    return tidyV5Whitespace(
      str.replace(/\[[^\]]*\]/g, (tag) => (++count <= 4 ? tag : " ")),
    );
  };
  if (!ensureLeadingTag) return capTotalBrackets(rebuilt);
  return capTotalBrackets(normalizeLeadingV5Delivery(rebuilt, emotion));
};

/**
 * Safe v5 non-verbal vocal cues with leading English tags and no panting / ASMR terms.
 */
export const pickNonVerbalCueV5 = (rawText, caption = "", emotion = "") => {
  const hint = `${caption || ""} ${emotion || ""} ${rawText || ""}`;
  if (CRY_HINT_V5_RE.test(hint)) return "[choked sob] うっ……";
  if (LAUGH_HINT_V5_RE.test(hint)) return "[soft breathy chuckle] ふふ……";
  if (SIGH_HINT_V5_RE.test(hint)) return "[soft sigh] ふぅ……";
  if (BREATHLESS_HINT_V5_RE.test(hint)) return "[soft gasp] はぁ……";
  if (
    GASP_HINT_V5_RE.test(hint) ||
    HAS_EXCLAMATION_V5_RE.test(rawText) ||
    HAS_SOKUON_V5_RE.test(rawText)
  ) {
    return "[sharp gasp] あっ……";
  }
  return "[soft sigh] ふぅ……";
};

const NON_VERBAL_STRIP_V5_RE =
  /(?:<[^>]*>|\[[^\]]*\]|[\s…‥⋯.。、,!！?？—―─~～「」『』()（）【】・っッ-]|[\u2669-\u266C]|\uFE0F|\u200D|\p{Extended_Pictographic}|\p{Emoji_Presentation}|\p{Regional_Indicator}|[\u{1F3FB}-\u{1F3FF}])/gu;
const HAS_SOKUON_V5_RE = /[っッ]/u;
const HAS_EXCLAMATION_V5_RE = /[!！]/u;
const CRY_HINT_V5_RE =
  /泣|涙|嗚咽|すすり|悲痛|悲傷|伤心|悲伤|低落|哭|呜|😭|🥺/u;
const LAUGH_HINT_V5_RE = /轻笑|偷笑|笑|笑い|くす|哈哈|嘿嘿/u;
const BREATHLESS_HINT_V5_RE = /息切|走|はっ|🌬/u;
const SIGH_HINT_V5_RE = /溜息|ため息|吐息|安堵|ほっと|ホッ|疲|嘆|叹|😌/u;
const GASP_HINT_V5_RE = /驚|惊|息をのむ|ハッ|緊張|焦|動揺|衝撃|😲|😱|😮/u;

export const isNonVerbalV5Input = (text) => {
  const cleaned = stripChineseStageDirectionsV5(text);
  return !cleaned.replace(NON_VERBAL_STRIP_V5_RE, "").trim();
};

/**
 * Normal v5 speech text helper shared by `tts.js` and director-review rebuilds:
 * maps pure non-verbal punctuation/sokuon lines to tagged vocal cues, then runs
 * `sanitizeV5TaggedText` with `ensureLeadingTag` (`false` for continuation).
 */
export const normalizeV5SpeechText = (
  text,
  { caption = "", emotion = "", ensureLeadingTag = true } = {},
) =>
  // Idempotent by design: `synthesizeStory`, `synthesize` and `requestBody` may each run this on already-tagged
  // text. Non-verbal lines become a curated vocal cue first, then follow the same ensureLeadingTag contract.
  sanitizeV5TaggedText(
    isNonVerbalV5Input(text) ? pickNonVerbalCueV5(text, caption, emotion) : text,
    { emotion, ensureLeadingTag },
  );

const V5_SHARED_TAG_ORDER_AND_VOCAB_RULES =
  "Use 2-3 Tier-1 lowercase English descriptors in delivery tags, joined by commas (or 'and'), e.g. [calm, composed], " +
  "[cheerful, energetic], [irritated, firm], [dejected, breathy], [tearful, trembling], [shy, hesitant], [startled, breathy], " +
  "[gentle, warm], [nervous, hesitant], [fearful, trembling]. Prefer these dependable Tier-1 tags when fitting: " +
  "[pause], [brief pause], [soft inhalation], [soft exhale], [soft breathy chuckle], [soft breathy giggle], " +
  "[sharp gasp], [soft breathy sigh], [gentle, reassuring], [calm narrative tone]. Event/sound tags include [soft breathy sigh], " +
  "[laughing] (laughter sound; [laughing through speech] is delivery), [soft breathy giggle] and [soft inhalation] — " +
  "never invent [laugh], [cry] or write parentheses stage directions such as (laughs). Use at most 4 square-bracket tags per line " +
  "(never exceed 4). All 7 safe scoped tags are available in balanced pairs: soft <soft>...</soft>, whisper <whisper>...</whisper>, " +
  "emphasis <emphasis>...</emphasis>, stress <stress>...</stress>, slow <slow>...</slow>, fast <fast>...</fast>, and forceful <forceful>...</forceful>. " +
  "Tag order at the start of a line: leading sound tags stay OUTSIDE <soft>/<whisper> and the delivery tag goes INSIDE, e.g. " +
  "[sound]<soft>[delivery]... as in [soft breathy exhale]<soft>[teasing, breathy]…</soft> (or <soft>[gentle, breathy]…</soft>); " +
  "with <forceful>, <fast> or <slow>, the delivery tag comes BEFORE the scoped tag, e.g. [delivery]<slow>…</slow> or [delivery]<forceful>…</forceful> " +
  "as in [furious, shouting]<forceful>ふざけるな!</forceful>. " +
  "Clarity rules: write concise, natural spoken sentences; convert tricky or rare kanji to kana; write the symbol '×' as かける " +
  "(ワンダーランズ×ショウタイム -> ワンダーランズかけるショウタイム); and convert English acronyms and numbers into natural Japanese kana readings. " +
  "NEVER output emojis (no mood emoji or music-note emoji, and never turn musical notes into emoji), Chinese stage directions or brackets (e.g. 【...】, （...）, (轻笑), [轻笑]), unknown/unclosed XML tags, " +
  "or ASMR/NSFW tags (no panting, moaning, kissing, licking, seductive, intimate, etc.). " +
  "NEVER output bare punctuation or a lone sokuon (e.g. ……っ, ……！); convert pure non-verbal reactions into tagged vocal cues such as " +
  "[choked sob] うっ……, [soft exhale] ふぅ……, or [sharp gasp] あっ…….";

/**
 * English inline-tag instruction appended to `translateLines()` for Irodori v5-MF.
 */
export const V5_MF_TRANSLATE_RULES =
  "Output natural Japanese acting text for Irodori-TTS v5-Small-MF using inline English tags instead of emojis. " +
  "Put 1 delivery tag at the start (2-3 descriptors) and add event tags or delivery changes only where acting shifts. " +
  V5_SHARED_TAG_ORDER_AND_VOCAB_RULES;

/**
 * English inline-tag instruction for Irodori v5-RF (never mentions MeanFlow / 4 steps / MF-only limits).
 */
export const V5_RF_TRANSLATE_RULES =
  "Output natural Japanese acting text for Irodori-TTS v5-Small (RF) using inline English tags instead of emojis. " +
  "Put 1 delivery tag at the start (2-3 descriptors) and add event tags or delivery changes only where acting shifts. " +
  V5_SHARED_TAG_ORDER_AND_VOCAB_RULES;

const buildV5VoiceDirectionRules = (modelLabel) =>
  `Irodori-TTS ${modelLabel} Stage-4 Voice Direction rules: write \`ttsCaption\` as a concise English style_caption describing emotion, ` +
  "pace/tempo when appropriate (e.g. moderate pace for calm lines, never forcing moderate pace on angry/panicked lines), and clear articulation " +
  "(example: 'gentle, warm delivery at a moderate pace with clear articulation'). Write ttsCaption in English only (never Japanese templates), " +
  "without age, gender, or base-timbre identity words. " +
  "Optionally include `ttsText` in each output line as the Japanese speech string with inline lowercase English square-bracket emotion/delivery " +
  "tags such as [calm, composed], [gentle, reassuring], [dejected, breathy], [soft breathy sigh], [laughing], [soft breathy giggle], [soft inhalation] " +
  "and balanced safe scoped tags: <soft>...</soft>, <whisper>...</whisper>, <emphasis>...</emphasis>, <stress>...</stress>, " +
  "<slow>...</slow>, <fast>...</fast>, <forceful>...</forceful>. Keep at most 4 bracket tags. " +
  "Leading order: [sound]<soft>[delivery]... (sound outside <soft>, delivery inside) or <soft>[delivery]...</soft>, and [delivery]<slow>...</slow> / " +
  "[delivery]<forceful>...</forceful> (delivery before slow/fast/forceful). Use <soft>...</soft> or <whisper>...</whisper> instead of a bare soft bracket tag. " +
  "Never use emojis or rely on mood emoji for acting (never turn musical notes into emoji), never use ASMR/NSFW tags, never write Chinese stage directions, " +
  "and write hard/tricky kanji readings, '×', acronyms, and numbers in clear natural kana so pronunciation is unambiguous. " +
  "Omit `ttsText` when the original Japanese text is already ideal.";

export const V5_MF_VOICE_DIRECTION_RULES = buildV5VoiceDirectionRules("v5-Small-MF");
export const V5_RF_VOICE_DIRECTION_RULES = buildV5VoiceDirectionRules("v5-Small (RF)");

export const buildV5MfPromptRule = () => V5_MF_TRANSLATE_RULES;
export const buildV5TranslateRules = (variant) =>
  isIrodoriV5Mf(variant) ? V5_MF_TRANSLATE_RULES : V5_RF_TRANSLATE_RULES;
export const buildV5VoiceDirectionRulesFor = (variant) =>
  isIrodoriV5Mf(variant) ? V5_MF_VOICE_DIRECTION_RULES : V5_RF_VOICE_DIRECTION_RULES;
