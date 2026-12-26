import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { BEAT_KEYS, KINDS, SCRIPT_FORMAT } from "../../scripts/lib/story-author/grammar.js";

const repoFile = (rel) => fs.readFileSync(new URL(`../../${rel}`, import.meta.url), "utf8");
const skillText = repoFile("skills/story-author/SKILL.md");
const serverSrc = repoFile("host/api/server.js");
const pipelineSrc = repoFile("host/pipeline.js");
const cliSrc = repoFile("scripts/story-author.mjs");
const scriptSrc = repoFile("scripts/lib/story-author/script.js");

// --------------------------------------------------------------------- REST route contract helpers
// Parse host/api/server.js route registration expressions directly (exact `p === "..."`, prefix
// `p.startsWith("...")`, and regex `p.match(/.../)` patterns) instead of maintaining a hand-copied list.
const parseHostRoutes = (src) => {
  const exact = new Set([...src.matchAll(/\bp\s*===\s*"(\/api\/v1\/[^"]+)"/g)].map((m) => m[1]));
  const prefixes = [...src.matchAll(/\bp\.startsWith\("(\/api\/v1\/[^"]+)"\)/g)].map((m) => m[1]);
  const patterns = [...src.matchAll(/\bp\.match\(\/((?:\\.|[^/\\])+)\/[a-z]*\)/g)]
    .map((m) => m[1])
    .filter((p) => p.startsWith("^\\/api\\/v1\\/"))
    .map((p) => new RegExp(p));
  return { exact, prefixes, patterns };
};

const apiPathMatchesRoutes = (routes, docPath) => {
  if (typeof docPath !== "string" || !docPath.startsWith("/api/v1/")) return false;
  const raw = docPath.split("?")[0].replace(/\/+$/, "") || "/";
  // Normalize OpenAPI/Swagger-style `:param` and `{param}` placeholders to a concrete sample id.
  const sample = raw
    .replace(/:[A-Za-z0-9_]+/g, "sample123")
    .replace(/\{[A-Za-z0-9_]+\}/g, "sample123");
  if (routes.exact.has(sample)) return true;
  if (routes.prefixes.some((pre) => sample.startsWith(pre) && sample.length > pre.length)) return true;
  return routes.patterns.some((re) => re.test(sample));
};

const extractSkillApiPaths = (text) => {
  const out = new Set();
  for (const m of text.matchAll(/`(\/api\/v1\/[^`\s]+)`/g)) out.add(m[1].replace(/[.]+$/, ""));
  for (const m of text.matchAll(/\/api\/v1\/[a-zA-Z0-9/:{}_.-]+/g)) out.add(m[0].replace(/[.]+$/, ""));
  return [...out].sort();
};

test("P2-7 SKILL.md /api/v1 endpoints match host/api/server.js routes and route checker rejects fake paths", () => {
  const routes = parseHostRoutes(serverSrc);
  assert.ok(routes.exact.size >= 10, `parsed ${routes.exact.size} exact routes from server.js`);
  assert.ok(routes.prefixes.length >= 1, "parsed download prefix route");
  assert.ok(routes.patterns.length >= 2, `parsed ${routes.patterns.length} task regex routes`);

  // Known real endpoints (static, task param variants, download prefix) must all match.
  const knownGood = [
    "/api/v1/health", "/api/v1/status", "/api/v1/resources", "/api/v1/files",
    "/api/v1/cleanup/stats", "/api/v1/cleanup", "/api/v1/generate", "/api/v1/render",
    "/api/v1/script/generate", "/api/v1/script/check", "/api/v1/tasks",
    "/api/v1/tasks/task-123", "/api/v1/tasks/task-123/status", "/api/v1/tasks/task-123/cancel",
    "/api/v1/download/task-123.mp4",
  ];
  for (const p of knownGood) assert.ok(apiPathMatchesRoutes(routes, p), `expected real route ${p} to match`);

  // Explicit interception self-test (never mutates SKILL.md): fake routes must return false.
  for (const bad of ["/api/v1/definitely-not-a-route-xyz", "/api/v1/not-a-real-endpoint", "/api/v1/download", "/api/v1"]) {
    assert.equal(apiPathMatchesRoutes(routes, bad), false, `fake route ${bad} must not match`);
  }

  // End-to-end extractor + matcher self-test on synthetic doc snippets (valid, param templates, invalid).
  const synthetic = "POST `/api/v1/generate` then `/api/v1/tasks/{id}` or `/api/v1/tasks/:id/status`; not `/api/v1/not-a-real-endpoint`.";
  const extracted = extractSkillApiPaths(synthetic);
  assert.deepEqual(extracted, [
    "/api/v1/generate", "/api/v1/not-a-real-endpoint", "/api/v1/tasks/:id/status", "/api/v1/tasks/{id}",
  ]);
  assert.deepEqual(extracted.filter((p) => !apiPathMatchesRoutes(routes, p)), ["/api/v1/not-a-real-endpoint"]);

  // Actual SKILL.md: currently a pure CLI manual (zero /api/v1 paths today); any REST path added later is checked.
  const skillApiPaths = extractSkillApiPaths(skillText);
  for (const p of skillApiPaths) assert.ok(apiPathMatchesRoutes(routes, p), `SKILL.md API path ${p} not in server.js`);
});

test("P2-7 REST script/prompt request fields and SKILL.md script format/keys match server and compiler contract", () => {
  // server.js _generate forwards body to pipeline.run(body) and reads body.prompt / body.script.
  assert.match(serverSrc, /this\.pipeline\.run\(body,\s*\{/);
  assert.match(serverSrc, /\bbody\.script\b/);
  assert.match(serverSrc, /\bbody\.prompt\b/);
  // pipeline.run requires prompt or script (req.prompt / req.script) and consumes req.script.
  assert.match(pipelineSrc, /!req\.prompt\s*&&\s*!req\.script/);
  assert.match(pipelineSrc, /prepareScript\(\{\s*doc:\s*req\.script\b/);

  // SKILL.md names the script format and top-level script document keys — verify they exist in script.js compiler.
  assert.ok(skillText.includes(SCRIPT_FORMAT), `SKILL.md mentions script format ${SCRIPT_FORMAT}`);
  const topKeys = JSON.parse(scriptSrc.match(/const TOP_KEYS = (\[[^\]]+\])/)[1]);
  assert.ok(topKeys.includes("format") && skillText.includes(SCRIPT_FORMAT), "format key and SCRIPT_FORMAT aligned");
  for (const key of ["base", "language", "cast", "beats"]) {
    assert.ok(topKeys.includes(key), `TOP_KEYS missing ${key}`);
    assert.ok(skillText.includes(`\`${key}\``), `SKILL.md documents key \`${key}\``);
  }
});

// --------------------------------------------------------------------- CLI command & flag contract helpers
const extractCliCommands = (src) => {
  const start = src.indexOf("const commands = {");
  assert.ok(start >= 0, "story-author.mjs has `const commands = {` table");
  const end = src.indexOf("\n};", start);
  assert.ok(end > start, "commands table closing brace found");
  const block = src.slice(start, end);
  return new Set([...block.matchAll(/^ {2}async ([a-zA-Z0-9_]+)\(/gm)].map((m) => m[1]));
};

const extractDocumentedCliSubcommands = (text) => {
  const procedure = text.split("## Procedure")[1]?.split("## Director rules")[0] || "";
  const found = new Set();
  for (const m of procedure.matchAll(/`([^`\n]+)`/g)) {
    const span = m[1].trim();
    if (!/<[a-zA-Z]|\S+\.json\b/.test(span)) continue;
    const tok = span.match(/^([a-z][a-z0-9-]*)\s/);
    if (tok) found.add(tok[1]);
  }
  return [...found].sort();
};

const unknownSubcommands = (subcommands, cliCommands) => subcommands.filter((c) => !cliCommands.has(c));

test("P2-7 SKILL.md CLI subcommands and flags match scripts/story-author.mjs commands and opts", () => {
  const cliCommands = extractCliCommands(cliSrc);
  assert.deepEqual([...cliCommands].sort(), ["base", "bases", "build", "check", "model", "models", "new", "render"]);

  const docCommands = extractDocumentedCliSubcommands(skillText);
  assert.deepEqual(docCommands, ["base", "bases", "build", "check", "model", "models", "new", "render"]);
  assert.deepEqual(unknownSubcommands(docCommands, cliCommands), []);

  // Mutation self-test without touching SKILL.md on disk: a typo'd subcommand must be caught by the helper.
  const anchor = "`build story.json --name <name>`";
  assert.ok(skillText.includes(anchor), "mutation anchor still present in SKILL.md");
  const mutated = skillText.replace(anchor, "`buid-story story.json --name <name>`");
  assert.deepEqual(unknownSubcommands(extractDocumentedCliSubcommands(mutated), cliCommands), ["buid-story"]);

  // CLI `--flag` names in backticked spans must be read from `opts` in story-author.mjs.
  const optsKeys = new Set([
    ...[...cliSrc.matchAll(/\bopts\.([a-zA-Z][a-zA-Z0-9_]*)/g)].map((m) => m[1]),
    ...[...cliSrc.matchAll(/\bopts\[\s*["']([a-zA-Z0-9_-]+)["']\s*\]/g)].map((m) => m[1]),
    ...[...cliSrc.matchAll(/\w+\(opts,\s*["']([a-zA-Z0-9_-]+)["']/g)].map((m) => m[1]),
  ]);
  assert.ok(optsKeys.size >= 10, "extracted CLI opts keys non-trivially");
  const extractFlags = (text) => {
    const flags = new Set();
    for (const m of text.matchAll(/`([^`\n]*--[^`\n]*)`/g)) {
      for (const f of m[1].matchAll(/--([a-zA-Z][a-zA-Z0-9-]*)/g)) flags.add(f[1]);
    }
    return [...flags].sort();
  };
  const docFlags = extractFlags(skillText);
  assert.deepEqual(docFlags, ["chrome", "core", "fix", "from", "name", "out", "search", "site", "to"]);
  assert.deepEqual(docFlags.filter((f) => !optsKeys.has(f)), []);
  assert.deepEqual(extractFlags("pass `--definitely-fake-flag 1`").filter((f) => !optsKeys.has(f)), ["definitely-fake-flag"]);
});

test("P2-7 SKILL.md Step 3 beat and field identifiers match grammar KINDS / TOP_KEYS / BEAT_KEYS", () => {
  const topKeys = JSON.parse(scriptSrc.match(/const TOP_KEYS = (\[[^\]]+\])/)[1]);
  const known = new Set([...topKeys, ...KINDS, ...Object.values(BEAT_KEYS).flat()]);
  assert.ok(KINDS.length >= 25, "grammar KINDS non-empty sanity");

  const extractStep3Identifiers = (text) => {
    const step3 = text.split("3. **Start a script.**")[1]?.split("4. **Check.**")[0] || "";
    return [...new Set([...step3.matchAll(/`([A-Za-z][A-Za-z0-9]*)`/g)].map((m) => m[1]))];
  };
  const ids = extractStep3Identifiers(skillText);
  assert.ok(ids.length >= 30, `step 3 extracted ${ids.length} backticked identifiers`);
  const unknownIds = (list) => list.filter((id) => !known.has(id));
  assert.deepEqual(unknownIds(ids), []);

  // Mutation self-test: bogus beat/field spelling must be rejected by the same helper.
  const mutatedIds = extractStep3Identifiers(skillText.replace("later beats are", "later `durationSecTypo` beats are"));
  assert.deepEqual(unknownIds(mutatedIds), ["durationSecTypo"]);
});
