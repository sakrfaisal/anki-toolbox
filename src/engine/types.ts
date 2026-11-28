export type EngineErrorCode =
  | "ARCHIVE_TOO_LARGE"
  | "TOO_MANY_ENTRIES"
  | "EXPANDED_TOO_LARGE"
  | "NOT_A_ZIP"
  | "COLLECTION_BACKUP"
  | "CORRUPT_PACKAGE"
  | "UNSUPPORTED_SCHEMA"
  | "NO_BASIC_NOTES"
  | "INVALID_EDIT"
  | "CANCELLED"
  | "INTERNAL_ERROR";

export class EngineError extends Error {
  readonly code: EngineErrorCode;

  constructor(code: EngineErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "EngineError";
    this.code = code;
  }
}

export interface SerializedEngineError {
  code: EngineErrorCode;
  message: string;
}

export interface BasicNoteSummary {
  id: number;
  guid: string;
  deckName: string;
  frontText: string;
  backRaw: string;
  backEditablePrefix: string;
  backPreservedSuffix: string;
  tags: string[];
  hasReviewedCard: boolean;
}

export interface MediaRefSummary {
  referencedCount: number;
  availableCount: number;
  missingNames: string[];
}

export interface PackageInspection {
  fileName: string;
  fileSizeBytes: number;
  format: "modern" | "legacy";
  deckCount: number;
  deckNames: string[];
  noteCount: number;
  cardCount: number;
  revlogCount: number;
  hasScheduling: boolean;
  presetNames: string[];
  mediaFileCount: number;
  mediaRefs: MediaRefSummary;
  basicNotes: BasicNoteSummary[];
  unsupportedNoteCount: number;
}

export interface BackEditValidation {
  valid: boolean;
  error?: string;
  beforeBack: string;
  afterBack: string;
  changed: boolean;
}

export interface ExportResult {
  bytes: Uint8Array;
  fileName: string;
  mode: "edit" | "noop";
  editedNoteId?: number;
  beforeBack?: string;
  afterBack?: string;
}
