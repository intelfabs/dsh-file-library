# Changelog

All notable changes to `dsh-file-library` are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Verified

- **DeepSeek Harness 0.3.0-rc.5** (Windows 11 x64, 2026-12-24): the packed 0.6.0 build installs into an isolated `web` profile with no compatibility warning, and all 123 offline tests pass on both Node 24.14.0 and the harness-bundled Node 24.22.3. A read-only host scan of 1,039 real session logs in the rc.5 home decoded the current v4 format and indexed 152 image attachments with zero missing objects. A clean Chromium 161 live pass in the isolated rc.5 host passed **36/36 checks**: workspace scoping for 10 fixture attachments, the 480×360 PDF.js cover thumbnail, durable pin persistence and search, built-in Preview for PDF, PNG, TXT, Markdown, CSV, XLSX, DOCX and PPTX, repeated PDF Preview reusing one tab and renewing stored request/expiry without touching the payload mtime, Download-only ZIP and HTML with exact original bytes, and Use in chat filing an identical copy before inserting its `@library` reference into the composer. No plugin code changes were required for 0.3.0-rc.5.

## [0.6.2] - 2026-12-30

### Fixed

- **Agent tool registration on DeepSeek Harness 0.4.0-rc.2.** DSH 0.4 validates registered tool definitions against its raw JSON Schema subset. The previous `output.schema: { type: 'json' }` is rejected (`type` must be a standard JSON Schema type), and the `minimum`/`maximum` keywords on `library_list.limit` and `library_read.maxBytes` are rejected too. All three tools now declare `{ type: 'object' }` outputs, and numeric bounds stay in their descriptions while the execute functions continue to clamp arguments.
- Added a regression test asserting that every agent tool's parameter and output schema stays inside the DSH 0.4 raw JSON Schema subset.

### Verified

- DeepSeek Harness 0.4.0-rc.2 on Windows 11 x64: the installed `ToolsService.register()` accepts `library_list`, `library_read` and `library_use`; the packed 0.6.2 build installs into an isolated `web` profile with no compatibility warning; all **124** offline tests pass on Node 24.14.0 and the harness-bundled Node 24.22.3.
- Clean Chromium live pass in an isolated 0.4.0-rc.2 host: **36/36 checks** covering workspace scope, PDF.js cover thumbnail, pin persistence and search, built-in Preview for PDF, PNG, TXT, Markdown, CSV, XLSX, DOCX and PPTX, repeated PDF Preview tab reuse and TTL renewal without touching payload mtime, Download-only ZIP/HTML with exact original bytes, and Use in chat filing plus composer insertion.
- The sidebar, `__ModuleLoader__` client contract, `webServer.register({ kind: 'prefix' })`, built-in preview handoff and v4 attachment/session formats required no changes for 0.4.0-rc.2.

## [0.6.1] - 2026-12-28

### Changed

- `engines.dsh` now covers the DeepSeek Harness 0.4 line as well: `>=0.2.2-rc.3 <0.3.0-0 || >=0.3.0-rc.1 <0.4.0-0 || >=0.4.0-rc.1 <0.5.0-0`. No plugin code changed; this release is the compatibility declaration for 0.4.0-rc.1.

### Verified

- Windows 11 x64, Node 24.14.0 and harness-bundled Node 24.22.3: all 123 offline tests pass on both.
- DeepSeek Harness 0.4.0-rc.1 (host protocol v5, Node 24.22.3): the host's `evaluatePluginCompatibility` reports `compatible` for 0.3.0-rc.5, 0.4.0-rc.1, 0.4.0 and 0.4.1, and still rejects 0.5.0-0; an isolated `dsh plugin add` of the packed build succeeds with no version exemption, whereas the previous range was rejected and rolled back.
- Host API audit on 0.4.0-rc.1: unchanged `webServer.register({ kind: 'prefix' })` and `tools.register` contracts, all five client injects (`slots`, `sidebarRightTabs`, `sidebarRight`, `sessions`, `conversation`), the `sidebar.right.pane.tab` slot, `sidebarRightTabs.get('text')` with built-in id `@deepseek-ai/dsh-client-ui-sidebar-documentpreview`, and `sidebarRight.openResource` / `mounted.getSnapshot()`. Activation under runtime Cordis 4.3.0 registered one prefix route and the three agent tools.
- Read-only index scan of the real 0.4.0-rc.1 home decoded 1,110/1,110 v4 session logs (232,563 frames, 370 attachment records, 172 unique objects, 0 missing objects, 0 warnings).
- The 0.6.0 code-identical packed build was installed into the Desktop profile via the app's plugin manager for live GUI testing; full 0.4.0-rc.1 sidebar/preview acceptance remains to be confirmed in the running app.

## [0.6.0] - 2026-12-19

### Added

- **Preview in DSH's installed document viewer.** Preview is now an asynchronous host preparation followed by a public right-sidebar handoff (`ctx.sidebarRight.openResource(address, { kind: 'text' })`). It opens as a normal right-sidebar tab beside the File library and never calls `window.open`, relies on browser windows or shows pop-up-blocker text. Live registration of the built-in `text` type and the public opener are checked at runtime; when absent or shadowed, eligible rows fall back to Download.
- **Bounded host preview cache** (`lib/previews.js`, `$DSH_HOME/cache/dsh-file-library/previews/`). Each entry is a separate read-only regular copy plus a private `.meta.json` sidecar, produced by streaming the indexed original into a unique temporary directory, verifying byte count and SHA-256 against the index, and atomically renaming it into place. No hard links, no symlinks, no workspace or attachment-store writes. Metadata records only version, key, digest, bytes, media type, suffix, safe alias, creation time, last Preview request time and expiry.
- **Eligibility and limits owned by the host.** `/index` rows carry `preview: { supported: true }` or `{ supported: false, reason }` (`missing`, `unsupported-format`, `exceeds-viewer-limit`, `exceeds-cache-limit`). Covered: PDF; PNG/JPEG/GIF/WebP/BMP/ICO; Markdown; plain text/code; CSV/TSV/XLS/XLSX; DOC/DOCX/PPT/PPTX through DSH Office-to-PDF. Host caps: 32 MiB complete-file viewers, 16 MiB spreadsheets, cache cap for paged text, 256 MiB cache payload default. HTML/HTM/SVG, archives, audio/video, unknown binaries, AVIF/TIFF/HEIC, ODT/ODS/RTF and oversized files are Download-only.
- **Typed `POST /preview`** accepting only `{ sha256, sessionId }`, with `invalid-request`, `invalid-session`, `unknown-session`, `not-indexed`, `missing-bytes`, `unsupported-format`, `too-large`, `cache-unavailable` and `io-error` failures. It returns the documented `dsh-resource://file/session/<sessionId>/<encoded absolute preview path>` address plus alias and expiry; GET/HEAD are 405 and never prepare or renew. Absolute cache paths stay out of index rows and agent tools.
- **Forced download form** `/object/<sha>?download=1`: untouched original bytes, original filename, `Content-Disposition: attachment` and `application/octet-stream`, even for normally inline PDFs/images. Ordinary `/object/<sha>` streaming, Range, HEAD, ETag and its inline allowlist are unchanged.
- **Retention and cleanup policy.** Default TTL is 24 hours from the most recent Preview request; every successful request (including a hit on an expired-but-unswept or already-open entry) advances last-request/expiry without touching payload mtime. Eviction is oldest-last-request-first with no open-tab exemption. One non-blocking sweep starts at plugin activation, then hourly; unloading stops the timer. Sweeps remove expired entries, abandoned temporaries, orphans and malformed metadata, never follow symlinks/junctions and never leave the `previews/` directory. Locked copies stay accounted for and are retried; a preview that cannot fit after successful deletion is declined clearly rather than overstating the cap. TTL, cap and interval are configurable through `config.limits.previewTtlMs`, `previewMaxBytes`, `previewSweepIntervalMs`.
- **Fallback controls and tests.** Preview-eligible rows say Preview with a separate Download link beside it; ineligible and over-limit rows say Download only; missing rows stay disabled; per-row Preparing state suppresses duplicate clicks and is restored after success or failure. Failure shows bounded status text while Download/File this remain usable. 32 new offline tests (123 total) cover eligibility, boundaries, aliases/encoding, copy/renewal/rebuild, sweep/eviction/locks, concurrency, typed routes, forced download, lifecycle wiring and the DOM-free client flow. PDF.js cover thumbnails remain on their original `/object` source and browser-memory cache.

### Changed

- `README.md`, `docs/DETAIL.md` and this changelog now describe the indexed original -> disposable cache copy -> ordinary built-in right-sidebar preview flow, the format/size table, the `previews/` cache path, and the accepted retention limitation.

### Verified

- Windows 11 x64, Node 24.14.0 and harness-bundled Node 24.22.3: all 123 offline tests pass on both.
- Installed DeepSeek Harness 0.3.0-rc.4, isolated `web` profile with the packed build, fresh Edge window driven through computer use on Windows 11: PDF, raster PNG, plain text, Markdown, CSV, XLSX, DOCX and PPTX rendered in their intended built-in right-sidebar viewers without a browser window/pop-up; File library stayed available in the strip; re-requesting PDF Preview kept two tabs, advanced stored last-request/expiry and left payload mtime unchanged (24.00 h TTL). With `previewTtlMs=30000`, `previewMaxBytes=70000`, `previewSweepIntervalMs=1000`: the 2.8 MiB PDF was Download-only, an open PNG copy was swept after TTL and recreated by Preview, a DOCX request evicted the still-open PNG copy, DSH's viewer showed its own missing-file state, and Preview again rebuilt the copy and recovered. Downloading the Download-only archive saved `archive.zip` with original name, 131 bytes and matching SHA-256.
- The final Desktop live pass ran on Windows 11 x64 against the installed 0.3.0-rc.4 plugin in the already-running window, without a host restart. PDF, raster PNG and JPEG, plain text, JavaScript, Markdown, CSV, XLSX, DOCX and PPTX rendered in their intended built-in right-sidebar viewers beside File library, with no new window or pop-up. Re-requesting PDF Preview revealed the same viewer tab rather than duplicating it, advanced stored `lastRequestedAt`/`expiresAt` by 57.535 s, and kept the cached copy's mtime unchanged. The type and search filters and pin/unpin shelf worked after previewing. Unsupported ZIP and excluded HTML were Download-only; downloading the ZIP preserved its original filename and SHA-256. A damaged PDF surfaced DSH's own `Cannot display PDF: Invalid PDF structure.` state, while the library retained usable Download and enabled File this controls; downloading it also preserved the original filename and SHA-256. A Step 0 probe in the same installed runtime confirmed the bridge outside the workspace, public API error text for an unregistered kind, and Windows EBUSY lock behavior.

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

[0.6.0]: https://github.com/intelfabs/dsh-file-library/releases/tag/v0.6.0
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
