# Anki Toolbox — Phase 1 PoC

Browser-local proof of concept for inspecting and safely editing a single canonical `Basic` note's `Back` field inside modern and legacy Anki `.apkg` packages without losing scheduling, FSRS/SM-2 state, review history, presets, or media.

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
- **Generate Reproducible Fixtures** (PoC + M1 `.anki21b`/`.anki21`/`.anki2` + `fixtures/manifest.json`, using official Anki 26.9.4):
  ```sh
  .venv/bin/python scripts/generate_fixtures.py
  # Optional scale decks (5 MiB, 25 MiB, ~49.5 MiB <= 50 MiB limit) into fixtures/scale/:
  .venv/bin/python scripts/generate_fixtures.py --scale 5,25,50
  ```
- **Run Engine & Boundary Checks**:
  ```sh
  npm run verify:engine
  ```
- **Run M1 Fixture Matrix & Scale Checks (Engine + Anki 26.9.4 Contract)**:
  ```sh
  .venv/bin/python scripts/verify_fixtures_contract.py
  npm run verify:fixtures
  ```
- **Run Independent Package-Level & 3-Profile Anki 26.9.4 Contract Verification**:
  ```sh
  .venv/bin/python scripts/verify_anki_contract.py
  ```

## Tested Boundary & Conservative Coverage

- **Supported**:
  - **Modern `.apkg`**: Anki 23.10+ exports containing `meta` (`PackageMetadata_Version.LATEST`) and `collection.anki21b` (schema 18, Zstd-compressed). Tested against Anki `26.9.4`.
  - **Legacy `.apkg`**: Schema 11 packages containing `collection.anki21` (with or without `meta`) or `collection.anki2` (pre-metadata layout). Legacy edits are written in-place to the original schema 11 SQLite database, preserving the original ZIP layout, untouched entries, `col`, `cards`, `revlog`, `graves`, `csum`, and media bytes; `sfld` is preserved when the note type sorts by `Front` (`sortf === 0`) and updated when sorting by `Back` (`sortf === 1`).
  - **Pre-metadata test layout qualification**: `legacy-v11.apkg` is exported directly by official Anki `26.9.4` (`legacy=True`). The pre-metadata test fixtures `legacy-anki21.apkg` and `legacy-anki2.apkg` are derived from that official Anki `legacy-v11.apkg` export by stripping `meta` and (for `legacy-anki2.apkg`) renaming `collection.anki21` to `collection.anki2`.
- **Resource & Zstd bounds**: Enforces `50 MiB` archive size (checked on `File.size` before buffering and on bytes), `10,000` ZIP entries, `150 MiB` outer/inner expanded bytes, `64 MiB` decompressed `collection.anki21b` / legacy collection, `8 MiB` decompressed `media` index, and `32 MiB` per decompressed/legacy media file with a single-frame Zstd window check before bounded streaming via `fzstd.Decompress`. These are parser limits; safe device-specific file sizes on physical mobile hardware are still unmeasured.
- **Rejected with explicit errors**: Conflicting metadata or collection databases, `.colpkg` / `collection.apkg` backups, non-ZIP or corrupt archives, unsupported schemas or legacy databases with SQLite triggers, and oversized payloads.
- **Conservative editing coverage**: Single selected canonical `Basic` note (`Front`, `Back` fields) with a single card at ordinal `0` (`cards.length === 1 && ord === 0`), verified pre/post `setField`. Preserves trailing HTML/`[sound:...]` tokens and rejects blank faces, `U+001F` field separators, NUL/lone surrogates, `> 32,768` char replacements, markup additions (`<`, `>`, `[sound:...]`), and template braces (`{{`, `}}`).

## Verification results

- TypeScript (`npm run typecheck`), production build (`npm run build`), engine & boundary checks (`node scripts/verify_engine.mjs`), and the independent SQLite/Zstd/Media + 3-profile Anki `26.9.4` contract (`scripts/verify_anki_contract.py`) pass for modern (`modern-fsrs.apkg`) and all three legacy layouts (`legacy-v11.apkg`, `legacy-anki21.apkg`, `legacy-anki2.apkg`), including `sortf = 0` / `sortf = 1` regressions and trigger-mutation rejection.
- The modern no-edit export rewrites the archive container (`ankipack` omits Anki's legacy compatibility stub and SQLite planner statistics and rewrites its collation declarations), while preserving note and card identities, scheduling rows, review history, templates, settings, and decoded media bytes. Legacy no-edit exports return the original archive bytes unchanged.
- Desktop Chrome and WebKit in an emulated iPhone viewport covered opening, editing and downloading legacy packages. The edit-and-download output from Chrome also passed a smoke test in the Anki Desktop 26.09.4 import dialog in a disposable profile.
- Physical iOS and Android testing and device-specific archive capacity remain open.
