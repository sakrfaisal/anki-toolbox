# Mobile, Scale, and Privacy Verification Gate

## 1. Automated Verification Results (Local Browser Gate)

Verified via `npm run verify:browser` (`scripts/verify_browser_gate.mjs`) against the production static bundle (`vite preview` serving `./dist`):

- **Lazy Worker & Privacy Gate:**
  - Before selecting a `.apkg` file on `/`, `/anki-deck-editor/`, and `/anki-deck-inspector/`, zero `apkg.worker*.js` or `*.wasm` requests occur.
  - Across all open, search, edit, validation, diff-review, and `.apkg` download flows, zero external origin requests and zero `POST`/`PUT`/`PATCH` network requests occur.
- **Scale & Published Size Ceiling (within current `PACKAGE_LIMITS.maxArchiveBytes = 50 MiB`):**
  - **Chromium Desktop (`1280x800`):**
    - `5 MiB` (`scale-5mib.apkg`): open `227 ms`, edit + export `92 ms` (`5,166,897 B`)
    - `25 MiB` (`scale-25mib.apkg`): open `185 ms`, edit + export `212 ms` (`26,140,249 B`)
    - `50 MiB` (`scale-50mib.apkg`): open `186 ms`, edit + export `342 ms` (`51,832,163 B`)
  - **WebKit Mobile (`390x844`, `hasTouch: true`, `isMobile: true`):**
    - `5 MiB` (`scale-5mib.apkg`): open `299 ms`, edit + export `85 ms` (`5,166,897 B`)
    - `25 MiB` (`scale-25mib.apkg`): open `293 ms`, edit + export `184 ms` (`26,140,249 B`)
    - `50 MiB` (`scale-50mib.apkg`): open `290 ms`, edit + export `328 ms` (`51,832,163 B`)
  - **Verified ceiling across both engines:** **50 MiB** (`50 MiB` matches the engine's `maxArchiveBytes` limit).

---

## 2. Physical Device Verification Checklist (iPhone Safari & Android Chrome)

Because automated headless browsers cannot substitute for real mobile hardware memory pressure and OS file-download behavior, run the following checklist on physical devices against the deployed `workers.dev` preview URL:

### Devices
- **iPhone (Safari on iOS)**
- **Android phone (Chrome for Android)**

### Test Matrix (Run at 5 MiB, 25 MiB, and 50 MiB)
1. **Open `/anki-deck-editor/`** over HTTPS on the `workers.dev` URL.
2. **Privacy check (Web Inspector / DevTools Network tab):**
   - Before picking a file: confirm zero Web Worker or `.wasm` requests have fired.
   - Select `scale-5mib.apkg`, then `scale-25mib.apkg`, then `scale-50mib.apkg` from Files / local storage.
   - Confirm no network requests leave the site origin and no file payload is uploaded.
3. **Search & Pagination:**
   - Search by field text and `tag:...`, filter by Deck and Note Type, and page through 50-note batches (`Next 50` / `Previous 50`).
4. **Edit & Validation:**
   - Edit a Basic `Front`/`Back` field (confirm `Add Reverse` remains locked) and a raw Cloze field.
   - Confirm layout stays stacked without horizontal overflow and tap targets remain comfortable (`>= 44px`).
   - Enter an invalid Cloze edit (e.g. changed deletion number), confirm export is disabled, then tap `Undo note changes`.
5. **Export & Download:**
   - Tap `Review diffs`, inspect Before/After cards, and tap `Download edited .apkg`.
   - Confirm the browser saves a single valid `.apkg` file (and re-imports cleanly in AnkiMobile / AnkiDroid / Anki Desktop).
6. **Publish Ceiling:**
   - Record the largest size (`5 MiB`, `25 MiB`, or `50 MiB`) that completes open -> search -> edit -> download cleanly on **both** iPhone Safari and Android Chrome, and keep the UI hint (`up to XX MiB`) aligned with that verified ceiling.
