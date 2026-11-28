export type PackageFormat = "anki21b" | "anki21" | "anki2";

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

export class BatchEditError extends EngineError {
  readonly fieldErrors: FieldEditError[];

  constructor(message: string, fieldErrors: FieldEditError[]) {
    super("INVALID_EDIT", message);
    this.name = "BatchEditError";
    this.fieldErrors = fieldErrors;
  }
}

export interface SerializedEngineError {
  code: EngineErrorCode;
  message: string;
}

export type NoteEligibility =
  | "basic"
  | "basic-reversed"
  | "basic-optional-reversed"
  | "cloze"
  | "readonly";

export interface DeckSummary {
  id: number;
  name: string;
  noteCount: number;
  cardCount: number;
}

export interface NotetypeSummary {
  id: number;
  name: string;
  kind: "normal" | "cloze";
  eligibility: NoteEligibility;
  readonlyReason?: string;
  fieldNames: string[];
  noteCount: number;
  cardCount: number;
}

export interface MediaRefSummary {
  referencedCount: number;
  availableCount: number;
  missingNames: string[];
}

export interface PackageInspection {
  format: PackageFormat;
  fileName: string;
  fileSizeBytes: number;
  decks: DeckSummary[];
  deckCount: number;
  deckNames: string[];
  notetypes: NotetypeSummary[];
  noteCount: number;
  cardCount: number;
  revlogCount: number;
  hasScheduling: boolean;
  presetNames: string[];
  mediaFileCount: number;
  mediaRefs: MediaRefSummary;
  missingMediaNames: string[];
  editableNoteCount: number;
  readonlyNoteCount: number;
}

export interface NoteListItem {
  noteId: number;
  guid: string;
  deckName: string;
  notetypeId: number;
  notetypeName: string;
  eligibility: NoteEligibility;
  readonlyReason?: string;
  previewFront: string;
  previewBackOrText: string;
  tags: string[];
  hasReviewedCard: boolean;
}

export interface NoteFieldDetail {
  index: number;
  name: string;
  value: string;
  editable: boolean;
  locked: boolean;
  lockReason?: string;
  hasHtml: boolean;
  hasMedia: boolean;
  mediaNames: string[];
}

export interface NoteCardSummary {
  id: number;
  ord: number;
  did: number;
  deckName: string;
  type: number;
  queue: number;
  reps: number;
  lapses: number;
  ivl: number;
  hasReviewed: boolean;
}

export interface NoteDetail {
  noteId: number;
  guid: string;
  mid: number;
  notetypeName: string;
  deckName: string;
  tags: string[];
  eligibility: NoteEligibility;
  readonlyReason?: string;
  sortFieldIndex: number;
  fields: NoteFieldDetail[];
  cards: NoteCardSummary[];
  hasReviewedCard: boolean;
}

export interface BatchNoteEdit {
  noteId: number;
  fieldIndex?: number;
  fieldName?: string;
  newValue: string;
}

export interface FieldEditError {
  noteId: number;
  fieldIndex?: number;
  fieldName?: string;
  message: string;
}

export interface NoteDiffSummary {
  noteId: number;
  guid: string;
  notetypeName: string;
  deckName: string;
  fieldIndex: number;
  fieldName: string;
  beforeValue: string;
  afterValue: string;
  changed: boolean;
}

export interface BatchValidationResult {
  valid: boolean;
  fieldErrors: FieldEditError[];
  diffs: NoteDiffSummary[];
}

export interface ExportResult {
  bytes: Uint8Array;
  fileName: string;
  format: PackageFormat;
  mode: "edit" | "noop";
  editedNoteCount: number;
  diffs: NoteDiffSummary[];
}

export type WorkerRequest =
  | {
      type: "open";
      requestId: number;
      file: File;
    }
  | {
      type: "search";
      requestId: number;
      query: string;
      deckFilter?: string;
      notetypeFilter?: string;
      page: number;
      pageSize: number;
    }
  | {
      type: "get-note";
      requestId: number;
      noteId: number;
    }
  | {
      type: "validate-batch";
      requestId: number;
      edits: BatchNoteEdit[];
    }
  | {
      type: "export-batch";
      requestId: number;
      edits: BatchNoteEdit[];
    };

export type WorkerResponse =
  | {
      type: "opened";
      requestId: number;
      inspection: PackageInspection;
    }
  | {
      type: "search-result";
      requestId: number;
      totalMatches: number;
      page: number;
      pageSize: number;
      items: NoteListItem[];
    }
  | {
      type: "note-detail";
      requestId: number;
      note: NoteDetail;
    }
  | {
      type: "batch-validated";
      requestId: number;
      valid: boolean;
      fieldErrors: FieldEditError[];
      diffs: NoteDiffSummary[];
    }
  | {
      type: "exported";
      requestId: number;
      result: ExportResult;
    }
  | {
      type: "batch-error";
      requestId: number;
      error: {
        code: "INVALID_EDIT";
        message: string;
        fieldErrors: FieldEditError[];
      };
    }
  | {
      type: "error";
      requestId: number;
      error: SerializedEngineError;
    };
