# Anki Desktop Manual GUI Verification Runbook

This runbook covers manual verification in the Anki Desktop GUI after exporting edited `.apkg` packages from Anki Toolbox, complementing the automated 3-profile checks in `scripts/verify_anki_contract.py`.

## Prerequisites

- Anki Desktop (`24.x` / `26.9.4` or current release)
- Sample `.apkg` decks covering all three package formats:
  - `.anki21b` (modern Schema 18, e.g., `m1-modern.apkg`)
  - `.anki21` (legacy Schema 11, e.g., `m1-legacy-v11.apkg` or `m1-legacy-anki21.apkg`)
  - `.anki2` (legacy Schema 11, e.g., `m1-legacy-anki2.apkg`)
- Edited `.apkg` outputs produced by Anki Toolbox for each format (including Basic `Front`/`Back`, Optional Reversed with locked `Add Reverse`, localized templates, and raw Cloze with HTML/media).

---

## 1. Clean Profile Import Check (Per Format: `.anki21b`, `.anki21`, `.anki2`)

1. Open Anki Desktop and create two temporary profiles via **File -> Switch Profile -> Add**:
   - `Verify_Original`
   - `Verify_Edited`
2. Switch to `Verify_Original` and import the original `.apkg` via **File -> Import...** (enable **Import any learning progress** and **Import deck presets**).
3. Switch to `Verify_Edited` and import the edited `.apkg` via **File -> Import...** with the same options.
4. Compare both profiles in the **Browse** window:
   - **Intended edits**: Confirm the edited `Front`, `Back`, and `Cloze` fields reflect your exact changes, while HTML formatting (`<b>`, `<span>`, `<br>`) and media tags (`<img>`, `[sound:...]`) remain intact.
   - **Locked `Add Reverse` preservation**: On `Basic (optional reversed card)` notes, confirm Field 3 (`Add Reverse`) is unchanged and no extra cards were added or removed.
   - **Card & ID preservation**: Open **Card Info** (`Ctrl+Shift+I` / `Cmd+Shift+I`) on reviewed cards and verify **Note ID**, **Card ID**, **Review count**, **Interval**, **Ease / FSRS difficulty & stability**, and **Revlog** history match `Verify_Original`.
   - **Media playback**: Preview edited cards containing images and audio (`Tools -> Check Media` should report zero newly missing files).

---

## 2. Existing Profile with Newer Local Reviews (Re-Import Update Check)

1. Switch to `Verify_Original` (or a copy of an existing study profile).
2. Study and answer at least one card in the deck (`Good` or `Hard`) so its local `revlog` and scheduling state are newer than the `.apkg` export.
3. Import the edited `.apkg` into this same profile via **File -> Import...**:
   - Set **Update notes** to **If newer** (or **Always** if testing older exports).
   - **Uncheck** **Import any learning progress** (`with_scheduling = false`) and **Import deck presets** (`with_deck_configs = false`).
4. Verify after import:
   - Anki updates the edited note fields cleanly without creating duplicate notes or duplicate cards.
   - Open **Card Info** on the card you just reviewed and confirm your recent review entry, updated interval, and review count are 100% preserved.

---

## 3. No-Op Export Sanity Check

1. Export a deck from Anki Toolbox with zero pending edits ("Export without edits").
2. Confirm the downloaded `.apkg` has the exact same SHA-256 hash as the original `.apkg` (`shasum -a 256 original.apkg noop.apkg`) and imports identically in Anki Desktop.
