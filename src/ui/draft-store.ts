import type { BatchNoteEdit, BatchTagEdit } from "../engine/types.ts";

const DRAFT_DB_NAME = "anki-toolbox-drafts";
const DRAFT_DB_VERSION = 1;
const DRAFT_STORE_NAME = "sessions";
const MAX_DRAFT_AGE_MS = 14 * 24 * 60 * 60 * 1000;

export interface SavedDraftRecord {
  key: string;
  fileName: string;
  fileSizeBytes: number;
  updatedAt: number;
  fieldDrafts: BatchNoteEdit[];
  tagDrafts: BatchTagEdit[];
}

function openDraftDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DRAFT_DB_NAME, DRAFT_DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(DRAFT_STORE_NAME)) {
          db.createObjectStore(DRAFT_STORE_NAME, { keyPath: "key" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function toHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

/**
 * Computes a fast local fingerprint from filename, byte size, and head/tail slices
 * without buffering or hashing an entire 50 MiB file.
 */
export async function computeDeckFingerprint(file: File): Promise<string> {
  const SLICE_LEN = 64 * 1024;
  const headSlice = await file.slice(0, Math.min(file.size, SLICE_LEN)).arrayBuffer();
  const tailStart = Math.max(0, file.size - SLICE_LEN);
  const tailSlice = await file.slice(tailStart, file.size).arrayBuffer();

  const combined = new Uint8Array(headSlice.byteLength + tailSlice.byteLength);
  combined.set(new Uint8Array(headSlice), 0);
  combined.set(new Uint8Array(tailSlice), headSlice.byteLength);

  if (typeof crypto !== "undefined" && crypto.subtle) {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", combined));
    return `${file.name}:${file.size}:${toHex(digest).slice(0, 24)}`;
  }
  return `${file.name}:${file.size}:${combined.byteLength}`;
}

export async function saveDeckDrafts(
  key: string,
  fileName: string,
  fileSizeBytes: number,
  fieldDrafts: BatchNoteEdit[],
  tagDrafts: BatchTagEdit[]
): Promise<boolean> {
  if (fieldDrafts.length === 0 && tagDrafts.length === 0) {
    return clearDeckDrafts(key);
  }
  const db = await openDraftDb();
  if (!db) return false;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(DRAFT_STORE_NAME, "readwrite");
      const store = tx.objectStore(DRAFT_STORE_NAME);
      const record: SavedDraftRecord = {
        key,
        fileName,
        fileSizeBytes,
        updatedAt: Date.now(),
        fieldDrafts,
        tagDrafts,
      };
      store.put(record);
      tx.oncomplete = () => {
        db.close();
        resolve(true);
      };
      tx.onerror = () => {
        db.close();
        resolve(false);
      };
      tx.onabort = () => {
        db.close();
        resolve(false);
      };
    } catch {
      db.close();
      resolve(false);
    }
  });
}

function isValidDraftRecord(raw: unknown): raw is SavedDraftRecord {
  if (!raw || typeof raw !== "object") return false;
  const r = raw as Record<string, unknown>;
  return (
    typeof r.key === "string" &&
    typeof r.fileName === "string" &&
    typeof r.fileSizeBytes === "number" &&
    typeof r.updatedAt === "number" &&
    Array.isArray(r.fieldDrafts) &&
    Array.isArray(r.tagDrafts)
  );
}

export async function loadDeckDrafts(key: string): Promise<SavedDraftRecord | null> {
  const db = await openDraftDb();
  if (!db) return null;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(DRAFT_STORE_NAME, "readonly");
      const store = tx.objectStore(DRAFT_STORE_NAME);
      const req = store.get(key);
      let found: SavedDraftRecord | null = null;
      req.onsuccess = () => {
        const raw = req.result as unknown;
        if (
          isValidDraftRecord(raw) &&
          Date.now() - raw.updatedAt <= MAX_DRAFT_AGE_MS &&
          (raw.fieldDrafts.length > 0 || raw.tagDrafts.length > 0)
        ) {
          found = raw;
        }
      };
      tx.oncomplete = () => {
        db.close();
        resolve(found);
      };
      tx.onerror = () => {
        db.close();
        resolve(null);
      };
      tx.onabort = () => {
        db.close();
        resolve(null);
      };
    } catch {
      db.close();
      resolve(null);
    }
  });
}

export async function clearDeckDrafts(key: string): Promise<boolean> {
  const db = await openDraftDb();
  if (!db) return false;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(DRAFT_STORE_NAME, "readwrite");
      tx.objectStore(DRAFT_STORE_NAME).delete(key);
      tx.oncomplete = () => {
        db.close();
        resolve(true);
      };
      tx.onerror = () => {
        db.close();
        resolve(false);
      };
      tx.onabort = () => {
        db.close();
        resolve(false);
      };
    } catch {
      db.close();
      resolve(false);
    }
  });
}
