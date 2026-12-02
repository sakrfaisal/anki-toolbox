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
  | "custom"
  | "readonly";

export interface NoteSoundRef {
  fileName: string;
  available: boolean;
}

export interface MediaFileResult {
  fileName: string;
  mimeType: string;
  bytes: Uint8Array;
}

export type TableExportFormat = "csv" | "tsv" | "json" | "markdown";

export type SearchQuickFilter =
  | "all"
  | "editable"
  | "readonly"
  | "cloze"
  | "media"
  | "duplicates";

export type SearchSortBy =
  | "default"
  | "front-asc"
  | "front-desc"
  | "lapses-desc"
  | "reps-desc"
  | "edited-first";

export type WorkerProgressStage =
  | "reading-zip"
  | "validating-db"
  | "indexing-notes"
  | "writing-db"
  | "packaging"
  | "comparing"
  | "done";

export interface MediaFileSizeItem {
  name: string;
  bytes: number;
  referenced: boolean;
}

export interface CardStateBreakdown {
  newCount: number;
  learningCount: number;
  reviewCount: number;
  suspendedCount: number;
  buriedCount: number;
}

export interface DuplicateGroup {
  key: string;
  displayText: string;
  noteIds: number[];
  count: number;
}

export interface BulkReplaceRequest {
  find: string;
  replace: string;
  useRegex: boolean;
  matchCase: boolean;
  wholeWord: boolean;
  scope: "filtered" | "all";
  fieldTarget: "all" | "front" | "back";
  query?: string;
  deckFilter?: string;
  notetypeFilter?: string;
  quickFilter?: SearchQuickFilter;
  onlyNoteIds?: number[];
  currentDrafts?: BatchNoteEdit[];
}

export interface BulkReplacePreviewResult {
  valid: boolean;
  error?: string;
  matchedNotesCount: number;
  matchedFieldsCount: number;
  skippedReadonlyCount: number;
  validationErrors: FieldEditError[];
  sampleDiffs: NoteDiffSummary[];
  proposedEdits: BatchNoteEdit[];
  revertedTargets?: { noteId: number; fieldIndex: number }[];
}

export type DeckDiffMatchMode = "guid" | "first-field";

export interface DeckDiffFieldChange {
  fieldIndex: number;
  fieldName: string;
  beforeValue: string;
  afterValue: string;
}

export interface DeckDiffNoteEntry {
  kind: "added" | "removed" | "modified" | "tags-only" | "moved";
  matchKey: string;
  guid: string;
  noteIdBefore?: number;
  noteIdAfter?: number;
  deckBefore?: string;
  deckAfter?: string;
  notetypeBefore?: string;
  notetypeAfter?: string;
  previewTitle: string;
  previewSubtitle: string;
  fieldChanges: DeckDiffFieldChange[];
  tagsAdded: string[];
  tagsRemoved: string[];
  fieldsSnapshot?: { name: string; value: string }[];
}

export interface DeckDiffReport {
  matchMode: DeckDiffMatchMode;
  deckA: {
    fileName: string;
    fileSizeBytes: number;
    format: PackageFormat;
    noteCount: number;
    cardCount: number;
    deckCount: number;
    mediaFileCount: number;
  };
  deckB: {
    fileName: string;
    fileSizeBytes: number;
    format: PackageFormat;
    noteCount: number;
    cardCount: number;
    deckCount: number;
    mediaFileCount: number;
  };
  addedCount: number;
  removedCount: number;
  modifiedCount: number;
  tagsOnlyCount: number;
  movedCount: number;
  unchangedCount: number;
  decksAdded: string[];
  decksRemoved: string[];
  notetypesAdded: string[];
  notetypesRemoved: string[];
  mediaAdded: string[];
  mediaRemoved: string[];
  entries: DeckDiffNoteEntry[];
  truncatedEntries: boolean;
}

export interface TableExportOptions {
  format: TableExportFormat;
  query?: string;
  deckFilter?: string;
  notetypeFilter?: string;
  stripHtml: boolean;
  includeTags: boolean;
  includeDeck: boolean;
  includeNotetype: boolean;
  includeStudyState: boolean;
  utf8Bom: boolean;
  ankiImportHeaders?: boolean;
  columnMode?: "positional" | "union";
  selectedColumns?: string[];
}

export interface TablePreviewResult {
  rowCount: number;
  columnNames: string[];
  allColumnNames: string[];
  previewRows: string[][];
}

export interface TableExportResult {
  bytes: Uint8Array;
  fileName: string;
  mimeType: string;
  rowCount: number;
  columnNames: string[];
  allColumnNames: string[];
  previewRows: string[][];
}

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

export interface TagCountItem {
  name: string;
  count: number;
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
  unusedMediaNames: string[];
  unusedMediaTotalBytes: number;
  hasDynamicTemplateScripts: boolean;
  largestMediaFiles: MediaFileSizeItem[];
  cardStates: CardStateBreakdown;
  duplicateGroups: DuplicateGroup[];
  duplicateNoteCount: number;
  editableNoteCount: number;
  readonlyNoteCount: number;
  allTags: TagCountItem[];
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
  hasMedia: boolean;
  isDuplicate: boolean;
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
  soundRefs: NoteSoundRef[];
  imageRefs: NoteSoundRef[];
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

export interface BatchTagEdit {
  noteId: number;
  tags: string[];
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

export interface TagDiffSummary {
  noteId: number;
  guid: string;
  notetypeName: string;
  deckName: string;
  beforeTags: string[];
  afterTags: string[];
  added: string[];
  removed: string[];
  changed: boolean;
}

export interface BatchValidationResult {
  valid: boolean;
  fieldErrors: FieldEditError[];
  diffs: NoteDiffSummary[];
  tagDiffs: TagDiffSummary[];
}

export interface BulkTagRequest {
  action: "add" | "remove" | "rename";
  tag: string;
  newTag?: string;
  scope: "filtered" | "all";
  query?: string;
  deckFilter?: string;
  notetypeFilter?: string;
  quickFilter?: SearchQuickFilter;
  onlyNoteIds?: number[];
  currentDrafts?: BatchNoteEdit[];
  currentTagDrafts?: BatchTagEdit[];
}

export interface BulkTagPreviewResult {
  valid: boolean;
  error?: string;
  matchedNotesCount: number;
  proposedEdits: BatchTagEdit[];
  sampleDiffs: TagDiffSummary[];
}

export interface PruneMediaResult {
  bytes: Uint8Array;
  fileName: string;
  format: PackageFormat;
  removedCount: number;
  savedBytes: number;
  remainingMediaCount: number;
}

export interface ExportResult {
  bytes: Uint8Array;
  fileName: string;
  format: PackageFormat;
  mode: "edit" | "noop";
  editedNoteCount: number;
  diffs: NoteDiffSummary[];
  tagDiffs: TagDiffSummary[];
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
      quickFilter?: SearchQuickFilter;
      sortBy?: SearchSortBy;
      onlyNoteIds?: number[];
      currentDrafts?: BatchNoteEdit[];
      currentTagDrafts?: BatchTagEdit[];
      page: number;
      pageSize: number;
    }
  | {
      type: "get-note";
      requestId: number;
      noteId: number;
    }
  | {
      type: "get-media";
      requestId: number;
      fileName: string;
    }
  | {
      type: "validate-batch";
      requestId: number;
      edits: BatchNoteEdit[];
      tagEdits?: BatchTagEdit[];
    }
  | {
      type: "export-batch";
      requestId: number;
      edits: BatchNoteEdit[];
      tagEdits?: BatchTagEdit[];
    }
  | {
      type: "preview-table";
      requestId: number;
      options: TableExportOptions;
    }
  | {
      type: "export-table";
      requestId: number;
      options: TableExportOptions;
    }
  | {
      type: "preview-bulk-replace";
      requestId: number;
      params: BulkReplaceRequest;
    }
  | {
      type: "preview-bulk-tags";
      requestId: number;
      params: BulkTagRequest;
    }
  | {
      type: "export-pruned-media";
      requestId: number;
      namesToRemove?: string[];
    }
  | {
      type: "diff-decks";
      requestId: number;
      fileA: File;
      fileB: File;
      matchMode: DeckDiffMatchMode;
    };

export type WorkerResponse =
  | {
      type: "progress";
      requestId: number;
      stage: WorkerProgressStage;
      percent: number;
      message: string;
    }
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
      type: "media-file";
      requestId: number;
      file: MediaFileResult | null;
    }
  | {
      type: "batch-validated";
      requestId: number;
      valid: boolean;
      fieldErrors: FieldEditError[];
      diffs: NoteDiffSummary[];
      tagDiffs: TagDiffSummary[];
    }
  | {
      type: "exported";
      requestId: number;
      result: ExportResult;
    }
  | {
      type: "table-preview";
      requestId: number;
      result: TablePreviewResult;
    }
  | {
      type: "table-exported";
      requestId: number;
      result: TableExportResult;
    }
  | {
      type: "bulk-replace-preview";
      requestId: number;
      result: BulkReplacePreviewResult;
    }
  | {
      type: "bulk-tags-preview";
      requestId: number;
      result: BulkTagPreviewResult;
    }
  | {
      type: "pruned-media-exported";
      requestId: number;
      result: PruneMediaResult;
    }
  | {
      type: "decks-diffed";
      requestId: number;
      report: DeckDiffReport;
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
