# Anki Toolbox

[![Live Site](https://img.shields.io/badge/Live-app.ankitoolbox.workers.dev-111111?style=flat-square)](https://app.ankitoolbox.workers.dev)
[![CI](https://github.com/sakrfaisal/anki-toolbox/actions/workflows/ci.yml/badge.svg)](https://github.com/sakrfaisal/anki-toolbox/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/sakrfaisal/anki-toolbox?style=flat-square&color=2563eb)](https://github.com/sakrfaisal/anki-toolbox/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-0d9488?style=flat-square)](LICENSE)

![Anki Toolbox — Browser-local workbench for Anki .apkg decks](public/og-image.png)

Privacy-first, browser-local toolkit for inspecting, editing, converting, and diffing Anki `.apkg` decks. All parsing, editing, and export run locally inside the browser using WebAssembly and Web Workers — deck data never leaves your device.

**Live site:** [https://app.ankitoolbox.workers.dev](https://app.ankitoolbox.workers.dev)

## Tools

| Route | Tool | Purpose |
| --- | --- | --- |
| `/` | **Overview** | Hub introducing the toolkit and privacy model |
| `/anki-deck-editor/` | **Deck Editor** | Browse, search, preview, and edit `.apkg` notes while preserving IDs, scheduling, FSRS/SM-2 state, review history, and media |
| `/anki-deck-inspector/` | **Deck Inspector** | Inspect package structure, note types, decks, media counts, and missing-media references |
| `/anki-apkg-to-csv/` | **APKG to CSV** | Export deck notes and metadata to CSV locally |
| `/anki-deck-diff/` | **Deck Diff** | Compare two `.apkg` packages to review added, removed, and modified notes |

## Supported Formats & Safety Bounds

- **Modern `.apkg`**: Anki 23.10+ packages containing `meta` and Zstd-compressed `collection.anki21b` (schema 18).
- **Legacy `.apkg`**: Schema 11 packages containing `collection.anki21` (with or without `meta`) or `collection.anki2`.
- **Resource bounds**: Enforces `50 MiB` archive size, `10,000` ZIP entries, `150 MiB` outer/inner expanded bytes, `64 MiB` decompressed collection database, `8 MiB` decompressed `media` index, and `32 MiB` per media file with Zstd window checks before bounded streaming.
- **Explicit rejection**: Rejects conflicting metadata or databases, `.colpkg` / `collection.apkg` backups, corrupt archives, unsupported schemas, legacy SQLite databases with triggers, and oversized payloads.

## Tech Stack

- **TypeScript** & **Vite 8**
- **Web Workers** for non-blocking deck processing
- **`ankipack`** (`0.3.1`) for modern `.anki21b` handling
- **`sql.js`** (`1.17.0`) for in-browser SQLite (WASM bundled same-origin)
- **`fflate`** (`0.8.3`) and **`fzstd`** (`0.1.1`) for ZIP and Zstd handling

## Setup & Commands

Requires **Node.js 22.18+**.

```sh
# Install dependencies
npm ci

# Start local dev server
npm run dev

# Typecheck and build production assets to ./dist
npm run typecheck && npm run build

# Run the full verification suite (typecheck, build, fixtures, engine, compat, browser, launch)
npm run verify:all
```

Individual verification scripts:

- `npm run verify:engine` — Engine and boundary checks
- `npm run verify:fixtures` — Multi-format fixture matrix checks
- `npm run verify:compat` — Compatibility gate
- `npm run verify:browser` — Browser & privacy gate (Playwright)
- `npm run verify:launch` — Static routes, SEO canonicals, sitemap, and crawlability checks

### Optional: Headless Anki Python Verification

Uses temporary profiles/databases only (`tempfile.TemporaryDirectory()`), pinned to `anki==26.9.4` and `zstandard==0.25.0`:

```sh
python3 -m venv .venv
.venv/bin/pip install anki==26.9.4 zstandard==0.25.0

.venv/bin/python scripts/generate_fixtures.py
.venv/bin/python scripts/verify_fixtures_contract.py
.venv/bin/python scripts/verify_anki_contract.py
```

## Deployment & Environment Variables

Configured for **Cloudflare Workers Static Assets** via [`wrangler.jsonc`](wrangler.jsonc) (`assets.directory: "./dist"`).

Optional build-time environment variables:

- `SITE_ORIGIN` (or `VITE_SITE_URL`) — Canonical site origin used for `<link rel="canonical">`, Open Graph tags, `robots.txt`, and `sitemap.xml` (defaults to `https://app.ankitoolbox.workers.dev`).
- `CF_WEB_ANALYTICS_TOKEN` — Optional Cloudflare Web Analytics beacon token. Omitted by default when unset (or set to `off`).

## License

[MIT](LICENSE)
