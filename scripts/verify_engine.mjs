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

// 9. Preserve the legacy ZIP layout, database, and original media on export.
for (const [fileName, dbName] of [
  ["legacy-v11.apkg", "collection.anki21"],
  ["legacy-anki21.apkg", "collection.anki21"],
  ["legacy-anki2.apkg", "collection.anki2"],
]) {
  const input = readFixture(fileName);
  const legacy = ApkgSession.open(input, fileName, SQL);
  const inspection = legacy.inspect();
  assert.equal(inspection.format, "legacy");
  assert.equal(inspection.cardCount, 4);
  assert.equal(inspection.revlogCount, 2);
  assert.equal(inspection.mediaRefs.availableCount, 2);
  const note = inspection.basicNotes.find((item) => item.backEditablePrefix.startsWith("to drink"));
  assert.ok(note);
  const edited = await legacy.exportWithBackEdit(note.id, "to sip ");
  assert.deepEqual((await legacy.exportNoop()).bytes, input);
  const before = unzipSync(input);
  const after = unzipSync(edited.bytes);
  assert.deepEqual(Object.keys(after).sort(), Object.keys(before).sort());
  for (const key of Object.keys(before).filter((key) => key !== dbName)) {
    assert.deepEqual(after[key], before[key], `Unexpected change to ${fileName} member ${key}`);
  }
  assert.equal(
    ApkgSession.open(edited.bytes, edited.fileName, SQL).inspect()
      .basicNotes.find((item) => item.id === note.id)?.backRaw,
    'to sip <span class="pos">(ichidan/godan verb)</span>'
  );
  fs.writeFileSync(path.join(outDir, `edited-${fileName}`), edited.bytes);
}

// 9b. Regression: legacy sortf=0 preserves historical sfld/csum; sortf=1 updates sfld;
//     unsupported SQLite triggers fail cleanly without damaging the active session.
{
  const baseBytes = readFixture("legacy-v11.apkg");

  // Case A: sortf === 0 with historical sfld/csum normalization
  const frontEntries = unzipSync(baseBytes);
  const frontDb = new SQL.Database(frontEntries["collection.anki21"]);
  const frontSession0 = ApkgSession.open(baseBytes, "legacy-sort-front.apkg", SQL);
  const targetFrontNote = frontSession0.inspect().basicNotes.find((n) => n.backEditablePrefix.startsWith("to drink"));
  assert.ok(targetFrontNote);
  frontDb.run("UPDATE notes SET sfld = ?, csum = ? WHERE id = ?", [
    "飲む (historical-raw)",
    123456789,
    targetFrontNote.id,
  ]);
  frontEntries["collection.anki21"] = new Uint8Array(frontDb.export());
  frontDb.close();
  const frontSortedBytes = zipSync(frontEntries);
  const frontSortedSession = ApkgSession.open(frontSortedBytes, "legacy-sort-front.apkg", SQL);
  const frontEdited = await frontSortedSession.exportWithBackEdit(targetFrontNote.id, "to sip ");
  const frontAfterDb = new SQL.Database(unzipSync(frontEdited.bytes)["collection.anki21"]);
  const frontAfterRow = frontAfterDb.exec("SELECT flds, sfld, csum FROM notes WHERE id = ?", [targetFrontNote.id])[0].values[0];
  frontAfterDb.close();
  assert.equal(frontAfterRow[0], '飲む\x1fto sip <span class="pos">(ichidan/godan verb)</span>');
  assert.equal(frontAfterRow[1], "飲む (historical-raw)", "sortf=0 must preserve original sfld exactly");
  assert.equal(frontAfterRow[2], 123456789, "sortf=0 must preserve original csum exactly");

  // Case B: sortf === 1 updates sfld to changed Back sort value while preserving csum
  const backEntries = unzipSync(baseBytes);
  const backDb = new SQL.Database(backEntries["collection.anki21"]);
  const modelsJson = backDb.exec("SELECT models FROM col")[0].values[0][0];
  const models = JSON.parse(String(modelsJson));
  const targetMid = String(backDb.exec("SELECT mid FROM notes WHERE id = ?", [targetFrontNote.id])[0].values[0][0]);
  models[targetMid].sortf = 1;
  backDb.run("UPDATE col SET models = ?", [JSON.stringify(models)]);
  backDb.run("UPDATE notes SET sfld = ?, csum = ? WHERE id = ?", [
    "to drink (ichidan/godan verb)",
    987654321,
    targetFrontNote.id,
  ]);
  backEntries["collection.anki21"] = new Uint8Array(backDb.export());
  backDb.close();
  const backSortedBytes = zipSync(backEntries);
  const backSortedSession = ApkgSession.open(backSortedBytes, "legacy-sort-back.apkg", SQL);
  const backEdited = await backSortedSession.exportWithBackEdit(targetFrontNote.id, "to sip ");
  const backAfterDb = new SQL.Database(unzipSync(backEdited.bytes)["collection.anki21"]);
  const backAfterRow = backAfterDb.exec("SELECT flds, sfld, csum FROM notes WHERE id = ?", [targetFrontNote.id])[0].values[0];
  backAfterDb.close();
  assert.equal(backAfterRow[0], '飲む\x1fto sip <span class="pos">(ichidan/godan verb)</span>');
  assert.equal(backAfterRow[1], "to sip (ichidan/godan verb)", "sortf=1 must update sfld to changed Back sort value");
  assert.equal(backAfterRow[2], 987654321, "sortf=1 must preserve Front-derived csum");

  // Case C: unsupported SQLite trigger surfaces UNSUPPORTED_SCHEMA without damaging session
  const trigEntries = unzipSync(baseBytes);
  const trigDb = new SQL.Database(trigEntries["collection.anki21"]);
  trigDb.run("CREATE TRIGGER block_note_update AFTER UPDATE ON notes BEGIN SELECT 1; END;");
  trigEntries["collection.anki21"] = new Uint8Array(trigDb.export());
  trigDb.close();
  const trigBytes = zipSync(trigEntries);
  const trigSession = ApkgSession.open(trigBytes, "legacy-trigger.apkg", SQL);
  await assert.rejects(
    () => trigSession.exportWithBackEdit(targetFrontNote.id, "to sip "),
    (err) => err instanceof EngineError && err.code === "UNSUPPORTED_SCHEMA"
  );
  assert.equal(trigSession.inspect().noteCount, 4, "Session inspection must remain intact after failed export");
  assert.deepEqual((await trigSession.exportNoop()).bytes, trigBytes, "Session no-op export must remain intact after failed export");
}

// 10. Negative boundary tests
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
