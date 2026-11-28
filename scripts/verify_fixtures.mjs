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

// 1. Verify all 5 valid PoC baseline fixtures open cleanly
for (const [name, expectedFormat, expectedRevlog] of [
  ["modern-fsrs.apkg", "modern", 2],
  ["modern-no-sched.apkg", "modern", 0],
  ["legacy-v11.apkg", "legacy", 2],
  ["legacy-anki21.apkg", "legacy", 2],
  ["legacy-anki2.apkg", "legacy", 2],
]) {
  const session = ApkgSession.open(readFixture(name), name, SQL);
  const info = session.inspect();
  assert.equal(info.format, expectedFormat, `${name} format`);
  assert.equal(info.noteCount, 4, `${name} noteCount`);
  assert.equal(info.cardCount, 4, `${name} cardCount`);
  assert.equal(info.revlogCount, expectedRevlog, `${name} revlogCount`);
  assert.equal(info.basicNotes.length, 3, `${name} basicNotes`);
  assert.equal(info.unsupportedNoteCount, 1, `${name} unsupportedNoteCount`);
}

// 2. Verify all 4 M1 multi-format fixtures open cleanly and expose expected totals & missing media
for (const [name, expectedFormat] of [
  ["m1-modern.apkg", "modern"],
  ["m1-legacy-v11.apkg", "legacy"],
  ["m1-legacy-anki21.apkg", "legacy"],
  ["m1-legacy-anki2.apkg", "legacy"],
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
  assert.equal(info.format, "modern", `${relPath} format`);
  assert.equal(info.noteCount, 240, `${relPath} noteCount`);
  assert.equal(info.revlogCount, 1, `${relPath} revlogCount`);
  assert.equal(info.hasScheduling, true, `${relPath} hasScheduling`);
  assert.ok(info.mediaFileCount > 0, `${relPath} mediaFileCount`);
}

console.log("ALL POC, M1, CORRUPT, AND SCALE (5/25/50 MiB) FIXTURE CHECKS PASSED");
