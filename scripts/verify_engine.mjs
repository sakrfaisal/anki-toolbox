import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { unzipSync, zipSync } from "fflate";
import initSqlJs from "sql.js";
import { Collection } from "ankipack";
import {
  ApkgSession,
  decompressZstdBounded,
  validateBackPrefixEdit,
} from "../src/engine/apkg-engine.ts";
import { PACKAGE_LIMITS } from "../src/engine/limits.ts";
import { EngineError } from "../src/engine/types.ts";

const root = path.resolve(import.meta.dirname, "..");
const fixturesDir = path.join(root, "fixtures");
const outDir = path.join(root, ".tmp-test");
fs.mkdirSync(outDir, { recursive: true });

const SQL = await initSqlJs({
  locateFile: (file) => path.join(root, "node_modules/sql.js/dist", file),
});

function readFixture(name) {
  return new Uint8Array(fs.readFileSync(path.join(fixturesDir, name)));
}

// 1. Modern FSRS package inspection
const origBytes = readFixture("modern-fsrs.apkg");
const fsrsSession = ApkgSession.open(origBytes, "modern-fsrs.apkg", SQL);
const info = fsrsSession.inspect();
assert.equal(info.noteCount, 4, "Expected 4 notes (3 Basic + 1 Cloze)");
assert.equal(info.cardCount, 4, "Expected 4 cards");
assert.equal(info.revlogCount, 2, "Expected 2 revlog entries");
assert.equal(info.hasScheduling, true, "Expected scheduling present");
assert.ok(info.presetNames.includes("PoC FSRS Preset"), "Expected PoC FSRS Preset");
assert.equal(info.mediaFileCount, 2, "Expected 2 media files");
assert.equal(info.mediaRefs.referencedCount, 2, "Expected 2 referenced media files");
assert.equal(info.mediaRefs.availableCount, 2, "Expected 2 available media files");
assert.deepEqual(info.mediaRefs.missingNames, []);
assert.equal(info.basicNotes.length, 3, "Expected 3 canonical Basic notes");
assert.equal(info.unsupportedNoteCount, 1, "Expected 1 unsupported Cloze note");

// 2. Edit validation checks (reject blank, U+001F, oversized, markup, topology)
const noteWithSuffix = info.basicNotes.find((n) => n.backPreservedSuffix.length > 0);
const plainNote = info.basicNotes.find(
  (n) => n.backPreservedSuffix.length === 0 && n.id !== noteWithSuffix?.id
);
assert.ok(noteWithSuffix, "Expected Basic note with preserved HTML suffix");
assert.ok(plainNote, "Expected second plain Basic note");
assert.equal(noteWithSuffix.backEditablePrefix, "to drink ");
assert.equal(
  noteWithSuffix.backPreservedSuffix,
  '<span class="pos">(ichidan/godan verb)</span>'
);

assert.equal(validateBackPrefixEdit(noteWithSuffix.backRaw, "   ").valid, false, "Blank prefix must be rejected");
assert.equal(validateBackPrefixEdit(noteWithSuffix.backRaw, "to\x1fsip ").valid, false, "U+001F field separator must be rejected");
assert.equal(validateBackPrefixEdit(noteWithSuffix.backRaw, "a".repeat(PACKAGE_LIMITS.maxBackPrefixChars + 1)).valid, false, "Oversized Back prefix must be rejected");
assert.equal(validateBackPrefixEdit(noteWithSuffix.backRaw, "to <b>sip</b> ").valid, false, "HTML markup must be rejected");
assert.equal(validateBackPrefixEdit(noteWithSuffix.backRaw, "to sip [sound:a.mp3]").valid, false, "[sound:...] must be rejected");
assert.equal(validateBackPrefixEdit(noteWithSuffix.backRaw, "{{c1::to sip}}").valid, false, "Template braces must be rejected");

// 3. Valid Back edit preserving HTML suffix
const editRes1 = await fsrsSession.exportWithBackEdit(noteWithSuffix.id, "to sip ");
assert.equal(editRes1.afterBack, 'to sip <span class="pos">(ichidan/godan verb)</span>');
fs.writeFileSync(path.join(outDir, "edited-fsrs.apkg"), editRes1.bytes);

// 4. Regression: no-op export AFTER an edited export must still be a true no-op
const noopRes = await fsrsSession.exportNoop();
fs.writeFileSync(path.join(outDir, "noop-fsrs.apkg"), noopRes.bytes);
const noopReopened = ApkgSession.open(noopRes.bytes, "noop-fsrs.apkg", SQL).inspect();
const noopNote2 = noopReopened.basicNotes.find((n) => n.id === noteWithSuffix.id);
assert.equal(noopNote2?.backRaw, noteWithSuffix.backRaw, "No-op after edit must remain unedited");

// 5. Regression: second distinct edit on same session must NOT accumulate first edit
const editRes2 = await fsrsSession.exportWithBackEdit(plainNote.id, "updated plain back");
const edit2Reopened = ApkgSession.open(editRes2.bytes, "edited-2.apkg", SQL).inspect();
const edit2FirstNote = edit2Reopened.basicNotes.find((n) => n.id === noteWithSuffix.id);
const edit2SecondNote = edit2Reopened.basicNotes.find((n) => n.id === plainNote.id);
assert.equal(edit2FirstNote?.backRaw, noteWithSuffix.backRaw, "Second export must not include first edit");
assert.equal(edit2SecondNote?.backRaw, "updated plain back", "Second export must apply second edit");

// 6. Bounded Zstd streaming on genuine Anki frames (omitted size) & ankipack frames (uncompressed blocks)
const origEntries = unzipSync(origBytes);
const ankipackEntries = unzipSync(editRes1.bytes);
const origColSize = decompressZstdBounded(origEntries["collection.anki21b"], PACKAGE_LIMITS.maxCollectionBytes, "orig");
const ankipackColSize = decompressZstdBounded(ankipackEntries["collection.anki21b"], PACKAGE_LIMITS.maxCollectionBytes, "ankipack");
assert.ok(origColSize > 0 && ankipackColSize > 0);
assert.throws(
  () => decompressZstdBounded(origEntries["collection.anki21b"], 1024, "tiny-cap-orig"),
  (err) => err instanceof EngineError && err.code === "EXPANDED_TOO_LARGE"
);
assert.throws(
  () => decompressZstdBounded(ankipackEntries["collection.anki21b"], 1024, "tiny-cap-ankipack"),
  (err) => err instanceof EngineError && err.code === "EXPANDED_TOO_LARGE"
);

// 7. Topology guard: Basic note with != 1 card or ord !== 0 must not be editable
const multiCardCol = Collection.open(origBytes, SQL);
multiCardCol.data.cards[0].ord = 1;
const badOrdBytes = await multiCardCol.toUint8Array(SQL);
const badOrdSession = ApkgSession.open(badOrdBytes, "bad-ord.apkg", SQL);
const badOrdInfo = badOrdSession.inspect();
assert.equal(badOrdInfo.basicNotes.length, 2, "Card with ord !== 0 must be excluded from editable basicNotes");
await assert.rejects(
  () => badOrdSession.exportWithBackEdit(multiCardCol.data.cards[0].nid, "should fail"),
  (err) => err instanceof EngineError && err.code === "INVALID_EDIT"
);

// 8. Modern no-scheduling package
const noSchedSession = ApkgSession.open(readFixture("modern-no-sched.apkg"), "modern-no-sched.apkg", SQL);
const noSchedInfo = noSchedSession.inspect();
assert.equal(noSchedInfo.hasScheduling, false, "Expected no scheduling on modern-no-sched.apkg");
assert.equal(noSchedInfo.revlogCount, 0);

// 9. Negative boundary tests
assert.throws(
  () => ApkgSession.open(readFixture("legacy-v11.apkg"), "legacy-v11.apkg", SQL),
  (err) => err instanceof EngineError && err.code === "LEGACY_PACKAGE"
);
assert.throws(
  () => ApkgSession.open(readFixture("corrupt-not-zip.apkg"), "corrupt-not-zip.apkg", SQL),
  (err) => err instanceof EngineError && err.code === "NOT_A_ZIP"
);
assert.throws(
  () => ApkgSession.open(readFixture("corrupt-missing-col.apkg"), "corrupt-missing-col.apkg", SQL),
  (err) => err instanceof EngineError && err.code === "CORRUPT_PACKAGE"
);
assert.throws(
  () => ApkgSession.open(origBytes, "backup.colpkg", SQL),
  (err) => err instanceof EngineError && err.code === "COLLECTION_BACKUP"
);
assert.throws(
  () => ApkgSession.open(origBytes, "collection.apkg", SQL),
  (err) => err instanceof EngineError && err.code === "COLLECTION_BACKUP"
);
const conflictingZip = zipSync({
  ...origEntries,
  "collection.anki21": new Uint8Array([1, 2, 3]),
});
assert.throws(
  () => ApkgSession.open(conflictingZip, "conflict.apkg", SQL),
  (err) => err instanceof EngineError && err.code === "CORRUPT_PACKAGE"
);

console.log("ALL ENGINE & BOUNDARY CHECKS PASSED");
