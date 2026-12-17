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
import { compareDeckSnapshots, formatDiffJson, formatDiffMarkdown } from "../src/engine/deck-diff.ts";
import {
  ApkgSession,
  decompressZstdBounded,
  validateAndNormalizeTags,
  zstdRawFrame,
} from "../src/engine/apkg-engine.ts";
import { formatClozeCardText, parseClozeField, validateClozeEdit } from "../src/engine/cloze.ts";
import { PACKAGE_LIMITS } from "../src/engine/limits.ts";
import { classifyNotetype, parseTemplateAst } from "../src/engine/notetypes.ts";
import { decodeMediaEntries, encodeMediaEntries } from "../src/engine/protobuf.ts";
import { BatchEditError, EngineError } from "../src/engine/types.ts";
import {
  computeCrc32,
  extractZipEntry,
  indexZipArchive,
  patchZipArchive,
} from "../src/engine/zip-index.ts";
import { decompressZstdToBytes } from "../src/engine/zstd.ts";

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

// Built-in Phase 1 sample deck check
{
  const samplePath = path.join(root, "public", "samples", "japanese-essentials.apkg");
  assert.ok(fs.existsSync(samplePath), "Expected public/samples/japanese-essentials.apkg to exist");
  const sampleBytes = new Uint8Array(fs.readFileSync(samplePath));
  const sampleSession = ApkgSession.open(sampleBytes, "japanese-essentials.apkg", SQL);
  const sampleInfo = sampleSession.inspect();
  assert.equal(sampleInfo.format, "anki21b");
  assert.equal(sampleInfo.noteCount, 8, "Expected 8 notes in sample deck");
  assert.equal(sampleInfo.hasScheduling, true, "Expected scheduling in sample deck");
  assert.ok(sampleInfo.revlogCount >= 2, "Expected >= 2 revlog entries in sample deck");
  assert.ok(
    sampleInfo.missingMediaNames.includes("missing-kasa-audio.mp3"),
    "Expected missing-kasa-audio.mp3 in missingMediaNames"
  );
  assert.ok(
    sampleInfo.missingMediaNames.includes("missing-umbrella-sketch.png"),
    "Expected missing-umbrella-sketch.png in missingMediaNames"
  );
  assert.ok(
    sampleInfo.editableNoteCount >= 7,
    `Expected >= 7 editable notes in sample deck, got ${sampleInfo.editableNoteCount}`
  );

  // Custom multi-field normal notetype classification, topology guard, and getMedia checks
  const customCls = classifyNotetype(
    200,
    "Custom 4-Field Audio",
    new Uint8Array([0x08, 0x00]),
    [
      { ord: 0, name: "Word" },
      { ord: 1, name: "Meaning" },
      { ord: 2, name: "Audio" },
      { ord: 3, name: "Notes" },
    ],
    [
      {
        ord: 0,
        name: "Card 1",
        config: new Uint8Array([
          0x0a, 0x08, ...Buffer.from("{{Word}}"),
          0x12, 0x0b, ...Buffer.from("{{Meaning}}"),
        ]),
      },
    ]
  );
  assert.equal(customCls.eligibility, "custom");

  const mediaNote = fsrsSession.search({ quickFilter: "media", page: 0, pageSize: 10 }).items[0];
  assert.ok(mediaNote);
  const mediaDetail = fsrsSession.getNote(mediaNote.noteId);
  const availableSound = mediaDetail.fields.flatMap((f) => f.soundRefs).find((r) => r.available);
  assert.ok(availableSound, "Expected available soundRef on modern-fsrs.apkg media note");
  const extractedMedia = fsrsSession.getMedia(availableSound.fileName);
  assert.ok(extractedMedia && extractedMedia.bytes.byteLength > 0);
  assert.equal(extractedMedia.mimeType, "audio/wav");
  assert.equal(fsrsSession.getMedia("does-not-exist.mp3"), null);

  const legacySession = ApkgSession.open(readFixture("legacy-anki2.apkg"), "legacy-anki2.apkg", SQL);
  const legacyMediaNote = legacySession.search({ quickFilter: "media", page: 0, pageSize: 10 }).items[0];
  if (legacyMediaNote) {
    const legDetail = legacySession.getNote(legacyMediaNote.noteId);
    const legSound = legDetail.fields.flatMap((f) => f.soundRefs).find((r) => r.available);
    if (legSound) {
      const legBytes = legacySession.getMedia(legSound.fileName);
      assert.ok(legBytes && legBytes.bytes.byteLength > 0);
    }
  }

  // Quick filters & onlyNoteIds search checks
  const clozeOnly = sampleSession.search({ quickFilter: "cloze", page: 0, pageSize: 50 });
  assert.ok(clozeOnly.totalMatches >= 1, "Expected at least 1 cloze note in sample deck");
  assert.ok(clozeOnly.items.every((n) => n.eligibility === "cloze"));

  const mediaOnly = sampleSession.search({ quickFilter: "media", page: 0, pageSize: 50 });
  assert.ok(mediaOnly.totalMatches >= 1, "Expected at least 1 media note in sample deck");
  assert.ok(mediaOnly.items.every((n) => n.hasMedia === true));

  const editableOnly = sampleSession.search({ quickFilter: "editable", page: 0, pageSize: 50 });
  assert.equal(editableOnly.totalMatches, sampleInfo.editableNoteCount);

  const firstId = editableOnly.items[0].noteId;
  const byId = sampleSession.search({ onlyNoteIds: [firstId], page: 0, pageSize: 50 });
  assert.equal(byId.totalMatches, 1);
  assert.equal(byId.items[0].noteId, firstId);

  // Table export checks (CSV with BOM, TSV, JSON, Markdown)
  const csvRes = sampleSession.exportTable({
    format: "csv",
    stripHtml: true,
    includeTags: true,
    includeDeck: true,
    includeNotetype: false,
    includeStudyState: true,
    utf8Bom: true,
  });
  assert.equal(csvRes.rowCount, 8);
  assert.equal(csvRes.previewRows.length, 8);
  assert.equal(csvRes.bytes[0], 0xef);
  assert.equal(csvRes.bytes[1], 0xbb);
  assert.equal(csvRes.bytes[2], 0xbf);
  assert.equal(csvRes.fileName, "japanese-essentials.csv");
  const csvText = new TextDecoder("utf-8").decode(csvRes.bytes.slice(3));
  assert.ok(csvText.includes("Deck") && csvText.includes("Tags") && csvText.includes("Study State"));

  const jsonRes = sampleSession.exportTable({
    format: "json",
    stripHtml: false,
    includeTags: false,
    includeDeck: false,
    includeNotetype: true,
    includeStudyState: false,
    utf8Bom: true,
  });
  assert.equal(jsonRes.fileName, "japanese-essentials.json");
  const parsedJson = JSON.parse(new TextDecoder("utf-8").decode(jsonRes.bytes));
  assert.equal(Array.isArray(parsedJson), true);
  assert.equal(parsedJson.length, 8);
  assert.ok("Note Type" in parsedJson[0]);

  const tsvRes = sampleSession.exportTable({
    format: "tsv",
    stripHtml: true,
    includeTags: false,
    includeDeck: false,
    includeNotetype: false,
    includeStudyState: false,
    utf8Bom: false,
  });
  assert.equal(tsvRes.fileName, "japanese-essentials.tsv");
  assert.ok(new TextDecoder("utf-8").decode(tsvRes.bytes).includes("\t"));

  const mdRes = sampleSession.exportTable({
    format: "markdown",
    stripHtml: true,
    includeTags: false,
    includeDeck: false,
    includeNotetype: false,
    includeStudyState: false,
    utf8Bom: false,
  });
  assert.equal(mdRes.fileName, "japanese-essentials.md");
  assert.ok(new TextDecoder("utf-8").decode(mdRes.bytes).startsWith("| "));
}

{
  // Stage 2: Deep Inspector Audit, Duplicate filter, Bulk Find & Replace, Deck Diff
  const m1Audit = ApkgSession.open(readFixture("m1-modern.apkg"), "m1-modern.apkg", SQL);
  const insp = m1Audit.inspect();
  assert.ok(insp.cardCount >= 10, "cardCount should reflect package cards");
  assert.equal(
    insp.cardStates.newCount +
      insp.cardStates.learningCount +
      insp.cardStates.reviewCount +
      insp.cardStates.suspendedCount +
      insp.cardStates.buriedCount,
    insp.cardCount
  );
  assert.ok(Array.isArray(insp.unusedMediaNames));
  assert.ok(Array.isArray(insp.largestMediaFiles));

  // Preview bulk find & replace: valid replacement on editable notes + readonly untouched
  const replacePreview = m1Audit.previewBulkReplace({
    find: "the ",
    replace: "the stage2 ",
    matchCase: true,
    wholeWord: false,
    useRegex: false,
    scope: "all",
    fieldTarget: "all",
  });
  assert.equal(replacePreview.valid, true);
  assert.ok(replacePreview.matchedNotesCount >= 1, "Expected bulk replace matches on editable notes");
  assert.ok(replacePreview.skippedReadonlyCount >= 1, "Expected readonly notes to be skipped in bulk replace");
  assert.equal(replacePreview.validationErrors.length, 0);

  // Invalid Cloze deletion introduced by bulk replace must be rejected cleanly
  const badClozePreview = m1Audit.previewBulkReplace({
    find: "{{c1::",
    replace: "{{bad::",
    matchCase: true,
    wholeWord: false,
    useRegex: false,
    scope: "filtered",
    fieldTarget: "all",
    quickFilter: "cloze",
  });
  assert.equal(badClozePreview.valid, false);
  assert.ok(
    badClozePreview.validationErrors.length >= 1,
    "Invalid Cloze bulk edit must be rejected by validateBatch"
  );

  // Duplicate detection + duplicates quickFilter check
  const dupSession = ApkgSession.open(readFixture("m1-modern.apkg"), "m1-modern.apkg", SQL);
  const dupCandidates = dupSession.search({ quickFilter: "editable", page: 0, pageSize: 10 }).items;
  assert.ok(dupCandidates.length >= 2);
  const n1 = dupSession.getNote(dupCandidates[0].noteId);
  const n2 = dupSession.getNote(dupCandidates[1].noteId);
  const { bytes: modifiedBytes } = await dupSession.exportBatch([
    {
      noteId: n2.noteId,
      fieldIndex: 0,
      newValue: n1.fields[0].value,
    },
  ]);
  const reopened = ApkgSession.open(modifiedBytes, "m1-dup.apkg", SQL);
  const reopenedInsp = reopened.inspect();
  assert.ok(reopenedInsp.duplicateNoteCount >= 2, "Expected duplicate note detection when first field matches");
  const dupList = reopened.search({ quickFilter: "duplicates", page: 0, pageSize: 20 });
  assert.ok(dupList.totalMatches >= 2, "Expected duplicates quickFilter to return duplicate notes");
  assert.ok(dupList.items.every((item) => item.isDuplicate));

  // Deck diff between original and modified m1-modern (GUID match + first-field match)
  const snapA = m1Audit.extractDiffSnapshot();
  const snapB = reopened.extractDiffSnapshot();

  const diffGuid = compareDeckSnapshots(snapA, snapB, "guid");
  assert.equal(diffGuid.modifiedCount, 1);
  assert.equal(diffGuid.addedCount, 0);
  assert.equal(diffGuid.removedCount, 0);

  const md = formatDiffMarkdown(diffGuid);
  assert.ok(md.includes("# Anki Deck Diff Report"));
  const jsonText = formatDiffJson(diffGuid);
  const parsedJson = JSON.parse(jsonText);
  assert.equal(parsedJson.modifiedCount, 1);

  const diffFirstField = compareDeckSnapshots(snapA, snapB, "first-field");
  assert.ok(diffFirstField.addedCount >= 0 && diffFirstField.removedCount >= 0);

  // AST-based Cloze preview formatter checks (nested, MathJax braces, escaped hints)
  assert.equal(
    formatClozeCardText("{{c1::outer {{c2::inner}}}}", 2, false),
    "outer <mark>[...]</mark>"
  );
  assert.equal(
    formatClozeCardText("{{c1::outer {{c2::inner}}}}", 1, false),
    "<mark>[...]</mark>"
  );
  assert.equal(
    formatClozeCardText("{{c1::outer {{c2::inner}}}}", 2, true),
    "outer <mark>inner</mark>"
  );
  assert.equal(
    formatClozeCardText("Value: {{c1::\\(\\frac{1}{2}\\)::frac}}", 1, false),
    "Value: <mark>[frac]</mark>"
  );
  assert.equal(
    formatClozeCardText("Value: {{c1::\\(\\frac{1}{2}\\)::frac}}", 1, true),
    "Value: <mark>\\(\\frac{1}{2}\\)</mark>"
  );
  assert.equal(
    formatClozeCardText("{{c1::run::<verb>}}", 1, false),
    "<mark>[&lt;verb&gt;]</mark>"
  );

  // Deck Diff: moved note detection & first-field duplicate pairing without index shift
  const movedA = {
    ...snapA,
    notes: [
      {
        noteId: 1,
        guid: "g-move",
        deckName: "Deck One",
        notetypeName: "Basic",
        fieldNames: ["Front", "Back"],
        fields: ["apple", "pomme"],
        tags: [],
        previewFront: "apple",
        previewBackOrText: "pomme",
      },
      {
        noteId: 2,
        guid: "g-dup-1",
        deckName: "Deck One",
        notetypeName: "Basic",
        fieldNames: ["Front", "Back"],
        fields: ["same", "first meaning"],
        tags: [],
        previewFront: "same",
        previewBackOrText: "first meaning",
      },
      {
        noteId: 3,
        guid: "g-dup-2",
        deckName: "Deck One",
        notetypeName: "Basic",
        fieldNames: ["Front", "Back"],
        fields: ["same", "second meaning"],
        tags: [],
        previewFront: "same",
        previewBackOrText: "second meaning",
      },
    ],
  };
  const movedB = {
    ...snapA,
    deckNames: ["Deck One", "Deck Two"],
    notes: [
      {
        noteId: 1,
        guid: "g-move",
        deckName: "Deck Two",
        notetypeName: "Basic",
        fieldNames: ["Front", "Back"],
        fields: ["apple", "pomme"],
        tags: [],
        previewFront: "apple",
        previewBackOrText: "pomme",
      },
      {
        noteId: 3,
        guid: "g-dup-2",
        deckName: "Deck One",
        notetypeName: "Basic",
        fieldNames: ["Front", "Back"],
        fields: ["same", "second meaning"],
        tags: [],
        previewFront: "same",
        previewBackOrText: "second meaning",
      },
    ],
  };
  const movedDiff = compareDeckSnapshots(movedA, movedB, "first-field");
  assert.equal(movedDiff.movedCount, 1, "Moving deck without field/tag edits must count as moved");
  assert.equal(movedDiff.removedCount, 1, "Deleting first duplicate must remove 1 note");
  assert.equal(movedDiff.modifiedCount, 0, "Surviving duplicate must not falsely appear modified");
  assert.equal(movedDiff.unchangedCount, 1);
  assert.equal(movedDiff.entries.find((e) => e.kind === "moved")?.deckAfter, "Deck Two");
  assert.ok(formatDiffMarkdown(movedDiff).includes("Deck moved:"));

  // exportBatch with edit matching original returns noop
  const noopByEqual = await dupSession.exportBatch([
    { noteId: n1.noteId, fieldIndex: 0, newValue: n1.fields[0].value },
  ]);
  assert.equal(noopByEqual.mode, "noop");
  assert.ok(noopByEqual.fileName.endsWith(".noop.apkg"));

  // Draft-aware search finds updated text and leaves exportNoop untouched
  const origBytesHex = sha256(readFixture("m1-modern.apkg"));
  const draftSearch = dupSession.search({
    query: "unique-draft-token-xyz",
    currentDrafts: [
      {
        noteId: n1.noteId,
        fieldIndex: 1,
        newValue: `${n1.fields[1].value} unique-draft-token-xyz`,
      },
    ],
    page: 0,
    pageSize: 10,
  });
  assert.equal(draftSearch.totalMatches, 1);
  assert.ok(draftSearch.items[0].previewBackOrText.includes("unique-draft-token-xyz"));
  assert.equal(sha256((await dupSession.exportNoop()).bytes), origBytesHex);

  // Repeated getMedia hits LRU cache and returns independent byte buffers
  const mediaName = m1Audit.inspect().largestMediaFiles.find((m) => m.referenced)?.name;
  if (mediaName) {
    const mA = m1Audit.getMedia(mediaName);
    const mB = m1Audit.getMedia(mediaName);
    assert.ok(mA && mB);
    assert.notEqual(mA.bytes.buffer, mB.bytes.buffer);
    assert.equal(sha256(mA.bytes), sha256(mB.bytes));
  }

  // zip-index unit tests: indexZipArchive, extractZipEntry, patchZipArchive (with renames/removals)
  {
    const sampleArchive = zipSync({
      meta: [new Uint8Array([8, 3]), { level: 0 }],
      media: [new Uint8Array([123, 125]), { level: 6 }],
      "0": [new Uint8Array([1, 2, 3, 4]), { level: 0 }],
      "1": [new Uint8Array([5, 6, 7, 8, 9]), { level: 6 }],
    });
    const idx = indexZipArchive(sampleArchive);
    assert.deepEqual(idx.order, ["0", "1", "meta", "media"]);
    const entry1 = extractZipEntry(sampleArchive, idx.entries.get("1"));
    assert.deepEqual(Array.from(entry1), [5, 6, 7, 8, 9]);
    assert.equal(computeCrc32(entry1), idx.entries.get("1").crc32);

    const patched = patchZipArchive(
      sampleArchive,
      idx,
      new Map([["media", { data: new TextEncoder().encode('{"0":"kept.png"}'), level: 6 }]]),
      new Set(["0"]),
      new Map([["1", "0"]])
    );
    const patchedIdx = indexZipArchive(patched);
    assert.deepEqual(patchedIdx.order, ["0", "meta", "media"]);
    assert.deepEqual(
      Array.from(extractZipEntry(patched, patchedIdx.entries.get("0"))),
      [5, 6, 7, 8, 9]
    );
    assert.equal(
      new TextDecoder().decode(extractZipEntry(patched, patchedIdx.entries.get("media"))),
      '{"0":"kept.png"}'
    );

    assert.throws(
      () => indexZipArchive(new Uint8Array([1, 2, 3, 4])),
      (err) => err instanceof EngineError && err.code === "NOT_A_ZIP"
    );
  }

  // Tag validation, individual/bulk tag edits, and draft-aware tag search
  {
    assert.equal(validateAndNormalizeTags(["alpha", "Alpha", "beta"]).tags.length, 2);
    assert.equal(validateAndNormalizeTags(["bad tag"]).valid, false);

    const tagInvalid = dupSession.validateBatch([], [{ noteId: n1.noteId, tags: ["has space"] }]);
    assert.equal(tagInvalid.valid, false);

    const bulkAdd = dupSession.previewBulkTags({
      action: "add",
      tag: "phase3-tag",
      scope: "filtered",
      onlyNoteIds: [n1.noteId],
    });
    assert.equal(bulkAdd.valid, true);
    assert.equal(bulkAdd.matchedNotesCount, 1);

    const tagSearch = dupSession.search({
      query: "tag:phase3-tag",
      currentTagDrafts: bulkAdd.proposedEdits,
      page: 0,
      pageSize: 10,
    });
    assert.equal(tagSearch.totalMatches, 1);
    assert.ok(tagSearch.items[0].tags.includes("phase3-tag"));

    const tagExported = await dupSession.exportBatch([], bulkAdd.proposedEdits);
    assert.equal(tagExported.mode, "edit");
    assert.equal(tagExported.tagDiffs.filter((t) => t.changed).length, 1);
    const reopenedTagged = ApkgSession.open(tagExported.bytes, tagExported.fileName, SQL);
    assert.ok(reopenedTagged.getNote(n1.noteId).tags.includes("phase3-tag"));
    assert.ok(reopenedTagged.inspect().allTags.some((t) => t.name === "phase3-tag"));

    const bulkRename = reopenedTagged.previewBulkTags({
      action: "rename",
      tag: "phase3-tag",
      newTag: "phase3-renamed",
      scope: "all",
    });
    assert.equal(bulkRename.valid, true);
    assert.equal(bulkRename.matchedNotesCount, 1);
    assert.ok(bulkRename.proposedEdits[0].tags.includes("phase3-renamed"));
  }

  // Protobuf MediaEntries round-trip + Prune Unused Media across anki21b & anki21
  {
    const protoSample = [
      { name: "keep.png", size: 42, sha1: new Uint8Array([1, 2, 3, 4]) },
      { name: "unused.mp3", size: 99, sha1: new Uint8Array([5, 6, 7, 8]) },
    ];
    const encoded = encodeMediaEntries(protoSample);
    const decoded = decodeMediaEntries(encoded);
    assert.equal(decoded.length, 2);
    assert.equal(decoded[0].name, "keep.png");
    assert.equal(decoded[0].size, 42);
    assert.deepEqual(Array.from(decoded[0].sha1), [1, 2, 3, 4]);

    for (const [fixtureName, expectedFmt] of [
      ["modern-fsrs.apkg", "anki21b"],
      ["legacy-v11.apkg", "anki21"],
      ["legacy-anki2.apkg", "anki2"],
    ]) {
      const orig = readFixture(fixtureName);
      const origEntries = unzipSync(orig);
      const extraPayload = new TextEncoder().encode("orphan-unused-media-bytes");
      if (expectedFmt === "anki21b") {
        const idxBytes = decompressZstdToBytes(
          origEntries.media,
          PACKAGE_LIMITS.maxMediaIndexBytes,
          "media"
        );
        const list = decodeMediaEntries(idxBytes);
        const nextIdx = String(list.length);
        list.push({ name: "orphan-unused.bin", size: extraPayload.byteLength });
        origEntries.media = zstdRawFrame(encodeMediaEntries(list));
        origEntries[nextIdx] = zstdRawFrame(extraPayload);
      } else {
        const map = JSON.parse(new TextDecoder().decode(origEntries.media));
        const nextIdx = String(Object.keys(map).length);
        map[nextIdx] = "orphan-unused.bin";
        origEntries.media = new TextEncoder().encode(JSON.stringify(map));
        origEntries[nextIdx] = extraPayload;
      }
      const bloated = zipSync(origEntries);
      const bloatedSession = ApkgSession.open(bloated, `bloated-${fixtureName}`, SQL);
      assert.deepEqual(bloatedSession.inspect().unusedMediaNames, ["orphan-unused.bin"]);
      assert.ok(bloatedSession.inspect().unusedMediaTotalBytes > 0);

      const pruned = await bloatedSession.exportPrunedMedia();
      assert.equal(pruned.removedCount, 1);
      assert.ok(pruned.savedBytes >= extraPayload.byteLength);
      const reopenedPruned = ApkgSession.open(pruned.bytes, pruned.fileName, SQL);
      assert.deepEqual(reopenedPruned.inspect().unusedMediaNames, []);
      assert.equal(reopenedPruned.inspect().mediaFileCount, 2);
      assert.equal(reopenedPruned.getMedia("orphan-unused.bin"), null);
    }
  }

  // Advanced search (-tag:, is:review, is:new) + sortBy + table preview/Anki headers/union columns
  {
    const negRes = dupSession.search({ query: "-tag:m1-cloze-standard", page: 0, pageSize: 100 });
    assert.ok(negRes.totalMatches < dupSession.inspect().noteCount);

    const revRes = dupSession.search({ query: "is:review", page: 0, pageSize: 50 });
    assert.ok(revRes.items.every((i) => i.hasReviewedCard));

    const sortedFrontAsc = dupSession.search({ sortBy: "front-asc", page: 0, pageSize: 50 });
    const sortedFrontDesc = dupSession.search({ sortBy: "front-desc", page: 0, pageSize: 50 });
    assert.equal(sortedFrontAsc.totalMatches, sortedFrontDesc.totalMatches);

    const tblPreview = dupSession.previewTable({
      format: "csv",
      stripHtml: true,
      includeTags: true,
      includeDeck: true,
      includeNotetype: true,
      includeStudyState: false,
      utf8Bom: true,
      columnMode: "union",
    });
    assert.ok(tblPreview.previewRows.length <= 10);
    assert.ok(tblPreview.allColumnNames.includes("Tags"));

    const ankiCsv = dupSession.exportTable({
      format: "tsv",
      stripHtml: false,
      includeTags: true,
      includeDeck: true,
      includeNotetype: false,
      includeStudyState: false,
      utf8Bom: false,
      columnMode: "union",
      ankiImportHeaders: true,
      selectedColumns: ["Front", "Back", "Tags"],
    });
    const tsvText = new TextDecoder().decode(ankiCsv.bytes);
    assert.ok(tsvText.startsWith("#separator:tab\n#html:true\n#tags column:3\n"));
  }

  // QA fix regressions:
  // 1. Basic blank Front + edited Back does NOT emit false reverse-card error, whereas Basic (and reversed) blank Back DOES
  {
    const sampleBytes = new Uint8Array(
      fs.readFileSync(path.join(root, "public", "samples", "japanese-essentials.apkg"))
    );
    const sampleSession = ApkgSession.open(sampleBytes, "japanese-essentials.apkg", SQL);
    const sampleAll = sampleSession.search({ query: "", page: 0, pageSize: 50 });
    const basicItem = sampleAll.items.find((n) => n.eligibility === "basic");
    const revItem = sampleAll.items.find((n) => n.eligibility === "basic-reversed");
    assert.ok(basicItem && revItem);

    const basicBlankFront = sampleSession.validateBatch([
      { noteId: basicItem.noteId, fieldIndex: 0, newValue: "" },
      { noteId: basicItem.noteId, fieldIndex: 1, newValue: "Still valid back" },
    ]);
    assert.equal(basicBlankFront.valid, false);
    assert.equal(
      basicBlankFront.fieldErrors.length,
      1,
      "Plain Basic note must report only the Front blank error, not a bogus reverse-card error on Back"
    );
    assert.equal(basicBlankFront.fieldErrors[0].fieldIndex, 0);

    const revBlankBack = sampleSession.validateBatch([
      { noteId: revItem.noteId, fieldIndex: 1, newValue: "   " },
    ]);
    assert.equal(revBlankBack.valid, false);
    assert.ok(
      revBlankBack.fieldErrors.some((e) => e.fieldIndex === 1 && e.message.includes("reverse")),
      "Basic (and reversed) note must reject blank Back"
    );

    // 2. Tag # prefix search, front:/back: field-scoped operators
    const tagHash = sampleSession.search({ query: "tag:#jlpt-n5", page: 0, pageSize: 50 });
    const tagPlain = sampleSession.search({ query: "tag:jlpt-n5", page: 0, pageSize: 50 });
    assert.ok(tagHash.totalMatches > 0, "tag:#jlpt-n5 must match notes tagged jlpt-n5");
    assert.equal(tagHash.totalMatches, tagPlain.totalMatches);

    const frontOnly = sampleSession.search({ query: "front:傘", page: 0, pageSize: 50 });
    assert.equal(frontOnly.totalMatches, 1, "front:傘 must match note containing 傘 in Front");
    const backAudit = sampleSession.search({ query: "back:inspector", page: 0, pageSize: 50 });
    assert.equal(backAudit.totalMatches, 1, "back:inspector must match note containing inspector in Back");
    const frontAudit = sampleSession.search({ query: "front:inspector", page: 0, pageSize: 50 });
    assert.equal(frontAudit.totalMatches, 0, "front:inspector must not match Back-only text");

    // 3. Default JSON export uses real field names (union) rather than generic Field 1/2/3
    const jsonDefault = sampleSession.exportTable({
      format: "json",
      stripHtml: true,
      includeTags: true,
      includeDeck: true,
      includeNotetype: false,
      includeStudyState: false,
      utf8Bom: false,
    });
    const jsonRows = JSON.parse(new TextDecoder("utf-8").decode(jsonDefault.bytes));
    assert.ok(Array.isArray(jsonRows) && jsonRows.length === 8);
    assert.ok("Front" in jsonRows[0] && "Back" in jsonRows[0], "Default JSON keys should use real field names");
    assert.equal("Field 1" in jsonRows[0], false, "Default JSON keys should not fall back to generic Field 1");
  }
}

console.log("ALL ENGINE & BOUNDARY CHECKS PASSED");
