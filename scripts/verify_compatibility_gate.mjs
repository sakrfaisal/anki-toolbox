import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { unzipSync, zipSync } from "fflate";
import initSqlJs from "sql.js";
import {
  fieldChecksum,
  stripHtmlPreservingMediaFilenames,
} from "../src/engine/anki-text.ts";
import {
  ApkgSession,
  zstdRawFrame,
} from "../src/engine/apkg-engine.ts";
import { PACKAGE_LIMITS } from "../src/engine/limits.ts";
import { decodeMediaEntries, encodeMediaEntries } from "../src/engine/protobuf.ts";
import { decompressZstdToBytes } from "../src/engine/zstd.ts";
import { BatchEditError, EngineError } from "../src/engine/types.ts";

const root = path.resolve(import.meta.dirname, "..");
const fixturesDir = path.join(root, "fixtures");

const SQL = await initSqlJs({
  locateFile: (file) => path.join(root, "node_modules/sql.js/dist", file),
});

function readFixture(relPath) {
  return new Uint8Array(fs.readFileSync(path.join(fixturesDir, relPath)));
}

function sha256(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function parseArgs(argv) {
  let prepareOnlyDir = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--prepare-only" && argv[i + 1]) {
      prepareOnlyDir = path.resolve(argv[i + 1]);
      i++;
    }
  }
  return { prepareOnlyDir };
}

function findSingleByTag(session, tag) {
  const res = session.search({ query: `tag:${tag}`, page: 0, pageSize: 50 });
  assert.ok(res.items.length >= 1, `Expected at least 1 note with tag:${tag}`);
  return session.getNote(res.items[0].noteId);
}

function buildMixedEditsForM1(session) {
  const edits = [];

  // 1. Standard Basic (edit Front & Back preserving HTML/media)
  const basicItem = session
    .search({ query: "", notetypeFilter: "Basic", page: 0, pageSize: 50 })
    .items.find((n) => n.eligibility === "basic");
  assert.ok(basicItem, "Expected Basic note");
  const basicNote = session.getNote(basicItem.noteId);
  edits.push(
    {
      noteId: basicNote.noteId,
      fieldIndex: 0,
      newValue: `${basicNote.fields[0].value} <b>[compat-front]</b>`,
    },
    {
      noteId: basicNote.noteId,
      fieldIndex: 1,
      newValue: `${basicNote.fields[1].value} <i>[compat-back]</i>`,
    }
  );

  // 2. Basic (and reversed card)
  const revNote = findSingleByTag(session, "m1-reversed");
  assert.equal(revNote.eligibility, "basic-reversed");
  edits.push(
    { noteId: revNote.noteId, fieldIndex: 0, newValue: `${revNote.fields[0].value} [rev-f]` },
    { noteId: revNote.noteId, fieldIndex: 1, newValue: `${revNote.fields[1].value} [rev-b]` }
  );

  // 3. Basic (optional reversed card) — active & inactive Add Reverse
  const optOnNote = findSingleByTag(session, "m1-opt-rev-on");
  assert.equal(optOnNote.eligibility, "basic-optional-reversed");
  assert.equal(optOnNote.fields[2].locked, true);
  edits.push({
    noteId: optOnNote.noteId,
    fieldIndex: 1,
    newValue: `${optOnNote.fields[1].value} [opt-on]`,
  });

  const optOffNote = findSingleByTag(session, "m1-opt-rev-off");
  assert.equal(optOffNote.eligibility, "basic-optional-reversed");
  assert.equal(optOffNote.fields[2].locked, true);
  edits.push({
    noteId: optOffNote.noteId,
    fieldIndex: 0,
    newValue: `${optOffNote.fields[0].value} [opt-off]`,
  });

  // 4. Localized Basic / Optional Reversed / Cloze
  for (const ntName of ["أساسي", "Einfach", "基本", "穴埋め問題"]) {
    const res = session.search({ query: "", notetypeFilter: ntName, page: 0, pageSize: 50 });
    assert.ok(res.items.length >= 1, `Expected note for localized notetype ${ntName}`);
    const locNote = session.getNote(res.items[0].noteId);
    assert.notEqual(locNote.eligibility, "readonly", `Localized ${ntName} must be editable`);
    if (locNote.eligibility === "cloze") {
      edits.push({
        noteId: locNote.noteId,
        fieldIndex: 0,
        newValue: `${locNote.fields[0].value} [loc-cloze]`,
      });
    } else {
      edits.push({
        noteId: locNote.noteId,
        fieldIndex: 1,
        newValue: `${locNote.fields[1].value} [loc-basic]`,
      });
    }
  }

  // 5. Cloze variants (standard, hint, repeated, grouped, nested, mathjax, media)
  const clozeStd = findSingleByTag(session, "m1-cloze-standard");
  assert.equal(clozeStd.eligibility, "cloze");
  edits.push(
    {
      noteId: clozeStd.noteId,
      fieldIndex: 0,
      newValue: "{{c1::updated standard}} deletion example",
    },
    {
      noteId: clozeStd.noteId,
      fieldIndex: 1,
      newValue: "Updated Back Extra <b>note</b>",
    }
  );

  const clozeHint = findSingleByTag(session, "m1-cloze-hint");
  edits.push({
    noteId: clozeHint.noteId,
    fieldIndex: 0,
    newValue: "{{c2::transient::adj :: brief}} vocabulary",
  });

  const clozeRep = findSingleByTag(session, "m1-cloze-repeated");
  edits.push({
    noteId: clozeRep.noteId,
    fieldIndex: 0,
    newValue: "{{c1::gamma}} and {{c1::delta}} appear together",
  });

  const clozeGrp = findSingleByTag(session, "m1-cloze-grouped");
  edits.push({
    noteId: clozeGrp.noteId,
    fieldIndex: 0,
    newValue: "{{c1,2::grouped updated term}} generates two cards",
  });

  const clozeNested = findSingleByTag(session, "m1-cloze-nested");
  edits.push({
    noteId: clozeNested.noteId,
    fieldIndex: 0,
    newValue: "{{c1::outer updated {{c2::inner updated}} text}} nested",
  });

  const clozeMath = findSingleByTag(session, "m1-cloze-mathjax");
  edits.push({
    noteId: clozeMath.noteId,
    fieldIndex: 0,
    newValue: "{{c1::\\(x^2 + \\frac{1}{\\sqrt{2}}\\)}} and \\[x^{\\frac{1}{2}}\\]",
  });

  const clozeMedia = findSingleByTag(session, "m1-cloze-media");
  edits.push({
    noteId: clozeMedia.noteId,
    fieldIndex: 0,
    newValue:
      '{{c1::<b>updated term</b> <img src="café-絵.png"> [sound:pronunciation-日本語.wav]}}',
  });

  // Verify read-only triage on M1 ambiguous Cloze and Type-in-answer
  for (const tag of ["m1-cloze-c0", "m1-cloze-unclosed", "m1-cloze-stray"]) {
    const ro = findSingleByTag(session, tag);
    assert.equal(ro.eligibility, "readonly", `${tag} must be readonly`);
    assert.ok(ro.readonlyReason && ro.readonlyReason.length > 0, `${tag} needs readonlyReason`);
  }
  const typeRes = session.search({
    query: "",
    notetypeFilter: "Basic (type in the answer)",
    page: 0,
    pageSize: 10,
  });
  assert.ok(typeRes.items.length >= 1);
  assert.equal(typeRes.items[0].eligibility, "readonly");

  return { edits, optOnNote, clozeStd, basicNote };
}

function readDbFromApkg(bytes, format) {
  const entries = unzipSync(bytes);
  const member =
    format === "anki21b"
      ? "collection.anki21b"
      : format === "anki21"
        ? "collection.anki21"
        : "collection.anki2";
  const raw =
    format === "anki21b"
      ? decompressZstdToBytes(entries[member], PACKAGE_LIMITS.maxCollectionBytes, member)
      : entries[member];
  return { entries, db: new SQL.Database(raw) };
}

async function runCompatibilityChecks(outDir) {
  const manifest = { m1Formats: [], poc: {} };

  // A. Run full M2 checks across all 4 format layouts
  for (const [fixtureName, expectedFormat] of [
    ["m1-modern.apkg", "anki21b"],
    ["m1-legacy-v11.apkg", "anki21"],
    ["m1-legacy-anki21.apkg", "anki21"],
    ["m1-legacy-anki2.apkg", "anki2"],
  ]) {
    const origBytes = readFixture(fixtureName);
    const session = ApkgSession.open(origBytes, fixtureName, SQL);
    const info = session.inspect();
    assert.equal(info.format, expectedFormat);

    const { edits, optOnNote, clozeStd, basicNote } = buildMixedEditsForM1(session);

    // 1. Mixed-type batch export
    const editedRes = await session.exportBatch(edits);
    assert.equal(editedRes.format, expectedFormat);
    assert.equal(editedRes.mode, "edit");
    assert.ok(editedRes.editedNoteCount >= 13);

    // Verify reopened edited archive preserves format, eligibility, and edits
    const reopened = ApkgSession.open(editedRes.bytes, editedRes.fileName, SQL);
    assert.equal(reopened.inspect().format, expectedFormat);
    assert.equal(reopened.inspect().noteCount, 31);
    assert.equal(reopened.inspect().cardCount, 41);
    assert.equal(reopened.inspect().revlogCount, 2);
    assert.equal(
      reopened.getNote(optOnNote.noteId).fields[2].value,
      optOnNote.fields[2].value,
      `${fixtureName}: locked Add Reverse field must stay untouched`
    );
    assert.equal(
      reopened.getNote(clozeStd.noteId).fields[0].value,
      "{{c1::updated standard}} deletion example"
    );

    // Verify .anki21b DDL & stub invariants
    if (expectedFormat === "anki21b") {
      const { entries: origEntries, db: origDb } = readDbFromApkg(origBytes, expectedFormat);
      const { entries: editEntries, db: editDb } = readDbFromApkg(editedRes.bytes, expectedFormat);
      try {
        assert.deepEqual(editEntries["collection.anki2"], origEntries["collection.anki2"]);
        assert.deepEqual(editEntries.meta, origEntries.meta);
        const unicaseRows = editDb.exec(
          "SELECT name FROM sqlite_master WHERE sql LIKE '%collate unicase%'"
        );
        assert.equal(
          unicaseRows[0]?.values.length,
          6,
          `${fixtureName}: COLLATE unicase DDL clauses must be preserved`
        );
        const origBasicRow = origDb.exec(
          "SELECT sfld, csum, mod, usn FROM notes WHERE id = ?",
          [basicNote.noteId]
        )[0].values[0];
        const editBasicRow = editDb.exec(
          "SELECT sfld, csum, mod, usn FROM notes WHERE id = ?",
          [basicNote.noteId]
        )[0].values[0];
        const expectedFrontStripped = stripHtmlPreservingMediaFilenames(
          `${basicNote.fields[0].value} <b>[compat-front]</b>`
        );
        const expectedCsum = await fieldChecksum(expectedFrontStripped);
        assert.equal(editBasicRow[0], expectedFrontStripped);
        assert.equal(editBasicRow[1], expectedCsum);
        assert.ok(Number(editBasicRow[2]) > Number(origBasicRow[2]));
        assert.equal(editBasicRow[3], -1);
      } finally {
        origDb.close();
        editDb.close();
      }
    }

    // 2. True no-op AFTER edited export
    const noopRes = await session.exportBatch([]);
    assert.equal(noopRes.mode, "noop");
    assert.equal(sha256(noopRes.bytes), sha256(origBytes), `${fixtureName}: no-op must be byte-identical`);

    // 3. Zero-diff edit preserves invariants
    const zeroDiffRes = await session.exportBatch([
      { noteId: basicNote.noteId, fieldIndex: 0, newValue: basicNote.fields[0].value },
    ]);
    assert.equal(zeroDiffRes.editedNoteCount, 0);
    assert.equal(sha256(zeroDiffRes.bytes), sha256(origBytes));

    // 4. Atomic rejected batch (valid edits + 1 invalid edit)
    const readonlyNote = findSingleByTag(session, "m1-cloze-c0");
    await assert.rejects(
      () =>
        session.exportBatch([
          ...edits.slice(0, 3),
          { noteId: optOnNote.noteId, fieldIndex: 2, newValue: "" },
          { noteId: readonlyNote.noteId, fieldIndex: 0, newValue: "{{c1::fixed}}" },
        ]),
      (err) => err instanceof BatchEditError && err.code === "INVALID_EDIT" && err.fieldErrors.length === 2
    );
    assert.equal(
      sha256((await session.exportNoop()).bytes),
      sha256(origBytes),
      `${fixtureName}: rejected batch must leave session unmutated`
    );

    // 5. 3-cycle repeated export round-trip
    let cycleBytes = origBytes;
    for (let cycle = 1; cycle <= 3; cycle++) {
      const cycleSession = ApkgSession.open(cycleBytes, `cycle-${cycle}-${fixtureName}`, SQL);
      const target = cycleSession.getNote(basicNote.noteId);
      const cycleOut = await cycleSession.exportBatch([
        {
          noteId: target.noteId,
          fieldIndex: 1,
          newValue: `${basicNote.fields[1].value} [cycle-${cycle}]`,
        },
      ]);
      cycleBytes = cycleOut.bytes;
    }
    const cycleFinal = ApkgSession.open(cycleBytes, `cycle-final-${fixtureName}`, SQL);
    assert.equal(
      cycleFinal.getNote(basicNote.noteId).fields[1].value,
      `${basicNote.fields[1].value} [cycle-3]`
    );
    assert.equal(cycleFinal.inspect().cardCount, 41);
    assert.equal(cycleFinal.inspect().revlogCount, 2);

    // Write artifacts for Python SQLite / 3-profile Anki verification
    const stem = fixtureName.replace(/\.apkg$/, "");
    const editedPath = path.join(outDir, `${stem}.edited.apkg`);
    const noopPath = path.join(outDir, `${stem}.noop.apkg`);
    fs.writeFileSync(editedPath, editedRes.bytes);
    fs.writeFileSync(noopPath, noopRes.bytes);

    manifest.m1Formats.push({
      fixtureName,
      format: expectedFormat,
      origPath: path.join(fixturesDir, fixtureName),
      editedPath,
      noopPath,
      editedNoteIds: Array.from(new Set(edits.map((e) => e.noteId))).sort((a, b) => a - b),
      expectedBasicFront: `${basicNote.fields[0].value} <b>[compat-front]</b>`,
      expectedClozeStdText: "{{c1::updated standard}} deletion example",
    });
  }

  // B. Verify modern-fsrs.apkg (FSRS cards.data + deck_config) and modern-no-sched.apkg
  {
    const fsrsOrig = readFixture("modern-fsrs.apkg");
    const fsrsSession = ApkgSession.open(fsrsOrig, "modern-fsrs.apkg", SQL);
    const target = fsrsSession
      .search({ query: "to drink", page: 0, pageSize: 10 })
      .items[0];
    assert.ok(target);
    const fsrsEdited = await fsrsSession.exportBatch([
      {
        noteId: target.noteId,
        fieldIndex: 1,
        newValue: 'to sip <span class="pos">(ichidan/godan verb)</span>',
      },
    ]);
    const fsrsNoop = await fsrsSession.exportBatch([]);
    assert.equal(sha256(fsrsNoop.bytes), sha256(fsrsOrig));

    const { db: db1 } = readDbFromApkg(fsrsOrig, "anki21b");
    const { db: db2 } = readDbFromApkg(fsrsEdited.bytes, "anki21b");
    try {
      assert.deepEqual(
        db1.exec("SELECT id, data FROM cards ORDER BY id"),
        db2.exec("SELECT id, data FROM cards ORDER BY id"),
        "FSRS cards.data must survive edit/export identically"
      );
      assert.deepEqual(
        db1.exec("SELECT id, name, config FROM deck_config ORDER BY id"),
        db2.exec("SELECT id, name, config FROM deck_config ORDER BY id"),
        "deck_config protobuf must survive edit/export identically"
      );
    } finally {
      db1.close();
      db2.close();
    }

    const editedFsrsPath = path.join(outDir, "edited-fsrs.apkg");
    const noopFsrsPath = path.join(outDir, "noop-fsrs.apkg");
    fs.writeFileSync(editedFsrsPath, fsrsEdited.bytes);
    fs.writeFileSync(noopFsrsPath, fsrsNoop.bytes);
    manifest.poc.modernFsrs = {
      origPath: path.join(fixturesDir, "modern-fsrs.apkg"),
      editedPath: editedFsrsPath,
      noopPath: noopFsrsPath,
    };

    // modern-no-sched.apkg
    const noSchedBytes = readFixture("modern-no-sched.apkg");
    const noSchedSession = ApkgSession.open(noSchedBytes, "modern-no-sched.apkg", SQL);
    const nsItem = noSchedSession.search({ query: "", page: 0, pageSize: 10 }).items[0];
    const nsEdited = await noSchedSession.exportBatch([
      { noteId: nsItem.noteId, fieldIndex: 1, newValue: "updated no-sched back" },
    ]);
    const nsReopened = ApkgSession.open(nsEdited.bytes, nsEdited.fileName, SQL).inspect();
    assert.equal(nsReopened.hasScheduling, false);
    assert.equal(nsReopened.revlogCount, 0);
  }

  // C. Verify future-skewed mod (UpdateCondition::IfNewer) & sortf=1 on .anki21b
  {
    const baseBytes = readFixture("modern-fsrs.apkg");
    const entries = unzipSync(baseBytes);
    const rawDbBytes = decompressZstdToBytes(
      entries["collection.anki21b"],
      PACKAGE_LIMITS.maxCollectionBytes,
      "collection.anki21b"
    );
    const db = new SQL.Database(rawDbBytes);
    const futureMod = Math.floor(Date.now() / 1000) + 86_400;
    const targetRow = db.exec("SELECT id, mid, flds FROM notes ORDER BY id LIMIT 1")[0].values[0];
    const targetId = Number(targetRow[0]);
    const targetMid = Number(targetRow[1]);
    db.run("UPDATE notes SET mod = ? WHERE id = ?", [futureMod, targetId]);
    // Also bump sortFieldIdx=1 in notetypes.config (field 2 varint = 1 -> 0x10 0x01)
    const ntCfg = db.exec("SELECT config FROM notetypes WHERE id = ?", [targetMid])[0].values[0][0];
    const patchedCfg = new Uint8Array([...ntCfg, 0x10, 0x01]);
    db.run("UPDATE notetypes SET config = ? WHERE id = ?", [patchedCfg, targetMid]);
    const patchedDb = new Uint8Array(db.export());
    db.close();

    entries["collection.anki21b"] = zstdRawFrame(patchedDb);
    const futureBytes = zipSync(entries);
    const futureSession = ApkgSession.open(futureBytes, "future-sortf1.apkg", SQL);
    const note = futureSession.getNote(targetId);
    assert.equal(note.sortFieldIndex, 1);

    const out = await futureSession.exportBatch([
      { noteId: targetId, fieldIndex: 1, newValue: "<b>sorted back</b>" },
    ]);
    const { db: afterDb } = readDbFromApkg(out.bytes, "anki21b");
    try {
      const row = afterDb.exec("SELECT mod, sfld, usn FROM notes WHERE id = ?", [targetId])[0].values[0];
      assert.ok(Number(row[0]) >= futureMod + 1, "Future-skewed mod must advance strictly");
      assert.equal(row[1], "sorted back", "sortf=1 must update sfld");
      assert.equal(row[2], -1);
    } finally {
      afterDb.close();
    }
  }

  // D. Verify HTML entity & unquoted media matching
  {
    const baseBytes = readFixture("m1-modern.apkg");
    const entries = unzipSync(baseBytes);
    const rawDbBytes = decompressZstdToBytes(
      entries["collection.anki21b"],
      PACKAGE_LIMITS.maxCollectionBytes,
      "collection.anki21b"
    );
    const db = new SQL.Database(rawDbBytes);
    const targetId = Number(
      db.exec("SELECT id FROM notes WHERE flds LIKE '%front-diagram.png%' LIMIT 1")[0].values[0][0]
    );
    db.run("UPDATE notes SET flds = ? WHERE id = ?", [
      '<img src=front-diagram.png alt=x>\x1f<img src="caf&eacute;-絵.png">',
      targetId,
    ]);
    const patchedDb = new Uint8Array(db.export());
    db.close();
    entries["collection.anki21b"] = zstdRawFrame(patchedDb);
    const patchedSession = ApkgSession.open(zipSync(entries), "entity-media.apkg", SQL);
    assert.deepEqual(patchedSession.inspect().missingMediaNames, ["missing.mp3", "missing.png"]);
  }

  // E. Verify scale decks (5, 25, 50 MiB) edit & no-op within 50 MiB limit
  for (const relPath of [
    "scale/scale-5mib.apkg",
    "scale/scale-25mib.apkg",
    "scale/scale-50mib.apkg",
  ]) {
    const bytes = readFixture(relPath);
    const session = ApkgSession.open(bytes, path.basename(relPath), SQL);
    const firstItem = session.search({ query: "", page: 0, pageSize: 50 }).items.find(
      (i) => i.eligibility === "basic"
    );
    assert.ok(firstItem);
    const edited = await session.exportBatch([
      { noteId: firstItem.noteId, fieldIndex: 1, newValue: "Scale edited back" },
    ]);
    assert.ok(
      edited.bytes.byteLength <= PACKAGE_LIMITS.maxArchiveBytes,
      `${relPath} export (${edited.bytes.byteLength} B) exceeded 50 MiB limit`
    );
    const noop = await session.exportBatch([]);
    assert.equal(sha256(noop.bytes), sha256(bytes), `${relPath} no-op SHA-256 mismatch`);
  }

  // F. Also emit legacy PoC edited files for verify_anki_contract.py compatibility
  manifest.poc.legacy = [];
  for (const [name, expectedFormat] of [
    ["legacy-v11.apkg", "anki21"],
    ["legacy-anki21.apkg", "anki21"],
    ["legacy-anki2.apkg", "anki2"],
  ]) {
    const orig = readFixture(name);
    const session = ApkgSession.open(orig, name, SQL);
    assert.equal(session.inspect().format, expectedFormat);
    const item = session.search({ query: "to drink", page: 0, pageSize: 10 }).items[0];
    assert.ok(item);
    const edited = await session.exportBatch([
      {
        noteId: item.noteId,
        fieldIndex: 1,
        newValue: 'to sip <span class="pos">(ichidan/godan verb)</span>',
      },
    ]);
    const editedPath = path.join(outDir, `edited-${name}`);
    fs.writeFileSync(editedPath, edited.bytes);
    manifest.poc.legacy.push({
      name,
      origPath: path.join(fixturesDir, name),
      editedPath,
    });
  }

  // G. Tag-edit & unused-media-pruning round-trip artifacts for Anki 26.9.4 contract verification
  manifest.phase3 = { tagEdits: [], prunedMedia: [] };
  for (const [fixtureName, expectedFormat] of [
    ["m1-modern.apkg", "anki21b"],
    ["m1-legacy-anki2.apkg", "anki2"],
  ]) {
    const orig = readFixture(fixtureName);
    const session = ApkgSession.open(orig, fixtureName, SQL);
    const firstItem = session.search({ query: "", page: 0, pageSize: 1 }).items[0];
    assert.ok(firstItem);
    const firstDetail = session.getNote(firstItem.noteId);
    const edited = await session.exportBatch([], [
      { noteId: firstDetail.noteId, tags: [...firstDetail.tags, "compat-phase3-tag"] },
    ]);
    assert.equal(edited.editedNoteCount, 1);
    const stem = fixtureName.replace(/\.apkg$/, "");
    const editedPath = path.join(outDir, `${stem}.tags-edited.apkg`);
    fs.writeFileSync(editedPath, edited.bytes);
    manifest.phase3.tagEdits.push({
      fixtureName,
      format: expectedFormat,
      origPath: path.join(fixturesDir, fixtureName),
      editedPath,
      editedNoteId: firstDetail.noteId,
      addedTag: "compat-phase3-tag",
    });
  }

  for (const [fixtureName, expectedFormat] of [
    ["modern-fsrs.apkg", "anki21b"],
    ["legacy-v11.apkg", "anki21"],
  ]) {
    const orig = readFixture(fixtureName);
    const entries = unzipSync(orig);
    const extraPayload = new TextEncoder().encode("orphan-compat-unused-payload");
    if (expectedFormat === "anki21b") {
      const idxBytes = decompressZstdToBytes(entries.media, PACKAGE_LIMITS.maxMediaIndexBytes, "media");
      const list = decodeMediaEntries(idxBytes);
      const nextIdx = String(list.length);
      list.push({ name: "orphan-compat-unused.bin", size: extraPayload.byteLength });
      entries.media = zstdRawFrame(encodeMediaEntries(list));
      entries[nextIdx] = zstdRawFrame(extraPayload);
    } else {
      const map = JSON.parse(new TextDecoder().decode(entries.media));
      const nextIdx = String(Object.keys(map).length);
      map[nextIdx] = "orphan-compat-unused.bin";
      entries.media = new TextEncoder().encode(JSON.stringify(map));
      entries[nextIdx] = extraPayload;
    }
    const bloatedBytes = zipSync(entries);
    const bloatedSession = ApkgSession.open(bloatedBytes, `bloated-${fixtureName}`, SQL);
    assert.deepEqual(bloatedSession.inspect().unusedMediaNames, ["orphan-compat-unused.bin"]);
    const pruned = await bloatedSession.exportPrunedMedia();
    assert.equal(pruned.removedCount, 1);
    const stem = fixtureName.replace(/\.apkg$/, "");
    const bloatedPath = path.join(outDir, `bloated-${stem}.apkg`);
    const prunedPath = path.join(outDir, `pruned-${stem}.apkg`);
    fs.writeFileSync(bloatedPath, bloatedBytes);
    fs.writeFileSync(prunedPath, pruned.bytes);
    manifest.phase3.prunedMedia.push({
      fixtureName,
      format: expectedFormat,
      bloatedPath,
      prunedPath,
      removedName: "orphan-compat-unused.bin",
    });
  }

  fs.writeFileSync(path.join(outDir, "gate-manifest.json"), JSON.stringify(manifest, null, 2));
}

const { prepareOnlyDir } = parseArgs(process.argv.slice(2));
const ownsDir = prepareOnlyDir === null;
const workDir =
  prepareOnlyDir ??
  fs.mkdtempSync(path.join(os.tmpdir(), "anki-compat-"));

try {
  fs.mkdirSync(workDir, { recursive: true });
  await runCompatibilityChecks(workDir);

  if (!prepareOnlyDir) {
    const venvPython = path.join(root, ".venv", "bin", "python");
    if (fs.existsSync(venvPython)) {
      const pyRes = spawnSync(
        venvPython,
        [path.join(root, "scripts", "verify_anki_contract.py"), "--gate-dir", workDir],
        { stdio: "inherit" }
      );
      if (pyRes.status !== 0) {
        process.exit(pyRes.status ?? 1);
      }
    } else {
      console.log("Skipping Python Anki 26.9.4 check (.venv/bin/python not present)");
    }
    console.log("ALL M2 COMPATIBILITY GATE CHECKS PASSED");
  }
} finally {
  if (ownsDir) {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}
