# Contributing

Thank you for helping. This document covers the branches, the commit conventions, the tests, and the data policy.

## Data policy

**Never commit game data.** This repository contains no game assets: no charts, story files, textures, shaders, audio,
or files derived from them, and no screenshots or recordings of them in tests or fixtures. Tests use synthetic inputs
only. `resources/` (downloaded by `host/tools/fetch-story.mjs`), `output/`, `cache/`, `config.yaml` and `voices.yaml`
are operator-local and ignored by Git.

## Development

Node.js 22 or later (CI uses Node 24). Install once at the repository root; `host/` is an npm workspace, so this
also installs `js-yaml`, `ffmpeg-static` and the site-format engine. The JavaScript host and story engine are plain
ESM with no bundler build step; the native Rust exporter in `native/ournotes-export-rs/` is built separately with
`npm run build:rust` (requires a Rust toolchain with `cargo`) and is prebuilt in the Docker image. Without the Rust
build artifacts, export falls back to the JS/FFmpeg paths.

```sh
npm install
npm test               # unit tests: node --test tests/unit/*.test.mjs
npm run test:host      # queue, LLM routing, AI, TTS, audio, render pool, Docker, API (needs Rust build artifacts; see below)
npm run test:stories   # official baseline, AI quality gate, command/frame audit unit tests
npm run test:rust      # Rust native exporter workspace tests (requires cargo)
npm run lint           # ESLint (eslint.config.js)
npm run build:rust     # build release Rust CLI & NAPI addon — REQUIRED before `npm run test:host` on a fresh checkout
npm run check          # config.yaml, ffmpeg, Chrome, story site, voices (bare-metal does not auto-read .env; use `node --env-file=.env host/tools/check.mjs`)
npm run tts:check      # list voices (requires tts.enabled: true even for list-only); add -- --synthesize to synthesize samples
npm start              # node host/main.js, API on http://127.0.0.1:9881 (bare-metal does not auto-read .env: use `node --env-file=.env host/main.js` or export first)
```

`host/tests/rustExport.test.mjs` asserts that both the NAPI addon and CLI binary exist and sets no skip when they are
missing, so `npm run build:rust` must be run before `npm run test:host` on a fresh checkout (the CI `release` workflow
currently omits this build step — run `build:rust` locally before tagging). Browser smoke tests also start headless
Chrome unless `OURNOTES_SKIP_BROWSER=1` is set. Bare-metal `npm start`, `npm run check` and `npm run tts:check` do not load
`.env` automatically; export variables in your shell or pass `node --env-file=.env <entry>`. List-only `npm run tts:check`
sends no TTS request, but still exits 1 if `tts.enabled` is `false` or `tts.baseUrl` is empty.

The host is plain ESM in `host/`; the story engine is `src/`. When you change the configuration surface, update
`config.example.yaml`, `.env.example`, `voices.example.yaml`, `docs/host.md`, `docs/tts.md` and the loader tests together.

### Tests

- `tests/unit/`: the story engine, Live2D and director script, synthetic inputs only. Test behaviour the code documents:
  an expected value should come from the definition the module states, not from the current output of the code.
- `host/tests/`: the queue, AI writer, TTS client and voice table, audio mix, HTTP API, page server and renderer.
  The end-to-end render tests are opt-in and need a downloaded story site plus Cubism Core:

  ```sh
  OURNOTES_E2E_SITE=resources/site \
  OURNOTES_E2E_CORE=resources/site/vendor/live2dcubismcore.min.js \
  node --test host/tests/e2e-director.test.mjs
  ```

- `scripts/stories/*.test.mjs` (`npm run test:stories`): unit tests for the official baseline, AI evaluation gate,
  compiled-command audit and frame audit tools. The baseline/eval/audit scripts themselves (`npm run baseline:stories`,
  `npm run eval:stories`, `npm run audit:stories`, `npm run audit:frames`) need real story corpora or a running site/LLM
  and are not part of the default test suites; see [docs/host.md](docs/host.md#测试) for their arguments and prerequisites.
- `native/ournotes-export-rs/` (`npm run test:rust`): Rust unit tests for audio mixing (ducking, SE bus gain, soft limiter),
  encode pipes/hardware probing, the raw-frame bridge, and NAPI bindings.
- `npm run check` is the first stop for a configuration report; it collects every problem at once (unknown keys with a
  spelling suggestion, wrong types, old TTS fields, missing site/voices, unusable ffmpeg/Chrome, a non-loopback server
  without an API key) instead of failing on the first one.

Rendering changes cannot be verified by the tests alone; describe how you checked them in the pull request.

### Fidelity

The player follows the game's own code. Comments name the game class and method a piece of code follows. Behaviour that
lives in the engine's native code (Unity, CRI) rather than in the game's managed code is implemented from the engine's
documented semantics and marked with a comment starting `ENGINE:`. [docs/story-features.md](docs/story-features.md)
lists the supported story features and their limits.

## Branches and pull requests

Work on a topic branch cut from `main` and open pull requests against `main`. On pull requests (and pushes to `main`),
the `lint-commits` workflow runs `conventional commit lint` on commit titles. The `release` workflow runs its `test` job
(`npm test`, `npm run test:host`, `npm run lint`) on version tag pushes and manual `workflow_dispatch` runs, not on pull
requests — run `npm run test:stories` and `npm run test:rust` locally as well before submitting render/audio/AI changes.
Releases are tagged on `main`.

## Commits

Commits follow [Conventional Commits](https://www.conventionalcommits.org/), in English:

```
<type>(<optional scope>): <summary in the imperative, at most 100 characters>
```

Types: `feat`, `fix`, `perf`, `docs`, `refactor`, `test`, `build`, `ci`, `chore`, `style`, `revert`. A breaking change
is marked with `!` after the type or a `BREAKING CHANGE:` footer. The `lint-commits` workflow checks the titles.

Release notes are generated from the commits with [git-cliff](https://git-cliff.org/) (`cliff.toml`): `feat`, `fix`,
`perf`, `docs` and breaking changes appear in them; the other types do not.

## Releases

Versions follow [SemVer](https://semver.org/). This repository is a headless application, not an npm library: releases
are GitHub releases on `https://github.com/yonglanws/NotesTheater`, and nothing is published to npm. A release is a tag
`vX.Y.Z` matching `version` in `package.json`; the release workflow runs the unit and host suites plus lint on a clean
workspace install, checks the tag against `package.json` and `CHANGELOG.md`, and creates the GitHub release.

When generating notes with [git-cliff](https://git-cliff.org/) (`cliff.toml` links to `yonglanws/NotesTheater`), fetch
tags first so previous-version comparisons work. **Do not point `-o` straight at `CHANGELOG.md` blindly**: `cliff.toml`
is a full-file template (`header` + `body`) that skips `chore`/`ci`/`test`/`refactor` commits, so `git-cliff ... -o CHANGELOG.md`
rewrites the whole file and drops hand-written sections such as `Unreleased` or the curated `0.4.0` notes. Generate to a
temporary file (or stdout), review, and merge only the new `## [X.Y.Z]` section into `CHANGELOG.md`:

```sh
git fetch --tags
npx git-cliff@2.14.2 --tag vX.Y.Z   # prints to stdout; inspect and insert the new section into CHANGELOG.md manually
```

Before tagging, bump `version` everywhere it is duplicated (`package.json`, `host/package.json`, and `package-lock.json`
root/host entries) so `package.json` `version` equals `vX.Y.Z` without leading `v`. Note that this checkout is currently
`0.4.0` and already has a `## [0.4.0]` section and a stale `release-notes/v0.4.0.txt` (written before the rename and plugin
removal): pushing tag `v0.4.0` as-is would pass the release checks and publish that stale reviewed note. Always bump to a
new version and update `CHANGELOG.md` (and write a reviewed `release-notes/vX.Y.Z.txt` if desired) before tagging.

The release workflow fails when `CHANGELOG.md` has no `## [X.Y.Z]` section for the tagged version. If a reviewed file
`release-notes/vX.Y.Z.txt` is present at the tag, the release job copies it verbatim as the GitHub release body instead
of the git-cliff output.

## License

By contributing you agree that your contributions are licensed under the repository's license (AGPL-3.0-only, see
[LICENSE](LICENSE)). [LICENSE-EXCEPTION](LICENSE-EXCEPTION) concerns historical `ournotes-player` browser `dist/`
bundles, which this headless-only repository no longer builds or publishes.
