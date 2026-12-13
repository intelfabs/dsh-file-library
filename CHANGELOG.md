# Changelog

All notable changes to `dsh-file-library` are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.3.0] - 2026-12-13

### Added

- `engines.dsh` declares support for DeepSeek Harness `>=0.2.2-rc.3 <0.4.0-0`, including the 0.3.0 line.
- Compatibility notes in `README.md` and `docs/DETAIL.md` list the 0.3.0-rc.1 APIs and data formats that were verified.

### Changed

- Version references in the README, CLI example and generated `INDEX.md` footer now read 0.3.0.

### Verified

- DeepSeek Harness 0.3.0-rc.1 (Windows 11 x64, Node 24.14.0): all 71 offline tests pass; the plugin composes into a 0.3.0 profile with no compatibility warning. No functional code change was required for 0.3.0.

[0.3.0]: https://github.com/intelfabs/dsh-file-library/releases/tag/v0.3.0

## [0.2.6] - 2026-12-08

### Added

- `refreshing` in `status()` and the `/index` and `/status` responses. The sidebar re-fetches briefly after a background rebuild settles, with a bounded poll that stops on unmount; existing rows stay visible with an “Updating…” indicator.
- `autoReindexMs` in `DEFAULT_LIMITS` and the README, configurable through `config.limits`.
- Tests for non-blocking stale reads, cold starts, no-op rebuilds and rebuild backoff, plus a client view test.
- `CHANGELOG.md` is included in the published package.

### Changed

- Index reads no longer wait for a rebuild: a stale listing serves the rows it already has and rebuilds in the background. `POST /reindex` and `?refresh=1` still wait.
- A fresh install no longer blocks on the first scan. Reads and all three agent tools report `state: 'building'` and a clear “index is still building” message instead of waiting.
- Rebuilds skip rewriting the 539 KB cache when the session/entry digest is unchanged, refreshing `generatedAt` in memory only.
- A failed background rebuild backs off for 30 seconds before another stale read may retry; `error` remains in `status()`.
- Test servers skip ephemeral ports that WHATWG `fetch` refuses (the “bad port” list), fixing a flaky host smoke test on Windows.

### Fixed

- Misleading comments about cold-start behaviour in `index.js` and `lib/library.js`.

[0.2.6]: https://github.com/intelfabs/dsh-file-library/releases/tag/v0.2.6
