import initSqlJs, { type SqlJsStatic } from "sql.js";
import sqlWasmUrl from "sql.js/dist/sql-wasm-browser.wasm?url";
import { ApkgSession } from "../engine/apkg-engine.ts";
import { compareDeckSnapshots, type DeckDiffSnapshot } from "../engine/deck-diff.ts";
import { PACKAGE_LIMITS } from "../engine/limits.ts";
import {
  BatchEditError,
  EngineError,
  type SerializedEngineError,
  type WorkerRequest,
  type WorkerResponse,
} from "../engine/types.ts";

export type { WorkerRequest, WorkerResponse } from "../engine/types.ts";

let sqlPromise: Promise<SqlJsStatic> | null = null;
let activeSession: ApkgSession | null = null;

function getSql(): Promise<SqlJsStatic> {
  if (!sqlPromise) {
    sqlPromise = initSqlJs({
      locateFile: () => sqlWasmUrl,
    });
  }
  return sqlPromise;
}

function serializeError(err: unknown): SerializedEngineError {
  if (err instanceof EngineError) {
    return { code: err.code, message: err.message };
  }
  return {
    code: "INTERNAL_ERROR",
    message: err instanceof Error ? err.message : "Unexpected worker error.",
  };
}

function requireSession(): ApkgSession {
  if (!activeSession) {
    throw new EngineError("CORRUPT_PACKAGE", "No active package is open.");
  }
  return activeSession;
}

self.addEventListener("message", async (event: MessageEvent<WorkerRequest>) => {
  const msg = event.data;

  try {
    if (msg.type === "open") {
      activeSession = null;
      if (msg.file.size > PACKAGE_LIMITS.maxArchiveBytes) {
        throw new EngineError(
          "ARCHIVE_TOO_LARGE",
          `Package is ${(msg.file.size / (1024 * 1024)).toFixed(1)} MiB, exceeding the ${PACKAGE_LIMITS.maxArchiveBytes / (1024 * 1024)} MiB limit.`
        );
      }

      const SQL = await getSql();
      const buffer = await msg.file.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      const session = ApkgSession.open(bytes, msg.file.name, SQL);
      const inspection = session.inspect();
      activeSession = session;

      const response: WorkerResponse = {
        type: "opened",
        requestId: msg.requestId,
        inspection,
      };
      self.postMessage(response);
      return;
    }

    if (msg.type === "search") {
      const session = requireSession();
      const res = session.search({
        query: msg.query,
        deckFilter: msg.deckFilter,
        notetypeFilter: msg.notetypeFilter,
        quickFilter: msg.quickFilter,
        onlyNoteIds: msg.onlyNoteIds,
        currentDrafts: msg.currentDrafts,
        page: msg.page,
        pageSize: msg.pageSize,
      });
      const response: WorkerResponse = {
        type: "search-result",
        requestId: msg.requestId,
        totalMatches: res.totalMatches,
        page: res.page,
        pageSize: res.pageSize,
        items: res.items,
      };
      self.postMessage(response);
      return;
    }

    if (msg.type === "get-note") {
      const session = requireSession();
      const note = session.getNote(msg.noteId);
      const response: WorkerResponse = {
        type: "note-detail",
        requestId: msg.requestId,
        note,
      };
      self.postMessage(response);
      return;
    }

    if (msg.type === "get-media") {
      const session = requireSession();
      const file = session.getMedia(msg.fileName);
      const response: WorkerResponse = {
        type: "media-file",
        requestId: msg.requestId,
        file,
      };
      if (file) {
        self.postMessage(response, { transfer: [file.bytes.buffer] });
      } else {
        self.postMessage(response);
      }
      return;
    }

    if (msg.type === "validate-batch") {
      const session = requireSession();
      const validation = session.validateBatch(msg.edits);
      const response: WorkerResponse = {
        type: "batch-validated",
        requestId: msg.requestId,
        valid: validation.valid,
        fieldErrors: validation.fieldErrors,
        diffs: validation.diffs,
      };
      self.postMessage(response);
      return;
    }

    if (msg.type === "export-batch") {
      const session = requireSession();
      try {
        const result = await session.exportBatch(msg.edits);
        const response: WorkerResponse = {
          type: "exported",
          requestId: msg.requestId,
          result,
        };
        self.postMessage(response, { transfer: [result.bytes.buffer] });
      } catch (err) {
        if (err instanceof BatchEditError) {
          const response: WorkerResponse = {
            type: "batch-error",
            requestId: msg.requestId,
            error: {
              code: "INVALID_EDIT",
              message: err.message,
              fieldErrors: err.fieldErrors,
            },
          };
          self.postMessage(response);
          return;
        }
        throw err;
      }
      return;
    }

    if (msg.type === "export-table") {
      const session = requireSession();
      const result = session.exportTable(msg.options);
      const response: WorkerResponse = {
        type: "table-exported",
        requestId: msg.requestId,
        result,
      };
      self.postMessage(response, { transfer: [result.bytes.buffer] });
      return;
    }

    if (msg.type === "preview-bulk-replace") {
      const session = requireSession();
      const result = session.previewBulkReplace(msg.params);
      const response: WorkerResponse = {
        type: "bulk-replace-preview",
        requestId: msg.requestId,
        result,
      };
      self.postMessage(response);
      return;
    }

    if (msg.type === "diff-decks") {
      const readSnapshot = async (file: File): Promise<DeckDiffSnapshot> => {
        if (file.size > PACKAGE_LIMITS.maxArchiveBytes) {
          throw new EngineError(
            "ARCHIVE_TOO_LARGE",
            `Package "${file.name}" is ${(file.size / (1024 * 1024)).toFixed(1)} MiB, exceeding the ${PACKAGE_LIMITS.maxArchiveBytes / (1024 * 1024)} MiB limit.`
          );
        }
        const SQL = await getSql();
        const bytes = new Uint8Array(await file.arrayBuffer());
        const tempSession = ApkgSession.open(bytes, file.name, SQL, {
          retainSourceBytes: false,
        });
        return tempSession.extractDiffSnapshot();
      };

      const snapA = await readSnapshot(msg.fileA);
      const snapB = await readSnapshot(msg.fileB);
      const report = compareDeckSnapshots(snapA, snapB, msg.matchMode);
      const response: WorkerResponse = {
        type: "decks-diffed",
        requestId: msg.requestId,
        report,
      };
      self.postMessage(response);
      return;
    }
  } catch (err) {
    const response: WorkerResponse = {
      type: "error",
      requestId: msg.requestId,
      error: serializeError(err),
    };
    self.postMessage(response);
  }
});
