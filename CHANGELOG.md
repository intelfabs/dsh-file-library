# Changelog

All notable changes to `dsh-file-library` are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.5.0] - 2026-12-17

### Added

- **Lazy PDF cover thumbnails.** PDF cards render their first page to a 480×360 WebP preview on a neutral 4:3 backdrop, in both grid and list views. PDF.js 6.5.438 is vendored under `lib/vendor/pdfjs` (browser build, worker, CMaps, standard fonts and optional codec/ICC assets; licence files included) and served from a versioned, same-origin allowlist route. It is dynamically imported only when a PDF card approaches the `.dfl-scroll` viewport, never from a CDN and never at install time.
- **Bounded browser scheduler and cache.** PDF jobs deduplicate by SHA, run at most two at a time, release page/document/worker resources after encoding, and are cancelled/aborted when the last subscribed card unmounts. Finished Blob URLs live in a 24-entry / 12 MiB LRU with revocation on eviction, reused across filter and Grid/List remounts. Sources over 32 MiB, renders over 15 seconds, damaged or encrypted PDFs stay on the existing type card without retry loops; the fallback remains visible underneath until an image is ready.
- **PDF thumbnail test coverage.** Offline tests cover the versioned asset route (MIME types, ETag/304, HEAD, allowlist, cross-site and method refusal), fallback/ready markup, source eligibility, concurrency and queueing, duplicate subscribers, cache reuse, negative caching, LRU eviction by count and bytes with URL revocation, queued/running cancellation, oversized output and render timeouts.

### Changed

- The File library's PDF cards no longer stay permanently on a text-only placeholder. The original `/object/<sha>` route, its Range support and the **Open/Preview** action are unchanged; image thumbnails and `/thumb/<sha>` stay on their existing path.
- README, `docs/DETAIL.md` and the vendored runtime's notes document the assets, memory-only cache, caps, fallback behaviour and update procedure.

### Verified

- Windows 11 x64: 91 offline tests pass on both system Node 24.14.0 and the harness-bundled Node 24.22.3; no native module or install-time build was added.
- Isolated DeepSeek Harness 0.3.0-rc.3 web-profile host driven in headless Edge (Chromium): opening File library requested the same-origin PDF.js scripts only then; `Scaling the Supply Peak.pdf` rendered at 480×360 as WebP; Grid → List → Grid remounts added zero PDF/PDF.js requests and kept the cached image; a malformed PDF stayed on the PDF type card; no runtime errors were logged. The renderer was also tested under the host's `script-src 'self'` CSP.

## [0.4.0] - 2026-12-17

### Added

- **Pinned files shelf.** Every grid card and list row now has an always-visible pushpin control. Pinned files move into a dedicated **Pinned** section at the top of the library, ordered by newest pin first, with an accent-filled pin, tinted card, left accent edge, and a `Pinned` label. Unpinning returns the file to its original recency position.
- **Durable host-wide pin state.** Pins are keyed by attachment SHA-256 and stored apart from the disposable index cache at `$DSH_HOME/dsh-file-library/pins.v1.json`. Writes are explicit set-to-true/false operations, serialized and atomic. Repeated pins keep their original timestamp; repeated unpins are no-ops. A corrupt or unsupported store fails closed and is never overwritten.
- **Pin API and index metadata.** `POST /plugins/dsh-file-library/pin` accepts `{ sha, pinned }` with the existing same-origin, JSON, SHA validation, and body cap. `/index` rows gain `pinned`, `pinnedAt`, and `recencyRank`; pinned rows are ordered across the whole indexed candidate set before the response limit is applied.
- **Pinned shortcuts stay visible.** A file pinned on the host remains in the Pinned section in workspace scope even when it came from another workspace, where it is labelled **Other workspace**. Unpinning such a shortcut from workspace scope restores the strict workspace filter.
- **Agent listing metadata.** `library_list` now returns `pinned` and `pinnedAt`, lists pinned results first, and includes host-wide pinned shortcuts in workspace scope with their real state (`global` when from another workspace), so the agent and panel see the same pinned shelf. Unpinning restores strict workspace scope. It still has no pin-writing capability.
- **Pin test coverage.** New tests cover store idempotency and concurrent writes, corrupt-store preservation, cross-workspace scope in both `/index` and `library_list`, pinned-first ordering against the whole index when it is larger than the response page, agent listing and unpin restoration, client grouping and accessibility attributes, ordering and rollback ranks, pending controls, and degraded pin storage.

### Changed

- The right-sidebar library opens with pinned files as the first content section when matches exist. Search and type filters continue to apply to pinned files.
- Pin actions update the affected row optimistically; a failed request rolls back only that row, and an unavailable or damaged pin store shows a warning while leaving ordinary browsing usable.
- README, technical notes, and rollback guidance now document the durable pin file and host-wide (not per-account) pin semantics.
- `engines.dsh` is now `>=0.2.2-rc.3 <0.3.0-0 || >=0.3.0-rc.1 <0.4.0-0`. The earlier single range did not match `0.3.0-rc.*` under standard semver prerelease rules; the explicit 0.3 clause includes 0.3.0-rc.1 through later 0.3.x releases and still stops before 0.4.0-0.

### Verified

- Windows 11 x64: 80 offline tests pass on both the system Node 24.14.0 and the harness-bundled Node 24.22.3 (five consecutive full runs on each). The asynchronous-index tests now wait for cache writes to settle before deleting their temporary home.
- DeepSeek Harness 0.3.0-rc.3 desktop on Windows 11 x64: the File library rendered its **Pinned** section and always-visible pushpins; pinning an existing PDF persisted its digest and timestamp to `$DSH_HOME/dsh-file-library/pins.v1.json`; a freshly mounted library restored the pin from disk; **Use in chat** inserted the quoted `@"library/…"` reference into the composer. The test draft was cleared without sending.

## [0.3.0] - 2026-12-13

### Added

- `engines.dsh` declares support for DeepSeek Harness `>=0.2.2-rc.3 <0.4.0-0`, including the 0.3.0 line.
- Compatibility notes in `README.md` and `docs/DETAIL.md` list the 0.3.0-rc.1 APIs and data formats that were verified.

### Changed

- Version references in the README, CLI example and generated `INDEX.md` footer now read 0.3.0.

### Verified

- DeepSeek Harness 0.3.0-rc.1 (Windows 11 x64, Node 24.14.0): all 71 offline tests pass; the plugin composes into a 0.3.0 profile with no compatibility warning. No functional code change was required for 0.3.0.

[0.5.0]: https://github.com/intelfabs/dsh-file-library/releases/tag/v0.5.0
[0.4.0]: https://github.com/intelfabs/dsh-file-library/releases/tag/v0.4.0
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
