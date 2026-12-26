// Shared boolean environment variable parsing helpers (pure, zero dependencies).
// Canonical false tokens (trimmed, case-insensitive): 0, false, no, off.
// Canonical true tokens (trimmed, case-insensitive): 1, true, yes, on.

export const FALSY_ENV_TOKENS = Object.freeze(["0", "false", "no", "off"]);
export const TRUTHY_ENV_TOKENS = Object.freeze(["1", "true", "yes", "on"]);

// config.js convention: false ONLY for 0/false/no/off (trimmed, case-insensitive); true for every other string.
// Exact inverse of runtime env-disable checks so config objects and runtime feature toggles never disagree.
export const parseEnvBool = (raw) => !FALSY_ENV_TOKENS.includes(String(raw ?? "").trim().toLowerCase());

// Explicit opt-in style flag: 1/true/yes/on -> true, 0/false/no/off -> false (trimmed, case-insensitive),
// unset/blank/unrecognized -> fallback (default false).
export const parseEnvFlag = (raw, fallback = false) => {
  if (raw === undefined || raw === null) return fallback;
  const t = String(raw).trim().toLowerCase();
  if (!t) return fallback;
  if (TRUTHY_ENV_TOKENS.includes(t)) return true;
  if (FALSY_ENV_TOKENS.includes(t)) return false;
  return fallback;
};
