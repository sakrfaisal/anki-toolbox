import { EngineError } from "./types.ts";

const utf8Fatal = new TextDecoder("utf-8", { fatal: true });

interface ProtobufReader {
  offset: number;
  readonly length: number;
}

function readVarint(bytes: Uint8Array, state: ProtobufReader): bigint {
  let result = 0n;
  let shift = 0n;
  while (state.offset < state.length) {
    const byte = bytes[state.offset++];
    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      return result;
    }
    shift += 7n;
    if (shift > 63n) {
      throw new EngineError("CORRUPT_PACKAGE", "Protobuf varint exceeds 64 bits.");
    }
  }
  throw new EngineError("CORRUPT_PACKAGE", "Truncated protobuf varint.");
}

function readVarintNumber(bytes: Uint8Array, state: ProtobufReader): number {
  const val = readVarint(bytes, state);
  if (val > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new EngineError("CORRUPT_PACKAGE", "Protobuf integer exceeds safe JS range.");
  }
  return Number(val);
}

function readLengthDelimited(bytes: Uint8Array, state: ProtobufReader): Uint8Array {
  const len = readVarintNumber(bytes, state);
  if (len < 0 || state.offset + len > state.length) {
    throw new EngineError("CORRUPT_PACKAGE", "Truncated protobuf length-delimited field.");
  }
  const slice = bytes.subarray(state.offset, state.offset + len);
  state.offset += len;
  return slice;
}

function skipField(bytes: Uint8Array, state: ProtobufReader, wireType: number): void {
  switch (wireType) {
    case 0:
      readVarint(bytes, state);
      return;
    case 1:
      if (state.offset + 8 > state.length) {
        throw new EngineError("CORRUPT_PACKAGE", "Truncated 64-bit protobuf field.");
      }
      state.offset += 8;
      return;
    case 2:
      readLengthDelimited(bytes, state);
      return;
    case 5:
      if (state.offset + 4 > state.length) {
        throw new EngineError("CORRUPT_PACKAGE", "Truncated 32-bit protobuf field.");
      }
      state.offset += 4;
      return;
    default:
      throw new EngineError("CORRUPT_PACKAGE", `Unsupported protobuf wire type ${wireType}.`);
  }
}

function decodeUtf8(bytes: Uint8Array, label: string): string {
  try {
    return utf8Fatal.decode(bytes);
  } catch (cause) {
    throw new EngineError("CORRUPT_PACKAGE", `${label} is not valid UTF-8.`, { cause });
  }
}

/**
 * Decodes `anki.import_export.PackageMetadata { Version version = 1; }`.
 * Returns `null` if the buffer is malformed or truncated so callers can raise `UNSUPPORTED_SCHEMA`.
 */
export function decodePackageMetaVersion(meta: Uint8Array): number | null {
  if (meta.length === 0) return null;
  const state: ProtobufReader = { offset: 0, length: meta.length };
  let version: number | null = null;
  try {
    while (state.offset < state.length) {
      const tag = readVarintNumber(meta, state);
      const fieldNo = tag >>> 3;
      const wireType = tag & 0x07;
      if (fieldNo === 0) return null;
      if (fieldNo === 1) {
        if (wireType !== 0) return null;
        version = readVarintNumber(meta, state);
      } else {
        skipField(meta, state, wireType);
      }
    }
  } catch {
    return null;
  }
  return version;
}

export interface DecodedMediaEntry {
  name: string;
  legacyZipFilename?: string;
}

function decodeMediaEntry(bytes: Uint8Array): DecodedMediaEntry {
  const state: ProtobufReader = { offset: 0, length: bytes.length };
  let name = "";
  let legacyZipFilename: string | undefined;

  while (state.offset < state.length) {
    const tag = readVarintNumber(bytes, state);
    const fieldNo = tag >>> 3;
    const wireType = tag & 0x07;
    if (fieldNo === 0) {
      throw new EngineError("CORRUPT_PACKAGE", "Invalid field number 0 in MediaEntry.");
    }
    if (fieldNo === 1 && wireType === 2) {
      name = decodeUtf8(readLengthDelimited(bytes, state), "Media entry filename");
    } else if (fieldNo === 4 && wireType === 2) {
      legacyZipFilename = decodeUtf8(readLengthDelimited(bytes, state), "Media entry zip filename");
    } else {
      skipField(bytes, state, wireType);
    }
  }

  if (!name) {
    throw new EngineError("CORRUPT_PACKAGE", "Media index entry is missing a filename.");
  }

  return { name, legacyZipFilename };
}

/**
 * Decodes `anki.import_export.MediaEntries { repeated MediaEntry entries = 1; }`.
 */
export function decodeMediaEntries(bytes: Uint8Array): DecodedMediaEntry[] {
  const state: ProtobufReader = { offset: 0, length: bytes.length };
  const entries: DecodedMediaEntry[] = [];

  while (state.offset < state.length) {
    const tag = readVarintNumber(bytes, state);
    const fieldNo = tag >>> 3;
    const wireType = tag & 0x07;
    if (fieldNo === 0) {
      throw new EngineError("CORRUPT_PACKAGE", "Invalid field number 0 in MediaEntries.");
    }
    if (fieldNo === 1 && wireType === 2) {
      entries.push(decodeMediaEntry(readLengthDelimited(bytes, state)));
    } else {
      skipField(bytes, state, wireType);
    }
  }

  return entries;
}

export interface DecodedNotetypeConfig {
  kind: number;
  sortFieldIdx: number;
  originalStockKind: number;
}

/**
 * Decodes `anki.notetypes.Notetype.Config`:
 * - field 1: Kind kind (0 = NORMAL, 1 = CLOZE)
 * - field 2: uint32 sort_field_idx
 * - field 9: StockKind original_stock_kind
 */
export function decodeNotetypeConfig(bytes: Uint8Array): DecodedNotetypeConfig {
  const state: ProtobufReader = { offset: 0, length: bytes.length };
  let kind = 0;
  let sortFieldIdx = 0;
  let originalStockKind = 0;

  while (state.offset < state.length) {
    const tag = readVarintNumber(bytes, state);
    const fieldNo = tag >>> 3;
    const wireType = tag & 0x07;
    if (fieldNo === 0) {
      throw new EngineError("CORRUPT_PACKAGE", "Invalid field number 0 in Notetype.Config.");
    }
    if (fieldNo === 1 && wireType === 0) {
      kind = readVarintNumber(bytes, state);
    } else if (fieldNo === 2 && wireType === 0) {
      sortFieldIdx = readVarintNumber(bytes, state);
    } else if (fieldNo === 9 && wireType === 0) {
      originalStockKind = readVarintNumber(bytes, state);
    } else {
      skipField(bytes, state, wireType);
    }
  }

  return { kind, sortFieldIdx, originalStockKind };
}

export interface DecodedTemplateConfig {
  qFormat: string;
  aFormat: string;
  targetDeckId: number;
}

/**
 * Decodes `anki.notetypes.Notetype.Template.Config`:
 * - field 1: string q_format
 * - field 2: string a_format
 * - field 5: int64 target_deck_id
 */
export function decodeTemplateConfig(bytes: Uint8Array): DecodedTemplateConfig {
  const state: ProtobufReader = { offset: 0, length: bytes.length };
  let qFormat = "";
  let aFormat = "";
  let targetDeckId = 0;

  while (state.offset < state.length) {
    const tag = readVarintNumber(bytes, state);
    const fieldNo = tag >>> 3;
    const wireType = tag & 0x07;
    if (fieldNo === 0) {
      throw new EngineError("CORRUPT_PACKAGE", "Invalid field number 0 in Template.Config.");
    }
    if (fieldNo === 1 && wireType === 2) {
      qFormat = decodeUtf8(readLengthDelimited(bytes, state), "Template qFormat");
    } else if (fieldNo === 2 && wireType === 2) {
      aFormat = decodeUtf8(readLengthDelimited(bytes, state), "Template aFormat");
    } else if (fieldNo === 5 && wireType === 0) {
      targetDeckId = Number(BigInt.asIntN(64, readVarint(bytes, state)));
    } else {
      skipField(bytes, state, wireType);
    }
  }

  return { qFormat, aFormat, targetDeckId };
}
