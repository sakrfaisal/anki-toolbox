import { unzipSync, zipSync } from "fflate";
import { Collection, AnkipackError } from "ankipack";
import type { SqlJsStatic } from "sql.js";
import {
  extractFieldMediaRefs,
  fieldChecksum,
  fieldIsEmpty,
  stripHtmlPreservingMediaFilenames,
  validateFieldStringSafety,
} from "./anki-text.ts";
import { validateClozeEdit } from "./cloze.ts";
import { PACKAGE_LIMITS } from "./limits.ts";
import {
  classifyNotetype,
  evaluateNoteEligibility,
  expectedBasicCardOrds,
  type NotetypeClassification,
} from "./notetypes.ts";
import { decodeMediaEntries, decodePackageMetaVersion } from "./protobuf.ts";
import {
  BatchEditError,
  EngineError,
  type BatchNoteEdit,
  type BatchValidationResult,
  type DeckSummary,
  type ExportResult,
  type FieldEditError,
  type MediaRefSummary,
  type NoteCardSummary,
  type NoteDetail,
  type NoteDiffSummary,
  type NoteEligibility,
  type NoteFieldDetail,
  type NoteListItem,
  type NotetypeSummary,
  type PackageFormat,
  type PackageInspection,
} from "./types.ts";
import {
  decompressZstdBounded,
  decompressZstdToBytes,
  zstdRawFrame,
} from "./zstd.ts";

export { decompressZstdBounded, zstdRawFrame } from "./zstd.ts";

type CollectionMember = "collection.anki2" | "collection.anki21" | "collection.anki21b";
type ArchiveEntries = Record<string, Uint8Array>;

interface InternalNoteRecord {
  noteId: number;
  guid: string;
  mid: number;
  mod: number;
  usn: number;
  tags: string[];
  fields: string[];
  rawFlds: string;
  deckName: string;
  notetypeName: string;
  sortFieldIndex: number;
  eligibility: NoteEligibility;
  readonlyReason?: string;
  editableFieldIndices: Set<number>;
  lockedFieldIndices: Set<number>;
  lockReasons: Record<number, string>;
  fieldNames: string[];
  cards: NoteCardSummary[];
  cardOrds: number[];
  hasReviewedCard: boolean;
  previewFront: string;
  previewBackOrText: string;
  searchCorpus: string;
}

export interface SearchParams {
  query?: string;
  deckFilter?: string;
  notetypeFilter?: string;
  page?: number;
  pageSize?: number;
}

export interface SearchResult {
  totalMatches: number;
  page: number;
  pageSize: number;
  items: NoteListItem[];
}

function inspectMediaReferences(
  fieldsList: readonly string[],
  mediaNames: readonly string[]
): MediaRefSummary {
  const normalizedAvailable = new Set<string>();
  for (const name of mediaNames) {
    normalizedAvailable.add(name.normalize("NFC"));
  }

  const referenced = new Set<string>();
  for (const field of fieldsList) {
    for (const ref of extractFieldMediaRefs(field)) {
      referenced.add(ref);
    }
  }

  const missingNames: string[] = [];
  let availableCount = 0;
  for (const name of referenced) {
    if (normalizedAvailable.has(name)) {
      availableCount++;
    } else {
      missingNames.push(name);
    }
  }

  return {
    referencedCount: referenced.size,
    availableCount,
    missingNames: missingNames.sort(),
  };
}

function readApkgEntries(bytes: Uint8Array, fileName: string): ArchiveEntries {
  const baseName = fileName.split(/[/\\]/).pop() ?? fileName;
  if (/\.colpkg$/i.test(baseName) || /^collection\.apkg$/i.test(baseName)) {
    throw new EngineError(
      "COLLECTION_BACKUP",
      "Collection backups (.colpkg or collection.apkg) are not supported. Export an individual deck as an .apkg file."
    );
  }

  if (bytes.byteLength > PACKAGE_LIMITS.maxArchiveBytes) {
    throw new EngineError(
      "ARCHIVE_TOO_LARGE",
      `Package is ${(bytes.byteLength / (1024 * 1024)).toFixed(1)} MiB, exceeding the ${PACKAGE_LIMITS.maxArchiveBytes / (1024 * 1024)} MiB limit.`
    );
  }

  const names = new Set<string>();
  let declaredExpandedBytes = 0;
  let entries: ArchiveEntries;

  try {
    entries = unzipSync(bytes, {
      filter(file) {
        if (!/^(?:meta|media|collection\.anki(?:2|21|21b)|\d+)$/.test(file.name)) {
          throw new EngineError(
            "CORRUPT_PACKAGE",
            "Archive has an entry outside the supported Anki layout."
          );
        }
        if (names.has(file.name)) {
          throw new EngineError("CORRUPT_PACKAGE", "Archive contains duplicate entry names.");
        }
        names.add(file.name);
        if (names.size > PACKAGE_LIMITS.maxZipEntries) {
          throw new EngineError(
            "TOO_MANY_ENTRIES",
            `Archive exceeds the ${PACKAGE_LIMITS.maxZipEntries} entry limit.`
          );
        }
        if (typeof file.originalSize === "number" && file.originalSize >= 0) {
          declaredExpandedBytes += file.originalSize;
          if (declaredExpandedBytes > PACKAGE_LIMITS.maxExpandedBytes) {
            throw new EngineError(
              "EXPANDED_TOO_LARGE",
              `Archive expanded size exceeds the ${PACKAGE_LIMITS.maxExpandedBytes / (1024 * 1024)} MiB limit.`
            );
          }
        }
        return true;
      },
    });
  } catch (err) {
    if (err instanceof EngineError) throw err;
    throw new EngineError("NOT_A_ZIP", "File is not a valid .apkg ZIP archive.", {
      cause: err,
    });
  }

  let actualExpandedBytes = 0;
  for (const data of Object.values(entries)) {
    actualExpandedBytes += data.byteLength;
    if (actualExpandedBytes > PACKAGE_LIMITS.maxExpandedBytes) {
      throw new EngineError(
        "EXPANDED_TOO_LARGE",
        `Archive expanded size exceeds the ${PACKAGE_LIMITS.maxExpandedBytes / (1024 * 1024)} MiB limit.`
      );
    }
  }

  return entries;
}

function collectionMember(entries: ArchiveEntries): CollectionMember {
  const meta = entries.meta;
  const version = meta
    ? decodePackageMetaVersion(meta)
    : entries["collection.anki21"]
      ? 2
      : 1;
  const members = ["collection.anki2", "collection.anki21", "collection.anki21b"] as const;
  if (version !== 1 && version !== 2 && version !== 3) {
    throw new EngineError("UNSUPPORTED_SCHEMA", "Unsupported or damaged APKG metadata.");
  }
  const member = members[version - 1];
  if (!entries[member]) {
    throw new EngineError("CORRUPT_PACKAGE", `The package is missing ${member}.`);
  }
  if (
    (version !== 3 && entries["collection.anki21b"]) ||
    (version !== 2 && entries["collection.anki21"])
  ) {
    throw new EngineError("CORRUPT_PACKAGE", "Conflicting collection databases in this package.");
  }
  return member;
}

function memberToFormat(member: CollectionMember): PackageFormat {
  if (member === "collection.anki21b") return "anki21b";
  if (member === "collection.anki21") return "anki21";
  return "anki2";
}

function checkModernEntriesAndExtractMediaNames(
  entries: ArchiveEntries,
  mediaKeys: string[]
): { rawSqliteBytes: Uint8Array; mediaNames: string[] } {
  const mediaIndex = entries.media;
  if (!mediaIndex?.byteLength) {
    throw new EngineError("CORRUPT_PACKAGE", "Missing required modern media index.");
  }

  const rawSqliteBytes = decompressZstdToBytes(
    entries["collection.anki21b"],
    PACKAGE_LIMITS.maxCollectionBytes,
    "collection.anki21b"
  );
  const mediaIndexBytes = decompressZstdToBytes(
    mediaIndex,
    PACKAGE_LIMITS.maxMediaIndexBytes,
    "media index"
  );
  const decodedEntries = decodeMediaEntries(mediaIndexBytes);

  if (decodedEntries.length !== mediaKeys.length) {
    throw new EngineError("CORRUPT_PACKAGE", "Archive media entries do not match their index.");
  }

  let totalInnerBytes = rawSqliteBytes.byteLength + mediaIndexBytes.byteLength;
  const availableKeys = new Set(mediaKeys);
  const usedKeys = new Set<string>();
  const mediaNames: string[] = [];

  for (let i = 0; i < decodedEntries.length; i++) {
    const entry = decodedEntries[i];
    const zipKey = entry.legacyZipFilename || String(i);
    if (!availableKeys.has(zipKey) || usedKeys.has(zipKey)) {
      throw new EngineError("CORRUPT_PACKAGE", "Archive media entries do not match their index.");
    }
    usedKeys.add(zipKey);
    totalInnerBytes += decompressZstdBounded(
      entries[zipKey],
      PACKAGE_LIMITS.maxMediaFileBytes,
      `media entry ${zipKey}`
    );
    if (totalInnerBytes > PACKAGE_LIMITS.maxExpandedBytes) {
      throw new EngineError(
        "EXPANDED_TOO_LARGE",
        `Total decompressed package size exceeds ${PACKAGE_LIMITS.maxExpandedBytes / (1024 * 1024)} MiB.`
      );
    }
    mediaNames.push(entry.name);
  }

  return { rawSqliteBytes, mediaNames };
}

function checkLegacyEntriesAndExtractMediaNames(
  entries: ArchiveEntries,
  member: CollectionMember,
  mediaKeys: string[]
): string[] {
  if (
    entries[member].length > PACKAGE_LIMITS.maxCollectionBytes ||
    (entries.media?.length ?? 0) > PACKAGE_LIMITS.maxMediaIndexBytes ||
    mediaKeys.some((key) => entries[key].length > PACKAGE_LIMITS.maxMediaFileBytes)
  ) {
    throw new EngineError(
      "EXPANDED_TOO_LARGE",
      "A legacy collection or media entry exceeds its size limit."
    );
  }
  let index: unknown;
  try {
    const bytes = entries.media;
    index = bytes?.length
      ? JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes))
      : {};
  } catch (cause) {
    throw new EngineError("CORRUPT_PACKAGE", "The legacy media index is damaged.", { cause });
  }
  if (!index || typeof index !== "object" || Array.isArray(index)) {
    throw new EngineError(
      "CORRUPT_PACKAGE",
      "The legacy media index must map indexes to filenames."
    );
  }
  const filenames = new Set<string>();
  const indexedFiles = Object.entries(index);
  const available = new Set(mediaKeys);
  for (const [key, filename] of indexedFiles) {
    if (!available.has(key) || typeof filename !== "string" || !filename) {
      throw new EngineError(
        "CORRUPT_PACKAGE",
        "The legacy media index has a missing file or invalid name."
      );
    }
    filenames.add(filename);
  }
  if (indexedFiles.length !== available.size || filenames.size !== available.size) {
    throw new EngineError("CORRUPT_PACKAGE", "Legacy media entries do not match their index.");
  }
  return Array.from(filenames);
}

function validateRawSqliteSafety(
  rawSqliteBytes: Uint8Array,
  expectedVer: 11 | 18,
  SQL: SqlJsStatic
): void {
  let db: InstanceType<SqlJsStatic["Database"]>;
  try {
    db = new SQL.Database(rawSqliteBytes);
  } catch (cause) {
    throw new EngineError("CORRUPT_PACKAGE", "Collection database is not a valid SQLite file.", {
      cause,
    });
  }

  try {
    db.run("PRAGMA trusted_schema = OFF");

    const triggerCheck = db.exec(
      "SELECT 1 FROM sqlite_master WHERE type = 'trigger' LIMIT 1"
    );
    if (triggerCheck.length > 0 && triggerCheck[0].values.length > 0) {
      throw new EngineError(
        "UNSUPPORTED_SCHEMA",
        "Package database contains unsupported SQLite triggers."
      );
    }

    let colResult: ReturnType<typeof db.exec>;
    try {
      colResult = db.exec("SELECT ver FROM col");
    } catch (cause) {
      throw new EngineError("CORRUPT_PACKAGE", "Collection database is missing the col table.", {
        cause,
      });
    }

    const ver = colResult[0]?.values[0]?.[0];
    if (typeof ver !== "number") {
      throw new EngineError("CORRUPT_PACKAGE", "Collection database has no valid col row.");
    }
    if (ver !== expectedVer) {
      throw new EngineError(
        "UNSUPPORTED_SCHEMA",
        `Collection schema version ${ver} does not match expected version ${expectedVer}.`
      );
    }
  } catch (err) {
    if (err instanceof EngineError) throw err;
    throw new EngineError("CORRUPT_PACKAGE", "Collection database is damaged.", { cause: err });
  } finally {
    db.close();
  }
}

export class ApkgSession {
  readonly fileName: string;
  readonly fileSizeBytes: number;
  private readonly sourceBytes: Uint8Array;
  private readonly SQL: SqlJsStatic;
  private readonly member: CollectionMember;
  private readonly format: PackageFormat;
  private readonly inspection: PackageInspection;
  private readonly noteRecords: InternalNoteRecord[];
  private readonly noteById: Map<number, InternalNoteRecord>;

  private constructor(
    fileName: string,
    sourceBytes: Uint8Array,
    SQL: SqlJsStatic,
    member: CollectionMember,
    format: PackageFormat,
    collection: Collection,
    mediaNames: string[]
  ) {
    this.fileName = fileName;
    this.fileSizeBytes = sourceBytes.byteLength;
    this.sourceBytes = sourceBytes;
    this.SQL = SQL;
    this.member = member;
    this.format = format;
    this.noteRecords = [];
    this.noteById = new Map();
    this.inspection = this.buildIndexAndInspection(collection, mediaNames);
  }

  static open(bytes: Uint8Array, fileName: string, SQL: SqlJsStatic): ApkgSession {
    const entries = readApkgEntries(bytes, fileName);
    const member = collectionMember(entries);
    const format = memberToFormat(member);
    const mediaKeys = Object.keys(entries).filter((key) => /^\d+$/.test(key));

    let rawSqliteBytes: Uint8Array;
    let mediaNames: string[];

    if (format === "anki21b") {
      const checked = checkModernEntriesAndExtractMediaNames(entries, mediaKeys);
      rawSqliteBytes = checked.rawSqliteBytes;
      mediaNames = checked.mediaNames;
    } else {
      rawSqliteBytes = entries[member];
      mediaNames = checkLegacyEntriesAndExtractMediaNames(entries, member, mediaKeys);
    }

    validateRawSqliteSafety(rawSqliteBytes, format === "anki21b" ? 18 : 11, SQL);

    // Build a tiny media-free ZIP for Collection.open() so 50 MiB media blobs are never decoded into RAM.
    const miniEntries: ArchiveEntries = {
      ...(entries.meta ? { meta: entries.meta } : {}),
      [member]: entries[member],
      media:
        format === "anki21b"
          ? zstdRawFrame(new Uint8Array(0))
          : new Uint8Array([0x7b, 0x7d]),
    };
    const miniZip = zipSync(miniEntries, { level: 0 });
    const collection = openCollectionOrThrow(miniZip, SQL);

    const immutableCopy = new Uint8Array(bytes);
    return new ApkgSession(
      fileName,
      immutableCopy,
      SQL,
      member,
      format,
      collection,
      mediaNames
    );
  }

  inspect(): PackageInspection {
    return this.inspection;
  }

  search(params: SearchParams = {}): SearchResult {
    const query = (params.query ?? "").trim();
    const deckFilter = params.deckFilter?.trim() || undefined;
    const notetypeFilter = params.notetypeFilter?.trim() || undefined;
    const rawPage = params.page ?? 0;
    const pageSize = Math.max(1, Math.min(200, Math.floor(params.pageSize ?? 50)));

    const tokens = query ? query.split(/\s+/).filter(Boolean) : [];

    const matched: NoteListItem[] = [];
    for (const note of this.noteRecords) {
      if (deckFilter && !note.cards.some((c) => c.deckName === deckFilter) && note.deckName !== deckFilter) {
        continue;
      }
      if (notetypeFilter && note.notetypeName !== notetypeFilter) {
        continue;
      }
      if (tokens.length > 0) {
        let allMatch = true;
        for (const token of tokens) {
          const lower = token.toLowerCase();
          if (lower.startsWith("tag:") && lower.length > 4) {
            const tagTarget = lower.slice(4);
            const hasTag = note.tags.some((t) => {
              const tl = t.toLowerCase();
              return tl === tagTarget || tl.startsWith(`${tagTarget}::`);
            });
            if (!hasTag) {
              allMatch = false;
              break;
            }
          } else if (!note.searchCorpus.includes(lower)) {
            allMatch = false;
            break;
          }
        }
        if (!allMatch) continue;
      }

      matched.push({
        noteId: note.noteId,
        guid: note.guid,
        deckName: note.deckName,
        notetypeId: note.mid,
        notetypeName: note.notetypeName,
        eligibility: note.eligibility,
        ...(note.readonlyReason ? { readonlyReason: note.readonlyReason } : {}),
        previewFront: note.previewFront,
        previewBackOrText: note.previewBackOrText,
        tags: [...note.tags],
        hasReviewedCard: note.hasReviewedCard,
      });
    }

    const totalMatches = matched.length;
    if (!Number.isFinite(rawPage) || rawPage < 0) {
      return { totalMatches, page: rawPage, pageSize, items: [] };
    }
    const page = Math.floor(rawPage);
    const start = page * pageSize;
    if (start >= totalMatches) {
      return { totalMatches, page, pageSize, items: [] };
    }

    return {
      totalMatches,
      page,
      pageSize,
      items: matched.slice(start, start + pageSize),
    };
  }

  getNote(noteId: number): NoteDetail {
    const note = this.noteById.get(noteId);
    if (!note) {
      throw new EngineError("INVALID_EDIT", `Note ${noteId} was not found in the collection.`);
    }

    const fields: NoteFieldDetail[] = note.fields.map((value, index) => {
      const mediaNames = extractFieldMediaRefs(value);
      const editable = note.editableFieldIndices.has(index);
      const locked = note.lockedFieldIndices.has(index);
      const lockReason = note.lockReasons[index];
      return {
        index,
        name: note.fieldNames[index] ?? `Field ${index + 1}`,
        value,
        editable,
        locked,
        ...(lockReason ? { lockReason } : {}),
        hasHtml: /<[^>]+>/.test(value),
        hasMedia: mediaNames.length > 0,
        mediaNames,
      };
    });

    return {
      noteId: note.noteId,
      guid: note.guid,
      mid: note.mid,
      notetypeName: note.notetypeName,
      deckName: note.deckName,
      tags: [...note.tags],
      eligibility: note.eligibility,
      ...(note.readonlyReason ? { readonlyReason: note.readonlyReason } : {}),
      sortFieldIndex: note.sortFieldIndex,
      fields,
      cards: note.cards.map((c) => ({ ...c })),
      hasReviewedCard: note.hasReviewedCard,
    };
  }

  validateBatch(edits: readonly BatchNoteEdit[]): BatchValidationResult {
    if (edits.length === 0) {
      return { valid: true, fieldErrors: [], diffs: [] };
    }

    const fieldErrors: FieldEditError[] = [];
    const resolvedEdits: {
      note: InternalNoteRecord;
      fieldIndex: number;
      fieldName: string;
      beforeValue: string;
      afterValue: string;
    }[] = [];
    const seenTargets = new Set<string>();
    const editedFieldsByNote = new Map<number, Map<number, string>>();

    for (const edit of edits) {
      const note = Number.isInteger(edit.noteId)
        ? this.noteById.get(edit.noteId)
        : undefined;
      if (!note) {
        fieldErrors.push({
          noteId: edit.noteId,
          fieldIndex: edit.fieldIndex,
          fieldName: edit.fieldName,
          message: `Note ${edit.noteId} was not found in the collection.`,
        });
        continue;
      }

      let resolvedIdx: number | undefined;
      if (edit.fieldIndex !== undefined && edit.fieldName !== undefined) {
        if (
          !Number.isInteger(edit.fieldIndex) ||
          edit.fieldIndex < 0 ||
          edit.fieldIndex >= note.fields.length ||
          note.fieldNames[edit.fieldIndex] !== edit.fieldName
        ) {
          fieldErrors.push({
            noteId: edit.noteId,
            fieldIndex: edit.fieldIndex,
            fieldName: edit.fieldName,
            message: `Field index ${edit.fieldIndex} does not match field name "${edit.fieldName}".`,
          });
          continue;
        }
        resolvedIdx = edit.fieldIndex;
      } else if (edit.fieldIndex !== undefined) {
        if (
          !Number.isInteger(edit.fieldIndex) ||
          edit.fieldIndex < 0 ||
          edit.fieldIndex >= note.fields.length
        ) {
          fieldErrors.push({
            noteId: edit.noteId,
            fieldIndex: edit.fieldIndex,
            message: `Field index ${edit.fieldIndex} is out of range for note ${edit.noteId}.`,
          });
          continue;
        }
        resolvedIdx = edit.fieldIndex;
      } else if (edit.fieldName !== undefined) {
        const idx = note.fieldNames.indexOf(edit.fieldName);
        if (idx === -1) {
          fieldErrors.push({
            noteId: edit.noteId,
            fieldName: edit.fieldName,
            message: `Field "${edit.fieldName}" does not exist on note ${edit.noteId}.`,
          });
          continue;
        }
        resolvedIdx = idx;
      } else {
        fieldErrors.push({
          noteId: edit.noteId,
          message: "Edit must specify fieldIndex or fieldName.",
        });
        continue;
      }

      const fieldName = note.fieldNames[resolvedIdx] ?? `Field ${resolvedIdx + 1}`;
      const targetKey = `${edit.noteId}:${resolvedIdx}`;
      if (seenTargets.has(targetKey)) {
        fieldErrors.push({
          noteId: edit.noteId,
          fieldIndex: resolvedIdx,
          fieldName,
          message: `Duplicate edit target for note ${edit.noteId} field "${fieldName}".`,
        });
        continue;
      }
      seenTargets.add(targetKey);

      if (note.eligibility === "readonly") {
        fieldErrors.push({
          noteId: edit.noteId,
          fieldIndex: resolvedIdx,
          fieldName,
          message: note.readonlyReason ?? "This note is read-only and cannot be edited.",
        });
        continue;
      }

      if (note.lockedFieldIndices.has(resolvedIdx)) {
        fieldErrors.push({
          noteId: edit.noteId,
          fieldIndex: resolvedIdx,
          fieldName,
          message:
            note.lockReasons[resolvedIdx] ??
            `Field "${fieldName}" is locked and cannot be edited.`,
        });
        continue;
      }

      if (!note.editableFieldIndices.has(resolvedIdx)) {
        fieldErrors.push({
          noteId: edit.noteId,
          fieldIndex: resolvedIdx,
          fieldName,
          message: `Field "${fieldName}" is not editable.`,
        });
        continue;
      }

      if (typeof edit.newValue !== "string") {
        fieldErrors.push({
          noteId: edit.noteId,
          fieldIndex: resolvedIdx,
          fieldName,
          message: `Field "${fieldName}" value must be a string.`,
        });
        continue;
      }

      const safetyErr = validateFieldStringSafety(edit.newValue, fieldName);
      if (safetyErr) {
        fieldErrors.push({
          noteId: edit.noteId,
          fieldIndex: resolvedIdx,
          fieldName,
          message: safetyErr,
        });
        continue;
      }

      let noteFieldMap = editedFieldsByNote.get(edit.noteId);
      if (!noteFieldMap) {
        noteFieldMap = new Map();
        editedFieldsByNote.set(edit.noteId, noteFieldMap);
      }
      noteFieldMap.set(resolvedIdx, edit.newValue);
      resolvedEdits.push({
        note,
        fieldIndex: resolvedIdx,
        fieldName,
        beforeValue: note.fields[resolvedIdx] ?? "",
        afterValue: edit.newValue,
      });
    }

    // Note-level / cross-field semantic & topology validation
    for (const [noteId, fieldMap] of editedFieldsByNote) {
      const note = this.noteById.get(noteId)!;
      const afterFields = [...note.fields];
      for (const [idx, val] of fieldMap) {
        afterFields[idx] = val;
      }

      if (
        note.eligibility === "basic" ||
        note.eligibility === "basic-reversed" ||
        note.eligibility === "basic-optional-reversed"
      ) {
        if (fieldMap.has(0) && fieldIsEmpty(afterFields[0] ?? "")) {
          fieldErrors.push({
            noteId,
            fieldIndex: 0,
            fieldName: note.fieldNames[0] ?? "Front",
            message: `${note.fieldNames[0] ?? "Front"} cannot be blank.`,
          });
        }
        const wantedOrds = expectedBasicCardOrds(note.eligibility, afterFields);
        const topologyMismatch =
          wantedOrds.length !== note.cardOrds.length ||
          wantedOrds.some((ord, idx) => ord !== note.cardOrds[idx]);
        if (topologyMismatch && fieldMap.has(1)) {
          fieldErrors.push({
            noteId,
            fieldIndex: 1,
            fieldName: note.fieldNames[1] ?? "Back",
            message: `${note.fieldNames[1] ?? "Back"} cannot be blank when a reverse card depends on it.`,
          });
        }
      } else if (note.eligibility === "cloze") {
        if (fieldMap.has(0)) {
          const clozeRes = validateClozeEdit(
            note.fields[0] ?? "",
            afterFields[0] ?? "",
            note.cardOrds,
            note.fieldNames[0] ?? "Text"
          );
          if (!clozeRes.valid) {
            fieldErrors.push({
              noteId,
              fieldIndex: 0,
              fieldName: note.fieldNames[0] ?? "Text",
              message: clozeRes.error ?? "Invalid cloze edit.",
            });
          }
        }
      }
    }

    const diffs: NoteDiffSummary[] = resolvedEdits.map((item) => ({
      noteId: item.note.noteId,
      guid: item.note.guid,
      notetypeName: item.note.notetypeName,
      deckName: item.note.deckName,
      fieldIndex: item.fieldIndex,
      fieldName: item.fieldName,
      beforeValue: item.beforeValue,
      afterValue: item.afterValue,
      changed: item.afterValue !== item.beforeValue,
    }));

    return {
      valid: fieldErrors.length === 0,
      fieldErrors,
      diffs,
    };
  }

  async exportNoop(): Promise<ExportResult> {
    return {
      bytes: this.sourceBytes.slice(),
      fileName: buildOutputFileName(this.fileName, "noop"),
      format: this.format,
      mode: "noop",
      editedNoteCount: 0,
      diffs: [],
    };
  }

  async exportBatch(edits: readonly BatchNoteEdit[]): Promise<ExportResult> {
    if (edits.length === 0) {
      return this.exportNoop();
    }

    const validation = this.validateBatch(edits);
    if (!validation.valid) {
      throw new BatchEditError(
        validation.fieldErrors[0]?.message ?? "Batch edit validation failed.",
        validation.fieldErrors
      );
    }

    const changedByNote = new Map<number, Map<number, string>>();
    for (const diff of validation.diffs) {
      if (!diff.changed) continue;
      let map = changedByNote.get(diff.noteId);
      if (!map) {
        map = new Map();
        changedByNote.set(diff.noteId, map);
      }
      map.set(diff.fieldIndex, diff.afterValue);
    }

    if (changedByNote.size === 0) {
      return {
        bytes: this.sourceBytes.slice(),
        fileName: buildOutputFileName(this.fileName, "edited"),
        format: this.format,
        mode: "edit",
        editedNoteCount: 0,
        diffs: validation.diffs,
      };
    }

    const bytes = await this.writeFormatPreservingEdits(changedByNote);
    return {
      bytes,
      fileName: buildOutputFileName(this.fileName, "edited"),
      format: this.format,
      mode: "edit",
      editedNoteCount: changedByNote.size,
      diffs: validation.diffs,
    };
  }

  private async writeFormatPreservingEdits(
    changedByNote: Map<number, Map<number, string>>
  ): Promise<Uint8Array> {
    const entries: ArchiveEntries = unzipSync(this.sourceBytes);
    const rawDbBytes =
      this.format === "anki21b"
        ? decompressZstdToBytes(
            entries["collection.anki21b"],
            PACKAGE_LIMITS.maxCollectionBytes,
            "collection.anki21b"
          )
        : entries[this.member];

    const db = new this.SQL.Database(rawDbBytes);
    let exportedDb: Uint8Array;
    try {
      db.run("PRAGMA trusted_schema = OFF");

      const triggers = db.exec(
        "SELECT 1 FROM sqlite_master WHERE type = 'trigger' LIMIT 1"
      );
      if (triggers.length > 0 && triggers[0].values.length > 0) {
        throw new EngineError(
          "UNSUPPORTED_SCHEMA",
          "Package database contains unsupported SQLite triggers."
        );
      }

      const colVer = db.exec("SELECT ver FROM col")[0]?.values[0]?.[0];
      const expectedVer = this.format === "anki21b" ? 18 : 11;
      if (colVer !== expectedVer) {
        throw new EngineError(
          "UNSUPPORTED_SCHEMA",
          `Cannot edit collection schema version ${String(colVer)} in place.`
        );
      }

      const nowSecs = Math.floor(Date.now() / 1000);
      const sortedNoteIds = Array.from(changedByNote.keys()).sort((a, b) => a - b);

      // Precompute async SHA-1 checksums outside SQLite transaction
      const updates: {
        note: InternalNoteRecord;
        editedFlds: string;
        nextSfld: string | null;
        nextCsum: number | null;
        nextMod: number;
      }[] = [];

      for (const noteId of sortedNoteIds) {
        const note = this.noteById.get(noteId)!;
        const fieldMap = changedByNote.get(noteId)!;
        const afterFields = [...note.fields];
        for (const [idx, val] of fieldMap) {
          afterFields[idx] = val;
        }
        const editedFlds = afterFields.join("\x1f");
        const sortIdx = note.sortFieldIndex;
        const sortChanged =
          (afterFields[sortIdx] ?? "") !== (note.fields[sortIdx] ?? "");
        const nextSfld = sortChanged
          ? stripHtmlPreservingMediaFilenames(afterFields[sortIdx] ?? "")
          : null;
        const field0Changed = (afterFields[0] ?? "") !== (note.fields[0] ?? "");
        const nextCsum = field0Changed
          ? await fieldChecksum(
              stripHtmlPreservingMediaFilenames(afterFields[0] ?? "")
            )
          : null;
        const nextMod = Math.max(note.mod + 1, nowSecs);

        updates.push({ note, editedFlds, nextSfld, nextCsum, nextMod });
      }

      db.run("BEGIN");
      try {
        for (const u of updates) {
          db.run(
            `UPDATE notes
             SET flds = ?,
                 sfld = coalesce(?, sfld),
                 csum = coalesce(?, csum),
                 mod = max(mod + 1, ?),
                 usn = -1
             WHERE id = ? AND guid = ? AND mid = ? AND flds = ?`,
            [
              u.editedFlds,
              u.nextSfld,
              u.nextCsum,
              u.nextMod,
              u.note.noteId,
              u.note.guid,
              u.note.mid,
              u.note.rawFlds,
            ]
          );
          if (db.getRowsModified() !== 1) {
            throw new EngineError(
              "INVALID_EDIT",
              `Note ${u.note.noteId} no longer matches the source record.`
            );
          }
        }
        db.run("COMMIT");
      } catch (err) {
        try {
          db.run("ROLLBACK");
        } catch {
          // ignore rollback error
        }
        throw err;
      }

      exportedDb = new Uint8Array(db.export());
    } finally {
      db.close();
    }

    if (this.format === "anki21b") {
      entries["collection.anki21b"] = zstdRawFrame(exportedDb);
      const zipInput: Record<string, [Uint8Array, { level: 0 | 6 }]> = {};
      for (const [key, val] of Object.entries(entries)) {
        const level: 0 | 6 = /^\d+$/.test(key) || key === "meta" ? 0 : 6;
        zipInput[key] = [val, { level }];
      }
      return zipSync(zipInput);
    }

    entries[this.member] = exportedDb;
    return zipSync(entries);
  }

  private buildIndexAndInspection(
    collection: Collection,
    mediaNames: string[]
  ): PackageInspection {
    const data = collection.data;
    const deckNames = collection.deckNames();
    const deckById = new Map(
      data.decks.map((d) => [d.id, d.name.replace(/\x1f/g, "::")])
    );

    const fieldsByNtid = new Map<number, { ord: number; name: string }[]>();
    for (const f of data.fields) {
      let list = fieldsByNtid.get(f.ntid);
      if (!list) {
        list = [];
        fieldsByNtid.set(f.ntid, list);
      }
      list.push({ ord: f.ord, name: f.name });
    }

    const templatesByNtid = new Map<
      number,
      { ord: number; name: string; config: Uint8Array }[]
    >();
    for (const t of data.templates) {
      let list = templatesByNtid.get(t.ntid);
      if (!list) {
        list = [];
        templatesByNtid.set(t.ntid, list);
      }
      list.push({ ord: t.ord, name: t.name, config: t.config });
    }

    const ntClassificationById = new Map<number, NotetypeClassification>();
    for (const nt of data.notetypes) {
      const cls = classifyNotetype(
        nt.id,
        nt.name,
        nt.config,
        fieldsByNtid.get(nt.id) ?? [],
        templatesByNtid.get(nt.id) ?? []
      );
      ntClassificationById.set(nt.id, cls);
    }

    const cardsByNoteId = new Map<number, typeof data.cards>();
    for (const card of data.cards) {
      let list = cardsByNoteId.get(card.nid);
      if (!list) {
        list = [];
        cardsByNoteId.set(card.nid, list);
      }
      list.push(card);
    }

    const deckNoteIds = new Map<number, Set<number>>();
    const deckCardCounts = new Map<number, number>();
    for (const card of data.cards) {
      deckCardCounts.set(card.did, (deckCardCounts.get(card.did) ?? 0) + 1);
      let nSet = deckNoteIds.get(card.did);
      if (!nSet) {
        nSet = new Set();
        deckNoteIds.set(card.did, nSet);
      }
      nSet.add(card.nid);
    }

    const ntNoteCounts = new Map<number, number>();
    const ntCardCounts = new Map<number, number>();
    const allFields: string[] = [];
    let editableNoteCount = 0;
    let readonlyNoteCount = 0;

    for (const row of data.notes) {
      const fields = row.flds.split("\x1f");
      for (const f of fields) {
        allFields.push(f);
      }

      const rawCards = [...(cardsByNoteId.get(row.id) ?? [])].sort(
        (a, b) => a.ord - b.ord
      );
      const cardOrds = rawCards.map((c) => c.ord);
      const cards: NoteCardSummary[] = rawCards.map((c) => ({
        id: c.id,
        ord: c.ord,
        did: c.did,
        deckName: deckById.get(c.did) ?? "Default",
        type: c.type,
        queue: c.queue,
        reps: c.reps,
        lapses: c.lapses,
        ivl: c.ivl,
        hasReviewed: c.type !== 0 || c.reps > 0,
      }));
      const hasReviewedCard = cards.some((c) => c.hasReviewed);
      const deckName = cards[0]?.deckName ?? deckNames[0] ?? "Default";
      const tags = row.tags.trim() ? row.tags.trim().split(/\s+/) : [];

      ntNoteCounts.set(row.mid, (ntNoteCounts.get(row.mid) ?? 0) + 1);
      ntCardCounts.set(row.mid, (ntCardCounts.get(row.mid) ?? 0) + cards.length);

      const ntCls = ntClassificationById.get(row.mid);
      let eligibility: NoteEligibility = "readonly";
      let readonlyReason: string | undefined;
      let editableFieldIndices = new Set<number>();
      let lockedFieldIndices = new Set<number>();
      let lockReasons: Record<number, string> = {};
      let sortFieldIndex = 0;
      let notetypeName = `Notetype ${row.mid}`;
      let fieldNames = fields.map((_, i) => `Field ${i + 1}`);

      if (!ntCls) {
        readonlyReason = "Note references an unknown note type.";
      } else {
        notetypeName = ntCls.name;
        fieldNames = ntCls.fieldNames;
        sortFieldIndex =
          ntCls.sortFieldIdx >= 0 && ntCls.sortFieldIdx < fields.length
            ? ntCls.sortFieldIdx
            : 0;
        const evalRes = evaluateNoteEligibility(ntCls, fields, cardOrds);
        eligibility = evalRes.eligibility;
        readonlyReason = evalRes.readonlyReason;
        editableFieldIndices = new Set(evalRes.editableFieldIndices);
        lockedFieldIndices = new Set(evalRes.lockedFieldIndices);
        lockReasons = evalRes.lockReasons;
      }

      if (eligibility === "readonly") {
        readonlyNoteCount++;
      } else {
        editableNoteCount++;
      }

      const strippedFields = fields.map((f) =>
        stripHtmlPreservingMediaFilenames(f).replace(/\s+/g, " ").trim()
      );
      const previewFront = strippedFields[0] || fields[0] || "";
      const previewBackOrText =
        eligibility === "cloze"
          ? strippedFields[1] || fields[0] || ""
          : strippedFields[1] || fields[1] || strippedFields[0] || "";

      const searchCorpus = [
        ...fields,
        ...strippedFields,
        tags.join(" "),
        notetypeName,
        deckName,
      ]
        .join("\n")
        .toLowerCase();

      const record: InternalNoteRecord = {
        noteId: row.id,
        guid: row.guid,
        mid: row.mid,
        mod: row.mod,
        usn: row.usn,
        tags,
        fields,
        rawFlds: row.flds,
        deckName,
        notetypeName,
        sortFieldIndex,
        eligibility,
        readonlyReason,
        editableFieldIndices,
        lockedFieldIndices,
        lockReasons,
        fieldNames,
        cards,
        cardOrds,
        hasReviewedCard,
        previewFront,
        previewBackOrText,
        searchCorpus,
      };
      this.noteRecords.push(record);
      this.noteById.set(record.noteId, record);
    }

    const decks: DeckSummary[] = data.decks.map((d) => ({
      id: d.id,
      name: d.name.replace(/\x1f/g, "::"),
      noteCount: deckNoteIds.get(d.id)?.size ?? 0,
      cardCount: deckCardCounts.get(d.id) ?? 0,
    }));

    const notetypes: NotetypeSummary[] = data.notetypes.map((nt) => {
      const cls = ntClassificationById.get(nt.id)!;
      return {
        id: nt.id,
        name: nt.name,
        kind: cls.kind,
        eligibility: cls.eligibility,
        ...(cls.readonlyReason ? { readonlyReason: cls.readonlyReason } : {}),
        fieldNames: [...cls.fieldNames],
        noteCount: ntNoteCounts.get(nt.id) ?? 0,
        cardCount: ntCardCounts.get(nt.id) ?? 0,
      };
    });

    const mediaRefs = inspectMediaReferences(allFields, mediaNames);
    const hasScheduling =
      data.revlog.length > 0 ||
      data.cards.some((c) => c.type !== 0 || c.reps > 0);

    return {
      format: this.format,
      fileName: this.fileName,
      fileSizeBytes: this.fileSizeBytes,
      decks,
      deckCount: deckNames.length,
      deckNames,
      notetypes,
      noteCount: data.notes.length,
      cardCount: data.cards.length,
      revlogCount: data.revlog.length,
      hasScheduling,
      presetNames: data.deckConfig.map((dc) => dc.name),
      mediaFileCount: mediaNames.length,
      mediaRefs,
      missingMediaNames: [...mediaRefs.missingNames],
      editableNoteCount,
      readonlyNoteCount,
    };
  }
}

function openCollectionOrThrow(bytes: Uint8Array, SQL: SqlJsStatic): Collection {
  try {
    return Collection.open(bytes, SQL);
  } catch (err) {
    if (err instanceof EngineError) throw err;
    if (err instanceof AnkipackError) {
      if (err.code === "unsupported-schema") {
        throw new EngineError("UNSUPPORTED_SCHEMA", err.message, {
          cause: err,
        });
      }
      throw new EngineError("CORRUPT_PACKAGE", err.message, { cause: err });
    }
    throw new EngineError(
      "CORRUPT_PACKAGE",
      err instanceof Error ? err.message : "Failed to open .apkg package.",
      { cause: err }
    );
  }
}

function buildOutputFileName(inputName: string, suffix: "edited" | "noop"): string {
  const base = inputName.replace(/\.apkg$/i, "") || "deck";
  return `${base}.${suffix}.apkg`;
}
