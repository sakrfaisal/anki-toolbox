import { PACKAGE_LIMITS } from "./engine/limits.ts";
import type {
  NoteDetail,
  NoteListItem,
  PackageInspection,
  WorkerRequest,
  WorkerResponse,
} from "./engine/types.ts";

const fileInput = document.getElementById("apkg-file") as HTMLInputElement;
const cancelBtn = document.getElementById("cancel-btn") as HTMLButtonElement;
const statusBanner = document.getElementById("status-banner") as HTMLParagraphElement;
const workstation = document.getElementById("workstation") as HTMLElement;
const workbench = document.getElementById("workbench") as HTMLElement;

const packageFormat = document.getElementById("package-format") as HTMLElement;
const sumDecks = document.getElementById("sum-decks") as HTMLElement;
const sumNotesCards = document.getElementById("sum-notes-cards") as HTMLElement;
const sumScheduling = document.getElementById("sum-scheduling") as HTMLElement;
const sumPresets = document.getElementById("sum-presets") as HTMLElement;
const sumMedia = document.getElementById("sum-media") as HTMLElement;
const sumMediaRefs = document.getElementById("sum-media-refs") as HTMLElement;
const unsupportedSummary = document.getElementById("unsupported-summary") as HTMLParagraphElement;
const emptyEditor = document.getElementById("empty-editor") as HTMLParagraphElement;

const editSection = document.getElementById("edit-section") as HTMLElement;
const editForm = document.getElementById("edit-form") as HTMLFormElement;
const noteSelect = document.getElementById("note-select") as HTMLSelectElement;
const noteFront = document.getElementById("note-front") as HTMLPreElement;
const backPrefixInput = document.getElementById("back-prefix") as HTMLTextAreaElement;
const backError = document.getElementById("back-error") as HTMLSpanElement;
const suffixGroup = document.getElementById("suffix-group") as HTMLDivElement;
const backSuffix = document.getElementById("back-suffix") as HTMLPreElement;
const diffBefore = document.getElementById("diff-before") as HTMLPreElement;
const diffAfter = document.getElementById("diff-after") as HTMLPreElement;
const exportEditBtn = document.getElementById("export-edit-btn") as HTMLButtonElement;
const exportNoopBtn = document.getElementById("export-noop-btn") as HTMLButtonElement;

let activeWorker: Worker | null = null;
let currentRequestId = 0;
let currentInspection: PackageInspection | null = null;
let currentNotes: NoteListItem[] = [];
let activeNoteDetail: NoteDetail | null = null;
let isBusy = false;

function setStatus(message: string, tone: "info" | "error" = "info"): void {
  statusBanner.textContent = message;
  statusBanner.dataset.tone = tone;
}

function setBusy(busy: boolean): void {
  isBusy = busy;
  exportEditBtn.disabled =
    busy || !currentInspection || currentInspection.editableNoteCount === 0;
  exportNoopBtn.disabled = busy || !currentInspection;
  cancelBtn.disabled = !fileInput.value;
  cancelBtn.hidden = cancelBtn.disabled;
}

function terminateWorker(): void {
  if (activeWorker) {
    activeWorker.terminate();
    activeWorker = null;
  }
}

function closeWorkspace(): void {
  workbench.hidden = true;
  workstation.classList.remove("has-package");
}

function clearState(statusMessage: string): void {
  currentRequestId++;
  terminateWorker();
  currentInspection = null;
  currentNotes = [];
  activeNoteDetail = null;
  fileInput.value = "";
  closeWorkspace();
  noteSelect.replaceChildren();
  noteFront.textContent = "";
  backPrefixInput.value = "";
  backPrefixInput.removeAttribute("aria-invalid");
  backError.hidden = true;
  backError.textContent = "";
  suffixGroup.hidden = true;
  backSuffix.textContent = "";
  diffBefore.textContent = "";
  diffAfter.textContent = "";
  setBusy(false);
  setStatus(statusMessage, "info");
}

function createWorker(): Worker {
  terminateWorker();
  const worker = new Worker(
    new URL("./worker/apkg.worker.ts", import.meta.url),
    { type: "module" }
  );
  worker.addEventListener("message", handleWorkerMessage);
  worker.addEventListener("error", (event) => {
    if (activeWorker !== worker) return;
    currentInspection = null;
    terminateWorker();
    closeWorkspace();
    setBusy(false);
    setStatus(`Worker error: ${event.message || "Unknown failure"}`, "error");
  });
  activeWorker = worker;
  return worker;
}

function postToWorker(req: WorkerRequest): void {
  if (!activeWorker) {
    createWorker();
  }
  activeWorker!.postMessage(req);
}

function editableTargetFieldIndex(note: NoteDetail): number {
  if (note.eligibility === "cloze") return 0;
  return note.fields.length > 1 ? 1 : 0;
}

function handleWorkerMessage(event: MessageEvent<WorkerResponse>): void {
  const msg = event.data;
  if (msg.requestId !== currentRequestId) {
    return;
  }

  if (msg.type === "error") {
    setBusy(false);
    setStatus(msg.error.message, "error");
    return;
  }

  if (msg.type === "batch-error") {
    setBusy(false);
    const firstErr = msg.error.fieldErrors[0]?.message ?? msg.error.message;
    backPrefixInput.setAttribute("aria-invalid", "true");
    backError.hidden = false;
    backError.textContent = firstErr;
    setStatus(firstErr, "error");
    return;
  }

  if (msg.type === "opened") {
    currentInspection = msg.inspection;
    renderInspection(msg.inspection);
    if (msg.inspection.editableNoteCount > 0) {
      currentRequestId++;
      postToWorker({
        type: "search",
        requestId: currentRequestId,
        query: "",
        page: 0,
        pageSize: 50,
      });
    } else {
      setBusy(false);
      setStatus(`Opened ${msg.inspection.fileName}.`, "info");
    }
    return;
  }

  if (msg.type === "search-result") {
    currentNotes = msg.items.filter((n) => n.eligibility !== "readonly");
    populateNoteSelect(currentNotes);
    if (currentNotes.length > 0) {
      currentRequestId++;
      postToWorker({
        type: "get-note",
        requestId: currentRequestId,
        noteId: currentNotes[0].noteId,
      });
    } else {
      setBusy(false);
      setStatus(`Opened ${currentInspection?.fileName ?? "package"}.`, "info");
    }
    return;
  }

  if (msg.type === "note-detail") {
    activeNoteDetail = msg.note;
    renderNoteDetail(msg.note);
    setBusy(false);
    if (currentInspection) {
      setStatus(`Opened ${currentInspection.fileName}.`, "info");
    }
    return;
  }

  if (msg.type === "batch-validated") {
    if (msg.valid) {
      backPrefixInput.removeAttribute("aria-invalid");
      backError.hidden = true;
      backError.textContent = "";
    } else {
      backPrefixInput.setAttribute("aria-invalid", "true");
      backError.hidden = false;
      backError.textContent =
        msg.fieldErrors[0]?.message ?? "Invalid field edit.";
    }
    return;
  }

  if (msg.type === "exported") {
    setBusy(false);
    const { bytes, fileName, mode } = msg.result;
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const blob = new Blob([copy], { type: "application/octet-stream" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = fileName;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);

    setStatus(
      mode === "noop"
        ? `Downloaded ${fileName} without edits.`
        : `Downloaded ${fileName}.`,
      "info"
    );
  }
}

function formatLabel(format: PackageInspection["format"]): string {
  if (format === "anki21b") return "Modern (.anki21b)";
  if (format === "anki21") return "Legacy (.anki21)";
  return "Legacy (.anki2)";
}

function renderInspection(info: PackageInspection): void {
  workbench.hidden = false;
  workstation.classList.add("has-package");
  packageFormat.textContent = formatLabel(info.format);
  sumDecks.textContent = `${info.deckCount} (${info.deckNames.map((name) => name.replaceAll("::", " › ")).join(", ")})`;
  sumNotesCards.textContent = `${info.noteCount} notes / ${info.cardCount} cards`;
  const reviews = info.revlogCount;
  sumScheduling.textContent =
    reviews > 0
      ? `${reviews} recorded ${reviews === 1 ? "review" : "reviews"}`
      : info.hasScheduling
        ? "Scheduling included"
        : "No study history in this file";
  sumPresets.textContent =
    info.presetNames.length > 0 ? info.presetNames.join(", ") : "None";
  sumMedia.textContent = `${info.mediaFileCount} files`;
  sumMediaRefs.textContent =
    info.missingMediaNames.length === 0
      ? `${info.mediaRefs.availableCount} of ${info.mediaRefs.referencedCount} found`
      : `${info.missingMediaNames.length} missing: ${info.missingMediaNames.join(", ")}`;

  const count = info.readonlyNoteCount;
  editSection.hidden = false;
  editForm.hidden = info.editableNoteCount === 0;
  emptyEditor.hidden = !editForm.hidden;
  unsupportedSummary.hidden = editForm.hidden || count === 0;
  unsupportedSummary.textContent = `${count} ${count === 1 ? "note" : "notes"} outside the editing scope will be preserved.`;
}

function populateNoteSelect(notes: NoteListItem[]): void {
  const options = document.createDocumentFragment();
  for (const note of notes) {
    const option = document.createElement("option");
    option.value = String(note.noteId);
    const front = note.previewFront.slice(0, 40);
    const back = note.previewBackOrText.slice(0, 28);
    option.textContent = `${front || back || "Untitled note"} (${note.deckName.replaceAll("::", " › ")})`;
    options.append(option);
  }
  noteSelect.replaceChildren(options);
}

function renderNoteDetail(note: NoteDetail): void {
  const targetIdx = editableTargetFieldIndex(note);
  const frontField = note.fields[0]?.value ?? "";
  const targetField = note.fields[targetIdx]?.value ?? "";

  noteFront.textContent =
    note.eligibility === "cloze"
      ? `${note.notetypeName} (${note.eligibility})`
      : frontField || "Empty";
  backPrefixInput.value = targetField;
  backPrefixInput.removeAttribute("aria-invalid");
  backError.hidden = true;
  backError.textContent = "";
  suffixGroup.hidden = true;
  backSuffix.textContent = "";
  diffBefore.textContent = targetField;
  diffAfter.textContent = targetField;
}

fileInput.addEventListener("change", () => {
  const file = fileInput.files?.[0];
  if (!file) {
    return;
  }

  if (file.size > PACKAGE_LIMITS.maxArchiveBytes) {
    clearState(
      `This package exceeds the ${PACKAGE_LIMITS.maxArchiveBytes / (1024 * 1024)} MiB file limit.`
    );
    statusBanner.dataset.tone = "error";
    return;
  }

  currentRequestId++;
  currentInspection = null;
  currentNotes = [];
  activeNoteDetail = null;
  closeWorkspace();
  createWorker();
  setBusy(true);
  setStatus(`Opening ${file.name}…`);

  postToWorker({
    type: "open",
    requestId: currentRequestId,
    file,
  });
});

cancelBtn.addEventListener("click", () => {
  clearState("File cleared.");
  fileInput.focus();
});

noteSelect.addEventListener("change", () => {
  const noteId = Number(noteSelect.value);
  if (!Number.isInteger(noteId)) return;
  currentRequestId++;
  setBusy(true);
  postToWorker({
    type: "get-note",
    requestId: currentRequestId,
    noteId,
  });
});

backPrefixInput.addEventListener("input", () => {
  if (!activeNoteDetail) return;
  const targetIdx = editableTargetFieldIndex(activeNoteDetail);
  diffBefore.textContent = activeNoteDetail.fields[targetIdx]?.value ?? "";
  diffAfter.textContent = backPrefixInput.value;
});

editForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (isBusy || !currentInspection || !activeNoteDetail) return;

  const targetIdx = editableTargetFieldIndex(activeNoteDetail);
  currentRequestId++;
  setBusy(true);
  setStatus("Preparing your edited deck…");
  postToWorker({
    type: "export-batch",
    requestId: currentRequestId,
    edits: [
      {
        noteId: activeNoteDetail.noteId,
        fieldIndex: targetIdx,
        newValue: backPrefixInput.value,
      },
    ],
  });
});

exportNoopBtn.addEventListener("click", () => {
  if (isBusy || !currentInspection) return;

  currentRequestId++;
  setBusy(true);
  setStatus("Preparing a copy of your deck…");
  postToWorker({
    type: "export-batch",
    requestId: currentRequestId,
    edits: [],
  });
});
