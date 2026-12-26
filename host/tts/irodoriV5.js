// Irodori-TTS v5-Small helpers (MeanFlow `v5-mf` and full-CFG rectified-flow `v5-rf`):
//   - variant detection (`v5-mf` / `v5_mf` / `v5-small-mf` and `v5` / `v5-rf` / `v5_rf` / `v5-small`)
//   - inline English square-bracket emotion/delivery tags + safe scoped XML tags
//   - ASMR/NSFW and Chinese stage-direction stripping for model input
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

export const EMOTION_DEFAULT_V5_TAGS = Object.freeze({
  平静: "[calm, natural]",
  calm: "[calm, natural]",
  natural: "[calm, natural]",
  neutral: "[calm, natural]",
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
  伤心: "[sad, soft]",
  难过: "[sad, soft]",
  悲伤: "[sad, soft]",
  sad: "[sad, soft]",
  sadness: "[sad, soft]",
  upset: "[sad, soft]",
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
  ["不开心", "[sad, soft]"],
  ["不高兴", "[sad, soft]"],
  ["不快乐", "[sad, soft]"],
  ["不生气", "[calm, natural]"],
  ["没生气", "[calm, natural]"],
  ["不害羞", "[calm, natural]"],
  ["不紧张", "[calm, natural]"],
  ["不焦虑", "[calm, natural]"],
  ["不害怕", "[calm, natural]"],
  ["不恐惧", "[calm, natural]"],
  ["不担忧", "[calm, natural]"],
  ["不担心", "[calm, natural]"],
  ["不难过", "[calm, natural]"],
]);

export const DEFAULT_V5_CLARITY_STYLE_CAPTION =
  "steady, even delivery at a moderate pace, clear articulation, gentle natural tone";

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
const UNSAFE_EMOJI_V5_RE = /(?:🥵|👅|💋|😴|🥤|🥴|👃)/gu;
// Punctuation-only / lone-sokuon lines (ignoring tags and emojis) must become vocal cues.
const NON_VERBAL_STRIP_V5_RE =
  /(?:<[^>]*>|\[[^\]]*\]|[\s…‥⋯.。、,!！?？—―─\-~～「」『』()（）【】\[\]・っッ]|[\p{Extended_Pictographic}\uFE0F\u200D])/gu;
const HAS_SOKUON_V5_RE = /[っッ]/u;
const HAS_EXCLAMATION_V5_RE = /[!！]/u;
const CRY_HINT_V5_RE =
  /泣|涙|嗚咽|すすり|悲痛|悲傷|伤心|悲伤|低落|哭|呜|😭|🥺/u;
const BREATHLESS_HINT_V5_RE = /息切|走|はっ|🌬/u;
const SIGH_HINT_V5_RE = /溜息|ため息|吐息|安堵|ほっと|ホッ|疲|嘆|叹|😌/u;
const GASP_HINT_V5_RE = /驚|惊|息をのむ|ハッ|緊張|焦|動揺|衝撃|😲|😱|😮/u;

export const defaultV5TagForEmotion = (emotion) => {
  const raw = String(emotion ?? "").trim();
  if (!raw) return "[calm, natural]";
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
  return "[calm, natural]";
};

/**
 * Resolve the English-oriented v5 `style_caption`. Existing ASCII captions are kept;
 * with clarity enabled, an empty caption gets the clarity default and a non-ASCII
 * (typically Japanese) caption is combined with it cleanly within 160 chars.
 */
export const resolveV5StyleCaption = (
  baseCaption,
  {
    clarityEnabled = false,
    defaultStyleCaption = DEFAULT_V5_CLARITY_STYLE_CAPTION,
  } = {},
) => {
  const base = String(baseCaption ?? "")
    .replace(/\s+/g, " ")
    .trim();
  if (!clarityEnabled) return base;
  const fallback =
    String(defaultStyleCaption ?? "")
      .replace(/\s+/g, " ")
      .trim() || DEFAULT_V5_CLARITY_STYLE_CAPTION;
  const clip = (value) => {
    if (value.length <= 160) return value;
    const cut = value.slice(0, 161);
    const boundary = Math.max(cut.lastIndexOf(","), cut.lastIndexOf(" "));
    return cut
      .slice(0, boundary >= 80 ? boundary : 160)
      .replace(/[,\s]+$/g, "");
  };
  if (!base) return clip(fallback);
  if (/^[\x20-\x7e]+$/.test(base)) return clip(base);
  const left = base.replace(/[,、，\s]+$/g, "");
  const separator = /[。.!?！？]$/.test(left) ? " " : ", ";
  return clip(`${left}${separator}${fallback.replace(/^[,、，\s]+/, "")}`);
};

const cleanAsciiBracketTag = (inner) => {
  const t = String(inner || "")
    .replace(/\s+/g, " ")
    .trim();
  // Only printable ASCII English tags (letters, digits, spaces, commas, hyphens, apostrophes).
  if (!/^[a-zA-Z0-9][a-zA-Z0-9 ,'\-]*$/.test(t)) return "";
  if (UNSAFE_V5_TAG_RE.test(t)) return "";
  return `[${t}]`;
};

/**
 * Sanitize tagged speech text for Irodori v5:
 * - Keeps safe ASCII English `[...]` tags (max 4); strips Chinese/CJK brackets (e.g. `【...】`, `[轻笑]`).
 * - Keeps only balanced `<soft>/<whisper>/<emphasis>/<stress>/<slow>/<fast>/<forceful>` pairs;
 *   removes unknown XML tags, unsafe tags, stray closing tags, and unclosed open tags.
 * - Optionally prepends the default emotion tag if there is no leading `[...]` or scoped delivery tag.
 */
export const sanitizeV5TaggedText = (
  text,
  { emotion = "", ensureLeadingTag = true } = {},
) => {
  let s = String(text ?? "").replace(/\r\n?/g, "\n");
  if (!s.trim()) return "";

  // Strip Chinese stage-direction brackets and CJK parentheses cues.
  s = s.replace(/【[^】]*】/gu, " ").replace(/（[^）]*）/gu, " ");
  s = s.replace(UNSAFE_EMOJI_V5_RE, "");

  // Protect kept square-bracket tags with placeholders; drop unsafe/non-ASCII tags and stray brackets.
  const bracketTags = [];
  s = s.replace(/\[([^\[\]\n]{1,80})\]/gu, (full, inner) => {
    const tag = cleanAsciiBracketTag(inner);
    if (!tag || bracketTags.length >= 4) return " ";
    const idx = bracketTags.length;
    bracketTags.push(tag);
    return `\u0000B${idx}\u0000`;
  });
  // Drop any leftover unclosed square brackets (e.g. `[whisper`).
  s = s.replace(/[\[\]]/gu, "");

  // Collect valid scoped XML tag tokens and match balanced pairs via a stack.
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
    } else if (
      stack.length &&
      xmlTokens[stack[stack.length - 1]].name === tok.name
    ) {
      const openIdx = stack.pop();
      keepToken[openIdx] = true;
      keepToken[i] = true;
    }
    // Unmatched closing tag (or mismatched top) is left unkept and stripped.
  });

  // Rebuild while removing all angle-bracket tags and injecting only kept tokens.
  let rebuilt = "";
  let cursor = 0;
  for (let i = 0; i < xmlTokens.length; i++) {
    const tok = xmlTokens[i];
    rebuilt += s.slice(cursor, tok.start).replace(/<[^<>]*>/g, " ");
    if (keepToken[i]) rebuilt += tok.close ? `</${tok.name}>` : `<${tok.name}>`;
    cursor = tok.end;
  }
  rebuilt += s.slice(cursor).replace(/<[^<>]*>/g, " ");

  // Restore bracket placeholders and tidy whitespace without breaking Japanese punctuation.
  rebuilt = rebuilt
    .replace(/\u0000B(\d+)\u0000/gu, (_, idx) => bracketTags[Number(idx)] || "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{2,}/g, "\n")
    .trim();

  if (!rebuilt) return "";
  const needsLeadingTag =
    ensureLeadingTag &&
    !/^(?:\[[^\]]+\]|<(?:soft|whisper|slow|fast|forceful)>)/i.test(rebuilt);
  if (needsLeadingTag) {
    // One fallback tag plus at most 3 existing bracket tags = at most 4 total.
    let kept = 0;
    const capped = rebuilt.replace(/\[[^\]]*\]/g, (tag) =>
      ++kept <= 3 ? tag : "",
    );
    return `${defaultV5TagForEmotion(emotion)} ${capped}`
      .replace(/[ \t]{2,}/g, " ")
      .trim();
  }
  return rebuilt;
};

/**
 * Safe v5 non-verbal vocal cues with leading English tags and no panting / ASMR terms.
 */
export const pickNonVerbalCueV5 = (rawText, caption = "", emotion = "") => {
  const hint = `${caption || ""} ${emotion || ""} ${rawText || ""}`;
  if (CRY_HINT_V5_RE.test(hint)) return "[choked sob] うっ……";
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

export const isNonVerbalV5Input = (text) => {
  const cleaned = String(text ?? "")
    .replace(/【[^】]*】/gu, " ")
    .replace(/（[^）]*）/gu, " ");
  return !cleaned.replace(NON_VERBAL_STRIP_V5_RE, "");
};

/**
 * English inline-tag instruction appended to `translateLines()` for v5-Small-MF.
 */
export const V5_MF_TRANSLATE_RULES =
  "Output natural Japanese acting text for Irodori-TTS v5-Small-MF using inline English tags instead of emojis. " +
  "Begin each line with 1-2 short lowercase emotion/delivery tags (e.g. [calm, natural], [cheerful, energetic], [irritated, firm], " +
  "[sad, soft], [shy, hesitant], [startled, breathy], [gentle, warm], [nervous, hesitant]). Prefer Tier-1 English event/delivery tags " +
  "when fitting: [pause], [brief pause], [soft inhalation], [soft exhale], [soft breathy chuckle], [soft breathy giggle], " +
  "[sharp gasp], [soft breathy sigh], [gentle, reassuring], [calm narrative tone]. Use at most 3-4 square-bracket tags per line " +
  "(never exceed 4). All 7 safe scoped tags are available in balanced pairs: soft <soft>...</soft>, whisper <whisper>...</whisper>, " +
  "emphasis <emphasis>...</emphasis>, stress <stress>...</stress>, slow <slow>...</slow>, fast <fast>...</fast>, and forceful <forceful>...</forceful>. " +
  "Clarity rules: write concise, natural spoken sentences; convert tricky or rare kanji to kana; write the symbol '×' as かける " +
  "(ワンダーランズ×ショウタイム -> ワンダーランズかけるショウタイム); and convert English acronyms and numbers into natural Japanese kana readings. " +
  "NEVER output emojis (do not rely on mood emoji), Chinese stage directions or brackets (e.g. 【...】, （...）, [轻笑]), unknown/unclosed XML tags, " +
  "or ASMR/NSFW tags (no panting, moaning, kissing, licking, seductive, intimate, etc.). " +
  "NEVER output bare punctuation or a lone sokuon (e.g. ……っ, ……！); convert pure non-verbal reactions into tagged vocal cues such as " +
  "[choked sob] うっ……, [soft exhale] ふぅ……, or [sharp gasp] あっ…….";

export const V5_MF_VOICE_DIRECTION_RULES =
  "Irodori-TTS v5-Small-MF Stage-4 Voice Direction rules: write `ttsCaption` as a concise English style_caption describing emotion, " +
  "pace/tempo (e.g. moderate pace, slightly slow, brisk), and clear articulation (plus breath or softness when relevant), without age, " +
  "gender, or base-timbre identity words (example: 'gentle, warm delivery at a moderate pace with clear articulation'). " +
  "Optionally include `ttsText` in each output line as the Japanese speech string with inline English square-bracket emotion/delivery " +
  "tags (including [pause], [soft exhale], [gentle, reassuring]) and balanced safe scoped tags: <soft>...</soft>, <whisper>...</whisper>, " +
  "<emphasis>...</emphasis>, <stress>...</stress>, <slow>...</slow>, <fast>...</fast>, <forceful>...</forceful>. Keep at most 4 bracket tags, " +
  "never use emojis or rely on mood emoji for acting, never use ASMR/NSFW tags, and write hard/tricky kanji readings, '×', acronyms, and " +
  "numbers in clear natural kana so pronunciation is unambiguous. Omit `ttsText` when the original Japanese text is already ideal.";

export const buildV5MfPromptRule = () => V5_MF_TRANSLATE_RULES;
