import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import yaml from "js-yaml";
import { ROOT } from "../config.js";

const readRoot = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

test("Dockerfile defines multi-stage builder + runtime with Rust artifacts, malloc tuning, and healthcheck", () => {
  const df = readRoot("Dockerfile");
  assert.match(df, /FROM\s+\$\{PLAYWRIGHT_IMAGE\}\s+AS\s+builder/i);
  assert.match(df, /FROM\s+\$\{PLAYWRIGHT_IMAGE\}\s+AS\s+runtime/i);
  assert.match(df, /BUILD_MIRROR=global/);
  assert.match(df, /rsproxy\.cn/);
  assert.match(df, /npmmirror\.com/);
  assert.match(df, /COPY\s+host\/package\.json\s+\.\/host\/package\.json/);
  assert.match(df, /npm run build:rust/);
  assert.match(df, /ournotes-export-napi\.node/);
  assert.match(df, /ournotes-export-rs/);
  assert.match(df, /npm prune --omit=dev/);
  assert.match(df, /fonts-noto-cjk/);
  assert.match(df, /MALLOC_ARENA_MAX=2/);
  assert.match(df, /MALLOC_MMAP_THRESHOLD_=131072/);
  assert.match(df, /OURNOTES_ASSETS_CLOUD_ONLY=true/);
  assert.match(df, /^COPY\s+personas\s+\.\/personas$/m, "Dockerfile runtime stage must copy built-in personas into /app/personas");
  assert.match(df, /HEALTHCHECK[\s\S]*\/api\/v1\/health/);
  assert.match(df, /ENTRYPOINT\s+\["\/usr\/local\/bin\/docker-entrypoint\.sh"\]/);
  assert.match(df, /CMD\s+\["node",\s*"host\/main\.js"\]/);
});

test("docker-compose base and GPU overlays parse cleanly and align service/init/malloc/device settings", () => {
  const base = yaml.load(readRoot("docker-compose.yml"));
  const nvidia = yaml.load(readRoot("docker-compose.nvidia.yml"));
  const intel = yaml.load(readRoot("docker-compose.intel.yml"));

  assert.ok(base?.services?.["notes-theater"]);
  const svc = base.services["notes-theater"];
  assert.equal(svc.image, "notes-theater:latest");
  assert.equal(svc.init, true);
  assert.equal(svc.shm_size, "2gb");
  assert.equal(svc.stop_grace_period, "150s");
  assert.equal(svc.restart, "unless-stopped");
  assert.ok(String(svc.environment?.MALLOC_ARENA_MAX || "").includes("2"));
  assert.ok(String(svc.environment?.MALLOC_MMAP_THRESHOLD_ || "").includes("131072"));
  assert.equal(svc.environment?.NODE_OPTIONS, "${NODE_OPTIONS:---max-old-space-size=1536}",
    "base compose explicitly interpolates NODE_OPTIONS with the 1536 MB default");
  assert.ok(Array.isArray(svc.volumes) && svc.volumes.some((v) => String(v).includes("/app/output")));
  assert.ok(Array.isArray(svc.volumes) && svc.volumes.some((v) => String(v).includes("/app/cache")));

  // NVIDIA overlay
  const nvSvc = nvidia?.services?.["notes-theater"];
  assert.ok(nvSvc);
  assert.equal(nvSvc.environment.OURNOTES_GPU_PROFILE, "nvidia");
  assert.equal(nvSvc.deploy.resources.reservations.devices[0].driver, "nvidia");
  assert.ok(nvSvc.deploy.resources.reservations.devices[0].capabilities.includes("video"));

  // Intel overlay
  const inSvc = intel?.services?.["notes-theater"];
  assert.ok(inSvc);
  assert.equal(inSvc.environment.OURNOTES_GPU_PROFILE, "intel");
  assert.ok(inSvc.devices.includes("/dev/dri:/dev/dri"));
  assert.equal(inSvc.ipc, "host");
  assert.equal(inSvc.environment.NODE_OPTIONS, svc.environment.NODE_OPTIONS,
    "intel overlay and base compose share the same NODE_OPTIONS default interpolation");
});

test("bare-metal npm start sets cross-platform --max-old-space-size=1536 and V8 heap limit matches expectation", () => {
  const rootPkg = JSON.parse(readRoot("package.json"));
  const hostPkg = JSON.parse(readRoot("host/package.json"));
  assert.equal(rootPkg.scripts.start, "node --max-old-space-size=1536 host/main.js");
  assert.equal(hostPkg.scripts.start, "node --max-old-space-size=1536 main.js");
  for (const script of [rootPkg.scripts.start, hostPkg.scripts.start]) {
    assert.doesNotMatch(script, /(?:^|\s)NODE_OPTIONS=/, "start scripts must not use POSIX-only inline env assignment");
  }

  // Dockerfile still sets container ENV NODE_OPTIONS default matching compose/start.
  assert.match(readRoot("Dockerfile"), /NODE_OPTIONS=--max-old-space-size=1536/);

  const cleanEnv = { ...process.env };
  delete cleanEnv.NODE_OPTIONS;
  const probeHeapMb = (args = [], env = cleanEnv) => Number(execFileSync(
    process.execPath, [...args, "-e", "process.stdout.write(String(require('v8').getHeapStatistics().heap_size_limit / 1048576))"],
    { env, encoding: "utf8" },
  ).trim());

  // Note: on Node 24 heap_size_limit also includes young-generation reserve (~192 MB on x64), so with
  // --max-old-space-size=1536 the measured heap_size_limit is 1728 MB (1536 MB old-space + 192 MB reserve).
  const viaFlag1536 = probeHeapMb(["--max-old-space-size=1536"]);
  const viaEnv1536 = probeHeapMb([], { ...cleanEnv, NODE_OPTIONS: "--max-old-space-size=1536" });
  const viaFlag1024 = probeHeapMb(["--max-old-space-size=1024"]);
  const uncapped = probeHeapMb([]);

  for (const mb of [viaFlag1536, viaEnv1536]) {
    assert.ok(mb >= 1536 && mb <= 1536 * 1.25, `heap_size_limit ${mb} MB within expected range [1536, 1920]`);
  }
  assert.equal(viaFlag1536, viaEnv1536, "CLI flag and NODE_OPTIONS produce identical heap limit");
  assert.ok(viaFlag1536 < uncapped, `capped heap limit (${viaFlag1536}) < uncapped default (${uncapped})`);
  assert.ok(Math.abs((viaFlag1536 - viaFlag1024) - 512) <= 32,
    `1536 vs 1024 old-space caps differ by ~512 MB (got ${viaFlag1536 - viaFlag1024} MB)`);
});

test(".dockerignore and .env.example protect secrets and exclude heavy local artifacts", () => {
  const ignore = readRoot(".dockerignore");
  for (const required of ["node_modules", "native/ournotes-export-rs/target", "config.yaml", ".env", "!.env.example", "output", "cache"]) {
    assert.ok(ignore.split(/\r?\n/).includes(required), `.dockerignore missing: ${required}`);
  }
  assert.doesNotMatch(
    ignore,
    /^personas\/?$/m,
    ".dockerignore must not exclude built-in personas/ directory",
  );
  assert.match(
    ignore,
    /^!personas\/\*\*\/\*\.md$/m,
    ".dockerignore must explicitly include personas/**/*.md despite root *.md rule",
  );

  const envExample = readRoot(".env.example");
  for (const key of [
    "MALLOC_ARENA_MAX=2",
    "MALLOC_MMAP_THRESHOLD_=131072",
    "OURNOTES_LLM_API_KEY=",
    "OURNOTES_GPU_PROFILE=",
    "OURNOTES_MEMORY_PROFILE=",
    "OURNOTES_ASSETS_CLOUD_ONLY=true",
    "OURNOTES_BGM_VOLUME=0.7",
    "OURNOTES_ALLOW_PRIVATE_SERVICE_ENDPOINTS=",
    "/app/personas",
  ]) {
    assert.ok(envExample.includes(key), `.env.example missing: ${key}`);
  }
  assert.ok(!/OURNOTES_LLM_API_KEY=sk-/.test(envExample), ".env.example must not contain real API keys");
});

test("docker/entrypoint.sh uses strict bash, discovers full Chromium, handles GPU presets, and never prints secrets", () => {
  const raw = readRoot("docker/entrypoint.sh");
  assert.ok(raw.startsWith("#!/usr/bin/env bash\n"));
  assert.ok(raw.includes("set -euo pipefail"));
  assert.ok(raw.includes('exec "$@"'));
  assert.ok(raw.includes("discover_full_chromium"));
  assert.ok(raw.includes("chrome-linux64/chrome"));
  assert.ok(raw.includes('gpu_mode_raw="${OURNOTES_GPU_PROFILE:-${OURNOTES_GPU_MODE:-}}"'));
  assert.ok(raw.includes("OURNOTES_CHROME_ARGS"));
  assert.ok(raw.includes("OURNOTES_RENDER_GPU"));
  assert.ok(raw.includes("OURNOTES_FFMPEG_ENCODER"));
  assert.ok(raw.includes("OURNOTES_VIDEO_ENCODER"));
  // Secret hygiene: never interpolate raw secret values in the startup banner
  const bannerStart = raw.indexOf("cat <<EOF");
  assert.ok(bannerStart > 0);
  const banner = raw.slice(bannerStart);
  assert.ok(!banner.includes("${OURNOTES_LLM_API_KEY"));
  assert.ok(!banner.includes("${OURNOTES_API_KEY"));
  assert.ok(banner.includes("${llm_key_status}"));
  assert.ok(banner.includes("${api_auth_status}"));
  assert.equal(raw.includes("\r"), false, "docker/entrypoint.sh must use LF line endings");
  assert.ok(raw.includes("persona_dirs_trimmed="));
  assert.ok(raw.includes('elif [ -d "/app/personas" ]; then'));
  assert.ok(banner.includes("personas=${persona_status}"));
});
