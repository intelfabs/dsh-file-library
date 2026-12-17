# Vendored PDF.js browser build

- Package: `pdfjs-dist@6.5.438` (Mozilla PDF.js, Apache-2.0; see `LICENSE` and the
  licence files beside the optional assets).
- Copied unchanged from the npm package:
  - `build/pdf.min.mjs` and `build/pdf.worker.min.mjs`
  - `cmaps/`, `standard_fonts/`, `wasm/`, and `iccs/`
- Not included: source maps, the unminified builds, Node-only builds, the legacy
  build and the generic viewer bundle. The thumbnailer only uses the browser
  API and the page-1 raster path.

`client.js` loads `pdf.min.mjs` through a dynamic same-origin import only when a
PDF card approaches the viewport, and points `GlobalWorkerOptions.workerSrc` at
the matching worker. The host serves these files from a versioned, allowlisted
route in `lib/routes.js`.

To update PDF.js, replace these files from a newer pinned `pdfjs-dist`, update
`VERSION`, `PDFJS_VERSION` in `lib/routes.js`, and `PDFJS_VERSION` in
`client.js`, then run the route/client tests and a live thumbnail check.
