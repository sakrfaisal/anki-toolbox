import { zipSync } from "fflate";
import { Collection, AnkipackError } from "ankipack";
import type { SqlJsStatic } from "sql.js";
import {
  extractFieldImageRefs,
  extractFieldMediaRefs,
  extractFieldSoundRefs,
  fieldChecksum,
  fieldIsEmpty,
  stripHtmlPreservingMediaFilenames,
  validateFieldStringSafety,
} from "./anki-text.ts";
import { validateClozeEdit } from "./cloze.ts";
import type { DeckDiffSnapshot } from "./deck-diff.ts";
import { PACKAGE_LIMITS } from "./limits.ts";
import {
  classifyNotetype,
  evaluateNoteEligibility,
  expectedBasicCardOrds,
  validateCustomNoteTopology,
  type NotetypeClassification,
  type NotetypeTemplateInfo,
} from "./notetypes.ts";
import {
  decodeMediaEntries,
  decodePackageMetaVersion,
  encodeMediaEntries,
  type DecodedMediaEntry,
} from "./protobuf.ts";
import {
  BatchEditError,
  EngineError,
  type BatchNoteEdit,
  type BatchTagEdit,
  type BatchValidationResult,
  type BulkReplacePreviewResult,
  type BulkReplaceRequest,
  type BulkTagPreviewResult,
  type BulkTagRequest,
  type CardStateBreakdown,
  type DeckSummary,
  type DuplicateGroup,
  type ExportResult,
  type FieldEditError,
  type MediaFileResult,
  type MediaFileSizeItem,
  type MediaRefSummary,
  type NoteCardSummary,
  type NoteDetail,
  type NoteDiffSummary,
  type NoteEligibility,
  type NoteFieldDetail,
  type NoteListItem,
  type NoteSoundRef,
  type NotetypeSummary,
  type PackageFormat,
  type PackageInspection,
  type PruneMediaResult,
  type SearchQuickFilter,
  type SearchSortBy,
  type TableExportFormat,
  type TableExportOptions,
  type TableExportResult,
  type TablePreviewResult,
  type TagCountItem,
  type TagDiffSummary,
  type WorkerProgressStage,
} from "./types.ts";
import {
  extractZipEntry,
  indexZipArchive,
  patchZipArchive,
  type IndexedZipArchive,
  type ZipPatchReplacement,
} from "./zip-index.ts";
import {
  checkZstdFrame,
  decompressZstdBounded,
  decompressZstdToBytes,
  zstdRawFrame,
} from "./zstd.ts";

export { decompressZstdBounded, zstdRawFrame } from "./zstd.ts";

type CollectionMember = "collection.anki2" | "collection.anki21" | "collection.anki21b";
type ArchiveEntries = Record<string, Uint8Array>;

interface MediaZipEntry {
  zipKey: string;
  originalName: string;
  isZstd: boolean;
  byteLength: number;
  protoEntry?: DecodedMediaEntry;
}

interface InternalNoteRecord {
  noteId: number;
  guid: string;
  mid: number;
  mod: number;
  usn: number;
  tags: string[];
  rawTags: string;
  fields: string[];
  strippedFields: string[];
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
  templates: NotetypeTemplateInfo[];
  cards: NoteCardSummary[];
  cardOrds: number[];
  totalReps: number;
  totalLapses: number;
  hasReviewedCard: boolean;
  hasMedia: boolean;
  isDuplicate: boolean;
  previewFront: string;
  previewBackOrText: string;
  searchCorpus: string;
}

export type ProgressCallback = (
  stage: WorkerProgressStage,
  percent: number,
  message: string
) => void;

export interface OpenSessionOptions {
  retainSourceBytes?: boolean;
  ownSourceBytes?: boolean;
  onProgress?: ProgressCallback;
}

export interface SearchParams {
  query?: string;
  deckFilter?: string;
  notetypeFilter?: string;
  quickFilter?: SearchQuickFilter;
  sortBy?: SearchSortBy;
  onlyNoteIds?: readonly number[];
  currentDrafts?: readonly BatchNoteEdit[];
  currentTagDrafts?: readonly BatchTagEdit[];
  page?: number;
  pageSize?: number;
}

function buildDraftMap(
  edits?: readonly BatchNoteEdit[]
): Map<number, Map<number, string>> {
  const draftMap = new Map<number, Map<number, string>>();
  if (!edits || edits.length === 0) return draftMap;
  for (const draft of edits) {
    if (draft.fieldIndex === undefined) continue;
    let fMap = draftMap.get(draft.noteId);
    if (!fMap) {
      fMap = new Map();
      draftMap.set(draft.noteId, fMap);
    }
    fMap.set(draft.fieldIndex, draft.newValue);
  }
  return draftMap;
}

function buildTagDraftMap(
  tagEdits?: readonly BatchTagEdit[]
): Map<number, string[]> {
  const map = new Map<number, string[]>();
  if (!tagEdits || tagEdits.length === 0) return map;
  for (const edit of tagEdits) {
    map.set(edit.noteId, edit.tags);
  }
  return map;
}

export function validateAndNormalizeTags(
  rawTags: readonly string[]
): { valid: true; tags: string[] } | { valid: false; error: string } {
  const seenLower = new Set<string>();
  const normalized: string[] = [];
  for (const raw of rawTags) {
    if (typeof raw !== "string") {
      return { valid: false, error: "Each tag must be a string." };
    }
    const tag = raw.trim();
    if (!tag) continue;
    if (/\s/.test(tag)) {
      return { valid: false, error: `Tag "${tag}" cannot contain spaces.` };
    }
    if (tag.includes("\0") || tag.includes("\x1f")) {
      return { valid: false, error: `Tag "${tag}" contains an invalid control character.` };
    }
    if (tag.length > 256) {
      return { valid: false, error: `Tag "${tag.slice(0, 24)}…" exceeds 256 characters.` };
    }
    for (let i = 0; i < tag.length; i++) {
      const code = tag.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff) {
        const next = tag.charCodeAt(i + 1);
        if (!(next >= 0xdc00 && next <= 0xdfff)) {
          return { valid: false, error: "Tag contains an invalid Unicode surrogate." };
        }
        i++;
      } else if (code >= 0xdc00 && code <= 0xdfff) {
        return { valid: false, error: "Tag contains an invalid Unicode surrogate." };
      }
    }
    const lower = tag.toLowerCase();
    if (!seenLower.has(lower)) {
      seenLower.add(lower);
      normalized.push(tag);
    }
  }
  return { valid: true, tags: normalized };
}

function formatAnkiTagsColumn(tags: readonly string[]): string {
  return tags.length === 0 ? "" : ` ${tags.join(" ")} `;
}

function buildSearchCorpus(
  fields: readonly string[],
  strippedFields: readonly string[],
  tags: readonly string[],
  notetypeName: string,
  deckName: string
): string {
  const parts: string[] = [...strippedFields];
  for (let i = 0; i < fields.length; i++) {
    if (fields[i] !== strippedFields[i]) {
      parts.push(fields[i]);
    }
  }
  if (tags.length > 0) parts.push(tags.join(" "));
  parts.push(notetypeName, deckName);
  return parts.join("\n").toLowerCase();
}

function getEffectiveNoteView(
  note: InternalNoteRecord,
  draftFields?: ReadonlyMap<number, string>,
  draftTags?: readonly string[]
): {
  previewFront: string;
  previewBackOrText: string;
  searchCorpus: string;
  tags: string[];
  fields: string[];
  strippedFields: string[];
} {
  const effectiveTags = draftTags ? [...draftTags] : note.tags;
  if ((!draftFields || draftFields.size === 0) && !draftTags) {
    return {
      previewFront: note.previewFront,
      previewBackOrText: note.previewBackOrText,
      searchCorpus: note.searchCorpus,
      tags: note.tags,
      fields: note.fields,
      strippedFields: note.strippedFields,
    };
  }
  const fields =
    draftFields && draftFields.size > 0
      ? note.fields.map((val, idx) => draftFields.get(idx) ?? val)
      : note.fields;
  const strippedFields = fields.map((f) =>
    stripHtmlPreservingMediaFilenames(f).replace(/\s+/g, " ").trim()
  );
  const previewFront = strippedFields[0] || fields[0] || "";
  const previewBackOrText =
    note.eligibility === "cloze"
      ? strippedFields[1] || fields[0] || ""
      : strippedFields[1] || fields[1] || strippedFields[0] || "";
  const searchCorpus = buildSearchCorpus(
    fields,
    strippedFields,
    effectiveTags,
    note.notetypeName,
    note.deckName
  );
  return {
    previewFront,
    previewBackOrText,
    searchCorpus,
    tags: effectiveTags,
    fields,
    strippedFields,
  };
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
): MediaRefSummary & { referencedSet: Set<string> } {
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
    referencedSet: referenced,
  };
}

function readApkgZipIndex(bytes: Uint8Array, fileName: string): IndexedZipArchive {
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

  return indexZipArchive(bytes);
}

function collectionMemberFromIndex(
  zipIndex: IndexedZipArchive,
  bytes: Uint8Array
): { member: CollectionMember; metaBytes?: Uint8Array } {
  const metaEntry = zipIndex.entries.get("meta");
  const metaBytes = metaEntry
    ? extractZipEntry(bytes, metaEntry, PACKAGE_LIMITS.maxMediaIndexBytes)
    : undefined;
  const version = metaBytes
    ? decodePackageMetaVersion(metaBytes)
    : zipIndex.entries.has("collection.anki21")
      ? 2
      : 1;
  const members = ["collection.anki2", "collection.anki21", "collection.anki21b"] as const;
  if (version !== 1 && version !== 2 && version !== 3) {
    throw new EngineError("UNSUPPORTED_SCHEMA", "Unsupported or damaged APKG metadata.");
  }
  const member = members[version - 1];
  if (!zipIndex.entries.has(member)) {
    throw new EngineError("CORRUPT_PACKAGE", `The package is missing ${member}.`);
  }
  if (
    (version !== 3 && zipIndex.entries.has("collection.anki21b")) ||
    (version !== 2 && zipIndex.entries.has("collection.anki21"))
  ) {
    throw new EngineError("CORRUPT_PACKAGE", "Conflicting collection databases in this package.");
  }
  return { member, metaBytes };
}

function memberToFormat(member: CollectionMember): PackageFormat {
  if (member === "collection.anki21b") return "anki21b";
  if (member === "collection.anki21") return "anki21";
  return "anki2";
}

function checkModernEntriesFromIndex(
  zipIndex: IndexedZipArchive,
  bytes: Uint8Array,
  collectionEntryBytes: Uint8Array,
  mediaKeys: string[]
): {
  rawSqliteBytes: Uint8Array;
  mediaNames: string[];
  mediaIndexMap: Map<string, MediaZipEntry>;
} {
  const mediaIndexZipEntry = zipIndex.entries.get("media");
  if (!mediaIndexZipEntry || mediaIndexZipEntry.uncompressedSize === 0) {
    throw new EngineError("CORRUPT_PACKAGE", "Missing required modern media index.");
  }

  const rawSqliteBytes = decompressZstdToBytes(
    collectionEntryBytes,
    PACKAGE_LIMITS.maxCollectionBytes,
    "collection.anki21b"
  );
  const mediaIndexRaw = extractZipEntry(
    bytes,
    mediaIndexZipEntry,
    PACKAGE_LIMITS.maxMediaIndexBytes
  );
  const mediaIndexBytes = decompressZstdToBytes(
    mediaIndexRaw,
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
  const mediaIndexMap = new Map<string, MediaZipEntry>();

  for (let i = 0; i < decodedEntries.length; i++) {
    const entry = decodedEntries[i];
    const zipKey = entry.legacyZipFilename || String(i);
    if (!availableKeys.has(zipKey) || usedKeys.has(zipKey)) {
      throw new EngineError("CORRUPT_PACKAGE", "Archive media entries do not match their index.");
    }
    usedKeys.add(zipKey);
    const zipEntry = zipIndex.entries.get(zipKey)!;
    const raw =
      zipEntry.compressionMethod === 0
        ? bytes.subarray(zipEntry.dataOffset, zipEntry.dataOffset + zipEntry.compressedSize)
        : extractZipEntry(bytes, zipEntry, PACKAGE_LIMITS.maxMediaFileBytes);

    const declaredSize = checkZstdFrame(
      raw,
      PACKAGE_LIMITS.maxMediaFileBytes,
      `media entry ${zipKey}`
    );
    const uncompressedLen =
      declaredSize !== undefined
        ? declaredSize
        : decompressZstdBounded(
            raw,
            PACKAGE_LIMITS.maxMediaFileBytes,
            `media entry ${zipKey}`
          );

    totalInnerBytes += uncompressedLen;
    if (totalInnerBytes > PACKAGE_LIMITS.maxExpandedBytes) {
      throw new EngineError(
        "EXPANDED_TOO_LARGE",
        `Total decompressed package size exceeds ${PACKAGE_LIMITS.maxExpandedBytes / (1024 * 1024)} MiB.`
      );
    }
    mediaNames.push(entry.name);
    mediaIndexMap.set(entry.name.normalize("NFC"), {
      zipKey,
      originalName: entry.name,
      isZstd: true,
      byteLength: uncompressedLen,
      protoEntry: entry,
    });
  }

  return { rawSqliteBytes, mediaNames, mediaIndexMap };
}

function checkLegacyEntriesFromIndex(
  zipIndex: IndexedZipArchive,
  bytes: Uint8Array,
  member: CollectionMember,
  mediaKeys: string[]
): {
  mediaNames: string[];
  mediaIndexMap: Map<string, MediaZipEntry>;
} {
  const memberEntry = zipIndex.entries.get(member)!;
  const mediaZipEntry = zipIndex.entries.get("media");
  if (
    memberEntry.uncompressedSize > PACKAGE_LIMITS.maxCollectionBytes ||
    (mediaZipEntry?.uncompressedSize ?? 0) > PACKAGE_LIMITS.maxMediaIndexBytes ||
    mediaKeys.some(
      (key) => (zipIndex.entries.get(key)?.uncompressedSize ?? 0) > PACKAGE_LIMITS.maxMediaFileBytes
    )
  ) {
    throw new EngineError(
      "EXPANDED_TOO_LARGE",
      "A legacy collection or media entry exceeds its size limit."
    );
  }

  let index: unknown;
  try {
    const mediaRaw =
      mediaZipEntry && mediaZipEntry.uncompressedSize > 0
        ? extractZipEntry(bytes, mediaZipEntry, PACKAGE_LIMITS.maxMediaIndexBytes)
        : null;
    index = mediaRaw?.length
      ? JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(mediaRaw))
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
  const mediaIndexMap = new Map<string, MediaZipEntry>();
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
    mediaIndexMap.set(filename.normalize("NFC"), {
      zipKey: key,
      originalName: filename,
      isZstd: false,
      byteLength: zipIndex.entries.get(key)!.uncompressedSize,
    });
  }
  if (indexedFiles.length !== available.size || filenames.size !== available.size) {
    throw new EngineError("CORRUPT_PACKAGE", "Legacy media entries do not match their index.");
  }
  return { mediaNames: Array.from(filenames), mediaIndexMap };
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
  private readonly zipIndex: IndexedZipArchive;
  private readonly SQL: SqlJsStatic;
  private readonly member: CollectionMember;
  private readonly format: PackageFormat;
  private readonly inspection: PackageInspection;
  private readonly mediaIndex: Map<string, MediaZipEntry>;
  private readonly noteRecords: InternalNoteRecord[];
  private readonly noteById: Map<number, InternalNoteRecord>;
  private readonly mediaCache = new Map<string, Uint8Array>();
  private mediaCacheBytes = 0;
  private static readonly MAX_MEDIA_CACHE_ENTRIES = 32;
  private static readonly MAX_MEDIA_CACHE_BYTES = 16 * 1024 * 1024;

  private constructor(
    fileName: string,
    fileSizeBytes: number,
    sourceBytes: Uint8Array,
    zipIndex: IndexedZipArchive,
    SQL: SqlJsStatic,
    member: CollectionMember,
    format: PackageFormat,
    collection: Collection,
    mediaNames: string[],
    mediaIndex: Map<string, MediaZipEntry>
  ) {
    this.fileName = fileName;
    this.fileSizeBytes = fileSizeBytes;
    this.sourceBytes = sourceBytes;
    this.zipIndex = zipIndex;
    this.SQL = SQL;
    this.member = member;
    this.format = format;
    this.mediaIndex = mediaIndex;
    this.noteRecords = [];
    this.noteById = new Map();
    this.inspection = this.buildIndexAndInspection(collection, mediaNames);
  }

  static open(
    bytes: Uint8Array,
    fileName: string,
    SQL: SqlJsStatic,
    options?: OpenSessionOptions
  ): ApkgSession {
    const report = options?.onProgress;
    report?.("reading-zip", 15, "Reading package directory…");
    const zipIndex = readApkgZipIndex(bytes, fileName);
    const { member, metaBytes } = collectionMemberFromIndex(zipIndex, bytes);
    const format = memberToFormat(member);
    const mediaKeys = zipIndex.order.filter((key) => /^\d+$/.test(key));

    const collectionZipEntry = zipIndex.entries.get(member)!;
    const collectionEntryBytes = extractZipEntry(
      bytes,
      collectionZipEntry,
      PACKAGE_LIMITS.maxCollectionBytes
    );

    report?.("validating-db", 40, "Validating database and media index…");
    let rawSqliteBytes: Uint8Array;
    let mediaNames: string[];
    let mediaIndexMap: Map<string, MediaZipEntry>;

    if (format === "anki21b") {
      const checked = checkModernEntriesFromIndex(
        zipIndex,
        bytes,
        collectionEntryBytes,
        mediaKeys
      );
      rawSqliteBytes = checked.rawSqliteBytes;
      mediaNames = checked.mediaNames;
      mediaIndexMap = checked.mediaIndexMap;
    } else {
      rawSqliteBytes = collectionEntryBytes;
      const legacy = checkLegacyEntriesFromIndex(zipIndex, bytes, member, mediaKeys);
      mediaNames = legacy.mediaNames;
      mediaIndexMap = legacy.mediaIndexMap;
    }

    validateRawSqliteSafety(rawSqliteBytes, format === "anki21b" ? 18 : 11, SQL);

    report?.("indexing-notes", 70, "Indexing notes and card templates…");
    // Build a tiny media-free ZIP for Collection.open() so 50 MiB media blobs are never decoded into RAM.
    const miniEntries: ArchiveEntries = {
      ...(metaBytes ? { meta: metaBytes } : {}),
      [member]: collectionEntryBytes,
      media:
        format === "anki21b"
          ? zstdRawFrame(new Uint8Array(0))
          : new Uint8Array([0x7b, 0x7d]),
    };
    const miniZip = zipSync(miniEntries, { level: 0 });
    const collection = openCollectionOrThrow(miniZip, SQL);

    const retainSourceBytes = options?.retainSourceBytes ?? true;
    const sourceBytes = !retainSourceBytes
      ? new Uint8Array(0)
      : options?.ownSourceBytes
        ? bytes
        : new Uint8Array(bytes);
    const session = new ApkgSession(
      fileName,
      bytes.byteLength,
      sourceBytes,
      zipIndex,
      SQL,
      member,
      format,
      collection,
      mediaNames,
      mediaIndexMap
    );
    report?.("done", 100, "Deck ready.");
    return session;
  }

  inspect(): PackageInspection {
    return this.inspection;
  }

  extractDiffSnapshot(): DeckDiffSnapshot {
    return {
      fileName: this.fileName,
      fileSizeBytes: this.fileSizeBytes,
      format: this.format,
      noteCount: this.inspection.noteCount,
      cardCount: this.inspection.cardCount,
      deckNames: [...this.inspection.deckNames],
      notetypeNames: this.inspection.notetypes.map((n) => n.name),
      mediaNames: Array.from(this.mediaIndex.keys()).sort(),
      notes: this.noteRecords.map((note) => ({
        noteId: note.noteId,
        guid: note.guid,
        deckName: note.deckName,
        notetypeName: note.notetypeName,
        fieldNames: [...note.fieldNames],
        fields: [...note.fields],
        tags: [...note.tags],
        previewFront: note.previewFront,
        previewBackOrText: note.previewBackOrText,
      })),
    };
  }

  private filterNotes(
    params: {
      query?: string;
      deckFilter?: string;
      notetypeFilter?: string;
      quickFilter?: SearchQuickFilter;
      onlyNoteIds?: readonly number[];
    },
    draftMap?: ReadonlyMap<number, ReadonlyMap<number, string>>,
    tagDraftMap?: ReadonlyMap<number, readonly string[]>
  ): InternalNoteRecord[] {
    const query = (params.query ?? "").trim();
    const deckFilter = params.deckFilter?.trim() || undefined;
    const notetypeFilter = params.notetypeFilter?.trim() || undefined;
    const quickFilter = params.quickFilter ?? "all";
    const allowedIds = params.onlyNoteIds ? new Set<number>(params.onlyNoteIds) : null;
    const tokens = query ? query.split(/\s+/).filter(Boolean) : [];
    const knownFieldPrefixes = new Set<string>(["front", "back"]);
    for (const nt of this.inspection.notetypes) {
      for (const fname of nt.fieldNames) {
        const lowerName = fname.toLowerCase();
        knownFieldPrefixes.add(lowerName);
        knownFieldPrefixes.add(lowerName.replace(/\s+/g, "_"));
      }
    }

    const matchesToken = (
      note: InternalNoteRecord,
      effectiveTags: readonly string[],
      searchCorpus: string,
      fields: readonly string[],
      strippedFields: readonly string[],
      rawToken: string
    ): boolean => {
      const negated = rawToken.startsWith("-") && rawToken.length > 1;
      const lower = (negated ? rawToken.slice(1) : rawToken).toLowerCase();

      let matchedToken = false;
      if (lower.startsWith("tag:") && lower.length > 4) {
        const tagTarget = lower.slice(4).replace(/^#+/, "");
        if (!tagTarget) {
          matchedToken = false;
        } else {
          matchedToken = effectiveTags.some((t) => {
            const tl = t.toLowerCase();
            return tl === tagTarget || tl.startsWith(`${tagTarget}::`);
          });
        }
      } else if (lower.startsWith("deck:") && lower.length > 5) {
        const deckTarget = lower.slice(5);
        matchedToken =
          note.deckName.toLowerCase().includes(deckTarget) ||
          note.cards.some((c) => c.deckName.toLowerCase().includes(deckTarget));
      } else if (lower.startsWith("is:") && lower.length > 3) {
        const stateKey = lower.slice(3);
        if (stateKey === "new") {
          matchedToken = note.cards.some((c) => c.queue >= 0 && c.type === 0);
        } else if (stateKey === "learning") {
          matchedToken = note.cards.some((c) => c.queue >= 0 && (c.type === 1 || c.type === 3));
        } else if (stateKey === "review") {
          matchedToken = note.cards.some((c) => c.queue >= 0 && c.type === 2);
        } else if (stateKey === "suspended") {
          matchedToken = note.cards.some((c) => c.queue === -1);
        } else if (stateKey === "buried") {
          matchedToken = note.cards.some((c) => c.queue === -2 || c.queue === -3);
        } else if (stateKey === "leech") {
          matchedToken = note.cards.some((c) => c.lapses >= 4);
        } else {
          matchedToken = searchCorpus.includes(lower);
        }
      } else {
        const colonIdx = lower.indexOf(":");
        if (colonIdx > 0 && !lower.includes("::")) {
          const prefix = lower.slice(0, colonIdx);
          const targetVal = lower.slice(colonIdx + 1);
          if (targetVal.length > 0 && knownFieldPrefixes.has(prefix)) {
            const targetIndices: number[] = [];
            for (let i = 0; i < note.fieldNames.length; i++) {
              const fn = note.fieldNames[i].toLowerCase();
              if (fn === prefix || fn.replace(/\s+/g, "_") === prefix) {
                targetIndices.push(i);
              }
            }
            if (targetIndices.length === 0) {
              if (prefix === "front" && fields.length > 0) {
                targetIndices.push(0);
              } else if (prefix === "back" && fields.length > 1) {
                targetIndices.push(1);
              }
            }
            matchedToken = targetIndices.some((idx) => {
              const strippedVal = (strippedFields[idx] ?? "").toLowerCase();
              const rawVal = (fields[idx] ?? "").toLowerCase();
              return strippedVal.includes(targetVal) || rawVal.includes(targetVal);
            });
          } else {
            matchedToken = searchCorpus.includes(lower);
          }
        } else {
          matchedToken = searchCorpus.includes(lower);
        }
      }

      return negated ? !matchedToken : matchedToken;
    };

    const matched: InternalNoteRecord[] = [];
    for (const note of this.noteRecords) {
      if (allowedIds && !allowedIds.has(note.noteId)) continue;
      if (
        deckFilter &&
        !note.cards.some((c) => c.deckName === deckFilter) &&
        note.deckName !== deckFilter
      ) {
        continue;
      }
      if (notetypeFilter && note.notetypeName !== notetypeFilter) continue;
      if (quickFilter === "editable" && note.eligibility === "readonly") continue;
      if (quickFilter === "readonly" && note.eligibility !== "readonly") continue;
      if (quickFilter === "cloze" && note.eligibility !== "cloze") continue;
      if (quickFilter === "media" && !note.hasMedia) continue;
      if (quickFilter === "duplicates" && !note.isDuplicate) continue;

      if (tokens.length > 0) {
        const draftFields = draftMap?.get(note.noteId);
        const draftTags = tagDraftMap?.get(note.noteId);
        const view = getEffectiveNoteView(note, draftFields, draftTags);
        let allMatch = true;
        for (const token of tokens) {
          if (
            !matchesToken(
              note,
              view.tags,
              view.searchCorpus,
              view.fields,
              view.strippedFields,
              token
            )
          ) {
            allMatch = false;
            break;
          }
        }
        if (!allMatch) continue;
      }

      matched.push(note);
    }
    return matched;
  }

  search(params: SearchParams = {}): SearchResult {
    const rawPage = params.page ?? 0;
    const pageSize = Math.max(1, Math.min(200, Math.floor(params.pageSize ?? 50)));
    const draftMap = buildDraftMap(params.currentDrafts);
    const tagDraftMap = buildTagDraftMap(params.currentTagDrafts);

    const matchedNotes = this.filterNotes(params, draftMap, tagDraftMap);
    const sortBy = params.sortBy ?? "default";
    if (sortBy !== "default") {
      matchedNotes.sort((a, b) => {
        if (sortBy === "lapses-desc") {
          return b.totalLapses - a.totalLapses || b.totalReps - a.totalReps || a.noteId - b.noteId;
        }
        if (sortBy === "reps-desc") {
          return b.totalReps - a.totalReps || a.noteId - b.noteId;
        }
        if (sortBy === "edited-first") {
          const aEdited =
            (draftMap.get(a.noteId)?.size ?? 0) > 0 || tagDraftMap.has(a.noteId) ? 1 : 0;
          const bEdited =
            (draftMap.get(b.noteId)?.size ?? 0) > 0 || tagDraftMap.has(b.noteId) ? 1 : 0;
          if (aEdited !== bEdited) return bEdited - aEdited;
          return a.noteId - b.noteId;
        }
        const aFront = getEffectiveNoteView(a, draftMap.get(a.noteId), tagDraftMap.get(a.noteId)).previewFront;
        const bFront = getEffectiveNoteView(b, draftMap.get(b.noteId), tagDraftMap.get(b.noteId)).previewFront;
        const cmp = aFront.localeCompare(bFront);
        return sortBy === "front-desc" ? -cmp : cmp;
      });
    }

    const totalMatches = matchedNotes.length;
    if (!Number.isFinite(rawPage) || rawPage < 0) {
      return { totalMatches, page: rawPage, pageSize, items: [] };
    }
    const page = Math.floor(rawPage);
    const start = page * pageSize;
    if (start >= totalMatches) {
      return { totalMatches, page, pageSize, items: [] };
    }

    const items: NoteListItem[] = matchedNotes
      .slice(start, start + pageSize)
      .map((note) => {
        const view = getEffectiveNoteView(
          note,
          draftMap.get(note.noteId),
          tagDraftMap.get(note.noteId)
        );
        return {
          noteId: note.noteId,
          guid: note.guid,
          deckName: note.deckName,
          notetypeId: note.mid,
          notetypeName: note.notetypeName,
          eligibility: note.eligibility,
          ...(note.readonlyReason ? { readonlyReason: note.readonlyReason } : {}),
          previewFront: view.previewFront,
          previewBackOrText: view.previewBackOrText,
          tags: [...view.tags],
          hasReviewedCard: note.hasReviewedCard,
          hasMedia: note.hasMedia,
          isDuplicate: note.isDuplicate,
        };
      });

    return {
      totalMatches,
      page,
      pageSize,
      items,
    };
  }

  previewBulkReplace(params: BulkReplaceRequest): BulkReplacePreviewResult {
    const emptyResult = (error: string): BulkReplacePreviewResult => ({
      valid: false,
      error,
      matchedNotesCount: 0,
      matchedFieldsCount: 0,
      skippedReadonlyCount: 0,
      validationErrors: [],
      sampleDiffs: [],
      proposedEdits: [],
    });

    if (!params.find) {
      return emptyResult("Enter text or a pattern to find.");
    }

    let matcher: RegExp;
    const flags = params.matchCase ? "g" : "gi";
    try {
      if (params.useRegex) {
        matcher = new RegExp(params.find, flags);
      } else {
        const escaped = params.find.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const pattern = params.wholeWord ? `\\b${escaped}\\b` : escaped;
        matcher = new RegExp(pattern, flags);
      }
    } catch (err) {
      return emptyResult(
        err instanceof Error ? `Invalid regular expression: ${err.message}` : "Invalid pattern."
      );
    }

    if (matcher.test("")) {
      return emptyResult("Pattern must not match empty text.");
    }

    const draftMap = buildDraftMap(params.currentDrafts);
    const candidates =
      params.scope === "filtered"
        ? this.filterNotes(
            {
              query: params.query,
              deckFilter: params.deckFilter,
              notetypeFilter: params.notetypeFilter,
              quickFilter: params.quickFilter,
              onlyNoteIds: params.onlyNoteIds,
            },
            draftMap
          )
        : this.noteRecords;

    const proposedEdits: BatchNoteEdit[] = [];
    const revertedTargets: { noteId: number; fieldIndex: number }[] = [];
    const proposedKeys = new Set<string>();
    const touchedNoteIds = new Set<number>();
    let skippedReadonlyCount = 0;

    for (const note of candidates) {
      const targetIndices = note.fields
        .map((_, idx) => idx)
        .filter((idx) => {
          if (params.fieldTarget === "front") return idx === 0;
          if (params.fieldTarget === "back") return idx >= 1;
          return true;
        });

      if (note.eligibility === "readonly") {
        const anyMatch = targetIndices.some((idx) => {
          matcher.lastIndex = 0;
          return matcher.test(note.fields[idx] ?? "");
        });
        if (anyMatch) skippedReadonlyCount++;
        continue;
      }

      for (const idx of targetIndices) {
        const currentValue =
          draftMap.get(note.noteId)?.get(idx) ?? note.fields[idx] ?? "";
        matcher.lastIndex = 0;
        if (!matcher.test(currentValue)) continue;

        if (!note.editableFieldIndices.has(idx) || note.lockedFieldIndices.has(idx)) {
          skippedReadonlyCount++;
          continue;
        }

        matcher.lastIndex = 0;
        const nextValue = params.useRegex
          ? currentValue.replace(matcher, params.replace)
          : currentValue.replace(matcher, () => params.replace);

        if (nextValue !== currentValue) {
          proposedEdits.push({
            noteId: note.noteId,
            fieldIndex: idx,
            newValue: nextValue,
          });
          if (nextValue === (note.fields[idx] ?? "")) {
            revertedTargets.push({ noteId: note.noteId, fieldIndex: idx });
          }
          proposedKeys.add(`${note.noteId}:${idx}`);
          touchedNoteIds.add(note.noteId);
        }
      }
    }

    if (proposedEdits.length === 0) {
      return {
        valid: true,
        matchedNotesCount: 0,
        matchedFieldsCount: 0,
        skippedReadonlyCount,
        validationErrors: [],
        sampleDiffs: [],
        proposedEdits: [],
        revertedTargets: [],
      };
    }

    // Merge proposed edits over existing drafts and validate the combined batch.
    const mergedMap = new Map<string, BatchNoteEdit>();
    for (const draft of params.currentDrafts ?? []) {
      if (draft.fieldIndex === undefined) continue;
      mergedMap.set(`${draft.noteId}:${draft.fieldIndex}`, draft);
    }
    for (const edit of proposedEdits) {
      mergedMap.set(`${edit.noteId}:${edit.fieldIndex}`, edit);
    }

    const validation = this.validateBatch(Array.from(mergedMap.values()));
    const relevantErrors = validation.fieldErrors.filter((err) =>
      err.fieldIndex !== undefined
        ? proposedKeys.has(`${err.noteId}:${err.fieldIndex}`)
        : touchedNoteIds.has(err.noteId)
    );
    const sampleDiffs = validation.diffs
      .filter((d) => d.changed && proposedKeys.has(`${d.noteId}:${d.fieldIndex}`))
      .slice(0, 12);

    return {
      valid: validation.valid,
      matchedNotesCount: touchedNoteIds.size,
      matchedFieldsCount: proposedEdits.length,
      skippedReadonlyCount,
      validationErrors: relevantErrors.length > 0 ? relevantErrors : validation.fieldErrors,
      sampleDiffs,
      proposedEdits,
      revertedTargets,
    };
  }

  previewBulkTags(params: BulkTagRequest): BulkTagPreviewResult {
    const fail = (error: string): BulkTagPreviewResult => ({
      valid: false,
      error,
      matchedNotesCount: 0,
      proposedEdits: [],
      sampleDiffs: [],
    });

    const tagCheck = validateAndNormalizeTags([params.tag]);
    if (!tagCheck.valid) return fail(tagCheck.error);
    if (tagCheck.tags.length === 0) {
      return fail("Enter a tag name.");
    }
    const targetTag = tagCheck.tags[0];
    const targetLower = targetTag.toLowerCase();

    let replacementTag = "";
    if (params.action === "rename") {
      const newCheck = validateAndNormalizeTags([params.newTag ?? ""]);
      if (!newCheck.valid) return fail(newCheck.error);
      if (newCheck.tags.length === 0) {
        return fail("Enter the new tag name to rename to.");
      }
      replacementTag = newCheck.tags[0];
      if (replacementTag.toLowerCase() === targetLower && replacementTag === targetTag) {
        return fail("New tag name matches the existing tag.");
      }
    }

    const draftMap = buildDraftMap(params.currentDrafts);
    const tagDraftMap = buildTagDraftMap(params.currentTagDrafts);
    const candidates =
      params.scope === "filtered"
        ? this.filterNotes(
            {
              query: params.query,
              deckFilter: params.deckFilter,
              notetypeFilter: params.notetypeFilter,
              quickFilter: params.quickFilter,
              onlyNoteIds: params.onlyNoteIds,
            },
            draftMap,
            tagDraftMap
          )
        : this.noteRecords;

    const proposedEdits: BatchTagEdit[] = [];
    const sampleDiffs: TagDiffSummary[] = [];

    for (const note of candidates) {
      const currentTags = tagDraftMap.get(note.noteId) ?? note.tags;
      let nextTags: string[] | null = null;

      if (params.action === "add") {
        if (!currentTags.some((t) => t.toLowerCase() === targetLower)) {
          nextTags = [...currentTags, targetTag];
        }
      } else if (params.action === "remove") {
        const filtered = currentTags.filter((t) => t.toLowerCase() !== targetLower);
        if (filtered.length !== currentTags.length) {
          nextTags = filtered;
        }
      } else if (params.action === "rename") {
        if (currentTags.some((t) => t.toLowerCase() === targetLower)) {
          const mapped = currentTags.map((t) =>
            t.toLowerCase() === targetLower ? replacementTag : t
          );
          const norm = validateAndNormalizeTags(mapped);
          if (norm.valid) {
            nextTags = norm.tags;
          }
        }
      }

      if (!nextTags) continue;
      proposedEdits.push({ noteId: note.noteId, tags: nextTags });

      if (sampleDiffs.length < 12) {
        const beforeSet = new Set(note.tags);
        const afterSet = new Set(nextTags);
        const added = nextTags.filter((t) => !beforeSet.has(t));
        const removed = note.tags.filter((t) => !afterSet.has(t));
        sampleDiffs.push({
          noteId: note.noteId,
          guid: note.guid,
          notetypeName: note.notetypeName,
          deckName: note.deckName,
          beforeTags: [...note.tags],
          afterTags: nextTags,
          added,
          removed,
          changed: added.length > 0 || removed.length > 0,
        });
      }
    }

    return {
      valid: true,
      matchedNotesCount: proposedEdits.length,
      proposedEdits,
      sampleDiffs,
    };
  }

  getNote(noteId: number): NoteDetail {
    const note = this.noteById.get(noteId);
    if (!note) {
      throw new EngineError("INVALID_EDIT", `Note ${noteId} was not found in the collection.`);
    }

    const fields: NoteFieldDetail[] = note.fields.map((value, index) => {
      const mediaNames = extractFieldMediaRefs(value);
      const soundRefs: NoteSoundRef[] = extractFieldSoundRefs(value).map((fileName) => ({
        fileName,
        available: this.mediaIndex.has(fileName.normalize("NFC")),
      }));
      const imageRefs: NoteSoundRef[] = extractFieldImageRefs(value).map((fileName) => ({
        fileName,
        available: this.mediaIndex.has(fileName.normalize("NFC")),
      }));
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
        soundRefs,
        imageRefs,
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

  getMedia(fileName: string): MediaFileResult | null {
    const normalized = fileName.normalize("NFC");
    const entry = this.mediaIndex.get(normalized);
    if (!entry) return null;

    const mimeType = guessMediaMimeType(fileName);
    const cached = this.mediaCache.get(normalized);
    if (cached) {
      this.mediaCache.delete(normalized);
      this.mediaCache.set(normalized, cached);
      return {
        fileName,
        mimeType,
        bytes: cached.slice(),
      };
    }

    if (this.sourceBytes.byteLength === 0) {
      throw new EngineError(
        "INTERNAL_ERROR",
        "Source archive bytes were not retained for this session."
      );
    }

    const zipEntry = this.zipIndex.entries.get(entry.zipKey);
    if (!zipEntry) return null;
    const raw = extractZipEntry(
      this.sourceBytes,
      zipEntry,
      PACKAGE_LIMITS.maxMediaFileBytes
    );

    const bytes = entry.isZstd
      ? decompressZstdToBytes(raw, PACKAGE_LIMITS.maxMediaFileBytes, fileName)
      : raw.slice();

    if (bytes.byteLength <= ApkgSession.MAX_MEDIA_CACHE_BYTES) {
      while (
        this.mediaCache.size >= ApkgSession.MAX_MEDIA_CACHE_ENTRIES ||
        this.mediaCacheBytes + bytes.byteLength > ApkgSession.MAX_MEDIA_CACHE_BYTES
      ) {
        const oldestKey = this.mediaCache.keys().next().value;
        if (oldestKey === undefined) break;
        const oldestBytes = this.mediaCache.get(oldestKey);
        this.mediaCache.delete(oldestKey);
        if (oldestBytes) {
          this.mediaCacheBytes -= oldestBytes.byteLength;
        }
      }
      this.mediaCache.set(normalized, bytes.slice());
      this.mediaCacheBytes += bytes.byteLength;
    }

    return {
      fileName,
      mimeType,
      bytes,
    };
  }

  validateBatch(
    edits: readonly BatchNoteEdit[],
    tagEdits: readonly BatchTagEdit[] = []
  ): BatchValidationResult {
    if (edits.length === 0 && tagEdits.length === 0) {
      return { valid: true, fieldErrors: [], diffs: [], tagDiffs: [] };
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
        const reverseCardDependsOnBack =
          note.cardOrds.includes(1) &&
          (note.eligibility === "basic-reversed" ||
            (note.eligibility === "basic-optional-reversed" &&
              !fieldIsEmpty(afterFields[2] ?? "")));
        if (
          reverseCardDependsOnBack &&
          fieldMap.has(1) &&
          fieldIsEmpty(afterFields[1] ?? "")
        ) {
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
      } else if (note.eligibility === "custom") {
        if (
          fieldMap.has(0) &&
          !fieldIsEmpty(note.fields[0] ?? "") &&
          fieldIsEmpty(afterFields[0] ?? "")
        ) {
          fieldErrors.push({
            noteId,
            fieldIndex: 0,
            fieldName: note.fieldNames[0] ?? "Field 1",
            message: `${note.fieldNames[0] ?? "Field 1"} cannot be blank.`,
          });
        }
        const topologyErr = validateCustomNoteTopology(
          note.templates,
          note.fieldNames,
          note.fields,
          afterFields,
          note.cardOrds
        );
        if (topologyErr) {
          const firstIdx = Array.from(fieldMap.keys())[0] ?? 0;
          fieldErrors.push({
            noteId,
            fieldIndex: firstIdx,
            fieldName: note.fieldNames[firstIdx] ?? `Field ${firstIdx + 1}`,
            message: topologyErr,
          });
        }
      }
    }

    // Tag edit validation
    const seenTagNotes = new Set<number>();
    const tagDiffs: TagDiffSummary[] = [];
    for (const tEdit of tagEdits) {
      const note = Number.isInteger(tEdit.noteId)
        ? this.noteById.get(tEdit.noteId)
        : undefined;
      if (!note) {
        fieldErrors.push({
          noteId: tEdit.noteId,
          fieldName: "Tags",
          message: `Note ${tEdit.noteId} was not found in the collection.`,
        });
        continue;
      }
      if (seenTagNotes.has(tEdit.noteId)) {
        fieldErrors.push({
          noteId: tEdit.noteId,
          fieldName: "Tags",
          message: `Duplicate tag edit target for note ${tEdit.noteId}.`,
        });
        continue;
      }
      seenTagNotes.add(tEdit.noteId);
      const norm = validateAndNormalizeTags(tEdit.tags);
      if (!norm.valid) {
        fieldErrors.push({
          noteId: tEdit.noteId,
          fieldName: "Tags",
          message: norm.error,
        });
        continue;
      }
      const beforeSet = new Set(note.tags);
      const afterSet = new Set(norm.tags);
      const added = norm.tags.filter((t) => !beforeSet.has(t));
      const removed = note.tags.filter((t) => !afterSet.has(t));
      const changed =
        added.length > 0 ||
        removed.length > 0 ||
        norm.tags.length !== note.tags.length ||
        norm.tags.some((t, i) => t !== note.tags[i]);

      tagDiffs.push({
        noteId: note.noteId,
        guid: note.guid,
        notetypeName: note.notetypeName,
        deckName: note.deckName,
        beforeTags: [...note.tags],
        afterTags: norm.tags,
        added,
        removed,
        changed,
      });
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
      tagDiffs,
    };
  }

  async exportNoop(): Promise<ExportResult> {
    if (this.sourceBytes.byteLength === 0) {
      throw new EngineError(
        "INTERNAL_ERROR",
        "Source archive bytes were not retained for this session."
      );
    }
    return {
      bytes: this.sourceBytes.slice(),
      fileName: buildOutputFileName(this.fileName, "noop"),
      format: this.format,
      mode: "noop",
      editedNoteCount: 0,
      diffs: [],
      tagDiffs: [],
    };
  }

  private prepareTableData(
    options: TableExportOptions,
    maxRows?: number
  ): {
    rowCount: number;
    columnNames: string[];
    allColumnNames: string[];
    rows: string[][];
    metaIndices: { deckCol?: number; notetypeCol?: number; tagsCol?: number };
  } {
    const filtered = this.filterNotes({
      query: options.query,
      deckFilter: options.deckFilter,
      notetypeFilter: options.notetypeFilter,
    });

    const columnMode =
      options.columnMode ?? (options.format === "json" ? "union" : "positional");
    const formatCell = (raw: string) =>
      options.stripHtml
        ? stripHtmlPreservingMediaFilenames(raw).replace(/\s+/g, " ").trim()
        : raw;

    let baseFieldColumns: string[] = [];
    let unionFieldMode = false;

    if (columnMode === "union" && filtered.length > 0) {
      const seen = new Set<string>();
      for (const note of filtered) {
        for (let i = 0; i < note.fields.length; i++) {
          const fname = note.fieldNames[i] ?? `Field ${i + 1}`;
          if (!seen.has(fname)) {
            seen.add(fname);
            baseFieldColumns.push(fname);
          }
        }
      }
      unionFieldMode = true;
    } else {
      let maxFields = 1;
      for (const note of filtered) {
        if (note.fields.length > maxFields) {
          maxFields = note.fields.length;
        }
      }
      let fieldColumns: string[] | null = null;
      if (filtered.length > 0) {
        const firstNames = filtered[0].fieldNames;
        const allSameFieldNames = filtered.every(
          (n) =>
            n.fieldNames.length === firstNames.length &&
            n.fieldNames.every((name, idx) => name === firstNames[idx])
        );
        if (allSameFieldNames && firstNames.length > 0) {
          fieldColumns = [...firstNames];
          maxFields = firstNames.length;
        }
      } else if (options.notetypeFilter?.trim()) {
        const nt = this.inspection.notetypes.find(
          (n) => n.name === options.notetypeFilter?.trim()
        );
        if (nt && nt.fieldNames.length > 0) {
          fieldColumns = [...nt.fieldNames];
          maxFields = nt.fieldNames.length;
        }
      }
      baseFieldColumns =
        fieldColumns ?? Array.from({ length: maxFields }, (_, i) => `Field ${i + 1}`);
    }

    const allColumnNames: string[] = [...baseFieldColumns];
    if (options.includeDeck) allColumnNames.push("Deck");
    if (options.includeNotetype) allColumnNames.push("Note Type");
    if (options.includeTags) allColumnNames.push("Tags");
    if (options.includeStudyState) allColumnNames.push("Study State");

    const selectedSet =
      options.selectedColumns && options.selectedColumns.length > 0
        ? new Set(options.selectedColumns)
        : null;
    const keptColIndices: number[] = [];
    for (let i = 0; i < allColumnNames.length; i++) {
      if (!selectedSet || selectedSet.has(allColumnNames[i])) {
        keptColIndices.push(i);
      }
    }
    const activeColIndices =
      keptColIndices.length > 0
        ? keptColIndices
        : allColumnNames.map((_, i) => i);
    const columnNames = activeColIndices.map((idx) => allColumnNames[idx]);

    const metaIndices: { deckCol?: number; notetypeCol?: number; tagsCol?: number } = {};
    columnNames.forEach((name, idx) => {
      if (name === "Deck") metaIndices.deckCol = idx + 1;
      else if (name === "Note Type") metaIndices.notetypeCol = idx + 1;
      else if (name === "Tags") metaIndices.tagsCol = idx + 1;
    });

    const targetNotes = maxRows !== undefined ? filtered.slice(0, maxRows) : filtered;
    const rows: string[][] = targetNotes.map((note) => {
      const fullRow: string[] = [];
      if (unionFieldMode) {
        const valueByFieldName = new Map<string, string>();
        for (let i = 0; i < note.fields.length; i++) {
          const fname = note.fieldNames[i] ?? `Field ${i + 1}`;
          if (!valueByFieldName.has(fname)) {
            valueByFieldName.set(fname, formatCell(note.fields[i] ?? ""));
          }
        }
        for (const col of baseFieldColumns) {
          fullRow.push(valueByFieldName.get(col) ?? "");
        }
      } else {
        for (let i = 0; i < baseFieldColumns.length; i++) {
          fullRow.push(formatCell(note.fields[i] ?? ""));
        }
      }
      if (options.includeDeck) fullRow.push(note.deckName);
      if (options.includeNotetype) fullRow.push(note.notetypeName);
      if (options.includeTags) fullRow.push(note.tags.join(" "));
      if (options.includeStudyState) fullRow.push(summarizeNoteStudyState(note.cards));
      return activeColIndices.map((idx) => fullRow[idx] ?? "");
    });

    return {
      rowCount: filtered.length,
      columnNames,
      allColumnNames,
      rows,
      metaIndices,
    };
  }

  previewTable(options: TableExportOptions): TablePreviewResult {
    const prepared = this.prepareTableData(options, 10);
    return {
      rowCount: prepared.rowCount,
      columnNames: prepared.columnNames,
      allColumnNames: prepared.allColumnNames,
      previewRows: prepared.rows,
    };
  }

  exportTable(options: TableExportOptions): TableExportResult {
    const prepared = this.prepareTableData(options);
    const formatted = serializeTableOutput(
      options.format,
      prepared.columnNames,
      prepared.rows,
      options.utf8Bom,
      options.ankiImportHeaders
        ? {
            html: !options.stripHtml,
            ...prepared.metaIndices,
          }
        : undefined
    );
    return {
      bytes: formatted.bytes,
      fileName: buildTableOutputFileName(this.fileName, options.format),
      mimeType: formatted.mimeType,
      rowCount: prepared.rowCount,
      columnNames: prepared.columnNames,
      allColumnNames: prepared.allColumnNames,
      previewRows: prepared.rows.slice(0, 10),
    };
  }

  async exportBatch(
    edits: readonly BatchNoteEdit[],
    tagEdits: readonly BatchTagEdit[] = [],
    onProgress?: ProgressCallback
  ): Promise<ExportResult> {
    if (this.sourceBytes.byteLength === 0) {
      throw new EngineError(
        "INTERNAL_ERROR",
        "Source archive bytes were not retained for this session."
      );
    }
    if (edits.length === 0 && tagEdits.length === 0) {
      return this.exportNoop();
    }

    onProgress?.("validating-db", 15, "Validating edits…");
    const validation = this.validateBatch(edits, tagEdits);
    if (!validation.valid) {
      throw new BatchEditError(
        validation.fieldErrors[0]?.message ?? "Batch edit validation failed.",
        validation.fieldErrors
      );
    }

    const changedFieldsByNote = new Map<number, Map<number, string>>();
    for (const diff of validation.diffs) {
      if (!diff.changed) continue;
      let map = changedFieldsByNote.get(diff.noteId);
      if (!map) {
        map = new Map();
        changedFieldsByNote.set(diff.noteId, map);
      }
      map.set(diff.fieldIndex, diff.afterValue);
    }

    const changedTagsByNote = new Map<number, string[]>();
    for (const tDiff of validation.tagDiffs) {
      if (!tDiff.changed) continue;
      changedTagsByNote.set(tDiff.noteId, tDiff.afterTags);
    }

    const touchedIds = new Set<number>([
      ...changedFieldsByNote.keys(),
      ...changedTagsByNote.keys(),
    ]);

    if (touchedIds.size === 0) {
      return {
        bytes: this.sourceBytes.slice(),
        fileName: buildOutputFileName(this.fileName, "noop"),
        format: this.format,
        mode: "noop",
        editedNoteCount: 0,
        diffs: validation.diffs,
        tagDiffs: validation.tagDiffs,
      };
    }

    const bytes = await this.writeFormatPreservingEdits(
      changedFieldsByNote,
      changedTagsByNote,
      onProgress
    );
    return {
      bytes,
      fileName: buildOutputFileName(this.fileName, "edited"),
      format: this.format,
      mode: "edit",
      editedNoteCount: touchedIds.size,
      diffs: validation.diffs,
      tagDiffs: validation.tagDiffs,
    };
  }

  async exportPrunedMedia(namesToRemove?: readonly string[]): Promise<PruneMediaResult> {
    if (this.sourceBytes.byteLength === 0) {
      throw new EngineError(
        "INTERNAL_ERROR",
        "Source archive bytes were not retained for this session."
      );
    }

    const targets = namesToRemove ?? this.inspection.unusedMediaNames;
    const removeSet = new Set(targets.map((n) => n.normalize("NFC")));
    const surviving: {
      normalizedName: string;
      entry: MediaZipEntry;
      newKey: string;
    }[] = [];
    const removals = new Set<string>();
    const renames = new Map<string, string>();
    let savedBytes = 0;

    // Preserve deterministic original numeric order for surviving media entries
    const orderedEntries = Array.from(this.mediaIndex.entries()).sort((a, b) => {
      const na = Number(a[1].zipKey);
      const nb = Number(b[1].zipKey);
      if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
      return a[1].zipKey.localeCompare(b[1].zipKey);
    });

    for (const [normalizedName, entry] of orderedEntries) {
      if (removeSet.has(normalizedName)) {
        removals.add(entry.zipKey);
        savedBytes += entry.byteLength;
      } else {
        const newKey = String(surviving.length);
        surviving.push({ normalizedName, entry, newKey });
        if (newKey !== entry.zipKey) {
          renames.set(entry.zipKey, newKey);
        }
      }
    }

    if (removals.size === 0) {
      return {
        bytes: this.sourceBytes.slice(),
        fileName: buildOutputFileName(this.fileName, "pruned"),
        format: this.format,
        removedCount: 0,
        savedBytes: 0,
        remainingMediaCount: surviving.length,
      };
    }

    let nextMediaIndexBytes: Uint8Array;
    if (this.format === "anki21b") {
      const nextProtoEntries: DecodedMediaEntry[] = surviving.map(({ entry }) => ({
        name: entry.protoEntry?.name ?? "",
        ...(entry.protoEntry?.size !== undefined ? { size: entry.protoEntry.size } : {}),
        ...(entry.protoEntry?.sha1 ? { sha1: entry.protoEntry.sha1 } : {}),
      }));
      nextMediaIndexBytes = zstdRawFrame(encodeMediaEntries(nextProtoEntries));
    } else {
      const legacyMap: Record<string, string> = {};
      for (const { entry, newKey } of surviving) {
        legacyMap[newKey] = entry.originalName;
      }
      nextMediaIndexBytes = new TextEncoder().encode(JSON.stringify(legacyMap));
    }

    const replacements = new Map<string, ZipPatchReplacement>([
      ["media", { data: nextMediaIndexBytes, level: 6 }],
    ]);
    const outBytes = patchZipArchive(
      this.sourceBytes,
      this.zipIndex,
      replacements,
      removals,
      renames
    );

    return {
      bytes: outBytes,
      fileName: buildOutputFileName(this.fileName, "pruned"),
      format: this.format,
      removedCount: removals.size,
      savedBytes,
      remainingMediaCount: surviving.length,
    };
  }

  private async writeFormatPreservingEdits(
    changedByNote: Map<number, Map<number, string>>,
    changedTagsByNote: Map<number, string[]>,
    onProgress?: ProgressCallback
  ): Promise<Uint8Array> {
    onProgress?.("writing-db", 40, "Updating database records…");
    const collectionZipEntry = this.zipIndex.entries.get(this.member)!;
    const collectionEntryBytes = extractZipEntry(
      this.sourceBytes,
      collectionZipEntry,
      PACKAGE_LIMITS.maxCollectionBytes
    );
    const rawDbBytes =
      this.format === "anki21b"
        ? decompressZstdToBytes(
            collectionEntryBytes,
            PACKAGE_LIMITS.maxCollectionBytes,
            "collection.anki21b"
          )
        : collectionEntryBytes;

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
      const sortedNoteIds = Array.from(
        new Set<number>([...changedByNote.keys(), ...changedTagsByNote.keys()])
      ).sort((a, b) => a - b);

      // Precompute async SHA-1 checksums outside SQLite transaction
      const updates: {
        note: InternalNoteRecord;
        editedFlds: string;
        editedTags: string;
        nextSfld: string | null;
        nextCsum: number | null;
        nextMod: number;
      }[] = [];

      for (const noteId of sortedNoteIds) {
        const note = this.noteById.get(noteId)!;
        const fieldMap = changedByNote.get(noteId);
        let editedFlds = note.rawFlds;
        let nextSfld: string | null = null;
        let nextCsum: number | null = null;

        if (fieldMap && fieldMap.size > 0) {
          const afterFields = [...note.fields];
          for (const [idx, val] of fieldMap) {
            afterFields[idx] = val;
          }
          editedFlds = afterFields.join("\x1f");
          const sortIdx = note.sortFieldIndex;
          const sortChanged =
            (afterFields[sortIdx] ?? "") !== (note.fields[sortIdx] ?? "");
          nextSfld = sortChanged
            ? stripHtmlPreservingMediaFilenames(afterFields[sortIdx] ?? "")
            : null;
          const field0Changed = (afterFields[0] ?? "") !== (note.fields[0] ?? "");
          nextCsum = field0Changed
            ? await fieldChecksum(
                stripHtmlPreservingMediaFilenames(afterFields[0] ?? "")
              )
            : null;
        }

        const nextTagsArr = changedTagsByNote.get(noteId);
        const editedTags = nextTagsArr ? formatAnkiTagsColumn(nextTagsArr) : note.rawTags;
        const nextMod = Math.max(note.mod + 1, nowSecs);

        updates.push({
          note,
          editedFlds,
          editedTags,
          nextSfld,
          nextCsum,
          nextMod,
        });
      }

      db.run("BEGIN");
      try {
        for (const u of updates) {
          db.run(
            `UPDATE notes
             SET flds = ?,
                 tags = ?,
                 sfld = coalesce(?, sfld),
                 csum = coalesce(?, csum),
                 mod = max(mod + 1, ?),
                 usn = -1
             WHERE id = ? AND guid = ? AND mid = ? AND flds = ? AND tags = ?`,
            [
              u.editedFlds,
              u.editedTags,
              u.nextSfld,
              u.nextCsum,
              u.nextMod,
              u.note.noteId,
              u.note.guid,
              u.note.mid,
              u.note.rawFlds,
              u.note.rawTags,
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

    onProgress?.("packaging", 75, "Packaging updated .apkg…");
    const replacementData =
      this.format === "anki21b" ? zstdRawFrame(exportedDb) : exportedDb;
    const replacements = new Map<string, ZipPatchReplacement>([
      [this.member, { data: replacementData, level: 6 }],
    ]);
    const out = patchZipArchive(this.sourceBytes, this.zipIndex, replacements);
    onProgress?.("done", 100, "Export ready.");
    return out;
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
    const referencedFieldMedia = new Set<string>();
    const tagCounts = new Map<string, number>();
    let editableNoteCount = 0;
    let readonlyNoteCount = 0;

    for (const row of data.notes) {
      const fields = row.flds.split("\x1f");
      let noteHasMedia = false;
      const strippedFields: string[] = new Array(fields.length);
      for (let i = 0; i < fields.length; i++) {
        const f = fields[i];
        const refs = extractFieldMediaRefs(f);
        if (refs.length > 0) {
          noteHasMedia = true;
          for (const ref of refs) {
            referencedFieldMedia.add(ref);
          }
        }
        strippedFields[i] = stripHtmlPreservingMediaFilenames(f).replace(/\s+/g, " ").trim();
      }

      const rawCards = [...(cardsByNoteId.get(row.id) ?? [])].sort(
        (a, b) => a.ord - b.ord
      );
      const cardOrds = rawCards.map((c) => c.ord);
      let totalReps = 0;
      let totalLapses = 0;
      const cards: NoteCardSummary[] = rawCards.map((c) => {
        totalReps += c.reps;
        totalLapses += c.lapses;
        return {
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
        };
      });
      const hasReviewedCard = cards.some((c) => c.hasReviewed);
      const deckName = cards[0]?.deckName ?? deckNames[0] ?? "Default";
      const tags = row.tags.trim() ? row.tags.trim().split(/\s+/) : [];
      for (const t of tags) {
        tagCounts.set(t, (tagCounts.get(t) ?? 0) + 1);
      }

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
      let templates: NotetypeTemplateInfo[] = [];

      if (!ntCls) {
        readonlyReason = "Note references an unknown note type.";
      } else {
        notetypeName = ntCls.name;
        fieldNames = ntCls.fieldNames;
        templates = ntCls.templates;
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

      const previewFront = strippedFields[0] || fields[0] || "";
      const previewBackOrText =
        eligibility === "cloze"
          ? strippedFields[1] || fields[0] || ""
          : strippedFields[1] || fields[1] || strippedFields[0] || "";

      const searchCorpus = buildSearchCorpus(
        fields,
        strippedFields,
        tags,
        notetypeName,
        deckName
      );

      const record: InternalNoteRecord = {
        noteId: row.id,
        guid: row.guid,
        mid: row.mid,
        mod: row.mod,
        usn: row.usn,
        tags,
        rawTags: row.tags,
        fields,
        strippedFields,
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
        templates,
        cards,
        cardOrds,
        totalReps,
        totalLapses,
        hasReviewedCard,
        hasMedia: noteHasMedia,
        isDuplicate: false,
        previewFront,
        previewBackOrText,
        searchCorpus,
      };
      this.noteRecords.push(record);
      this.noteById.set(record.noteId, record);
    }

    // Duplicate detection by normalized non-empty sort field (reusing precomputed stripped text)
    const dupBuckets = new Map<string, { displayText: string; noteIds: number[] }>();
    for (const record of this.noteRecords) {
      const sortRaw = record.fields[record.sortFieldIndex] ?? "";
      const plain =
        record.sortFieldIndex === 0
          ? record.previewFront
          : stripHtmlPreservingMediaFilenames(sortRaw).replace(/\s+/g, " ").trim();
      if (!plain) continue;
      const key = plain.toLowerCase();
      let bucket = dupBuckets.get(key);
      if (!bucket) {
        bucket = { displayText: plain, noteIds: [] };
        dupBuckets.set(key, bucket);
      }
      bucket.noteIds.push(record.noteId);
    }

    const duplicateGroups: DuplicateGroup[] = [];
    let duplicateNoteCount = 0;
    for (const [key, bucket] of dupBuckets) {
      if (bucket.noteIds.length < 2) continue;
      duplicateGroups.push({
        key,
        displayText: bucket.displayText,
        noteIds: bucket.noteIds,
        count: bucket.noteIds.length,
      });
      duplicateNoteCount += bucket.noteIds.length;
      for (const id of bucket.noteIds) {
        const rec = this.noteById.get(id);
        if (rec) rec.isDuplicate = true;
      }
    }
    duplicateGroups.sort((a, b) => b.count - a.count || a.displayText.localeCompare(b.displayText));

    const decks: DeckSummary[] = data.decks.map((d) => ({
      id: d.id,
      name: d.name.replace(/\x1f/g, "::"),
      noteCount: deckNoteIds.get(d.id)?.size ?? 0,
      cardCount: deckCardCounts.get(d.id) ?? 0,
    }));

    const templateStrings: string[] = [];
    let hasDynamicTemplateScripts = false;
    const notetypes: NotetypeSummary[] = data.notetypes.map((nt) => {
      const cls = ntClassificationById.get(nt.id)!;
      for (const t of cls.templates) {
        templateStrings.push(t.qFormat, t.aFormat);
        if (/<script\b/i.test(t.qFormat) || /<script\b/i.test(t.aFormat)) {
          hasDynamicTemplateScripts = true;
        }
      }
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

    const normalizedAvailableMedia = new Set<string>();
    for (const name of mediaNames) {
      normalizedAvailableMedia.add(name.normalize("NFC"));
    }
    const missingMediaNames: string[] = [];
    let availableMediaCount = 0;
    for (const ref of referencedFieldMedia) {
      if (normalizedAvailableMedia.has(ref)) {
        availableMediaCount++;
      } else {
        missingMediaNames.push(ref);
      }
    }
    missingMediaNames.sort();

    const templateRefs = inspectMediaReferences(templateStrings, mediaNames);
    const allReferencedSet = new Set<string>([
      ...referencedFieldMedia,
      ...templateRefs.referencedSet,
    ]);

    const unusedMediaNames = mediaNames
      .filter((name) => !allReferencedSet.has(name.normalize("NFC")))
      .sort();

    let unusedMediaTotalBytes = 0;
    for (const name of unusedMediaNames) {
      unusedMediaTotalBytes += this.mediaIndex.get(name.normalize("NFC"))?.byteLength ?? 0;
    }

    const largestMediaFiles: MediaFileSizeItem[] = Array.from(this.mediaIndex.entries())
      .map(([name, meta]) => ({
        name,
        bytes: meta.byteLength,
        referenced: allReferencedSet.has(name),
      }))
      .sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name))
      .slice(0, 10);

    const cardStates: CardStateBreakdown = {
      newCount: 0,
      learningCount: 0,
      reviewCount: 0,
      suspendedCount: 0,
      buriedCount: 0,
    };
    for (const c of data.cards) {
      if (c.queue === -1) {
        cardStates.suspendedCount++;
      } else if (c.queue === -2 || c.queue === -3) {
        cardStates.buriedCount++;
      } else if (c.type === 0) {
        cardStates.newCount++;
      } else if (c.type === 2) {
        cardStates.reviewCount++;
      } else {
        cardStates.learningCount++;
      }
    }

    const hasScheduling =
      data.revlog.length > 0 ||
      data.cards.some((c) => c.type !== 0 || c.reps > 0);

    const allTags: TagCountItem[] = Array.from(tagCounts.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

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
      mediaRefs: {
        referencedCount: referencedFieldMedia.size,
        availableCount: availableMediaCount,
        missingNames: missingMediaNames,
      },
      missingMediaNames: [...missingMediaNames],
      unusedMediaNames,
      unusedMediaTotalBytes,
      hasDynamicTemplateScripts,
      largestMediaFiles,
      cardStates,
      duplicateGroups,
      duplicateNoteCount,
      editableNoteCount,
      readonlyNoteCount,
      allTags,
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

function buildOutputFileName(
  inputName: string,
  suffix: "edited" | "noop" | "pruned"
): string {
  const base = inputName.replace(/\.apkg$/i, "") || "deck";
  return `${base}.${suffix}.apkg`;
}

function guessMediaMimeType(fileName: string): string {
  const ext = fileName.split(".").pop()?.toLowerCase() ?? "";
  switch (ext) {
    case "mp3":
      return "audio/mpeg";
    case "ogg":
    case "oga":
    case "opus":
      return "audio/ogg";
    case "wav":
      return "audio/wav";
    case "m4a":
    case "aac":
      return "audio/mp4";
    case "flac":
      return "audio/flac";
    case "webm":
      return "audio/webm";
    case "png":
      return "image/png";
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "gif":
      return "image/gif";
    case "webp":
      return "image/webp";
    case "svg":
      return "image/svg+xml";
    default:
      return "application/octet-stream";
  }
}

function buildTableOutputFileName(inputName: string, format: TableExportFormat): string {
  const base = inputName.replace(/\.apkg$/i, "") || "deck";
  const ext = format === "markdown" ? "md" : format;
  return `${base}.${ext}`;
}

function summarizeNoteStudyState(cards: readonly NoteCardSummary[]): string {
  if (cards.length === 0) return "No cards";
  const allSuspended = cards.every((c) => c.queue === -1);
  if (allSuspended) {
    return cards.length === 1 ? "Suspended (1 card)" : `Suspended (${cards.length} cards)`;
  }
  const reviewedCount = cards.filter((c) => c.hasReviewed).length;
  if (reviewedCount > 0) {
    const totalReps = cards.reduce((sum, c) => sum + c.reps, 0);
    return totalReps > 0
      ? `Reviewed (${totalReps} reps, ${cards.length} ${cards.length === 1 ? "card" : "cards"})`
      : `Reviewed (${cards.length} ${cards.length === 1 ? "card" : "cards"})`;
  }
  return `New (${cards.length} ${cards.length === 1 ? "card" : "cards"})`;
}

function escapeCsvCell(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function sanitizeTsvCell(value: string): string {
  return value.replace(/[\t\r\n]+/g, " ");
}

function escapeMarkdownCell(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/\r?\n/g, "<br>");
}

function makeUniqueKeys(columnNames: readonly string[]): string[] {
  const counts = new Map<string, number>();
  return columnNames.map((rawName) => {
    const base = rawName || "Column";
    const seen = counts.get(base) ?? 0;
    counts.set(base, seen + 1);
    return seen === 0 ? base : `${base} (${seen + 1})`;
  });
}

function encodeTextBytes(text: string, withUtf8Bom: boolean): Uint8Array {
  const body = new TextEncoder().encode(text);
  if (!withUtf8Bom) return body;
  const out = new Uint8Array(3 + body.byteLength);
  out[0] = 0xef;
  out[1] = 0xbb;
  out[2] = 0xbf;
  out.set(body, 3);
  return out;
}

function serializeTableOutput(
  format: TableExportFormat,
  columnNames: readonly string[],
  rows: readonly string[][],
  utf8Bom: boolean,
  ankiHeaders?: {
    html: boolean;
    deckCol?: number;
    notetypeCol?: number;
    tagsCol?: number;
  }
): { bytes: Uint8Array; mimeType: string } {
  const buildAnkiHeaderLines = (sep: "comma" | "tab"): string[] => {
    if (!ankiHeaders) return [];
    const headerLines = [
      `#separator:${sep}`,
      `#html:${ankiHeaders.html ? "true" : "false"}`,
    ];
    if (ankiHeaders.notetypeCol) {
      headerLines.push(`#notetype column:${ankiHeaders.notetypeCol}`);
    }
    if (ankiHeaders.deckCol) {
      headerLines.push(`#deck column:${ankiHeaders.deckCol}`);
    }
    if (ankiHeaders.tagsCol) {
      headerLines.push(`#tags column:${ankiHeaders.tagsCol}`);
    }
    return headerLines;
  };

  if (format === "csv") {
    const headerComments = buildAnkiHeaderLines("comma");
    const lines = [
      ...headerComments,
      ...(ankiHeaders ? [] : [columnNames.map(escapeCsvCell).join(",")]),
      ...rows.map((row) => row.map(escapeCsvCell).join(",")),
    ];
    return {
      bytes: encodeTextBytes(lines.join("\r\n") + "\r\n", utf8Bom),
      mimeType: "text/csv;charset=utf-8",
    };
  }

  if (format === "tsv") {
    const headerComments = buildAnkiHeaderLines("tab");
    const lines = [
      ...headerComments,
      ...(ankiHeaders ? [] : [columnNames.map(sanitizeTsvCell).join("\t")]),
      ...rows.map((row) => row.map(sanitizeTsvCell).join("\t")),
    ];
    return {
      bytes: encodeTextBytes(lines.join("\n") + "\n", utf8Bom),
      mimeType: "text/tab-separated-values;charset=utf-8",
    };
  }

  if (format === "json") {
    const keys = makeUniqueKeys(columnNames);
    const objects = rows.map((row) => {
      const obj: Record<string, string> = {};
      for (let i = 0; i < keys.length; i++) {
        obj[keys[i]] = row[i] ?? "";
      }
      return obj;
    });
    return {
      bytes: encodeTextBytes(JSON.stringify(objects, null, 2) + "\n", false),
      mimeType: "application/json;charset=utf-8",
    };
  }

  const headerLine = `| ${columnNames.map(escapeMarkdownCell).join(" | ")} |`;
  const sepLine = `| ${columnNames.map(() => "---").join(" | ")} |`;
  const dataLines = rows.map((row) => `| ${row.map(escapeMarkdownCell).join(" | ")} |`);
  return {
    bytes: encodeTextBytes([headerLine, sepLine, ...dataLines].join("\n") + "\n", false),
    mimeType: "text/markdown;charset=utf-8",
  };
}
