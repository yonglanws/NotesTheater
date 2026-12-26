import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { loadConfig } from "../config.js";
import { isRustExporterAvailable, resetRustExporterCache } from "../export/rustExporter.js";
import { keepFramesEnabled } from "../render/renderer.js";
import { parseEnvBool, parseEnvFlag } from "../util/envBool.js";
import { quietLogger, tmpDir } from "./helpers.mjs";

const withRustEnv = (value, fn) => {
  const saved = process.env.OURNOTES_USE_RUST_EXPORTER;
  try {
    if (value === undefined) delete process.env.OURNOTES_USE_RUST_EXPORTER;
    else process.env.OURNOTES_USE_RUST_EXPORTER = value;
    return fn();
  } finally {
    if (saved === undefined) delete process.env.OURNOTES_USE_RUST_EXPORTER;
    else process.env.OURNOTES_USE_RUST_EXPORTER = saved;
    resetRustExporterCache();
  }
};

test("shared parseEnvBool and parseEnvFlag token conventions", () => {
  for (const raw of ["0", "false", "no", "off", " OFF ", "No", "FALSE"]) {
    assert.equal(parseEnvBool(raw), false, raw);
  }
  for (const raw of ["1", "true", "yes", "on", " TRUE ", undefined, ""]) {
    assert.equal(parseEnvBool(raw), true, String(raw));
  }
  for (const raw of ["1", "true", "yes", "on", " On "]) assert.equal(parseEnvFlag(raw, false), true, raw);
  for (const raw of ["0", "false", "no", "off", "OFF"]) {
    assert.equal(parseEnvFlag(raw, false), false, String(raw));
    assert.equal(parseEnvFlag(raw, true), false, `explicit false token beats fallback=true for ${raw}`);
  }
  for (const raw of ["", undefined]) assert.equal(parseEnvFlag(raw, false), false, String(raw));
});

test("OURNOTES_USE_RUST_EXPORTER is consistent between loadConfig and runtime exporter across tokens", () => {
  const missingFile = path.join(tmpDir(), "none.yaml");
  const baselineRuntimeEnabled = withRustEnv(undefined, () => isRustExporterAvailable(true));

  for (const raw of ["0", "false", "no", "off", " OFF ", " No ", "FALSE"]) {
    withRustEnv(raw, () => {
      const cfg = loadConfig({ file: missingFile, logger: quietLogger() });
      assert.equal(cfg.video.useRustExporter, false, `config useRustExporter should be false for ${JSON.stringify(raw)}`);
      assert.equal(isRustExporterAvailable(true), false, `runtime exporter should be disabled for ${JSON.stringify(raw)}`);
      assert.equal(isRustExporterAvailable(cfg.video.useRustExporter), false);
    });
  }

  for (const raw of ["1", "true", "yes", "on", " YES ", "On"]) {
    withRustEnv(raw, () => {
      const cfg = loadConfig({ file: missingFile, logger: quietLogger() });
      assert.equal(cfg.video.useRustExporter, true, `config useRustExporter should be true for ${JSON.stringify(raw)}`);
      assert.equal(isRustExporterAvailable(true), baselineRuntimeEnabled, `runtime enabled for ${JSON.stringify(raw)}`);
    });
  }

  // YAML false + enabling env overrides to true; YAML true + disabling env overrides to false.
  const yamlFile = path.join(tmpDir(), "rust-off.yaml");
  fs.writeFileSync(yamlFile, "video:\n  useRustExporter: false\n");
  withRustEnv("yes", () => {
    assert.equal(loadConfig({ file: yamlFile, logger: quietLogger() }).video.useRustExporter, true);
  });
  fs.writeFileSync(yamlFile, "video:\n  useRustExporter: true\n");
  withRustEnv("off", () => {
    assert.equal(loadConfig({ file: yamlFile, logger: quietLogger() }).video.useRustExporter, false);
  });
});

test("OURNOTES_KEEP_FRAMES treats '0'/false/off as false and 1/true/yes/on as true (default false)", () => {
  for (const raw of [undefined, "", "0", "false", "no", "off", " OFF "]) {
    assert.equal(keepFramesEnabled({ OURNOTES_KEEP_FRAMES: raw }), false, String(raw));
  }
  for (const raw of ["1", "true", "yes", "on", " TRUE "]) {
    assert.equal(keepFramesEnabled({ OURNOTES_KEEP_FRAMES: raw }), true, raw);
  }
  const src = fs.readFileSync(new URL("../render/renderer.js", import.meta.url), "utf8");
  assert.ok(!src.includes("!!process.env.OURNOTES_KEEP_FRAMES"));
  assert.ok(!src.includes("!process.env.OURNOTES_KEEP_FRAMES"));
});
