import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { unzipSync, zipSync } from "fflate";
import initSqlJs from "sql.js";
import { Collection } from "ankipack";
import {
  fieldChecksum,
  stripHtmlPreservingMediaFilenames,
} from "../src/engine/anki-text.ts";
import {
  ApkgSession,
  decompressZstdBounded,
  zstdRawFrame,
} from "../src/engine/apkg-engine.ts";
import { parseClozeField, validateClozeEdit } from "../src/engine/cloze.ts";
import { PACKAGE_LIMITS } from "../src/engine/limits.ts";
import { classifyNotetype, parseTemplateAst } from "../src/engine/notetypes.ts";
import { BatchEditError, EngineError } from "../src/engine/types.ts";

const root = path.resolve(import.meta.dirname, "..");
const fixturesDir = path.join(root, "fixtures");

const SQL = await initSqlJs({
  locateFile: (file) => path.join(root, "node_modules/sql.js/dist", file),
});

function readFixture(name) {
  return new Uint8Array(fs.readFileSync(path.join(fixturesDir, name)));
}

function sha256(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

// 1. Modern FSRS package inspection
const origBytes = readFixture("modern-fsrs.apkg");
const fsrsSession = ApkgSession.open(origBytes, "modern-fsrs.apkg", SQL);
const info = fsrsSession.inspect();
assert.equal(info.format, "anki21b");
assert.equal(info.noteCount, 4, "Expected 4 notes (3 Basic + 1 Cloze)");
assert.equal(info.cardCount, 4, "Expected 4 cards");
assert.equal(info.revlogCount, 2, "Expected 2 revlog entries");
assert.equal(info.hasScheduling, true, "Expected scheduling present");
assert.ok(info.presetNames.includes("PoC FSRS Preset"), "Expected PoC FSRS Preset");
assert.equal(info.mediaFileCount, 2, "Expected 2 media files");
assert.equal(info.mediaRefs.referencedCount, 2, "Expected 2 referenced media files");
assert.equal(info.mediaRefs.availableCount, 2, "Expected 2 available media files");
assert.deepEqual(info.missingMediaNames, []);
assert.equal(info.editableNoteCount, 4, "Expected 4 editable notes (3 Basic + 1 Cloze)");
assert.equal(info.readonlyNoteCount, 0);

// 2. Search & getNote checks
const allNotes = fsrsSession.search({ query: "", page: 0, pageSize: 50 });
assert.equal(allNotes.totalMatches, 4);
assert.equal(allNotes.items.length, 4);

const outOfRange = fsrsSession.search({ query: "", page: 99, pageSize: 50 });
assert.equal(outOfRange.totalMatches, 4);
assert.deepEqual(outOfRange.items, []);

const negPage = fsrsSession.search({ query: "", page: -1, pageSize: 50 });
assert.equal(negPage.totalMatches, 4);
assert.deepEqual(negPage.items, []);

assert.throws(
  () => fsrsSession.getNote(999999999),
  (err) => err instanceof EngineError && err.code === "INVALID_EDIT"
);

const noteWithHtmlItem = allNotes.items.find((n) => n.previewBackOrText.includes("to drink"));
assert.ok(noteWithHtmlItem);
const noteWithHtml = fsrsSession.getNote(noteWithHtmlItem.noteId);
assert.equal(noteWithHtml.eligibility, "basic");
assert.equal(noteWithHtml.fields[1].value, 'to drink <span class="pos">(ichidan/godan verb)</span>');

const plainBasicItem = allNotes.items.find(
  (n) => n.eligibility === "basic" && n.noteId !== noteWithHtmlItem.noteId
);
assert.ok(plainBasicItem);

// 3. Batch field validation checks (NUL, U+001F, lone surrogate, oversized, blank Front)
const badBatch = fsrsSession.validateBatch([
  { noteId: noteWithHtml.noteId, fieldIndex: 1, newValue: "a\0b" },
  { noteId: plainBasicItem.noteId, fieldIndex: 0, newValue: "   <br><div> </div>" },
]);
assert.equal(badBatch.valid, false);
assert.equal(badBatch.fieldErrors.length, 2);

assert.equal(
  fsrsSession.validateBatch([
    { noteId: noteWithHtml.noteId, fieldIndex: 1, newValue: "to\x1fsip" },
  ]).valid,
  false
);
assert.equal(
  fsrsSession.validateBatch([
    { noteId: noteWithHtml.noteId, fieldIndex: 1, newValue: "bad\uD800surrogate" },
  ]).valid,
  false
);
assert.equal(
  fsrsSession.validateBatch([
    { noteId: noteWithHtml.noteId, fieldIndex: 1, newValue: "x".repeat(PACKAGE_LIMITS.maxFieldChars + 1) },
  ]).valid,
  false
);

// Reject duplicate targets in a batch
assert.equal(
  fsrsSession.validateBatch([
    { noteId: noteWithHtml.noteId, fieldIndex: 1, newValue: "one" },
    { noteId: noteWithHtml.noteId, fieldIndex: 1, newValue: "two" },
  ]).valid,
  false
);

// 4. Valid Front + Back edit preserving HTML & media + verifying true no-op on anki21b
const editRes1 = await fsrsSession.exportBatch([
  {
    noteId: noteWithHtml.noteId,
    fieldIndex: 1,
    newValue: 'to sip <span class="pos">(ichidan/godan verb)</span>',
  },
]);
assert.equal(editRes1.mode, "edit");
assert.equal(editRes1.format, "anki21b");
assert.equal(editRes1.editedNoteCount, 1);

const noopRes = await fsrsSession.exportBatch([]);
assert.equal(noopRes.mode, "noop");
assert.equal(sha256(noopRes.bytes), sha256(origBytes), "No-op after edit must be byte-identical to original");

// Second export on same session does NOT accumulate first edit
const editRes2 = await fsrsSession.exportBatch([
  { noteId: plainBasicItem.noteId, fieldIndex: 1, newValue: "updated plain back" },
]);
const edit2Reopened = ApkgSession.open(editRes2.bytes, "edited-2.apkg", SQL);
assert.equal(
  edit2Reopened.getNote(noteWithHtml.noteId).fields[1].value,
  noteWithHtml.fields[1].value,
  "Second export must not accumulate first edit"
);
assert.equal(
  edit2Reopened.getNote(plainBasicItem.noteId).fields[1].value,
  "updated plain back"
);

// Reject invalid batch atomically on exportBatch
await assert.rejects(
  () =>
    fsrsSession.exportBatch([
      { noteId: plainBasicItem.noteId, fieldIndex: 1, newValue: "valid" },
      { noteId: noteWithHtml.noteId, fieldIndex: 0, newValue: "  " },
    ]),
  (err) => err instanceof BatchEditError && err.code === "INVALID_EDIT" && err.fieldErrors.length === 1
);

// 5. Verify .anki21b export preserves COLLATE unicase DDL and collection.anki2 stub
{
  const origZip = unzipSync(origBytes);
  const editZip = unzipSync(editRes1.bytes);
  assert.ok("collection.anki2" in editZip, "collection.anki2 stub must be preserved");
  assert.deepEqual(editZip["collection.anki2"], origZip["collection.anki2"]);
  assert.deepEqual(editZip["meta"], origZip["meta"]);

  const origColSize = decompressZstdBounded(origZip["collection.anki21b"], PACKAGE_LIMITS.maxCollectionBytes, "orig");
  const editColSize = decompressZstdBounded(editZip["collection.anki21b"], PACKAGE_LIMITS.maxCollectionBytes, "edit");
  assert.ok(origColSize > 0 && editColSize > 0);
  assert.throws(
    () => decompressZstdBounded(origZip["collection.anki21b"], 1024, "tiny-cap"),
    (err) => err instanceof EngineError && err.code === "EXPANDED_TOO_LARGE"
  );
}

// 6. Cloze AST & MathJax & Hint edge cases
{
  assert.equal(parseClozeField("{{c1::ans::a :: b}}").valid, true);
  assert.equal(parseClozeField("{{c1:: \\( \\frac{1}{\\sqrt{2}} \\) }}").valid, true);
  assert.equal(parseClozeField("{{c1:: \\( \\frac{1}{\\sqrt{2}} }}").valid, false);
  assert.equal(parseClozeField("{{c1::}}").valid, false);
  assert.equal(parseClozeField("{{c::x}}").valid, false);
  assert.equal(parseClozeField("{{c0::zero}}").valid, false);
  assert.equal(parseClozeField("{{c500::max}}").valid, true);
  assert.equal(parseClozeField("{{c501::over}}").valid, false);
  assert.equal(parseClozeField("{{c1::{{c2::{{c3::ok}}}}}}").valid, true);
  assert.equal(parseClozeField("{{c1::{{c2::{{c3::{{c4::deep}}}}}}}}").valid, false);

  assert.equal(
    validateClozeEdit("{{c1::a {{c2::b}}}}", "{{c1::A {{c2::B::hint}}}}", [0, 1]).valid,
    true
  );
  assert.equal(
    validateClozeEdit("{{c1::a {{c2::b}}}}", "{{c1::A}} {{c2::B}}", [0, 1]).valid,
    false
  );
  assert.equal(
    validateClozeEdit("{{c1,2::x}}", "{{c1::x}}", [0, 1]).valid,
    false
  );
}

// 7. Notetype template guard checks (negation, Image Occlusion, Normal w/ literal {{c1::foo}})
{
  const ioCls = classifyNotetype(
    100,
    "Image Occlusion",
    new Uint8Array([0x08, 0x01, 0x48, 0x06]), // kind=1, originalStockKind=6
    [
      { ord: 0, name: "Occlusion" },
      { ord: 1, name: "Image" },
    ],
    [{ ord: 0, name: "Image Occlusion", config: new Uint8Array() }]
  );
  assert.equal(ioCls.eligibility, "readonly");

  const negAst = parseTemplateAst("{{^Back}}{{Front}}{{/Back}}", new Set(["Front", "Back"]));
  assert.equal(negAst.hasNegation, true);

  // Cloze notetype missing {{cloze:...}} -> readonly
  const badClozeCls = classifyNotetype(
    101,
    "Broken Cloze",
    new Uint8Array([0x08, 0x01]), // kind=1
    [{ ord: 0, name: "Text" }, { ord: 1, name: "Extra" }],
    [{ ord: 0, name: "Cloze", config: new Uint8Array([0x0a, 0x08, 0x7b, 0x7b, 0x54, 0x65, 0x78, 0x74, 0x7d, 0x7d]) }]
  );
  assert.equal(badClozeCls.eligibility, "readonly");

  // Normal notetype stays basic even when field text contains literal {{c1::foo}}
  const normalCls = classifyNotetype(
    102,
    "Normal Basic",
    new Uint8Array([0x08, 0x00]),
    [{ ord: 0, name: "Front" }, { ord: 1, name: "Back" }],
    [{
      ord: 0,
      name: "Card 1",
      config: new Uint8Array([
        0x0a, 0x09, ...Buffer.from("{{Front}}"),
        0x12, 0x08, ...Buffer.from("{{Back}}"),
      ]),
    }]
  );
  assert.equal(normalCls.eligibility, "basic");
}

// 8. Anki text stripping & csum parity
{
  const raw = '<!--c--><style>x</style><b>hi</b><img src="a.png">[sound:b.wav]caf&eacute;';
  const stripped = stripHtmlPreservingMediaFilenames(raw);
  assert.equal(stripped, "hi a.png [sound:b.wav]café");
  const csum = await fieldChecksum(stripped);
  assert.ok(Number.isInteger(csum) && csum >= 0);
}

// 9. Topology guard: Basic note with != 1 card or ord !== 0 must be readonly
{
  const multiCardCol = Collection.open(origBytes, SQL);
  multiCardCol.data.cards[0].ord = 1;
  const badOrdBytes = await multiCardCol.toUint8Array(SQL);
  const badOrdSession = ApkgSession.open(badOrdBytes, "bad-ord.apkg", SQL);
  const badDetail = badOrdSession.getNote(multiCardCol.data.cards[0].nid);
  assert.equal(badDetail.eligibility, "readonly");
  await assert.rejects(
    () =>
      badOrdSession.exportBatch([
        { noteId: badDetail.noteId, fieldIndex: 1, newValue: "should fail" },
      ]),
    (err) => err instanceof EngineError && err.code === "INVALID_EDIT"
  );
}

// 10. Legacy formats + sortf=0/1 + SQLite trigger rejection at open() time
for (const [fileName, expectedFormat, dbName] of [
  ["legacy-v11.apkg", "anki21", "collection.anki21"],
  ["legacy-anki21.apkg", "anki21", "collection.anki21"],
  ["legacy-anki2.apkg", "anki2", "collection.anki2"],
]) {
  const input = readFixture(fileName);
  const legacy = ApkgSession.open(input, fileName, SQL);
  const inspection = legacy.inspect();
  assert.equal(inspection.format, expectedFormat);
  const res = legacy.search({ query: "to drink", page: 0, pageSize: 50 });
  assert.equal(res.items.length, 1);
  const targetId = res.items[0].noteId;
  const edited = await legacy.exportBatch([
    {
      noteId: targetId,
      fieldIndex: 1,
      newValue: 'to sip <span class="pos">(ichidan/godan verb)</span>',
    },
  ]);
  assert.equal(edited.format, expectedFormat);
  assert.deepEqual((await legacy.exportNoop()).bytes, input);
  const before = unzipSync(input);
  const after = unzipSync(edited.bytes);
  assert.deepEqual(Object.keys(after).sort(), Object.keys(before).sort());
  for (const key of Object.keys(before).filter((k) => k !== dbName)) {
    assert.deepEqual(after[key], before[key], `Unexpected change to ${fileName} member ${key}`);
  }
}

// Trigger rejection at open() time (both legacy and modern)
{
  const baseBytes = readFixture("legacy-v11.apkg");
  const trigEntries = unzipSync(baseBytes);
  const trigDb = new SQL.Database(trigEntries["collection.anki21"]);
  trigDb.run("CREATE TRIGGER block_note_update AFTER UPDATE ON notes BEGIN SELECT 1; END;");
  trigEntries["collection.anki21"] = new Uint8Array(trigDb.export());
  trigDb.close();
  const trigBytes = zipSync(trigEntries);
  assert.throws(
    () => ApkgSession.open(trigBytes, "legacy-trigger.apkg", SQL),
    (err) => err instanceof EngineError && err.code === "UNSUPPORTED_SCHEMA"
  );
}

// 11. Negative archive & security boundary tests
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
{
  const origEntries = unzipSync(origBytes);
  const conflictingZip = zipSync({
    ...origEntries,
    "collection.anki21": new Uint8Array([1, 2, 3]),
  });
  assert.throws(
    () => ApkgSession.open(conflictingZip, "conflict.apkg", SQL),
    (err) => err instanceof EngineError && err.code === "CORRUPT_PACKAGE"
  );
}
{
  const bigHeaderZip = zipSync({
    meta: new Uint8Array([0x08, 0x03]),
    "collection.anki21b": zstdRawFrame(new Uint8Array(32)),
    media: zstdRawFrame(new Uint8Array(0)),
  });
  assert.throws(
    () => ApkgSession.open(bigHeaderZip, "bad-col.apkg", SQL),
    (err) => err instanceof EngineError && err.code === "CORRUPT_PACKAGE"
  );
}
{
  const tooManyEntries = {
    meta: new Uint8Array([0x08, 0x02]),
    "collection.anki21": new Uint8Array([1]),
    media: new Uint8Array([0x7b, 0x7d]),
  };
  for (let i = 0; i < PACKAGE_LIMITS.maxZipEntries; i++) {
    tooManyEntries[String(i)] = new Uint8Array(0);
  }
  const tooManyZip = zipSync(tooManyEntries, { level: 0 });
  assert.throws(
    () => ApkgSession.open(tooManyZip, "too-many.apkg", SQL),
    (err) => err instanceof EngineError && err.code === "TOO_MANY_ENTRIES"
  );
}
{
  const over50MiB = new Uint8Array(PACKAGE_LIMITS.maxArchiveBytes + 1);
  assert.throws(
    () => ApkgSession.open(over50MiB, "over-50mib.apkg", SQL),
    (err) => err instanceof EngineError && err.code === "ARCHIVE_TOO_LARGE"
  );
}

console.log("ALL ENGINE & BOUNDARY CHECKS PASSED");
