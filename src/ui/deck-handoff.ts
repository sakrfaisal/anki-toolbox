export const SAMPLE_DECK_URL = "/samples/japanese-essentials.apkg";
export const SAMPLE_DECK_FILENAME = "japanese-essentials.apkg";

const HANDOFF_DB_NAME = "anki-toolbox-handoff";
const HANDOFF_DB_VERSION = 1;
const HANDOFF_STORE_NAME = "pending";
const HANDOFF_RECORD_KEY = "latest";
const HANDOFF_PAIR_KEY = "latest-pair";
const DEFAULT_HANDOFF_MAX_AGE_MS = 5 * 60 * 1000;

interface PendingHandoffRecord {
  name: string;
  type: string;
  lastModified: number;
  bytes: ArrayBuffer;
  createdAt: number;
}

interface PendingPairRecord {
  fileA: PendingHandoffRecord;
  fileB: PendingHandoffRecord;
  createdAt: number;
}

/**
 * Fetches the built-in same-origin sample .apkg deck on demand.
 */
export async function loadSampleDeckFile(): Promise<File> {
  const res = await fetch(SAMPLE_DECK_URL);
  if (!res.ok) {
    throw new Error(`Could not load sample deck (HTTP ${res.status}).`);
  }
  const buffer = await res.arrayBuffer();
  return new File([buffer], SAMPLE_DECK_FILENAME, {
    type: "application/octet-stream",
  });
}

function openHandoffDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(HANDOFF_DB_NAME, HANDOFF_DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(HANDOFF_STORE_NAME)) {
          db.createObjectStore(HANDOFF_STORE_NAME);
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

function isPendingRecord(value: unknown): value is PendingHandoffRecord {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.name === "string" &&
    candidate.name.length > 0 &&
    typeof candidate.createdAt === "number" &&
    candidate.bytes instanceof ArrayBuffer
  );
}

function isPendingPairRecord(value: unknown): value is PendingPairRecord {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.createdAt === "number" &&
    isPendingRecord(candidate.fileA) &&
    isPendingRecord(candidate.fileB)
  );
}

function recordToFile(rec: PendingHandoffRecord): File {
  return new File([rec.bytes], rec.name, {
    type: rec.type || "application/octet-stream",
    lastModified: rec.lastModified || Date.now(),
  });
}

/**
 * Persists a chosen .apkg File locally in IndexedDB for immediate cross-page handoff.
 */
export async function savePendingDeckHandoff(file: File): Promise<boolean> {
  let bytes: ArrayBuffer;
  try {
    bytes = await file.arrayBuffer();
  } catch {
    return false;
  }

  const db = await openHandoffDb();
  if (!db) return false;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(HANDOFF_STORE_NAME, "readwrite");
      const store = tx.objectStore(HANDOFF_STORE_NAME);
      const record: PendingHandoffRecord = {
        name: file.name,
        type: file.type,
        lastModified: file.lastModified,
        bytes,
        createdAt: Date.now(),
      };
      store.put(record, HANDOFF_RECORD_KEY);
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

/**
 * Persists a before/after pair of .apkg Files locally in IndexedDB for Deck Diff handoff.
 */
export async function savePendingDeckPairHandoff(
  fileA: File,
  fileB: File
): Promise<boolean> {
  let bytesA: ArrayBuffer;
  let bytesB: ArrayBuffer;
  try {
    [bytesA, bytesB] = await Promise.all([fileA.arrayBuffer(), fileB.arrayBuffer()]);
  } catch {
    return false;
  }

  const db = await openHandoffDb();
  if (!db) return false;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(HANDOFF_STORE_NAME, "readwrite");
      const store = tx.objectStore(HANDOFF_STORE_NAME);
      const now = Date.now();
      const record: PendingPairRecord = {
        fileA: {
          name: fileA.name,
          type: fileA.type,
          lastModified: fileA.lastModified,
          bytes: bytesA,
          createdAt: now,
        },
        fileB: {
          name: fileB.name,
          type: fileB.type,
          lastModified: fileB.lastModified,
          bytes: bytesB,
          createdAt: now,
        },
        createdAt: now,
      };
      store.put(record, HANDOFF_PAIR_KEY);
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

/**
 * Reads and removes the pending local deck handoff from IndexedDB.
 */
export async function consumePendingDeckHandoff(
  maxAgeMs = DEFAULT_HANDOFF_MAX_AGE_MS
): Promise<File | null> {
  const db = await openHandoffDb();
  if (!db) return null;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(HANDOFF_STORE_NAME, "readwrite");
      const store = tx.objectStore(HANDOFF_STORE_NAME);
      const getReq = store.get(HANDOFF_RECORD_KEY);
      let resolvedFile: File | null = null;

      getReq.onsuccess = () => {
        const raw = getReq.result as unknown;
        store.delete(HANDOFF_RECORD_KEY);
        if (isPendingRecord(raw) && Date.now() - raw.createdAt <= maxAgeMs) {
          resolvedFile = recordToFile(raw);
        }
      };

      tx.oncomplete = () => {
        db.close();
        resolve(resolvedFile);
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

/**
 * Reads and removes a pending pair handoff from IndexedDB.
 */
export async function consumePendingDeckPairHandoff(
  maxAgeMs = DEFAULT_HANDOFF_MAX_AGE_MS
): Promise<{ fileA: File; fileB: File } | null> {
  const db = await openHandoffDb();
  if (!db) return null;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(HANDOFF_STORE_NAME, "readwrite");
      const store = tx.objectStore(HANDOFF_STORE_NAME);
      const getReq = store.get(HANDOFF_PAIR_KEY);
      let resolvedPair: { fileA: File; fileB: File } | null = null;

      getReq.onsuccess = () => {
        const raw = getReq.result as unknown;
        store.delete(HANDOFF_PAIR_KEY);
        if (isPendingPairRecord(raw) && Date.now() - raw.createdAt <= maxAgeMs) {
          resolvedPair = {
            fileA: recordToFile(raw.fileA),
            fileB: recordToFile(raw.fileB),
          };
        }
      };

      tx.oncomplete = () => {
        db.close();
        resolve(resolvedPair);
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

/**
 * Checks `?handoff=1` in the URL; only opens IndexedDB when present.
 */
export async function consumeHandoffFromLocation(): Promise<File | null> {
  const params = new URLSearchParams(window.location.search);
  if (params.get("handoff") !== "1") {
    return null;
  }
  params.delete("handoff");
  const remaining = params.toString();
  const cleanUrl =
    window.location.pathname +
    (remaining ? `?${remaining}` : "") +
    window.location.hash;
  window.history.replaceState(null, "", cleanUrl);
  return consumePendingDeckHandoff();
}

/**
 * Checks `?handoff=pair` in the URL; only opens IndexedDB when present.
 */
export async function consumePairHandoffFromLocation(): Promise<{
  fileA: File;
  fileB: File;
} | null> {
  const params = new URLSearchParams(window.location.search);
  if (params.get("handoff") !== "pair") {
    return null;
  }
  params.delete("handoff");
  const remaining = params.toString();
  const cleanUrl =
    window.location.pathname +
    (remaining ? `?${remaining}` : "") +
    window.location.hash;
  window.history.replaceState(null, "", cleanUrl);
  return consumePendingDeckPairHandoff();
}

const HANDOFF_TOOL_ROUTES = new Set<string>([
  "/anki-deck-editor/",
  "/anki-deck-inspector/",
  "/anki-apkg-to-csv/",
  "/anki-deck-diff/",
]);

export interface ToolAnchorHandoffOptions {
  isBusy?: () => boolean;
  onBeforeNavigate?: (targetPath: string, proceed: () => void) => void;
  onStatus?: (message: string, tone?: "info" | "error") => void;
}

/**
 * Intercepts unmodified clicks on navigation or card links to other tools so a loaded deck
 * transfers automatically via IndexedDB instead of landing on an empty tool page.
 */
export function bindToolAnchorHandoffs(
  anchors: Iterable<HTMLAnchorElement>,
  getFile: () => File | null,
  options?: ToolAnchorHandoffOptions
): void {
  let handoffInFlight = false;

  for (const link of anchors) {
    link.addEventListener("click", (event) => {
      if (
        event.defaultPrevented ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey ||
        event.button !== 0
      ) {
        return;
      }
      const file = getFile();
      if (!file) return;

      let targetUrl: URL;
      try {
        targetUrl = new URL(link.href, window.location.href);
      } catch {
        return;
      }
      if (
        targetUrl.origin !== window.location.origin ||
        targetUrl.pathname === window.location.pathname ||
        !HANDOFF_TOOL_ROUTES.has(targetUrl.pathname)
      ) {
        return;
      }

      if (options?.isBusy?.() || handoffInFlight) {
        event.preventDefault();
        return;
      }

      event.preventDefault();
      const execute = () => {
        handoffInFlight = true;
        options?.onStatus?.(`Preparing local handoff for "${file.name}"…`, "info");
        void (async () => {
          try {
            const saved = await savePendingDeckHandoff(file);
            if (!saved) {
              options?.onStatus?.(
                "Local browser handoff storage is unavailable. Open the tool directly and re-select your file.",
                "error"
              );
              return;
            }
            window.location.assign(`${targetUrl.pathname}?handoff=1`);
          } finally {
            handoffInFlight = false;
          }
        })();
      };

      if (options?.onBeforeNavigate) {
        options.onBeforeNavigate(targetUrl.pathname, execute);
      } else {
        execute();
      }
    });
  }
}
