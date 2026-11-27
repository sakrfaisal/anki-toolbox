# Anki Toolbox — Phase 1 PoC

Browser-local proof of concept for inspecting and safely editing a single canonical `Basic` note's `Back` field inside a modern Anki `.apkg` package without losing scheduling, FSRS state, review history, presets, or media.

## Dependencies & Setup

### Node / TypeScript / Vite

- Use Node.js 22.18 or later. The verification script loads TypeScript directly.
- Pinned packages in `package.json`:
  - `ankipack@0.3.1`
  - `fflate@0.8.3`
  - `fzstd@0.1.1`
  - `sql.js@1.17.0` (WASM bundled as a same-origin asset via `?url`)
  - `vite@8.4.0`, `typescript@7.0.2`, `@types/sql.js`
- Install:
  ```sh
  npm ci
  ```

### Headless Anki Verification Backend (Python)
- Uses temporary profiles/databases only (`tempfile.TemporaryDirectory()`). Never touches user study profiles.
- Pinned `anki==26.9.4` (matching `/Applications/Anki.app` 26.09.4) and `zstandard==0.25.0`:
  ```sh
  python3 -m venv .venv
  .venv/bin/pip install anki==26.9.4 zstandard==0.25.0
  ```

## Commands

- **Typecheck & Production Build**:
  ```sh
  npm run typecheck && npm run build
  ```
- **Local Dev Server**:
  ```sh
  npm run dev
  ```
- **Generate Reproducible Fixtures** (using official Anki 26.9.4):
  ```sh
  .venv/bin/python scripts/generate_fixtures.py
  ```
- **Run Engine & Boundary Checks**:
  ```sh
  node scripts/verify_engine.mjs
  ```
- **Run Independent Package-Level & 3-Profile Anki 26.9.4 Contract Verification**:
  ```sh
  .venv/bin/python scripts/verify_anki_contract.py
  ```

## Tested Boundary & Conservative Coverage

- **Supported**: Modern Anki 23.10+ `.apkg` exports containing `meta` (`PackageMetadata_Version.LATEST`) and `collection.anki21b` (schema 18, Zstd-compressed). Tested against Anki `26.9.4`.
- **Resource & Zstd bounds**: Enforces `50 MiB` archive size (checked on `File.size` before buffering and on bytes), `10,000` ZIP entries, `150 MiB` outer/inner expanded bytes, `64 MiB` decompressed `collection.anki21b`, `8 MiB` decompressed `media` index, and `32 MiB` per decompressed media file with a single-frame Zstd window check before bounded streaming via `fzstd.Decompress`. These are parser limits. Safe device-specific file sizes are still unmeasured.
- **Rejected with explicit errors**: Legacy `.apkg` (`collection.anki2` / `collection.anki21`), conflicting metadata, `.colpkg` / `collection.apkg` backups, non-ZIP or corrupt archives, and oversized payloads.
- **Conservative editing coverage**: Single selected canonical `Basic` note (`Front`, `Back` fields) with a single card at ordinal `0` (`cards.length === 1 && ord === 0`), verified pre/post `setField`. Preserves trailing HTML/`[sound:...]` tokens and rejects blank faces, `U+001F` field separators, NUL/lone surrogates, `> 32,768` char replacements, markup additions (`<`, `>`, `[sound:...]`), and template braces (`{{`, `}}`).
## Verification results

- TypeScript, the production build, the engine checks and the three-profile Anki 26.09.4 contract passed. The re-import test preserves study reviews made after the original deck was exported.
- Chrome passed the file selection, legacy and corrupt input, edit preview, download, cancel and reselection checks. The desktop and 390px layouts were visually reviewed. During package processing the browser requested only local worker and WASM assets.
- WebKit passed opening, previewing, editing and downloading in an emulated iPhone viewport at 402px. Both browser exports passed the independent package comparison.
- Anki Desktop 26.09.4 imported a browser-produced file through its import dialog in a disposable profile. All four cards appeared with the edited note and both Unicode-named media files.
- The no-edit export rewrites the archive container. ankipack omits Anki's legacy compatibility stub and SQLite planner statistics and rewrites its collation declarations. The tests compare note and card identities, scheduling rows, review history, templates, settings and decoded media bytes.
- Physical iOS and Android testing and device-specific archive capacity remain open.
