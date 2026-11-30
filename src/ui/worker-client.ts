import type {
  BatchNoteEdit,
  BatchValidationResult,
  BulkReplacePreviewResult,
  BulkReplaceRequest,
  DeckDiffMatchMode,
  DeckDiffReport,
  EngineErrorCode,
  ExportResult,
  FieldEditError,
  MediaFileResult,
  NoteDetail,
  NoteListItem,
  PackageInspection,
  SearchQuickFilter,
  TableExportOptions,
  TableExportResult,
  WorkerRequest,
  WorkerResponse,
} from "../engine/types.ts";

export interface WorkerSearchResult {
  totalMatches: number;
  page: number;
  pageSize: number;
  items: NoteListItem[];
}

export class WorkerClientError extends Error {
  readonly code: EngineErrorCode;
  readonly fieldErrors: FieldEditError[];

  constructor(
    code: EngineErrorCode,
    message: string,
    fieldErrors: FieldEditError[] = []
  ) {
    super(message);
    this.name = "WorkerClientError";
    this.code = code;
    this.fieldErrors = fieldErrors;
  }
}

interface PendingRequest {
  resolve: (value: WorkerResponse) => void;
  reject: (reason: unknown) => void;
}

export class ApkgWorkerClient {
  private worker: Worker | null = null;
  private nextRequestId = 1;
  private pending = new Map<number, PendingRequest>();

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;

    const worker = new Worker(
      new URL("../worker/apkg.worker.ts", import.meta.url),
      { type: "module" }
    );

    worker.addEventListener("message", (event: MessageEvent<WorkerResponse>) => {
      const msg = event.data;
      const entry = this.pending.get(msg.requestId);
      if (!entry) return;
      this.pending.delete(msg.requestId);

      if (msg.type === "error") {
        entry.reject(new WorkerClientError(msg.error.code, msg.error.message));
        return;
      }
      if (msg.type === "batch-error") {
        entry.reject(
          new WorkerClientError(
            msg.error.code,
            msg.error.message,
            msg.error.fieldErrors
          )
        );
        return;
      }
      entry.resolve(msg);
    });

    worker.addEventListener("error", () => {
      this.rejectAll(
        new WorkerClientError(
          "INTERNAL_ERROR",
          "The deck processing worker encountered an unexpected failure."
        )
      );
      this.terminate();
    });

    this.worker = worker;
    return worker;
  }

  private rejectAll(reason: unknown): void {
    for (const [, entry] of this.pending) {
      entry.reject(reason);
    }
    this.pending.clear();
  }

  private send<T extends WorkerResponse>(
    buildRequest: (requestId: number) => WorkerRequest
  ): Promise<T> {
    const worker = this.ensureWorker();
    const requestId = this.nextRequestId++;
    const req = buildRequest(requestId);
    return new Promise<T>((resolve, reject) => {
      this.pending.set(requestId, {
        resolve: (value) => resolve(value as T),
        reject,
      });
      worker.postMessage(req);
    });
  }

  async open(file: File): Promise<PackageInspection> {
    const res = await this.send<Extract<WorkerResponse, { type: "opened" }>>(
      (requestId) => ({
        type: "open",
        requestId,
        file,
      })
    );
    return res.inspection;
  }

  async search(params: {
    query: string;
    deckFilter?: string;
    notetypeFilter?: string;
    quickFilter?: SearchQuickFilter;
    onlyNoteIds?: number[];
    currentDrafts?: BatchNoteEdit[];
    page: number;
    pageSize: number;
  }): Promise<WorkerSearchResult> {
    const res = await this.send<
      Extract<WorkerResponse, { type: "search-result" }>
    >((requestId) => ({
      type: "search",
      requestId,
      query: params.query,
      deckFilter: params.deckFilter,
      notetypeFilter: params.notetypeFilter,
      quickFilter: params.quickFilter,
      onlyNoteIds: params.onlyNoteIds,
      currentDrafts: params.currentDrafts,
      page: params.page,
      pageSize: params.pageSize,
    }));
    return {
      totalMatches: res.totalMatches,
      page: res.page,
      pageSize: res.pageSize,
      items: res.items,
    };
  }

  async getNote(noteId: number): Promise<NoteDetail> {
    const res = await this.send<
      Extract<WorkerResponse, { type: "note-detail" }>
    >((requestId) => ({
      type: "get-note",
      requestId,
      noteId,
    }));
    return res.note;
  }

  async getMedia(fileName: string): Promise<MediaFileResult | null> {
    const res = await this.send<
      Extract<WorkerResponse, { type: "media-file" }>
    >((requestId) => ({
      type: "get-media",
      requestId,
      fileName,
    }));
    return res.file;
  }

  async validateBatch(edits: BatchNoteEdit[]): Promise<BatchValidationResult> {
    const res = await this.send<
      Extract<WorkerResponse, { type: "batch-validated" }>
    >((requestId) => ({
      type: "validate-batch",
      requestId,
      edits,
    }));
    return {
      valid: res.valid,
      fieldErrors: res.fieldErrors,
      diffs: res.diffs,
    };
  }

  async exportBatch(edits: BatchNoteEdit[]): Promise<ExportResult> {
    const res = await this.send<Extract<WorkerResponse, { type: "exported" }>>(
      (requestId) => ({
        type: "export-batch",
        requestId,
        edits,
      })
    );
    return res.result;
  }

  async exportTable(options: TableExportOptions): Promise<TableExportResult> {
    const res = await this.send<
      Extract<WorkerResponse, { type: "table-exported" }>
    >((requestId) => ({
      type: "export-table",
      requestId,
      options,
    }));
    return res.result;
  }

  async previewBulkReplace(
    params: BulkReplaceRequest
  ): Promise<BulkReplacePreviewResult> {
    const res = await this.send<
      Extract<WorkerResponse, { type: "bulk-replace-preview" }>
    >((requestId) => ({
      type: "preview-bulk-replace",
      requestId,
      params,
    }));
    return res.result;
  }

  async diffDecks(
    fileA: File,
    fileB: File,
    matchMode: DeckDiffMatchMode
  ): Promise<DeckDiffReport> {
    const res = await this.send<
      Extract<WorkerResponse, { type: "decks-diffed" }>
    >((requestId) => ({
      type: "diff-decks",
      requestId,
      fileA,
      fileB,
      matchMode,
    }));
    return res.report;
  }

  terminate(): void {
    this.rejectAll(
      new WorkerClientError("CANCELLED", "Deck operation was cancelled.")
    );
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
  }
}
