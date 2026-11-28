import { unzipSync, zipSync } from "fflate";
import { Decompress } from "fzstd";
import { Collection, AnkipackError } from "ankipack";
import type { SqlJsStatic } from "sql.js";
import { PACKAGE_LIMITS } from "./limits.ts";
import {
  EngineError,
  type BackEditValidation,
  type BasicNoteSummary,
  type ExportResult,
  type MediaRefSummary,
  type PackageInspection,
} from "./types.ts";

const IMG_SRC_RE = /<img\b[^>]*?\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi;
const SOUND_RE = /\[sound:([^\]]+)\]/gi;
const MARKUP_OR_TOPOLOGY_RE = /[<>]|\[sound:|\{\{|\}\}/i;
const PRESERVED_SUFFIX_START_RE = /(<|\[sound:)/i;
const ZSTD_CHUNK_SIZE = 16 * 1024;

/**
 * Splits a Basic note's Back field into an editable plain-text prefix and
 * a preserved HTML/media suffix so existing markup/media tokens stay intact.
 */
export function splitBackField(backRaw: string): {
  editablePrefix: string;
  preservedSuffix: string;
} {
  const match = PRESERVED_SUFFIX_START_RE.exec(backRaw);
  if (!match || match.index === undefined) {
    return { editablePrefix: backRaw, preservedSuffix: "" };
  }
  return {
    editablePrefix: backRaw.slice(0, match.index),
    preservedSuffix: backRaw.slice(match.index),
  };
}

/**
 * Validates a proposed edit to a canonical Basic note's Back prefix.
 * Rejects NUL, U+001F field separator, lone surrogates, oversized payloads,
 * blank faces, markup additions, and template topology tokens.
 */
export function validateBackPrefixEdit(
  backRaw: string,
  newPrefix: string
): BackEditValidation {
  const { preservedSuffix } = splitBackField(backRaw);
  const afterBack = `${newPrefix}${preservedSuffix}`;

  if (newPrefix.includes("\0")) {
    return {
      valid: false,
      error: "Back text cannot contain NUL characters.",
      beforeBack: backRaw,
      afterBack,
      changed: afterBack !== backRaw,
    };
  }

  if (newPrefix.includes("\x1f")) {
    return {
      valid: false,
      error: "Back text cannot contain the Anki field separator (U+001F).",
      beforeBack: backRaw,
      afterBack,
      changed: afterBack !== backRaw,
    };
  }

  if (newPrefix.length > PACKAGE_LIMITS.maxBackPrefixChars) {
    return {
      valid: false,
      error: `Back text exceeds the ${PACKAGE_LIMITS.maxBackPrefixChars.toLocaleString()} character limit.`,
      beforeBack: backRaw,
      afterBack,
      changed: afterBack !== backRaw,
    };
  }

  for (let i = 0; i < newPrefix.length; i++) {
    const code = newPrefix.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = newPrefix.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) {
        return {
          valid: false,
          error: "Back text contains an invalid Unicode surrogate.",
          beforeBack: backRaw,
          afterBack,
          changed: afterBack !== backRaw,
        };
      }
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return {
        valid: false,
        error: "Back text contains an invalid Unicode surrogate.",
        beforeBack: backRaw,
        afterBack,
        changed: afterBack !== backRaw,
      };
    }
  }

  if (MARKUP_OR_TOPOLOGY_RE.test(newPrefix)) {
    return {
      valid: false,
      error:
        "Additions of HTML markup (<, >), [sound:...], or template braces ({{, }}) are not allowed.",
      beforeBack: backRaw,
      afterBack,
      changed: afterBack !== backRaw,
    };
  }

  if (newPrefix.trim().length === 0 && preservedSuffix.trim().length === 0) {
    return {
      valid: false,
      error: "Back field cannot be blank.",
      beforeBack: backRaw,
      afterBack,
      changed: afterBack !== backRaw,
    };
  }

  if (preservedSuffix.length > 0 && newPrefix.trim().length === 0) {
    return {
      valid: false,
      error: "Editable Back prefix cannot be blank.",
      beforeBack: backRaw,
      afterBack,
      changed: afterBack !== backRaw,
    };
  }

  return {
    valid: true,
    beforeBack: backRaw,
    afterBack,
    changed: afterBack !== backRaw,
  };
}

// Anki and ankipack emit one standard Zstd frame per archive member.
// Check the frame envelope before fzstd allocates its sliding window (RFC 8878).
function checkZstdFrame(bytes: Uint8Array, maxBytes: number, label: string): number | undefined {
  const corrupt = () => new EngineError("CORRUPT_PACKAGE", `${label} is not a supported single Zstd frame.`);
  const tooLarge = () => new EngineError(
    "EXPANDED_TOO_LARGE",
    `${label} exceeds its Zstd size or memory limit.`
  );
  if (bytes.length < 8) throw corrupt();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== 0xfd2fb528) throw corrupt();

  const descriptor = bytes[4];
  const singleSegment = (descriptor & 0x20) !== 0;
  const hasChecksum = (descriptor & 0x04) !== 0;
  const sizeFlag = descriptor >> 6;
  if ((descriptor & 0x0b) !== 0) throw corrupt(); // no reserved bit or dictionary

  const contentSizeLength = sizeFlag === 0 ? Number(singleSegment) : 2 ** sizeFlag;
  const contentSizeOffset = singleSegment ? 5 : 6;
  let offset = contentSizeOffset + contentSizeLength;
  if (offset + 3 > bytes.length) throw corrupt();

  let contentSize: number | undefined;
  if (contentSizeLength > 0) {
    contentSize = 0;
    for (let index = offset - 1; index >= contentSizeOffset; index--) {
      contentSize = contentSize * 256 + bytes[index];
    }
    if (contentSizeLength === 2) contentSize += 256;
    if (contentSize > maxBytes) throw tooLarge();
  }

  const windowDescriptor = bytes[5];
  const windowBase = 2 ** (10 + (windowDescriptor >> 3));
  const windowSize = singleSegment
    ? (contentSize ?? 0)
    : windowBase + (windowBase / 8) * (windowDescriptor & 7);
  // Tiny files may still use a standard 2 MiB compressor window.
  if (windowSize > Math.max(maxBytes, 8 * 1024 * 1024)) throw tooLarge();

  const frameEnd = bytes.length - (hasChecksum ? 4 : 0);
  while (offset + 3 <= frameEnd) {
    const block = bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16);
    const kind = (block >> 1) & 3;
    const size = block >> 3;
    if (kind === 3 || size > Math.min(128 * 1024, windowSize)) throw corrupt();
    offset += 3 + (kind === 1 ? 1 : size);
    if ((block & 1) !== 0 && offset === frameEnd) return contentSize;
    if ((block & 1) !== 0 || offset > frameEnd) throw corrupt();
  }
  throw corrupt();
}

/**
 * Streams a Zstd frame through fzstd.Decompress in bounded slices so frames
 * without a declared content size or with uncompressed blocks are still capped.
 */
export function decompressZstdBounded(
  compressed: Uint8Array,
  maxBytes: number,
  label: string
): number {
  const declaredSize = checkZstdFrame(compressed, maxBytes, label);
  let totalBytes = 0;

  const stream = new Decompress((chunk) => {
    totalBytes += chunk.byteLength;
    if (totalBytes > maxBytes) {
      throw new EngineError(
        "EXPANDED_TOO_LARGE",
        `${label} exceeds the ${(maxBytes / (1024 * 1024)).toFixed(1)} MiB decompressed size limit.`
      );
    }
  });

  try {
    for (let offset = 0; offset < compressed.length; offset += ZSTD_CHUNK_SIZE) {
      const end = Math.min(offset + ZSTD_CHUNK_SIZE, compressed.length);
      const isFinal = end >= compressed.length;
      stream.push(compressed.subarray(offset, end), isFinal);
    }
  } catch (err) {
    if (err instanceof EngineError) throw err;
    throw new EngineError(
      "CORRUPT_PACKAGE",
      `${label} is not valid Zstd data.`,
      { cause: err }
    );
  }

  if (declaredSize !== undefined && totalBytes !== declaredSize) {
    throw new EngineError("CORRUPT_PACKAGE", `${label} has an inconsistent Zstd content size.`);
  }
  return totalBytes;
}

/**
 * Extracts literal local media references (<img src="..."> and [sound:...])
 * from all note fields and checks availability against the package media map.
 */
function inspectMediaReferences(
  fieldsList: string[],
  mediaNames: Set<string>
): MediaRefSummary {
  const referenced = new Set<string>();

  for (const field of fieldsList) {
    IMG_SRC_RE.lastIndex = 0;
    let imgMatch: RegExpExecArray | null;
    while ((imgMatch = IMG_SRC_RE.exec(field)) !== null) {
      const src = (imgMatch[1] ?? imgMatch[2] ?? imgMatch[3] ?? "").trim();
      if (src && !/^(?:https?:|data:|blob:)/i.test(src)) {
        referenced.add(src);
      }
    }

    SOUND_RE.lastIndex = 0;
    let soundMatch: RegExpExecArray | null;
    while ((soundMatch = SOUND_RE.exec(field)) !== null) {
      const sound = (soundMatch[1] ?? "").trim();
      if (sound) {
        referenced.add(sound);
      }
    }
  }

  const missingNames: string[] = [];
  let availableCount = 0;
  for (const name of referenced) {
    if (mediaNames.has(name)) {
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

function decodePackageMetaVersion(meta: Uint8Array): number | null {
  // PackageMetadata { Version version = 1; } -> field 1 varint (tag 0x08)
  if (meta.length < 2 || meta[0] !== 0x08) {
    return null;
  }
  let version = 0;
  let shift = 0;
  for (let i = 1; i < meta.length; i++) {
    const byte = meta[i];
    version |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      return i === meta.length - 1 ? version : null;
    }
    shift += 7;
    if (shift > 28) return null;
  }
  return null;
}

type CollectionMember = "collection.anki2" | "collection.anki21" | "collection.anki21b";
type ArchiveEntries = Record<string, Uint8Array>;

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
          throw new EngineError("CORRUPT_PACKAGE", "Archive has an entry outside the supported Anki layout.");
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
    throw new EngineError(
      "NOT_A_ZIP",
      "File is not a valid .apkg ZIP archive.",
      { cause: err }
    );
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
    : (entries["collection.anki21"] ? 2 : 1);
  const members = ["collection.anki2", "collection.anki21", "collection.anki21b"] as const;
  if (version !== 1 && version !== 2 && version !== 3) {
    throw new EngineError("UNSUPPORTED_SCHEMA", "Unsupported or damaged APKG metadata.");
  }
  const member = members[version - 1];
  if (!entries[member]) {
    throw new EngineError("CORRUPT_PACKAGE", `The package is missing ${member}.`);
  }
  if ((version !== 3 && entries["collection.anki21b"])
    || (version !== 2 && entries["collection.anki21"])) {
    throw new EngineError("CORRUPT_PACKAGE", "Conflicting collection databases in this package.");
  }
  return member;
}

function checkModernEntries(entries: ArchiveEntries, mediaKeys: string[]): void {
  const mediaIndex = entries["media"];
  if (!mediaIndex?.byteLength) {
    throw new EngineError("CORRUPT_PACKAGE", "Missing required modern media index.");
  }
  let totalInnerBytes = decompressZstdBounded(
    entries["collection.anki21b"],
    PACKAGE_LIMITS.maxCollectionBytes,
    "collection.anki21b"
  );
  totalInnerBytes += decompressZstdBounded(
    mediaIndex,
    PACKAGE_LIMITS.maxMediaIndexBytes,
    "media index"
  );

  for (const key of mediaKeys) {
    totalInnerBytes += decompressZstdBounded(
      entries[key],
      PACKAGE_LIMITS.maxMediaFileBytes,
      `media entry ${key}`
    );
    if (totalInnerBytes > PACKAGE_LIMITS.maxExpandedBytes) {
      throw new EngineError(
        "EXPANDED_TOO_LARGE",
        `Total decompressed package size exceeds ${PACKAGE_LIMITS.maxExpandedBytes / (1024 * 1024)} MiB.`
      );
    }
  }
}

function checkLegacyEntries(
  entries: ArchiveEntries,
  member: CollectionMember,
  mediaKeys: string[]
): Set<string> {
  if (entries[member].length > PACKAGE_LIMITS.maxCollectionBytes
    || (entries.media?.length ?? 0) > PACKAGE_LIMITS.maxMediaIndexBytes
    || mediaKeys.some((key) => entries[key].length > PACKAGE_LIMITS.maxMediaFileBytes)) {
    throw new EngineError("EXPANDED_TOO_LARGE", "A legacy collection or media entry exceeds its size limit.");
  }
  let index: unknown;
  try {
    const bytes = entries.media;
    index = bytes?.length ? JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) : {};
  } catch (cause) {
    throw new EngineError("CORRUPT_PACKAGE", "The legacy media index is damaged.", { cause });
  }
  if (!index || typeof index !== "object" || Array.isArray(index)) {
    throw new EngineError("CORRUPT_PACKAGE", "The legacy media index must map indexes to filenames.");
  }
  const filenames = new Set<string>();
  const indexedFiles = Object.entries(index);
  const available = new Set(mediaKeys);
  for (const [key, filename] of indexedFiles) {
    if (!available.has(key) || typeof filename !== "string" || !filename) {
      throw new EngineError("CORRUPT_PACKAGE", "The legacy media index has a missing file or invalid name.");
    }
    filenames.add(filename);
  }
  if (indexedFiles.length !== available.size || filenames.size !== available.size) {
    throw new EngineError("CORRUPT_PACKAGE", "Legacy media entries do not match their index.");
  }
  return filenames;
}

export class ApkgSession {
  readonly fileName: string;
  readonly fileSizeBytes: number;
  private readonly sourceBytes: Uint8Array;
  private readonly SQL: SqlJsStatic;
  private readonly member: CollectionMember;
  private readonly inspection: PackageInspection;

  private constructor(
    fileName: string,
    sourceBytes: Uint8Array,
    SQL: SqlJsStatic,
    member: CollectionMember,
    collection: Collection,
    legacyMediaNames: Set<string> | undefined
  ) {
    this.fileName = fileName;
    this.fileSizeBytes = sourceBytes.byteLength;
    this.sourceBytes = sourceBytes;
    this.SQL = SQL;
    this.member = member;
    this.inspection = this.inspectCollection(collection, legacyMediaNames);
  }

  static open(
    bytes: Uint8Array,
    fileName: string,
    SQL: SqlJsStatic
  ): ApkgSession {
    const entries = readApkgEntries(bytes, fileName);
    const member = collectionMember(entries);
    const mediaKeys = Object.keys(entries).filter((key) => /^\d+$/.test(key));
    let legacyMediaNames: Set<string> | undefined;
    if (member === "collection.anki21b") {
      checkModernEntries(entries, mediaKeys);
    } else {
      legacyMediaNames = checkLegacyEntries(entries, member, mediaKeys);
    }
    const immutableCopy = new Uint8Array(bytes);
    const collection = openCollectionOrThrow(immutableCopy, SQL);
    if (collection.data.media.length !== mediaKeys.length) {
      throw new EngineError("CORRUPT_PACKAGE", "Archive media entries do not match their index.");
    }
    return new ApkgSession(fileName, immutableCopy, SQL, member, collection, legacyMediaNames);
  }

  inspect(): PackageInspection {
    return this.inspection;
  }

  private inspectCollection(collection: Collection, legacyMediaNames?: Set<string>): PackageInspection {
    const data = collection.data;
    const deckNames = collection.deckNames();
    const deckById = new Map(
      data.decks.map((d) => [d.id, d.name.replace(/\x1f/g, "::")])
    );

    const cardsByNoteId = new Map<number, typeof data.cards>();
    for (const card of data.cards) {
      const list = cardsByNoteId.get(card.nid) ?? [];
      list.push(card);
      cardsByNoteId.set(card.nid, list);
    }

    const mediaNames = legacyMediaNames ?? new Set(data.media.map((m) => m.name));
    const allFields: string[] = [];
    const basicNotes: BasicNoteSummary[] = [];
    let unsupportedNoteCount = 0;

    for (const note of collection.notes()) {
      for (const f of note.fields) {
        allFields.push(f);
      }

      const noteCards = cardsByNoteId.get(note.id) ?? [];
      const isCanonicalBasic =
        note.notetypeName.toLowerCase() === "basic" &&
        note.fieldNames.length === 2 &&
        note.fieldNames[0] === "Front" &&
        note.fieldNames[1] === "Back" &&
        noteCards.length === 1 &&
        noteCards[0].ord === 0;

      if (!isCanonicalBasic) {
        unsupportedNoteCount++;
        continue;
      }

      const firstCard = noteCards[0];
      const deckName = deckById.get(firstCard.did) ?? "Default";
      const hasReviewedCard = firstCard.type !== 0 || firstCard.reps > 0;

      const frontText = note.field("Front");
      const backRaw = note.field("Back");
      const { editablePrefix, preservedSuffix } = splitBackField(backRaw);

      basicNotes.push({
        id: note.id,
        guid: note.guid,
        deckName,
        frontText,
        backRaw,
        backEditablePrefix: editablePrefix,
        backPreservedSuffix: preservedSuffix,
        tags: note.tags,
        hasReviewedCard,
      });
    }

    const mediaRefs = inspectMediaReferences(allFields, mediaNames);
    const hasScheduling =
      data.revlog.length > 0 ||
      data.cards.some((c) => c.type !== 0 || c.reps > 0);

    return {
      fileName: this.fileName,
      fileSizeBytes: this.fileSizeBytes,
      format: this.member === "collection.anki21b" ? "modern" : "legacy",
      deckCount: deckNames.length,
      deckNames,
      noteCount: data.notes.length,
      cardCount: data.cards.length,
      revlogCount: data.revlog.length,
      hasScheduling,
      presetNames: data.deckConfig.map((dc) => dc.name),
      mediaFileCount: data.media.length,
      mediaRefs,
      basicNotes,
      unsupportedNoteCount,
    };
  }

  async exportNoop(): Promise<ExportResult> {
    const bytes = this.member === "collection.anki21b"
      ? await openCollectionOrThrow(this.sourceBytes, this.SQL).toUint8Array(this.SQL)
      : this.sourceBytes.slice();
    return {
      bytes,
      fileName: buildOutputFileName(this.fileName, "noop"),
      mode: "noop",
    };
  }

  async exportWithBackEdit(
    noteId: number,
    newPrefix: string
  ): Promise<ExportResult> {
    const collection = openCollectionOrThrow(this.sourceBytes, this.SQL);
    const note = collection.note(noteId);
    if (!note) {
      throw new EngineError(
        "INVALID_EDIT",
        `Note ${noteId} was not found in the collection.`
      );
    }

    const preCards = collection.data.cards
      .filter((c) => c.nid === noteId)
      .map((c) => ({ id: c.id, ord: c.ord, nid: c.nid }));

    const isCanonicalBasic =
      note.notetypeName.toLowerCase() === "basic" &&
      note.fieldNames.length === 2 &&
      note.fieldNames[0] === "Front" &&
      note.fieldNames[1] === "Back" &&
      preCards.length === 1 &&
      preCards[0].ord === 0;

    if (!isCanonicalBasic) {
      throw new EngineError(
        "INVALID_EDIT",
        `Note is not an editable single-card Basic note (notetype: "${note.notetypeName}", cards: ${preCards.length}).`
      );
    }

    const beforeBack = note.field("Back");
    const validation = validateBackPrefixEdit(beforeBack, newPrefix);
    if (!validation.valid) {
      throw new EngineError(
        "INVALID_EDIT",
        validation.error ?? "Invalid Back field edit."
      );
    }

    const row = collection.data.notes.find((item) => item.id === noteId)!;
    const originalFields = row.flds;
    const originalMod = row.mod;
    await note.setField("Back", validation.afterBack);
    if (validation.changed && row.mod <= originalMod) {
      row.mod = originalMod + 1;
    }

    const postCards = collection.data.cards
      .filter((c) => c.nid === noteId)
      .map((c) => ({ id: c.id, ord: c.ord, nid: c.nid }));

    if (
      postCards.length !== preCards.length ||
      postCards[0].id !== preCards[0].id ||
      postCards[0].ord !== preCards[0].ord ||
      postCards[0].nid !== preCards[0].nid
    ) {
      throw new EngineError(
        "INVALID_EDIT",
        "Edit rejected because it altered card topology."
      );
    }

    let bytes: Uint8Array;
    if (this.member === "collection.anki21b") {
      bytes = await collection.toUint8Array(this.SQL);
    } else if (!validation.changed) {
      bytes = this.sourceBytes.slice();
    } else {
      const [front, back, ...extra] = originalFields.split("\x1f");
      const editedFields = `${front}\x1f${validation.afterBack}`;
      if (extra.length || back !== beforeBack || row.flds !== editedFields) {
        throw new EngineError("INVALID_EDIT", "This edit would change more than the selected Back field.");
      }
      bytes = this.writeLegacyEdit(
        noteId,
        note.guid,
        row.mid,
        originalFields,
        editedFields,
        row.sfld,
        row.mod
      );
    }

    return {
      bytes,
      fileName: buildOutputFileName(this.fileName, "edited"),
      mode: "edit",
      editedNoteId: noteId,
      beforeBack,
      afterBack: validation.afterBack,
    };
  }

  private writeLegacyEdit(
    noteId: number,
    guid: string,
    mid: number,
    originalFields: string,
    editedFields: string,
    editedSortField: string | number,
    modified: number
  ): Uint8Array {
    // ankipack reads a converted view of legacy decks. Save the edit to the
    // original SQLite database so its scheduler, schema, and media stay intact.
    const entries = unzipSync(this.sourceBytes);
    const database = new this.SQL.Database(entries[this.member]);
    try {
      database.run("PRAGMA trusted_schema = OFF");
      const colRow = database.exec("SELECT ver, models FROM col")[0]?.values[0];
      const schema = colRow?.[0];
      const modelsJson = colRow?.[1];
      const triggers = database.exec("SELECT 1 FROM sqlite_master WHERE type = 'trigger' LIMIT 1");
      if (schema !== 11 || triggers.length > 0 || typeof modelsJson !== "string") {
        throw new EngineError("UNSUPPORTED_SCHEMA", "This legacy collection cannot be edited in place.");
      }
      let models: Record<string, { sortf?: unknown }>;
      try {
        models = JSON.parse(modelsJson) as Record<string, { sortf?: unknown }>;
      } catch (cause) {
        throw new EngineError("CORRUPT_PACKAGE", "The legacy collection note types are damaged.", { cause });
      }
      const sortFieldIndex = models?.[String(mid)]?.sortf;
      if (sortFieldIndex !== 0 && sortFieldIndex !== 1) {
        throw new EngineError("UNSUPPORTED_SCHEMA", "This legacy note type sort field is not supported for in-place editing.");
      }
      // Preserve original sfld and csum when sorting by Front (sortf === 0).
      // Only update sfld to the changed Back sort value when sorting by Back (sortf === 1).
      const nextSortField = sortFieldIndex === 1 ? editedSortField : null;
      database.run(
        `UPDATE notes SET flds = ?, sfld = coalesce(?, sfld), mod = max(mod + 1, ?), usn = -1
         WHERE id = ? AND guid = ? AND mid = ? AND flds = ?`,
        [editedFields, nextSortField, modified, noteId, guid, mid, originalFields]
      );
      if (database.getRowsModified() !== 1) {
        throw new EngineError("INVALID_EDIT", "The selected note no longer matches the original record.");
      }
      entries[this.member] = new Uint8Array(database.export());
    } finally {
      database.close();
    }
    return zipSync(entries);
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
