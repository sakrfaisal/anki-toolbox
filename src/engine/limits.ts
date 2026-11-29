export const PACKAGE_LIMITS = {
  /** Maximum input .apkg file size: 50 MiB */
  maxArchiveBytes: 50 * 1024 * 1024,
  /** Maximum ZIP entries allowed before/during decompression */
  maxZipEntries: 10_000,
  /** Maximum total expanded ZIP or inner Zstd bytes allowed */
  maxExpandedBytes: 150 * 1024 * 1024,
  /** Maximum decompressed collection SQLite size: 64 MiB */
  maxCollectionBytes: 64 * 1024 * 1024,
  /** Maximum decompressed media protobuf index size: 8 MiB */
  maxMediaIndexBytes: 8 * 1024 * 1024,
  /** Maximum decompressed single media file size: 32 MiB */
  maxMediaFileBytes: 32 * 1024 * 1024,
  /** Maximum field value length in UTF-16 code units */
  maxFieldChars: 32_768,
  /** Alias preserved for legacy callers */
  maxBackPrefixChars: 32_768,
  /** Maximum supported Cloze nesting depth */
  maxClozeDepth: 3,
  /** Maximum supported Cloze deletion number (c1..c500) */
  maxClozeNumber: 500,
} as const;
