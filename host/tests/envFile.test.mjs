import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { ROOT, loadDotEnv } from "../config.js";
import { tmpDir } from "./helpers.mjs";

test("loadDotEnv loads a dotenv file without overriding OS env, honors OURNOTES_ENV_FILE, and ignores missing paths", () => {
  const root = tmpDir("ournotes-dotenv-unit-");
  const defaultEnv = path.join(root, ".env");
  const altEnv = path.join(root, "alt.env");
  fs.writeFileSync(defaultEnv, "OURNOTES_SYNTH_KEEP=from-default\nOURNOTES_SYNTH_FROM_FILE=default-file\n");
  fs.writeFileSync(altEnv, "OURNOTES_SYNTH_FROM_FILE=alt-file\nOURNOTES_SYNTH_EXTRA=alt-extra\n");

  const keys = ["OURNOTES_SYNTH_KEEP", "OURNOTES_SYNTH_FROM_FILE", "OURNOTES_SYNTH_EXTRA", "OURNOTES_ENV_FILE"];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  const warnings = [];
  const logger = { warn: (m) => warnings.push(m) };
  try {
    process.env.OURNOTES_SYNTH_KEEP = "already-in-os-env";
    delete process.env.OURNOTES_SYNTH_FROM_FILE;
    delete process.env.OURNOTES_SYNTH_EXTRA;
    delete process.env.OURNOTES_ENV_FILE;

    const r1 = loadDotEnv({ root, logger });
    assert.equal(r1.loaded, true);
    assert.equal(r1.file, defaultEnv);
    assert.equal(process.env.OURNOTES_SYNTH_KEEP, "already-in-os-env", "existing OS env is never overwritten");
    assert.equal(process.env.OURNOTES_SYNTH_FROM_FILE, "default-file");

    // Explicit envPath and relative OURNOTES_ENV_FILE resolved against root.
    delete process.env.OURNOTES_SYNTH_FROM_FILE;
    process.env.OURNOTES_ENV_FILE = "alt.env";
    const r2 = loadDotEnv({ root, logger });
    assert.equal(r2.loaded, true);
    assert.equal(r2.file, altEnv);
    assert.equal(process.env.OURNOTES_SYNTH_FROM_FILE, "alt-file");
    assert.equal(process.env.OURNOTES_SYNTH_EXTRA, "alt-extra");
    assert.equal(process.env.OURNOTES_SYNTH_KEEP, "already-in-os-env");

    // Missing file and directory path: silent no-op, never throws.
    const r3 = loadDotEnv({ envPath: path.join(root, "missing.env"), logger });
    assert.equal(r3.loaded, false);
    const r4 = loadDotEnv({ envPath: root, logger });
    assert.equal(r4.loaded, false);
    assert.deepEqual(warnings, []);
  } finally {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
    }
  }
});

test("bare-metal check.mjs and main.js --check auto-load .env before loadConfig and OS env still wins", () => {
  const dir = tmpDir("ournotes-dotenv-e2e-");
  const dotenv = path.join(dir, "synthetic.env");
  const yamlFile = path.join(dir, "config.yaml");
  const outDir = path.join(dir, "out").replace(/\\/g, "/");
  const cacheDir = path.join(dir, "cache").replace(/\\/g, "/");
  fs.writeFileSync(dotenv, [
    "OURNOTES_LLM_MODEL=dotenv-synthetic-model",
    "OURNOTES_LLM_API_KEY=synthetic-test-key-123456",
    "OURNOTES_TTS_ENABLED=false",
    "",
  ].join("\n"));
  fs.writeFileSync(yamlFile, [
    "paths:",
    `  output: ${JSON.stringify(outDir)}`,
    `  cache: ${JSON.stringify(cacheDir)}`,
    "tts:",
    "  enabled: false",
    "",
  ].join("\n"));

  const runNode = (args, extraEnv) => {
    const env = { ...process.env };
    for (const k of ["OURNOTES_LLM_MODEL", "OURNOTES_LLM_API_KEY", "OURNOTES_TTS_ENABLED",
                     "OURNOTES_CONFIG", "OURNOTES_CONFIG_PATH", "NODE_OPTIONS"]) delete env[k];
    Object.assign(env, extraEnv);
    const r = spawnSync(process.execPath, args, { cwd: dir, env, encoding: "utf8", timeout: 60_000 });
    assert.equal(r.error, undefined, r.error ? String(r.error) : undefined);
    const start = r.stdout.indexOf("{");
    assert.ok(start >= 0, `expected JSON on stdout, got: ${r.stdout}\n${r.stderr}`);
    return JSON.parse(r.stdout.slice(start));
  };

  // 1) host/tools/check.mjs via OURNOTES_ENV_FILE
  const rep1 = runNode([path.join(ROOT, "host", "tools", "check.mjs"), "--json", "--config", yamlFile], {
    OURNOTES_ENV_FILE: dotenv,
  });
  assert.ok(rep1.checks.llm.detail.startsWith("dotenv-synthetic-model @ "), rep1.checks.llm.detail);
  assert.ok(!rep1.warnings.some((w) => w.message && w.message.includes("no value in OURNOTES_LLM_API_KEY")),
    "API key from synthetic .env reached config.secrets");

  // 2) OS env overrides .env in the real entry point
  const rep2 = runNode([path.join(ROOT, "host", "tools", "check.mjs"), "--json", "--config", yamlFile], {
    OURNOTES_ENV_FILE: dotenv, OURNOTES_LLM_MODEL: "os-env-override-model",
  });
  assert.ok(rep2.checks.llm.detail.startsWith("os-env-override-model @ "), rep2.checks.llm.detail);

  // 3) host/main.js --check auto-loads via OURNOTES_ENV_FILE without --env-file flag
  const rep3 = runNode([path.join(ROOT, "host", "main.js"), "--check"], { OURNOTES_ENV_FILE: dotenv });
  assert.ok(rep3.checks.llm.detail.startsWith("dotenv-synthetic-model @ "), rep3.checks.llm.detail);

  // 4) Missing OURNOTES_ENV_FILE is a silent no-op (does not crash), and Node --env-file= still composes cleanly.
  const rep4 = runNode([`--env-file=${dotenv}`, path.join(ROOT, "host", "main.js"), "--check"], {
    OURNOTES_ENV_FILE: path.join(dir, "nonexistent.env"),
  });
  assert.ok(rep4.checks.llm.detail.startsWith("dotenv-synthetic-model @ "), rep4.checks.llm.detail);
});
