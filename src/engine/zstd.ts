import { Decompress } from "fzstd";
import { EngineError } from "./types.ts";

const ZSTD_MAGIC = 0xfd2fb528;
const ZSTD_CHUNK_SIZE = 16 * 1024;
const RAW_BLOCK_SIZE = 64 * 1024;
const BLOCK_TYPE_RAW = 0;

/**
 * Validates a single Zstd frame envelope (RFC 8878) before `fzstd` allocates
 * its sliding window, capping both declared content size and window size.
 */
export function checkZstdFrame(
  bytes: Uint8Array,
  maxBytes: number,
  label: string
): number | undefined {
  const corrupt = () =>
    new EngineError("CORRUPT_PACKAGE", `${label} is not a supported single Zstd frame.`);
  const tooLarge = () =>
    new EngineError("EXPANDED_TOO_LARGE", `${label} exceeds its Zstd size or memory limit.`);

  if (bytes.length < 8) throw corrupt();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== ZSTD_MAGIC) throw corrupt();

  const descriptor = bytes[4];
  const singleSegment = (descriptor & 0x20) !== 0;
  const hasChecksum = (descriptor & 0x04) !== 0;
  const sizeFlag = descriptor >> 6;
  if ((descriptor & 0x0b) !== 0) throw corrupt();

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
 * Streams a Zstd frame through `fzstd.Decompress` in bounded slices without
 * retaining decoded bytes in memory.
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
    throw new EngineError("CORRUPT_PACKAGE", `${label} is not valid Zstd data.`, {
      cause: err,
    });
  }

  if (declaredSize !== undefined && totalBytes !== declaredSize) {
    throw new EngineError("CORRUPT_PACKAGE", `${label} has an inconsistent Zstd content size.`);
  }
  return totalBytes;
}

/**
 * Streams and returns decompressed Zstd bytes while enforcing `maxBytes`.
 */
export function decompressZstdToBytes(
  compressed: Uint8Array,
  maxBytes: number,
  label: string
): Uint8Array {
  const declaredSize = checkZstdFrame(compressed, maxBytes, label);
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  const stream = new Decompress((chunk) => {
    totalBytes += chunk.byteLength;
    if (totalBytes > maxBytes) {
      throw new EngineError(
        "EXPANDED_TOO_LARGE",
        `${label} exceeds the ${(maxBytes / (1024 * 1024)).toFixed(1)} MiB decompressed size limit.`
      );
    }
    chunks.push(new Uint8Array(chunk));
  });

  try {
    for (let offset = 0; offset < compressed.length; offset += ZSTD_CHUNK_SIZE) {
      const end = Math.min(offset + ZSTD_CHUNK_SIZE, compressed.length);
      const isFinal = end >= compressed.length;
      stream.push(compressed.subarray(offset, end), isFinal);
    }
  } catch (err) {
    if (err instanceof EngineError) throw err;
    throw new EngineError("CORRUPT_PACKAGE", `${label} is not valid Zstd data.`, {
      cause: err,
    });
  }

  if (declaredSize !== undefined && totalBytes !== declaredSize) {
    throw new EngineError("CORRUPT_PACKAGE", `${label} has an inconsistent Zstd content size.`);
  }

  const out = new Uint8Array(totalBytes);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return out;
}

/**
 * Wraps `data` in a conforming RFC 8878 Zstd frame using uncompressed 64 KiB raw blocks.
 */
export function zstdRawFrame(data: Uint8Array): Uint8Array<ArrayBuffer> {
  if (data.length > 0xffffffff) {
    throw new EngineError("EXPANDED_TOO_LARGE", `Cannot write a Zstd frame for ${data.length} bytes.`);
  }
  const blockCount = Math.max(1, Math.ceil(data.length / RAW_BLOCK_SIZE));
  const out = new Uint8Array(4 + 1 + 1 + 4 + blockCount * 3 + data.length);
  const view = new DataView(out.buffer);
  let at = 0;
  view.setUint32(at, ZSTD_MAGIC, true);
  at += 4;
  out[at++] = 0x80; // 4-byte Frame_Content_Size, no single-segment, no checksum, no dict
  out[at++] = 0x38; // Window_Log 17 (128 KiB)
  view.setUint32(at, data.length, true);
  at += 4;
  for (let i = 0; i < blockCount; i++) {
    const start = i * RAW_BLOCK_SIZE;
    const size = Math.min(RAW_BLOCK_SIZE, data.length - start);
    const last = i === blockCount - 1 ? 1 : 0;
    const header = (size << 3) | (BLOCK_TYPE_RAW << 1) | last;
    out[at++] = header & 0xff;
    out[at++] = (header >>> 8) & 0xff;
    out[at++] = (header >>> 16) & 0xff;
    out.set(data.subarray(start, start + size), at);
    at += size;
  }
  return out.subarray(0, at);
}
