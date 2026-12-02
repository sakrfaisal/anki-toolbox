import { deflateSync, Inflate } from "fflate";
import { PACKAGE_LIMITS } from "./limits.ts";
import { EngineError } from "./types.ts";

const ZIP_LOCAL_HEADER_SIG = 0x04034b50;
const ZIP_CD_HEADER_SIG = 0x02014b50;
const ZIP_EOCD_SIG = 0x06054b50;
const ALLOWED_ENTRY_RE = /^(?:meta|media|collection\.anki(?:2|21|21b)|\d+)$/;

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });
const utf8Encoder = new TextEncoder();

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

/**
 * Computes standard IEEE 802.3 CRC-32 for a byte buffer.
 */
export function computeCrc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export interface ZipCentralEntry {
  name: string;
  generalPurposeFlags: number;
  compressionMethod: number;
  dosTime: number;
  dosDate: number;
  crc32: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
  dataOffset: number;
}

export interface IndexedZipArchive {
  entries: Map<string, ZipCentralEntry>;
  order: string[];
  totalUncompressedBytes: number;
}

function findEocdOffset(bytes: Uint8Array, view: DataView): number {
  if (bytes.byteLength < 22) {
    throw new EngineError("NOT_A_ZIP", "File is not a valid .apkg ZIP archive.");
  }
  const minOffset = Math.max(0, bytes.byteLength - 22 - 0xffff);
  for (let offset = bytes.byteLength - 22; offset >= minOffset; offset--) {
    if (view.getUint32(offset, true) === ZIP_EOCD_SIG) {
      const commentLen = view.getUint16(offset + 20, true);
      if (offset + 22 + commentLen === bytes.byteLength) {
        return offset;
      }
    }
  }
  throw new EngineError("NOT_A_ZIP", "File is not a valid .apkg ZIP archive.");
}

/**
 * Parses a ZIP archive's Central Directory and Local File Headers in a single pass
 * without decompressing any entry payloads into RAM.
 */
export function indexZipArchive(bytes: Uint8Array): IndexedZipArchive {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocdOffset = findEocdOffset(bytes, view);

  const diskNo = view.getUint16(eocdOffset + 4, true);
  const cdDiskNo = view.getUint16(eocdOffset + 6, true);
  const entriesOnDisk = view.getUint16(eocdOffset + 8, true);
  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);

  if (
    diskNo !== 0 ||
    cdDiskNo !== 0 ||
    entriesOnDisk !== totalEntries ||
    totalEntries === 0xffff ||
    cdSize === 0xffffffff ||
    cdOffset === 0xffffffff
  ) {
    throw new EngineError("NOT_A_ZIP", "Multi-disk or ZIP64 archives are not supported.");
  }

  if (cdOffset + cdSize > eocdOffset) {
    throw new EngineError("NOT_A_ZIP", "ZIP central directory is truncated or out of bounds.");
  }

  if (totalEntries > PACKAGE_LIMITS.maxZipEntries) {
    throw new EngineError(
      "TOO_MANY_ENTRIES",
      `Archive exceeds the ${PACKAGE_LIMITS.maxZipEntries} entry limit.`
    );
  }

  const entries = new Map<string, ZipCentralEntry>();
  const order: string[] = [];
  let totalUncompressedBytes = 0;
  let pos = cdOffset;

  for (let i = 0; i < totalEntries; i++) {
    if (pos + 46 > cdOffset + cdSize) {
      throw new EngineError("NOT_A_ZIP", "Truncated ZIP central directory header.");
    }
    if (view.getUint32(pos, true) !== ZIP_CD_HEADER_SIG) {
      throw new EngineError("NOT_A_ZIP", "Invalid ZIP central directory signature.");
    }

    const generalPurposeFlags = view.getUint16(pos + 8, true);
    const compressionMethod = view.getUint16(pos + 10, true);
    const dosTime = view.getUint16(pos + 12, true);
    const dosDate = view.getUint16(pos + 14, true);
    const crc32 = view.getUint32(pos + 16, true);
    const compressedSize = view.getUint32(pos + 20, true);
    const uncompressedSize = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localHeaderOffset = view.getUint32(pos + 42, true);

    const headerEnd = pos + 46 + nameLen + extraLen + commentLen;
    if (headerEnd > cdOffset + cdSize) {
      throw new EngineError("NOT_A_ZIP", "ZIP central directory entry extends past bounds.");
    }

    let name: string;
    try {
      name = utf8Decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
    } catch (cause) {
      throw new EngineError("CORRUPT_PACKAGE", "Archive entry name is not valid UTF-8.", { cause });
    }

    if (!ALLOWED_ENTRY_RE.test(name)) {
      throw new EngineError(
        "CORRUPT_PACKAGE",
        "Archive has an entry outside the supported Anki layout."
      );
    }
    if (entries.has(name)) {
      throw new EngineError("CORRUPT_PACKAGE", "Archive contains duplicate entry names.");
    }
    if (entries.size >= PACKAGE_LIMITS.maxZipEntries) {
      throw new EngineError(
        "TOO_MANY_ENTRIES",
        `Archive exceeds the ${PACKAGE_LIMITS.maxZipEntries} entry limit.`
      );
    }

    if (
      compressedSize === 0xffffffff ||
      uncompressedSize === 0xffffffff ||
      localHeaderOffset === 0xffffffff
    ) {
      throw new EngineError("CORRUPT_PACKAGE", "ZIP64 entries are not supported.");
    }

    if (compressionMethod !== 0 && compressionMethod !== 8) {
      throw new EngineError(
        "CORRUPT_PACKAGE",
        `Unsupported ZIP compression method ${compressionMethod} for "${name}".`
      );
    }

    totalUncompressedBytes += uncompressedSize;
    if (totalUncompressedBytes > PACKAGE_LIMITS.maxExpandedBytes) {
      throw new EngineError(
        "EXPANDED_TOO_LARGE",
        `Archive expanded size exceeds the ${PACKAGE_LIMITS.maxExpandedBytes / (1024 * 1024)} MiB limit.`
      );
    }

    if (localHeaderOffset + 30 > cdOffset) {
      throw new EngineError("NOT_A_ZIP", "ZIP local file header is out of bounds.");
    }
    if (view.getUint32(localHeaderOffset, true) !== ZIP_LOCAL_HEADER_SIG) {
      throw new EngineError("NOT_A_ZIP", "Invalid ZIP local file header signature.");
    }

    const localNameLen = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataOffset = localHeaderOffset + 30 + localNameLen + localExtraLen;
    if (dataOffset + compressedSize > cdOffset) {
      throw new EngineError("CORRUPT_PACKAGE", "ZIP entry payload extends past central directory.");
    }

    entries.set(name, {
      name,
      generalPurposeFlags,
      compressionMethod,
      dosTime,
      dosDate,
      crc32,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
      dataOffset,
    });
    order.push(name);
    pos = headerEnd;
  }

  if (pos !== cdOffset + cdSize) {
    throw new EngineError("NOT_A_ZIP", "ZIP central directory size mismatch.");
  }

  return { entries, order, totalUncompressedBytes };
}

/**
 * Extracts and verifies a single ZIP entry on demand, returning a zero-copy view
 * for stored (method 0) entries or a bounded inflated buffer for deflated (method 8) entries.
 */
export function extractZipEntry(
  bytes: Uint8Array,
  entry: ZipCentralEntry,
  maxBytes: number = PACKAGE_LIMITS.maxExpandedBytes
): Uint8Array {
  const compressed = bytes.subarray(entry.dataOffset, entry.dataOffset + entry.compressedSize);

  if (entry.compressionMethod === 0) {
    if (compressed.byteLength !== entry.uncompressedSize) {
      throw new EngineError("CORRUPT_PACKAGE", `Entry "${entry.name}" length mismatch.`);
    }
    if (computeCrc32(compressed) !== entry.crc32) {
      throw new EngineError("CORRUPT_PACKAGE", `Entry "${entry.name}" failed CRC-32 check.`);
    }
    return compressed;
  }

  if (entry.uncompressedSize > maxBytes) {
    throw new EngineError(
      "EXPANDED_TOO_LARGE",
      `Entry "${entry.name}" exceeds the ${(maxBytes / (1024 * 1024)).toFixed(1)} MiB limit.`
    );
  }

  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    const inflater = new Inflate((chunk) => {
      totalBytes += chunk.byteLength;
      if (totalBytes > maxBytes) {
        throw new EngineError(
          "EXPANDED_TOO_LARGE",
          `Entry "${entry.name}" exceeds the ${(maxBytes / (1024 * 1024)).toFixed(1)} MiB limit.`
        );
      }
      chunks.push(new Uint8Array(chunk));
    });
    const CHUNK = 64 * 1024;
    for (let off = 0; off < compressed.length; off += CHUNK) {
      const end = Math.min(off + CHUNK, compressed.length);
      inflater.push(compressed.subarray(off, end), end >= compressed.length);
    }
  } catch (err) {
    if (err instanceof EngineError) throw err;
    throw new EngineError("CORRUPT_PACKAGE", `Entry "${entry.name}" is corrupt deflate data.`, {
      cause: err,
    });
  }

  if (totalBytes !== entry.uncompressedSize) {
    throw new EngineError("CORRUPT_PACKAGE", `Entry "${entry.name}" uncompressed size mismatch.`);
  }

  const out = new Uint8Array(totalBytes);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }

  if (computeCrc32(out) !== entry.crc32) {
    throw new EngineError("CORRUPT_PACKAGE", `Entry "${entry.name}" failed CRC-32 check.`);
  }

  return out;
}

export interface ZipPatchReplacement {
  data: Uint8Array;
  level: 0 | 6;
}

interface OutEntryRecord {
  nameBytes: Uint8Array;
  flags: number;
  method: number;
  dosTime: number;
  dosDate: number;
  crc32: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
  payload: Uint8Array;
}

/**
 * Rebuilds a ZIP archive by copying untouched entries' raw compressed bytes directly
 * without decompression or recompression, while patching, renaming, or removing specified entries.
 */
export function patchZipArchive(
  sourceBytes: Uint8Array,
  index: IndexedZipArchive,
  replacements: ReadonlyMap<string, ZipPatchReplacement>,
  removals?: ReadonlySet<string>,
  renames?: ReadonlyMap<string, string>
): Uint8Array<ArrayBuffer> {
  const outRecords: OutEntryRecord[] = [];
  const emittedNames = new Set<string>();

  const now = new Date();
  const defaultDosTime =
    ((now.getHours() & 0x1f) << 11) |
    ((now.getMinutes() & 0x3f) << 5) |
    ((now.getSeconds() >> 1) & 0x1f);
  const defaultDosDate =
    (((Math.max(1980, now.getFullYear()) - 1980) & 0x7f) << 9) |
    (((now.getMonth() + 1) & 0x0f) << 5) |
    (now.getDate() & 0x1f);

  const buildReplacedRecord = (name: string, rep: ZipPatchReplacement, dosTime: number, dosDate: number): OutEntryRecord => {
    const nameBytes = utf8Encoder.encode(name);
    const uncompressedSize = rep.data.byteLength;
    const crc32 = computeCrc32(rep.data);
    const payload = rep.level === 6 ? deflateSync(rep.data, { level: 6 }) : rep.data;
    const method = rep.level === 6 ? 8 : 0;
    return {
      nameBytes,
      flags: 0x0800,
      method,
      dosTime,
      dosDate,
      crc32,
      compressedSize: payload.byteLength,
      uncompressedSize,
      localHeaderOffset: 0,
      payload,
    };
  };

  for (const origName of index.order) {
    if (removals?.has(origName)) continue;
    const targetName = renames?.get(origName) ?? origName;
    const entry = index.entries.get(origName)!;
    emittedNames.add(targetName);

    const rep = replacements.get(targetName) ?? replacements.get(origName);
    if (rep) {
      outRecords.push(buildReplacedRecord(targetName, rep, entry.dosTime, entry.dosDate));
    } else {
      const nameBytes = utf8Encoder.encode(targetName);
      // Clear bit 3 (data descriptor) since sizes & CRC32 are written in the local header
      const flags = (entry.generalPurposeFlags & ~0x0008) | 0x0800;
      const payload = sourceBytes.subarray(entry.dataOffset, entry.dataOffset + entry.compressedSize);
      outRecords.push({
        nameBytes,
        flags,
        method: entry.compressionMethod,
        dosTime: entry.dosTime,
        dosDate: entry.dosDate,
        crc32: entry.crc32,
        compressedSize: entry.compressedSize,
        uncompressedSize: entry.uncompressedSize,
        localHeaderOffset: 0,
        payload,
      });
    }
  }

  for (const [name, rep] of replacements) {
    if (emittedNames.has(name)) continue;
    emittedNames.add(name);
    outRecords.push(buildReplacedRecord(name, rep, defaultDosTime, defaultDosDate));
  }

  let totalSize = 22; // EOCD
  for (const rec of outRecords) {
    totalSize += 30 + rec.nameBytes.byteLength + rec.payload.byteLength;
    totalSize += 46 + rec.nameBytes.byteLength;
  }

  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);
  let pos = 0;

  for (const rec of outRecords) {
    rec.localHeaderOffset = pos;
    view.setUint32(pos, ZIP_LOCAL_HEADER_SIG, true);
    view.setUint16(pos + 4, 20, true); // version needed to extract (2.0)
    view.setUint16(pos + 6, rec.flags, true);
    view.setUint16(pos + 8, rec.method, true);
    view.setUint16(pos + 10, rec.dosTime, true);
    view.setUint16(pos + 12, rec.dosDate, true);
    view.setUint32(pos + 14, rec.crc32, true);
    view.setUint32(pos + 18, rec.compressedSize, true);
    view.setUint32(pos + 22, rec.uncompressedSize, true);
    view.setUint16(pos + 26, rec.nameBytes.byteLength, true);
    view.setUint16(pos + 28, 0, true); // extra length
    out.set(rec.nameBytes, pos + 30);
    pos += 30 + rec.nameBytes.byteLength;
    out.set(rec.payload, pos);
    pos += rec.payload.byteLength;
  }

  const cdOffset = pos;
  for (const rec of outRecords) {
    view.setUint32(pos, ZIP_CD_HEADER_SIG, true);
    view.setUint16(pos + 4, 20, true); // version made by
    view.setUint16(pos + 6, 20, true); // version needed
    view.setUint16(pos + 8, rec.flags, true);
    view.setUint16(pos + 10, rec.method, true);
    view.setUint16(pos + 12, rec.dosTime, true);
    view.setUint16(pos + 14, rec.dosDate, true);
    view.setUint32(pos + 16, rec.crc32, true);
    view.setUint32(pos + 20, rec.compressedSize, true);
    view.setUint32(pos + 24, rec.uncompressedSize, true);
    view.setUint16(pos + 28, rec.nameBytes.byteLength, true);
    view.setUint16(pos + 30, 0, true); // extra length
    view.setUint16(pos + 32, 0, true); // comment length
    view.setUint16(pos + 34, 0, true); // disk number start
    view.setUint16(pos + 36, 0, true); // internal attrs
    view.setUint32(pos + 38, 0, true); // external attrs
    view.setUint32(pos + 42, rec.localHeaderOffset, true);
    out.set(rec.nameBytes, pos + 46);
    pos += 46 + rec.nameBytes.byteLength;
  }
  const cdSize = pos - cdOffset;

  view.setUint32(pos, ZIP_EOCD_SIG, true);
  view.setUint16(pos + 4, 0, true);
  view.setUint16(pos + 6, 0, true);
  view.setUint16(pos + 8, outRecords.length, true);
  view.setUint16(pos + 10, outRecords.length, true);
  view.setUint32(pos + 12, cdSize, true);
  view.setUint32(pos + 16, cdOffset, true);
  view.setUint16(pos + 20, 0, true);

  return out;
}
