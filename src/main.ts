import { validateBackPrefixEdit } from "./engine/apkg-engine.ts";
import { PACKAGE_LIMITS } from "./engine/limits.ts";
import type { BasicNoteSummary, PackageInspection } from "./engine/types.ts";
import type { WorkerRequest, WorkerResponse } from "./worker/apkg.worker.ts";

const fileInput = document.getElementById("apkg-file") as HTMLInputElement;
const cancelBtn = document.getElementById("cancel-btn") as HTMLButtonElement;
const statusBanner = document.getElementById("status-banner") as HTMLDivElement;

const inspectSection = document.getElementById("inspect-section") as HTMLElement;
const sumDecks = document.getElementById("sum-decks") as HTMLElement;
const sumNotesCards = document.getElementById("sum-notes-cards") as HTMLElement;
const sumScheduling = document.getElementById("sum-scheduling") as HTMLElement;
const sumPresets = document.getElementById("sum-presets") as HTMLElement;
const sumMedia = document.getElementById("sum-media") as HTMLElement;
const sumMediaRefs = document.getElementById("sum-media-refs") as HTMLElement;
const unsupportedSummary = document.getElementById("unsupported-summary") as HTMLParagraphElement;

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
let isBusy = false;

function setStatus(message: string, tone: "info" | "error" = "info"): void {
  statusBanner.textContent = message;
  statusBanner.dataset.tone = tone;
}

function setBusy(busy: boolean): void {
  isBusy = busy;
  exportEditBtn.disabled = busy || !currentInspection || currentInspection.basicNotes.length === 0;
  exportNoopBtn.disabled = busy || !currentInspection;
  cancelBtn.disabled = !busy && !currentInspection;
}

function terminateWorker(): void {
  if (activeWorker) {
    activeWorker.terminate();
    activeWorker = null;
  }
}

function clearState(statusMessage = "Select a modern .apkg file to inspect."): void {
  currentRequestId++;
  terminateWorker();
  currentInspection = null;
  fileInput.value = "";
  inspectSection.hidden = true;
  editSection.hidden = true;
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

function handleWorkerMessage(event: MessageEvent<WorkerResponse>): void {
  const msg = event.data;
  if (msg.requestId !== currentRequestId) {
    // Discard stale results from cancelled or superseded requests
    return;
  }

  setBusy(false);

  if (msg.type === "error") {
    currentInspection = null;
    inspectSection.hidden = true;
    editSection.hidden = true;
    setStatus(`[${msg.error.code}] ${msg.error.message}`, "error");
    cancelBtn.disabled = false;
    return;
  }

  if (msg.type === "opened") {
    currentInspection = msg.inspection;
    renderInspection(msg.inspection);
    setStatus(
      `Loaded ${msg.inspection.fileName} (${msg.inspection.noteCount} notes, ${msg.inspection.cardCount} cards).`,
      "info"
    );
    setBusy(false);
    return;
  }

  if (msg.type === "exported") {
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
        ? `Exported no-op round-trip package: ${fileName}`
        : `Exported edited package: ${fileName}`,
      "info"
    );
  }
}

function renderInspection(info: PackageInspection): void {
  inspectSection.hidden = false;
  sumDecks.textContent = `${info.deckCount} (${info.deckNames.map((name) => name.replaceAll("::", " › ")).join(", ")})`;
  sumNotesCards.textContent = `${info.noteCount} notes / ${info.cardCount} cards`;
  sumScheduling.textContent = info.hasScheduling
    ? `Present (${info.revlogCount} revlog entries)`
    : "None (unreviewed / exported without scheduling)";
  sumPresets.textContent =
    info.presetNames.length > 0 ? info.presetNames.join(", ") : "None";
  sumMedia.textContent = `${info.mediaFileCount} files`;
  sumMediaRefs.textContent =
    info.mediaRefs.missingNames.length === 0
      ? `${info.mediaRefs.availableCount}/${info.mediaRefs.referencedCount} local refs available`
      : `${info.mediaRefs.availableCount}/${info.mediaRefs.referencedCount} available (missing: ${info.mediaRefs.missingNames.join(", ")})`;

  if (info.unsupportedNoteCount > 0) {
    unsupportedSummary.hidden = false;
    unsupportedSummary.textContent = `${info.unsupportedNoteCount} note(s) will be preserved without edits.`;
  } else {
    unsupportedSummary.hidden = true;
    unsupportedSummary.textContent = "";
  }

  if (info.basicNotes.length === 0) {
    editSection.hidden = true;
    return;
  }

  editSection.hidden = false;
  const options = document.createDocumentFragment();
  for (const note of info.basicNotes) {
    const option = document.createElement("option");
    option.value = String(note.id);
    const front = note.frontText
      .replace(/<[^>]*>|\[sound:[^\]]*\]/gi, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 40);
    const back = note.backEditablePrefix.replace(/\s+/g, " ").trim().slice(0, 28);
    option.textContent = `${front || back || "Untitled note"} (${note.deckName.replaceAll("::", " › ")})`;
    options.append(option);
  }
  noteSelect.replaceChildren(options);
  selectNote(info.basicNotes[0]);
}

function selectedNote(): BasicNoteSummary | undefined {
  if (!currentInspection) return undefined;
  const id = Number(noteSelect.value);
  return currentInspection.basicNotes.find((n) => n.id === id);
}

function selectNote(note: BasicNoteSummary): void {
  noteFront.textContent = note.frontText;
  backPrefixInput.value = note.backEditablePrefix;
  backPrefixInput.removeAttribute("aria-invalid");
  backError.hidden = true;
  backError.textContent = "";

  if (note.backPreservedSuffix.length > 0) {
    suffixGroup.hidden = false;
    backSuffix.textContent = note.backPreservedSuffix;
  } else {
    suffixGroup.hidden = true;
    backSuffix.textContent = "";
  }

  updateDiffPreview(note);
}

function updateDiffPreview(note: BasicNoteSummary): void {
  const validation = validateBackPrefixEdit(note.backRaw, backPrefixInput.value);
  diffBefore.textContent = validation.beforeBack;
  diffAfter.textContent = validation.afterBack;
}

function validateCurrentInput(showErrors: boolean): boolean {
  const note = selectedNote();
  if (!note) return false;

  const validation = validateBackPrefixEdit(note.backRaw, backPrefixInput.value);
  diffBefore.textContent = validation.beforeBack;
  diffAfter.textContent = validation.afterBack;

  if (validation.valid) {
    backPrefixInput.removeAttribute("aria-invalid");
    backError.hidden = true;
    backError.textContent = "";
    return true;
  }

  if (showErrors) {
    backPrefixInput.setAttribute("aria-invalid", "true");
    backError.hidden = false;
    backError.textContent = validation.error ?? "Invalid Back field.";
  }
  return false;
}

fileInput.addEventListener("change", () => {
  const file = fileInput.files?.[0];
  if (!file) {
    return;
  }

  if (file.size > PACKAGE_LIMITS.maxArchiveBytes) {
    clearState(
      `[ARCHIVE_TOO_LARGE] Package is ${(file.size / (1024 * 1024)).toFixed(1)} MiB, exceeding the ${PACKAGE_LIMITS.maxArchiveBytes / (1024 * 1024)} MiB limit.`
    );
    statusBanner.dataset.tone = "error";
    return;
  }

  // Cancel any in-flight work and clear previous package state before opening
  currentRequestId++;
  currentInspection = null;
  inspectSection.hidden = true;
  editSection.hidden = true;
  createWorker();
  setBusy(true);
  cancelBtn.disabled = false;
  setStatus(`Opening ${file.name} in Web Worker...`, "info");

  postToWorker({
    type: "open",
    requestId: currentRequestId,
    file,
  });
});

cancelBtn.addEventListener("click", () => {
  clearState("Cancelled and cleared. Original file was not modified.");
});

noteSelect.addEventListener("change", () => {
  const note = selectedNote();
  if (note) {
    selectNote(note);
  }
});

backPrefixInput.addEventListener("input", () => {
  const note = selectedNote();
  if (!note) return;
  updateDiffPreview(note);
  // Clear existing error immediately once resolved
  if (backPrefixInput.getAttribute("aria-invalid") === "true") {
    validateCurrentInput(true);
  }
});

backPrefixInput.addEventListener("blur", () => {
  validateCurrentInput(true);
});

editForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (isBusy || !currentInspection) return;

  const note = selectedNote();
  if (!note) return;

  if (!validateCurrentInput(true)) {
    backPrefixInput.focus();
    return;
  }

  currentRequestId++;
  setBusy(true);
  setStatus("Exporting edited .apkg in Web Worker...", "info");
  postToWorker({
    type: "export-edit",
    requestId: currentRequestId,
    noteId: note.id,
    newPrefix: backPrefixInput.value,
  });
});

exportNoopBtn.addEventListener("click", () => {
  if (isBusy || !currentInspection) return;

  currentRequestId++;
  setBusy(true);
  setStatus("Exporting no-op round-trip .apkg in Web Worker...", "info");
  postToWorker({
    type: "export-noop",
    requestId: currentRequestId,
  });
});
