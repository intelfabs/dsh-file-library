Independent implementation. Not affiliated with, and not derived from, Gazesphotograph/dsh-file-library.

# dsh-file-library

A visible, searchable library of every file you have ever sent to DeepSeek Harness — with one-click reuse in any session.

DSH keeps attachment bytes in a content-addressed store, but the original filename survives only inside old session logs. This plugin is the missing bridge: it reads those logs on the host, joins them to the attachment objects, and adds a **File library** tab to the right sidebar. You can see the PDF you sent three months ago, search it by name, file it into the current workspace, and drop `@library/<name>` into the composer.

Version **0.6.2** source tree (DSH 0.4.0 agent-tool schema fix) · MIT · built and tested against **DeepSeek Harness 0.2.2-rc.3, 0.3.0-rc.1, 0.3.0-rc.3, 0.3.0-rc.4, 0.3.0-rc.5, 0.4.0-rc.1 and 0.4.0-rc.2**.

## What it does

- **Indexes, not re-uploads.** Reads both of DSH's content-addressed stores — `$DSH_HOME/attachments/v1/objects/<sha[0:2]>/<sha>` for normalized images and `$DSH_HOME/attachments/v1/file-objects/<sha[0:2]>/<sha>` for every other uploaded file (PDFs, Office documents, archives) — and the multi-frame Zstandard session logs under `$DSH_HOME/sessions/`. Generic files log a name and a byte count but no media type, so the type is derived from the name and a missing name is recovered from the store's named reference link. The original media type, size, sending time and source session title come from the logs; the bytes never move.
- **A real tab.** A new right-sidebar kind `library` with a thumbnail grid/list toggle, type chips (PDF / images / docs / sheets / archives), search over name, type, session and tag, recency sort, and multi-select. It does not reuse or replace the built-in `files` kind.
- **PDF cover previews, on demand.** A PDF card shows page 1 as a 480×360 WebP thumbnail, fitted whole on a neutral backdrop so it works in both the grid and the compact list row. Rendering happens in the browser with a pinned, same-origin PDF.js build (`lib/vendor/pdfjs`, 6.5.438) loaded only when a PDF card approaches the library's viewport. At most two thumbnails render at once; finished Blob URLs sit in a 24-entry / 12 MiB LRU that is reused across view switches, and leaving the viewport cancels queued or active work. Sources larger than 32 MiB, renders taking over 15 seconds, encrypted or damaged PDFs keep the instant `PDF` type card; no PDF error breaks the row, and no thumbnail is written to the host disk. Thumbnails are independent of the full-file **Preview**, which now uses DSH's built-in document viewer.
- **Scoped to the chat you are in.** By default the tab lists only files that belong to the current session's workspace: the ones sent from this chat, plus anything already filed into its `library/`. A **This workspace / All files** switch opens the host-wide view; that choice is remembered for **that chat only**, so a wider view never carries into another chat. In the all-files view a row from another workspace is labelled **Other workspace**. The host resolves the workspace from its own session header; the browser never names a path.
- **Built-in Preview without touching the workspace.** **Preview** asks the host to materialize a separate disposable copy below `$DSH_HOME/cache/dsh-file-library/previews/` and opens it in DSH's own right-sidebar document viewer as a normal tab beside the File library tab. The renderer is chosen by the copy's filename suffix: PDF, PNG/JPEG/GIF/WebP/BMP/ICO, Markdown and plain text/code, CSV/TSV/XLS/XLSX, and DOC/DOCX/PPT/PPTX through DSH's Office-to-PDF conversion. The original attachment, its store entry and the workspace are not changed, and previewing never adds an indexed upload or a filed library entry. Files the viewer does not cover — HTML, SVG, archives, AVIF/TIFF/HEIC, ODT/ODS/RTF, other binaries and files above the viewer or cache limit — say **Download** and save the untouched original as an attachment. Missing rows stay disabled. See [Built-in previews](#built-in-previews).
- **File this (only when you need to edit).** Copies one object to `<session workspace>/library/<name>.<ext>`, updates `library/.manifest.json`, and regenerates a plain-text `library/INDEX.md`. Filing is keyed by SHA-256, so doing it twice is a no-op.
- **Import from this computer.** When the composer's file picker is unavailable, the **⤓** button in the tab takes an absolute path, copies the file byte-for-byte into DSH's attachment store, and lists it like any other file. This is an explicit import; an `@path` reference in a message is still not an upload.
- **Use in chat.** Inserts the `@library/<name>` reference into the current session's composer using DSH's existing `@path` insertion service. The agent reads the file by path. A name with a space is inserted as one quoted token — `@"library/Scaling the Supply Peak.pdf"` — because DSH's unquoted `@path` scan stops at the first space.
- **Pin important files.** Every card and list row carries an always-visible pushpin control. Pinned files move into a dedicated **Pinned** section at the top of the library, newest pin first, with an accent-filled pin, a tinted card and a `Pinned` label. Unpinning returns a file to its ordinary recency position. Pinning is only a shortcut: it never copies, files, opens, moves or deletes a file.
- **Agent tools.** `library_list`, `library_read` and `library_use`: an agent can find a file, read a text file with no copy, and file a copy only when it must edit.
- **Portable by construction.** Every route lives on the host's existing web server. No second listener, no port, no desktop helper, no native module, no UI framework dependency. PDF.js is vendored browser JavaScript served from a pinned allowlist route; nothing is fetched from a CDN or at install time. Preview hands off to the installed DSH's public preview API; it never relies on a browser window or pop-up blocker.

## Layout

```text
┌ File library ───────────────────────── 128 files ┐
│ [ Search name, type or session           / ]     │
│ (All 128) (PDF 41) (Images 63) (Docs 12) (More)  │
│ ┌──────────┐ ┌──────────┐ ┌──────────┐           │
│ │  thumb   │ │  thumb   │ │   PDF    │           │
│ │ Q3.pdf   │ │ chart.png│ │ brief.pdf│           │
│ │ sent 3mo │ │ sent 1y  │ │ sent 2w  │           │
│ │ Q3 review│ │ Charts   │ │ Planning │           │
│ └──────────┘ └──────────┘ └──────────┘           │
│ 2 selected   [File this] [Use in chat] [Clear]   │
└ Enter uses · / searches · Esc clears ────────────┘
```

In list view the same rows become one line each: type badge, name, size, `sent 3 months ago · <session title>`, and a filed marker. At narrow widths the grid collapses to two or three columns; in the fullscreen right-sidebar presentation the panel fills the available height and scrolls internally.

## Install

### Desktop (Settings → Plugins)

1. Open **Settings → Plugins**.
2. Choose **Add plugin** and select this package directory (or a packed `.tgz`).
3. Refresh the page. Open the right sidebar's add control or guide and pick **File library**.

### CLI

```sh
dsh plugin --profile <name> add <path-or-tgz>
```

Examples:

```sh
dsh plugin --profile desktop add ./dsh-file-library-0.6.2.tgz
dsh plugin --profile web add /opt/plugins/dsh-file-library
```

After installation, reload the page. If the plugin manager reports `restart-required` for your surface, restart DSH once; client bundles are reloaded on refresh.

### First run

The first page load no longer waits for the scan: the tab shows an indexing state while the host reads session logs in the background, then re-fetches when the index is ready. The index is cached under `$DSH_HOME/cache/dsh-file-library/`; later starts load that cache immediately and rebuild in the background. A listing older than `autoReindexMs` (30 seconds by default) starts a background re-scan without holding up the response — the tab updates once it settles. The ↻ button and `?refresh=1` still wait for a full re-scan, so a file sent after DSH started appears without restarting the host.

## Using it

| Action | How |
| --- | --- |
| Search | Type in the search field, or press `/` while the tab is visible. |
| Choose the scope | **This workspace** (default) lists the files of the current session's workspace; **All files** lists every file sent to DSH on this host. The choice is remembered per chat, and rows outside the current workspace are labelled **Other workspace**. A file pinned on this host stays visible in both views as an explicit shortcut. |
| Pin / unpin | Click the pushpin at the top-right of a card (or the right edge of a list row). Pinned files appear under **Pinned** at the very top; click the filled pin again to unpin. Search and type filters still apply, with matching pinned files first. |
| Filter by type | Click a chip. Counts are over the files in the current scope, not the current search. |
| Select | Click a row, or use the checkbox. `Space` toggles the focused row. |
| Move | Arrow keys move the focused row; `Down`/`Up` move by a row of the current grid. |
| Preview | **Preview** on a supported available file asks the host for a disposable cache copy and opens it in DSH's built-in right-sidebar viewer. Repeated requests reveal the open viewer; the original stays untouched. |
| Download | **Download** is always present on a preview-eligible row and is the only action on an ineligible one. It saves the original bytes with the original filename through the forced-download form `/object/<sha>?download=1` (attachment disposition, `application/octet-stream`). |
| Use | `Enter`, double-click, or **Use in chat**. Files first if needed, then inserts `@library/<name>`. |
| File only | **File this** on the selection, or the same button on a row's selection. |
| Clear | `Esc` clears the search and selection. |
| Refresh | The ↻ button re-scans the host session logs, then reloads the list. Use it after sending a file. |
| Import | Click **⤓** in the header, type the file's absolute path, and press **Import**. The file is copied into the attachment store and listed. Use this when the composer's file picker is unavailable. |

The footer of every row reads like `sent 3 months ago · Quarterly reports`, so recognition does not depend on remembering a filename.

## Built-in previews

Pressing **Preview** is an asynchronous handoff, never `window.open`: the button changes to **Preparing…**, the client sends `POST /preview` with only the indexed digest and the current session id, the host validates the original and publishes a read-only copy plus a private sidecar atomically, and the client then asks `ctx.sidebarRight.openResource(address, { kind: 'text' })` for the built-in viewer by its explicit kind. The File library tab stays open in the same right-sidebar strip. If the installed DSH does not expose the built-in `text` preview type (`@deepseek-ai/dsh-client-ui-sidebar-documentpreview`) or the public opener, the library does not offer Preview at all: eligible rows fall back to **Download**. A host refusal, missing original, unsupported type, oversize file, busy cache, filesystem error or session change clears the preparing state and shows a concise in-library status; Download and **File this** stay available. The viewer can still show its own error for an encrypted or damaged PDF, a malformed workbook or an unconvertible Office file after a successful handoff — the original remains in the library.

### What can be previewed

The host decides from the normalized suffix and declared media type, not from the broad library chips, and puts `preview: { supported: true }` or `preview: { supported: false, reason }` on every `/index` row. Reasons are `missing`, `unsupported-format`, `exceeds-viewer-limit` and `exceeds-cache-limit`.

| Preview in DSH's viewer | Suffixes | Host-side limit |
| --- | --- | --- |
| PDF | `pdf` | 32 MiB |
| Images | `png`, `jpg`, `jpeg`, `gif`, `webp`, `bmp`, `ico` | 32 MiB |
| Markdown | `md`, `markdown` | Cache cap (text is paged by the viewer) |
| Plain text, source, configuration, logs, JSON, XML and similar | the library's text-like allowlist except the routed and excluded suffixes below | Cache cap |
| Spreadsheets | `csv`, `tsv`, `xls`, `xlsx` | 16 MiB |
| Word and PowerPoint through DSH's PDF conversion | `doc`, `docx`, `ppt`, `pptx` | 32 MiB |

Deliberately **not** previewed in this release: `html`, `htm` and `svg` (the `/object` route refuses to render that markup inline as a same-origin XSS precaution, and the built-in viewer path is not used as a workaround); archives, audio, video, unknown binaries; `avif`, `tif`/`tiff`, `heic`; `odt`, `ods`, `rtf`; and anything for which the installed built-in viewer has no suitable body. Those rows say **Download** only. A contradictory declared type inside an otherwise allowed suffix (for example an AVIF-labelled `.png`) is refused. Text-like formats may use the cache limit, but a non-text file is never made previewable merely because the cache cap is larger than its viewer's limit.

Default host limits are **32 MiB** for complete-file viewers (plus Office conversion), **16 MiB** for spreadsheet sources and **256 MiB** for the preview cache. The built-in viewer's own defaults (32 MiB complete-file read and 16 MiB spreadsheet source) remain in force; DSH's Office converter owns its input/output limits and may keep its own transient converted rendition in its own cache under its own policy — the library's 24-hour rule applies only to the copies it creates. The viewer title uses the copy's basename. A safe indexed name is kept verbatim; a name with reserved characters, a Windows device name, a path separator or excessive length is sanitized to a safe alias ending in the same eligible suffix (for example `CON.pdf` becomes `_CON.pdf`, `Q3: report?.pdf` becomes `Q3_ report_.pdf`), so the chip may show that safe alias rather than the original display name. Sanitizing never changes the renderer selected for the bytes.

### Retention, eviction and cleanup

- **Retention is up to 24 hours from the last Preview request.** Every successful preparation, including one that reveals an already-open viewer, renews the sidecar's last-request and expiry times without rewriting the copy or changing its modification time. The timer is not tied to tab lifetime.
- **Cache pressure may evict a copy sooner.** The cache enforces a separate cap, default **256 MiB**, counting preview payload bytes. Before publishing a new copy the manager evicts entries in ascending last-Preview-request order until the new copy fits; un-expired copies are evicted when required. There is no "open" exemption: the plugin cannot reliably identify which built-in viewer tabs are open, so it never pins, protects or exempts an entry.
- **Automatic cleanup.** The plugin runs one non-blocking sweep at startup and then hourly. A sweep removes expired entries, abandoned temporary directories/files, orphans (a real file without a sidecar) and malformed metadata. Deletion is best effort: on Windows a file held open by another program without delete sharing can fail with `EBUSY`/`EPERM`; that entry stays accounted for and is retried by a later sweep or eviction. If enough space cannot be reclaimed, the new preview is declined clearly (`cache-unavailable`) instead of overstating the bound. Cleanup is confined to `<cacheDir>/previews`; it never follows a symlink or junction and never touches thumbnails, pins, manifests, DSH's attachment store or DSH's Office cache.
- **The accepted limitation.** Because the plugin cannot identify open built-in preview tabs, an open or restored preview may require pressing **Preview** again after its copy expires or is evicted. Already rendered content may remain readable, but later lazy reads or a reload can fail (the built-in viewer shows its own "File not found" state); pressing **Preview** again recreates the copy and recovers. The guarantee is **bounded disk use and automatic cleanup**, not availability for the whole 24 hours and not cleanup at tab close.
- **No hard links, no symlinks.** A preview copy is a real, separate regular file produced by streaming the validated indexed object into a uniquely named temporary file, verifying its byte count and SHA-256, setting it read-only where supported and atomically renaming it into place. Hard links are never used (they would share the attachment inode); symlinks are never used (DSH's reader rejects them). Previewing never changes or deletes the original attachment object.

The copy is created by the plugin host. The first release targets local sessions: a Session served by a genuinely different remote filesystem may not see the host cache, so the handoff can fail or the viewer cannot read the copy; such a request fails gracefully with Download still available. Operators and tests can tune `config.limits.previewTtlMs`, `previewMaxBytes` and `previewSweepIntervalMs` through the existing plugin configuration path. No browser preference or settings screen is added.

## Agent tools

| Tool | Input | Result |
| --- | --- | --- |
| `library_list` | `query?`, `kind?`, `scope?` (`workspace` when the agent session has a workspace, otherwise `all`), `limit?` | Matching rows with SHA-256, original name, type, bytes, send time, source session title, `state` (`filed-here` / `in-workspace` / `global` / `missing`), `pinned`, `pinnedAt`, plus the scan `coverage`. Workspace scope also includes host-wide pinned shortcuts from other workspaces, with `state: "global"`, just like the panel. Pinned rows come first, newest pin first; ordering and limits are applied to the whole index, not just a recency page. |
| `library_read` | `nameOrSha` (full SHA, SHA prefix, exact name, or a unique part of a name), `maxBytes?` | UTF-8 text for text-like files (256 KiB default, 1 MiB hard cap) with `truncated` and `bytesTotal`; metadata plus a hint for PDFs, images, Office files and archives. Writes nothing, returns no absolute path. |
| `library_use` | `nameOrSha` | Files the file into the current session workspace and returns `@library/<name>` plus the relative path. |

All three degrade to a clear result rather than inventing a file: an ambiguous name returns `{ ambiguous: true, candidates: [...] }` (`sha8`, name, bytes, send time, session, state) instead of silently picking one, an unknown name says so, a missing object reports `state: "missing"`, and `library_use` without a session workspace refuses.

The wording rule is the same in the UI and the tools: **stream or read to view, file a copy to edit.**

## How it works

1. **Session logs.** `session.v4.jsonl.zstd` is a concatenation of independently decodable Zstandard frames. `zlib.zstdDecompressSync` decodes exactly one frame, so the reader walks frame headers structurally and decompresses each complete frame. A torn final frame is ignored. Relevant records are `user/message`, user-origin `agent/inbox/spliced` entries, and `session/title`. A `user/message` whose declared source kind is not `user` is skipped: DSH writes an agent's own tool loop (for example a `read_image` or PDF page crop) as a user-role message with `source.kind = "ptc-mode"`, and those bytes were never sent by a person.
2. **Attachment objects.** The SHA-256 in the log is the object path. The index joins the two and keeps only objects that exist. Files sent under `image.png` may be normalized images; the plugin never assumes the attachment bytes equal the original upload, and never re-uploads them.
3. **Cache.** The index is cached with a per-log `size + mtime` fingerprint. A cold start decodes every changed log; a warm start loads the cache instantly and rebuilds only changed sessions in the background. Each row carries every distinct workspace (cwd) that sent those bytes, deduplicated by resolved path (case-insensitive on Windows), so one digest can belong to several chats at once. The cache format version is bumped whenever that shape changes, which discards an older cache and rebuilds it.
4. **Pins.** A dedicated store at `$DSH_HOME/dsh-file-library/pins.v1.json` maps file digests to host-owned timestamps. Index responses join `pinned` and `pinnedAt` onto rows without writing pins into the disposable index cache or a workspace manifest. Matching pinned rows are sorted first before the response cap, and workspace scope keeps pinned shortcuts from other workspaces (labelled **Other workspace**). Writes are explicit set-to-true/false requests, serialized and atomic; a damaged pin file is reported and never overwritten, while ordinary browsing continues with pin controls disabled.
5. **Bytes.** `/object/<sha>` streams the original object with `createReadStream`, `Accept-Ranges: bytes` (206/416), an ETag equal to the digest and an immutable cache header. Without a query it keeps the original inline allowlist; `?download=1` is the forced-download form: the same untouched bytes with `Content-Disposition: attachment` and `Content-Type: application/octet-stream`, including for a PDF or another normally inline type. `/thumb/<sha>` serves image objects from the attachment store under a size cap and generates a deterministic SVG type card for everything else. The client always draws a type fallback underneath an image, so a failed image request never leaves a broken image.
6. **PDF thumbnails in the browser.** Eligible PDF cards observe the `.dfl-scroll` container and subscribe only when they come within 120 px of view. A shared scheduler renders page 1 with PDF.js in its worker, fits it into the 480×360 canvas, encodes one WebP Blob and releases the page canvas, PDF document and worker before returning. The per-SHA result is cached only as an in-memory object URL (24 entries and 12 MiB caps, LRU eviction revokes URLs); a failed SHA is remembered for the page lifetime so it stays on its type card without retry loops. PDF bytes still come through the indexed, same-origin `/object/<sha>` route, with range requests; the thumbnails do not add a host cache.
7. **Built-in previews.** `POST /preview` accepts only `{ sha256, sessionId }`, validates the session host-side and asks the preview manager (`lib/previews.js`) for the one copy derived from the indexed digest, indexed display name and selected suffix. The manager re-checks the index flag, attachment-store containment for `entry.objectPath`, regular-file source via `lstat`, streams the original into a temporary directory while hashing, verifies count and digest against the indexed entry, writes a private `.meta.json` sidecar (format version, key, digest, byte count, media type, suffix, alias, creation time, last request time, expiry) and renames the directory into place. Cache hits validate the sidecar and regular-file size, renew metadata only, and rebuild missing, damaged, malformed or mismatched copies. All mutations run through one in-process queue; concurrent preparations of one key are deduplicated. The route returns `dsh-resource://file/session/<sessionId>/<encoded absolute preview path>` built by the documented file-address grammar plus the alias and expiry; the absolute path appears only inside that preparation response's address, never in ordinary index rows or agent tools. The client hands the address to the built-in `text` preview type through the public right-sidebar opener. A GET or HEAD to `/preview` is 405 and never prepares or renews.
8. **Filing.** The host resolves the session id to a workspace root from its own session header, creates `library/`, copies the object through a temporary file, verifies the destination SHA (bounded), then atomically rewrites the manifest and `INDEX.md`.

## What it writes where

| Path | What | Notes |
| --- | --- | --- |
| `$DSH_HOME/cache/dsh-file-library/index.v1.json` | Metadata index and per-log fingerprints | Delete it to force a cold rebuild. |
| `$DSH_HOME/cache/dsh-file-library/thumbs/<sha>.svg` | Generated SVG type cards for non-image fallbacks | Content-addressed; safe to delete. PDF page thumbnails are not stored here; they live only in browser memory. |
| `$DSH_HOME/cache/dsh-file-library/previews/<key>/<alias>` and `.meta.json` | Disposable read-only preview copies and their private sidecars | Safe to delete when no preview is open. Bounded by the 256 MiB default cap and renewed at most 24 hours from the last Preview request; swept at startup and hourly. Never contains attachment originals, pins or workspace copies. |
| `$DSH_HOME/dsh-file-library/pins.v1.json` | Host-wide pinned file digests and `pinnedAt` timestamps | Durable plugin data, not cache. Delete it only to clear all pins. A corrupt file is reported and never overwritten. |
| `<session workspace>/library/<name>.<ext>` | Filed copies | Ordinary user-visible files. |
| `<session workspace>/library/.manifest.json` | Filing ledger: `sha`, `name`, `mime`, `bytes`, `addedAt`, `tags`, `source.sessionId`, `source.title` | Source of truth for `INDEX.md`. |
| `<session workspace>/library/INDEX.md` | Human- and agent-readable Markdown index | Regenerated after every change. |

The plugin never writes to, moves or deletes attachment objects. It never modifies session logs. Previewing adds only the bounded disposable copy and sidecar below the previews directory; it does not create a workspace file, an indexed upload or a filed library entry.

## Security and trust model

The plugin is written to be safe on a host that is reachable through a browser, a container, a tunnel or a reverse proxy.

- **Same-origin only.** Every route checks `Sec-Fetch-Site` and `Origin`/`Host`; a cross-site browser request is refused. An auth proxy may sit in front, but authorization never depends on it: the routes themselves only answer requests that pass this gate, and a deployment that exposes DSH without authentication is still exposed — the gate is CSRF defense, not user authentication.
- **No raw bytes without an index entry.** `/thumb/<sha>`, `/object/<sha>` and `POST /preview` answer only for a SHA present in the index, marked `available`, whose object is a regular file and whose path resolves inside one of the two attachment stores below `$DSH_HOME/attachments/v1`. A random or orphaned SHA is a 404 (or `not-indexed` for preview). There is no client-supplied path parameter anywhere: a preview request carries only the digest and session id; the cache key, alias, media type, size and expiry come from the indexed entry and host configuration.
- **Inline rendering is an allowlist; downloading is always available.** `/object` renders inline only `application/pdf`, `image/png`, `image/jpeg`, `image/gif`, `image/webp`, `image/avif` and `text/plain`. Everything else — explicitly including `image/svg+xml`, `text/html` and `application/xhtml+xml` — is served as `application/octet-stream` with `Content-Disposition: attachment`, because rendering user markup same-origin would be stored XSS against the DSH GUI. `/object/<sha>?download=1` always uses attachment disposition, `application/octet-stream` and the original filename, even for normally inline PDFs/images. Responses keep `X-Content-Type-Options: nosniff` and `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox`.
- **Preview copies are host-authored.** The built-in viewer is reached only through DSH's public `ctx.sidebarRight.openResource(address, { kind: 'text' })`; the library does not import private viewer modules, register a renderer of its own or inspect sidebar internals. `POST /preview` is same-origin, JSON-only, body-capped and accepts no target path, alias, MIME type, size or expiry. Preparation re-checks index membership, attachment-store containment, regular-file source (a symlink is refused), reads only the indexed object rather than a cache alias, and verifies the copied byte count and SHA-256 before publishing. Copies are separate read-only files (never hard links or symlinks). The cache is not a security boundary, but deletion is confined to managed entries below `<cacheDir>/previews`, never recurses through junctions/symlinks and never deletes anything outside it. The cache directory is outside both the workspace and the attachment store.
- **PDF thumbnails add no new byte access.** The vendored runtime is reachable only through `/vendor/pdfjs/6.5.438/` for two pinned scripts and the named codec, CMap, standard-font and ICC assets; traversal, other versions, README, source maps and unlisted files are 404. PDF.js receives only `/object/<sha>` for an indexed, available row, paints to a canvas and encodes a WebP; embedded PDF JavaScript is not executed (`isEvalSupported: false`), XFA is disabled, and no CDN, remote font or network resource is fetched. The client applies the 32 MiB source cap before requesting a render, at most two renders run at once, each has a 15-second timeout and an unmount aborts its loading task. This thumbnail path is independent of the built-in full-file preview.
- **Workspace resolution is host-owned.** A client sends a session id; the host maps it to a workspace by reading its own session header. Path joins use `node:path`, the resolved destination must stay inside `<workspace>/library`, and a symlinked `library` directory is refused.
- **Hostile names are rejected, not repaired.** A name containing a path separator, NUL, drive letter/UNC prefix or `..` segment is refused with 400; `library/.manifest.json` and `INDEX.md` are reserved. Windows device names and trailing dots/spaces are sanitized at index time.
- **Pins are metadata, never paths.** `POST /pin` accepts only a boolean and a SHA-256 already present in the index when pinning; it writes no workspace file and accepts no path. Pin files are validated on load; malformed, unsupported or duplicate entries fail closed for writes and browsing shows an explicit warning.
- **Bounded work and bounded bodies.** Request bodies are capped at 64 KiB, JSON only. Session scans have caps on sessions, log bytes, frames and objects; filed copies are capped at 256 MiB and SHA verification at 64 MiB per file. Image thumbnail bytes are capped at 12 MiB; PDF cover rendering is capped at 32 MiB source, two concurrent jobs and a 15-second timeout, with a 24-entry / 12 MiB browser-memory cache. Preview copies are bounded by the 32 MiB/16 MiB viewer limits, the 256 MiB default cache cap and the configurable TTL; at most one cache mutation runs at a time, a single preview copy larger than the cap is refused with no partial file, and a preview is declined when locked files leave too little reclaimable space.
- **No egress.** The plugin makes no outbound network request. It reads the attachment store and session logs and writes only the paths above.
- **No secrets.** Routes and tools never read credentials or environment secrets.

## Known limits

- **User-sent files only.** Tool-generated images (for example PDF page renders) are deliberately not indexed; the library is about files *you* sent.
- **Metadata can be briefly stale.** A stale read serves the rows it has and starts a background rebuild; the tab shows “Updating…” and re-fetches when it finishes. A cold start serves an empty list with state `building` until the first scan lands. The refresh button still waits for a full re-scan.
- **Bounded scan.** Defaults: 5,000 session logs, 32 MiB per log, 20,000 frames per log, 50,000 objects, scan depth 4, and a 30-second stale-index window (`autoReindexMs`). A log over the byte cap is skipped and counted in status/warnings rather than partially indexed. The index publishes its `coverage` (`truncated`, `sessionsSeen`, `sessionsFound`, `sessionsSkipped`, `logsTooBig`) and the tab shows a banner after a restart when the scan was cut short — the numbers travel in the cache, so a warm start still knows. A cold build is proportional to log volume: on the development machine's 730 logs / 148k frames it took about 9 seconds; the warm start from cache took about 4 ms.
- **PDF thumbnails are page-1 illustrations, not durable cached files.** Only PDFs inside the 32 MiB source cap get them; first renders can briefly show the `PDF` type card while the on-demand PDF.js scripts load and paint. Damaged, password-protected or unsupported PDFs and renders exceeding 15 seconds keep that card. The thumbnail cache is browser memory only: reopening the tab or reloading the page renders again. Office documents, spreadsheets and archives still have type cards; images still use their original bytes from `/thumb`. Thumbnails keep using the original object route and never read preview-cache aliases. Full-file **Preview** is the separate built-in DSH viewer flow described above.
- **`library_read` returns text, not images.** Images, PDFs, Office files and archives come back as metadata plus a hint, because the tool cannot hand a model image bytes without the attachment store's decode and capability gate. The agent gets pixels by filing a copy and calling `read_image`, or you get them straight from **Preview**.
- **HTML, SVG and other excluded formats are Download-only.** As attachments HTML/SVG are never rendered in the GUI's origin (see the allowlist above), and they, archives, audio/video, unknown binaries, AVIF/TIFF/HEIC, ODT/ODS/RTF and files over a viewer or cache limit do not get the library's Preview action. Use **Download** to save the original or **File this** to edit it in a workspace.
- **Preview retention is bounded, not guaranteed.** Retention is **up to 24 hours from the last Preview request**. Cache pressure may evict a copy sooner. The plugin cannot identify open built-in preview tabs, so an open or restored preview may require pressing **Preview** again after expiry or eviction; already rendered content may remain readable, but later lazy reads or a reload can fail. Locked files on platforms that deny delete sharing may delay actual reclamation; the manager keeps them accounted for and does not overstate the cap.
- **The built-in viewer owns its own failure surface.** An encrypted or damaged PDF, malformed spreadsheet or unconvertible Office file can fail after the handoff succeeds; that error is shown by DSH's viewer. The original stays in the library where **Download** or **File this** remains available. The first release targets local sessions; a Session on a genuinely remote filesystem may not see the plugin host's cache copy, in which case Preview fails gracefully with Download still usable. DSH's Office converter may maintain its own transient converted rendition under its own cache policy; the library's 24-hour rule covers only the copies it creates.
- **Ambiguous names stay ambiguous.** When two different files share an exact name, tools return a candidate list and the UI shows both rows; nothing guesses which one you meant.
- **One row per SHA.** The same object sent in two sessions is one row with an occurrence count; the displayed source is the message whose name is shown. The row remembers every workspace that sent it, so it appears in the scoped view of each of those chats. Names in the logs are whatever the sender stored; the plugin prefers a specific name over a generic `image.png`.
- **Scope is a view, not a permission.** `scope=all` exists for every tab; the workspace scope is a browsing default, not an access control. Files remain in the one attachment store DSH owns, and the JSON never carries an absolute path — only boolean `inWorkspace` and the filing markers.
- **No full-text search.** Search covers metadata (name, type, extension, session title, tags), not document contents.
- **Tags are local.** Tags live in each workspace's `library/.manifest.json`; they are not a global database.
- **Pins are host-wide, not per-account.** There is one pin list per DSH home, shared by every chat, browser and account allowed to reach that host. Pinning does not prevent attachment cleanup, so a pinned file whose bytes disappear is still marked `Missing`.
- **No per-user isolation beyond DSH's.** Anyone who can reach the DSH host and pass its own access controls sees the same attachment store the agent sees.
- **Not a file tree, editor, git panel or upload replacement.** Those are separate plugins; this source tree stays inside the scope above. A PDF that was only *referenced by path* (for example `@C:\reports\Q3.pdf`) was never uploaded, so it is not in the attachment store and cannot appear here — attach the file in a chat, or use **⤓ Import** with its absolute path, to add it.
- **Server-rendered layouts are tested offline.** The responsive panel is exercised at 768 px and in fullscreen by deterministic view tests and a real HTTP route suite; a live browser rendering check is listed in the development notes as manual verification.

## Compatibility

- Built and tested against **DeepSeek Harness 0.2.2-rc.3, 0.3.0-rc.1, 0.3.0-rc.3, 0.3.0-rc.4, 0.3.0-rc.5, 0.4.0-rc.1 and 0.4.0-rc.2** on Windows 11 x64. All **124** offline tests pass against the current source on both Node 24.14.0 and the harness-bundled Node 24.22.3. Earlier releases verified the pin shelf, composer insertion, PDF.js thumbnails and preview flows live on 0.3.0-rc.4 and 0.3.0-rc.5. On **0.4.0-rc.2**, the packed 0.6.2 build installs into an isolated `web` profile with no compatibility warning, the installed `ToolsService.register()` accepts all three agent tool definitions, and a clean Chromium live pass in an isolated 0.4.0-rc.2 host passed **36/36 checks** covering workspace scoping, the 480×360 PDF.js cover thumbnail, pins/search, built-in Preview for PDF/PNG/TXT/Markdown/CSV/XLSX/DOCX/PPTX, repeated PDF Preview tab reuse and TTL renewal without touching payload mtime, Download-only ZIP/HTML with exact original bytes, and Use in chat filing plus composer insertion.
- Declared supported range: `>=0.2.2-rc.3 <0.3.0-0 || >=0.3.0-rc.1 <0.4.0-0 || >=0.4.0-rc.1 <0.5.0-0` (`engines.dsh`) — 0.2.2-rc.3 through 0.2.x, 0.3.0-rc.1 through 0.3.x, and 0.4.0-rc.1 through 0.4.x; 0.5.0-0 and later are excluded. DSH 0.4 validates registered tools against its raw JSON Schema subset: `type: 'json'` output schemas and parameter `minimum`/`maximum` keywords are rejected, which previously stopped the agent tools from registering. 0.6.2 uses `{ type: 'object' }` outputs, keeps numeric bounds in descriptions and enforces them in the execute functions. The sidebar, `__ModuleLoader__.load` client contract, `webServer.register({ kind: 'prefix' })`, built-in preview handoff and the `session.v4.jsonl.zstd` log plus attachment-store formats needed no change for 0.4.0-rc.2.
- Runs on any OS Node runs on. No native module, no build step at install time, no desktop environment. PDF cover previews ship their pinned browser runtime under `lib/vendor/pdfjs` (about 4.9 MB unpacked, loaded lazily by the browser) rather than using a host renderer. Built-in Preview depends on the installed DSH's public `sidebarRightTabs` (`text` kind, built-in id `@deepseek-ai/dsh-client-ui-sidebar-documentpreview`) and `sidebarRight.openResource` APIs. The client performs live capability detection instead of trusting the declared `engines.dsh` range: if the built-in type is absent, shadowed by a foreign type, or the opener is unavailable, Preview is not offered and eligible rows fall back to Download. Previewing refreshes the stored `lastRequestedAt`/`expiresAt` on every request.

## Uninstall and rollback

- **Desktop:** Settings → Plugins → remove **dsh-file-library**.
- **CLI:** `dsh plugin --profile <name> remove dsh-file-library`.
- Refresh the page (or restart if the surface says so).

Rollback is removal. Pins are durable: they stay in `$DSH_HOME/dsh-file-library/pins.v1.json` and are available again if the plugin is reinstalled. Delete that file only if you want to clear them. To discard the derived index cache too, delete `$DSH_HOME/cache/dsh-file-library/`. **Filed copies and `library/INDEX.md` are normal workspace files**; keep them, or remove `library/` yourself if you no longer want them. Removing the plugin never touches the attachment store or session logs.

## Development

```sh
npm test          # 124 offline tests, no network, no DSH install required
npm pack --dry-run
```

The suite covers cold/warm indexing over synthetic multi-frame logs, multi-frame decoding with two attachments, filing idempotency and manifest/INDEX consistency, `@library/...` reuse, `/object` full/HEAD/Range-206/Range-416 responses, the HTML/SVG download allowlist, 404 for unindexed SHAs, traversal rejection, cross-origin refusal, body caps, `library_read` text/truncation/binary/missing behaviour, ambiguity candidates for both tools, coverage surviving a warm start, per-row `state`, the empty/768 px/fullscreen layouts, the plugin entry's route and tool registrations, and a child-process run with an empty `PATH` and no desktop environment. Pin coverage adds durable-store idempotency and corruption handling, concurrent writes, cross-workspace visibility in both `/index` and `library_list`, pinned-first ordering against the whole index independently of the page size, agent metadata, optimistic-order restoration, pending/unavailable controls, and the damaged-store warning. PDF thumbnail coverage adds the versioned asset allowlist plus its MIME, ETag/304 and HEAD responses, source eligibility, fallback markup, two-job concurrency, per-SHA deduplication, success reuse and negative caching, LRU eviction by count and bytes with URL revocation, queue and running-job cancellation, oversized results and render timeouts. Preview coverage adds suffix/media-type eligibility and negative cases inside broad chips, viewer/cache size boundaries, alias sanitization and encoding, exact-byte separate-file copies with private metadata and no workspace writes, hit renewal without mtime changes, expired-but-unswept hits, rebuilds of damaged/missing/symlinked cache entries, sweep/orphan/temp/expiry cleanup without follows, LRU eviction by last request with no open exemption, locked-file retry and declining when space cannot be reclaimed, same-key deduplication, concurrent queue ordering, source containment/symlink/digest failures, typed route failures and forced-download form, maintenance scheduling/stop, and the DOM-free client flow (no `window.open`, suppression while preparing, failure status with Download/File this intact, missing/ineligible/capability-removed labels, session-change and missing-type handling).

## License

MIT. See [LICENSE](LICENSE).
