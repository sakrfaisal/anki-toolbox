import initSqlJs, { type SqlJsStatic } from "sql.js";
import sqlWasmUrl from "sql.js/dist/sql-wasm-browser.wasm?url";
import { ApkgSession } from "../engine/apkg-engine.ts";
import { PACKAGE_LIMITS } from "../engine/limits.ts";
import {
  EngineError,
  type ExportResult,
  type PackageInspection,
  type SerializedEngineError,
} from "../engine/types.ts";

export type WorkerRequest =
  | {
      type: "open";
      requestId: number;
      file: File;
    }
  | {
      type: "export-edit";
      requestId: number;
      noteId: number;
      newPrefix: string;
    }
  | {
      type: "export-noop";
      requestId: number;
    };

export type WorkerResponse =
  | {
      type: "opened";
      requestId: number;
      inspection: PackageInspection;
    }
  | {
      type: "exported";
      requestId: number;
      result: ExportResult;
    }
  | {
      type: "error";
      requestId: number;
      error: SerializedEngineError;
    };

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

    if (msg.type === "export-noop") {
      if (!activeSession) {
        throw new EngineError("CORRUPT_PACKAGE", "No active package is open.");
      }
      const result = await activeSession.exportNoop();
      const response: WorkerResponse = {
        type: "exported",
        requestId: msg.requestId,
        result,
      };
      self.postMessage(response, { transfer: [result.bytes.buffer] });
      return;
    }

    if (msg.type === "export-edit") {
      if (!activeSession) {
        throw new EngineError("CORRUPT_PACKAGE", "No active package is open.");
      }
      const result = await activeSession.exportWithBackEdit(
        msg.noteId,
        msg.newPrefix
      );
      const response: WorkerResponse = {
        type: "exported",
        requestId: msg.requestId,
        result,
      };
      self.postMessage(response, { transfer: [result.bytes.buffer] });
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
