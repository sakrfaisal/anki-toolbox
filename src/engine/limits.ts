export const PACKAGE_LIMITS = {
  /** Maximum input .apkg file size: 50 MiB */
  maxArchiveBytes: 50 * 1024 * 1024,
  /** Maximum ZIP entries allowed before/during decompression */
  maxZipEntries: 10_000,
  /** Maximum total expanded ZIP or inner Zstd bytes allowed */
  maxExpandedBytes: 150 * 1024 * 1024,
  /** Maximum decompressed collection.anki21b SQLite size: 64 MiB */
  maxCollectionBytes: 64 * 1024 * 1024,
  /** Maximum decompressed media protobuf index size: 8 MiB */
  maxMediaIndexBytes: 8 * 1024 * 1024,
  /** Maximum decompressed single media file size: 32 MiB */
  maxMediaFileBytes: 32 * 1024 * 1024,
  /** Maximum replacement Back plain-text prefix length in UTF-16 code units */
  maxBackPrefixChars: 32_768,
} as const;
