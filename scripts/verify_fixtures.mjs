import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import initSqlJs from "sql.js";
import { ApkgSession } from "../src/engine/apkg-engine.ts";
import { PACKAGE_LIMITS } from "../src/engine/limits.ts";
import { EngineError } from "../src/engine/types.ts";

const root = path.resolve(import.meta.dirname, "..");
const fixturesDir = path.join(root, "fixtures");

const SQL = await initSqlJs({
  locateFile: (file) => path.join(root, "node_modules/sql.js/dist", file),
});

function readFixture(relPath) {
  return new Uint8Array(fs.readFileSync(path.join(fixturesDir, relPath)));
}

// 1. Verify all 5 valid PoC baseline fixtures open cleanly with M2 formats & eligibility
for (const [name, expectedFormat, expectedRevlog] of [
  ["modern-fsrs.apkg", "anki21b", 2],
  ["modern-no-sched.apkg", "anki21b", 0],
  ["legacy-v11.apkg", "anki21", 2],
  ["legacy-anki21.apkg", "anki21", 2],
  ["legacy-anki2.apkg", "anki2", 2],
]) {
  const session = ApkgSession.open(readFixture(name), name, SQL);
  const info = session.inspect();
  assert.equal(info.format, expectedFormat, `${name} format`);
  assert.equal(info.noteCount, 4, `${name} noteCount`);
  assert.equal(info.cardCount, 4, `${name} cardCount`);
  assert.equal(info.revlogCount, expectedRevlog, `${name} revlogCount`);
  assert.equal(info.editableNoteCount, 4, `${name} editableNoteCount (3 Basic + 1 Cloze)`);
  assert.equal(info.readonlyNoteCount, 0, `${name} readonlyNoteCount`);
}

// 2. Verify all 4 M1 multi-format fixtures open cleanly and expose expected totals, eligibility & missing media
for (const [name, expectedFormat] of [
  ["m1-modern.apkg", "anki21b"],
  ["m1-legacy-v11.apkg", "anki21"],
  ["m1-legacy-anki21.apkg", "anki21"],
  ["m1-legacy-anki2.apkg", "anki2"],
]) {
  const session = ApkgSession.open(readFixture(name), name, SQL);
  const info = session.inspect();
  assert.equal(info.format, expectedFormat, `${name} format`);
  assert.equal(info.noteCount, 31, `${name} noteCount`);
  assert.equal(info.cardCount, 41, `${name} cardCount`);
  assert.equal(info.revlogCount, 2, `${name} revlogCount`);
  assert.equal(info.hasScheduling, true, `${name} hasScheduling`);
  assert.ok(info.presetNames.includes("M1 FSRS Preset"), `${name} presetNames`);
  assert.equal(info.mediaFileCount, 4, `${name} mediaFileCount`);
  assert.equal(info.mediaRefs.referencedCount, 6, `${name} mediaRefs.referencedCount`);
  assert.equal(info.mediaRefs.availableCount, 4, `${name} mediaRefs.availableCount`);
  assert.deepEqual(info.mediaRefs.missingNames, ["missing.mp3", "missing.png"], `${name} missingNames`);
  assert.deepEqual(info.missingMediaNames, ["missing.mp3", "missing.png"], `${name} missingMediaNames`);
  assert.equal(info.notetypes.length, 17, `${name} notetypes count`);
  // 31 notes: 1 Basic (type in the answer) + 3 ambiguous Cloze (c0, unclosed, stray) = 4 readonly, 27 editable
  assert.equal(info.editableNoteCount, 27, `${name} editableNoteCount`);
  assert.equal(info.readonlyNoteCount, 4, `${name} readonlyNoteCount`);
}

// 3. Verify all 6 corrupt fixtures fail with expected EngineErrorCode
for (const [name, expectedCode] of [
  ["corrupt-not-zip.apkg", "NOT_A_ZIP"],
  ["corrupt-missing-col.apkg", "CORRUPT_PACKAGE"],
  ["corrupt-truncated-zstd.apkg", "CORRUPT_PACKAGE"],
  ["corrupt-bad-media-map.apkg", "CORRUPT_PACKAGE"],
  ["corrupt-bad-meta.apkg", "UNSUPPORTED_SCHEMA"],
  ["corrupt-bad-sqlite.apkg", "CORRUPT_PACKAGE"],
]) {
  assert.throws(
    () => ApkgSession.open(readFixture(name), name, SQL),
    (err) => err instanceof EngineError && err.code === expectedCode,
    `${name} must fail with ${expectedCode}`
  );
}

// 4. Verify all 3 scale decks (5 / 25 / 50 MiB) within PACKAGE_LIMITS
for (const [relPath, minBytes, maxBytes] of [
  ["scale/scale-5mib.apkg", 4.5 * 1024 * 1024, 5.5 * 1024 * 1024],
  ["scale/scale-25mib.apkg", 24.0 * 1024 * 1024, 26.0 * 1024 * 1024],
  ["scale/scale-50mib.apkg", 49.0 * 1024 * 1024, PACKAGE_LIMITS.maxArchiveBytes],
]) {
  const bytes = readFixture(relPath);
  assert.ok(
    bytes.byteLength >= minBytes && bytes.byteLength <= maxBytes,
    `${relPath} size ${bytes.byteLength} outside [${minBytes}, ${maxBytes}]`
  );
  const session = ApkgSession.open(bytes, path.basename(relPath), SQL);
  const info = session.inspect();
  assert.equal(info.format, "anki21b", `${relPath} format`);
  assert.equal(info.noteCount, 240, `${relPath} noteCount`);
  assert.equal(info.revlogCount, 1, `${relPath} revlogCount`);
  assert.equal(info.hasScheduling, true, `${relPath} hasScheduling`);
  assert.ok(info.mediaFileCount > 0, `${relPath} mediaFileCount`);
  assert.equal(info.editableNoteCount, 240, `${relPath} editableNoteCount`);
}

console.log("ALL POC, M1, CORRUPT, AND SCALE (5/25/50 MiB) FIXTURE CHECKS PASSED");
