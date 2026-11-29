import { PACKAGE_LIMITS } from "../engine/limits.ts";
import type { EngineErrorCode, PackageInspection } from "../engine/types.ts";
import {
  bindDropTarget,
  formatBytes,
  formatCount,
  formatEligibilityLabel,
  formatPackageFormat,
  setupResponsiveNav,
} from "../ui/dom.ts";
import { ApkgWorkerClient, WorkerClientError } from "../ui/worker-client.ts";

const header = document.getElementById("site-header");
const dropHero = document.getElementById("drop-hero") as HTMLElement;
const fileInput = document.getElementById("apkg-file") as HTMLInputElement;
const clearDeckBtn = document.getElementById("clear-deck-btn") as HTMLButtonElement;
const statusBanner = document.getElementById("status-banner") as HTMLParagraphElement;

const errorCard = document.getElementById("error-card") as HTMLElement;
const errorCodeBadge = document.getElementById("error-code-badge") as HTMLSpanElement;
const errorCardMessage = document.getElementById("error-card-message") as HTMLParagraphElement;
const errorCardHint = document.getElementById("error-card-hint") as HTMLParagraphElement;

const inspectorShell = document.getElementById("inspector-shell") as HTMLDivElement;
const statFormat = document.getElementById("stat-format") as HTMLElement;
const statFileSize = document.getElementById("stat-file-size") as HTMLSpanElement;
const statDecks = document.getElementById("stat-decks") as HTMLElement;
const statPresets = document.getElementById("stat-presets") as HTMLSpanElement;
const statNotesCards = document.getElementById("stat-notes-cards") as HTMLElement;
const statEditability = document.getElementById("stat-editability") as HTMLSpanElement;
const statStudy = document.getElementById("stat-study") as HTMLElement;
const statRevlog = document.getElementById("stat-revlog") as HTMLSpanElement;
const statMedia = document.getElementById("stat-media") as HTMLElement;
const statMediaRefs = document.getElementById("stat-media-refs") as HTMLSpanElement;

const decksCountHint = document.getElementById("decks-count-hint") as HTMLSpanElement;
const decksTableBody = document.getElementById("decks-table-body") as HTMLTableSectionElement;
const notetypesCountHint = document.getElementById("notetypes-count-hint") as HTMLSpanElement;
const notetypesTableBody = document.getElementById("notetypes-table-body") as HTMLTableSectionElement;

const missingMediaBadge = document.getElementById("missing-media-badge") as HTMLSpanElement;
const missingMediaSummary = document.getElementById("missing-media-summary") as HTMLParagraphElement;
const missingMediaFilterWrap = document.getElementById("missing-media-filter-wrap") as HTMLDivElement;
const missingMediaFilter = document.getElementById("missing-media-filter") as HTMLInputElement;
const missingMediaList = document.getElementById("missing-media-list") as HTMLUListElement;

setupResponsiveNav(header);

// Lazy worker client: never loads Web Worker or WASM until a file is chosen.
const client = new ApkgWorkerClient();
let currentMissingNames: string[] = [];

function setStatus(message: string, tone: "info" | "error" = "info"): void {
  statusBanner.textContent = message;
  statusBanner.dataset.tone = tone;
}

function errorRemediationHint(code: EngineErrorCode): string {
  switch (code) {
    case "COLLECTION_BACKUP":
      return "This looks like a full Anki collection backup (.colpkg). In Anki Desktop, choose File -> Export -> Anki Deck Package (.apkg) for a single deck.";
    case "NOT_A_ZIP":
      return "An .apkg file must be a valid ZIP archive containing a collection database. Re-export the deck from Anki and try again.";
    case "ARCHIVE_TOO_LARGE":
    case "EXPANDED_TOO_LARGE":
    case "TOO_MANY_ENTRIES":
      return "Try exporting without scheduling or splitting very large media-heavy subdecks to stay under the browser memory limit.";
    case "UNSUPPORTED_SCHEMA":
      return "The SQLite database uses an unrecognized schema or triggers that cannot be safely inspected here.";
    case "CORRUPT_PACKAGE":
      return "The ZIP archive, media index, or SQLite tables inside this package appear damaged or incomplete.";
    default:
      return "Check that the file is a valid Anki Deck Package (.apkg) exported from Anki.";
  }
}

function showError(code: EngineErrorCode, message: string): void {
  inspectorShell.hidden = true;
  dropHero.closest(".workstation")?.classList.remove("has-package");
  errorCard.hidden = false;
  errorCodeBadge.textContent = code;
  errorCardMessage.textContent = message;
  errorCardHint.textContent = errorRemediationHint(code);
  clearDeckBtn.hidden = false;
  clearDeckBtn.disabled = false;
  setStatus(message, "error");
}

function renderMissingMediaList(): void {
  const filter = missingMediaFilter.value.trim().toLowerCase();
  const visible = filter
    ? currentMissingNames.filter((name) => name.toLowerCase().includes(filter))
    : currentMissingNames;

  missingMediaList.replaceChildren();
  if (visible.length === 0) {
    missingMediaList.hidden = true;
    return;
  }

  missingMediaList.hidden = false;
  for (const name of visible) {
    const li = document.createElement("li");
    li.textContent = name;
    missingMediaList.append(li);
  }
}

function renderInspection(info: PackageInspection): void {
  errorCard.hidden = true;
  inspectorShell.hidden = false;
  dropHero.closest(".workstation")?.classList.add("has-package");
  clearDeckBtn.hidden = false;
  clearDeckBtn.disabled = false;

  statFormat.textContent = formatPackageFormat(info.format);
  statFileSize.textContent = `${info.fileName} · ${formatBytes(info.fileSizeBytes)}`;

  statDecks.textContent = formatCount(info.deckCount, "deck");
  statPresets.textContent =
    info.presetNames.length > 0
      ? `Presets: ${info.presetNames.join(", ")}`
      : "No custom presets";

  statNotesCards.textContent = `${formatCount(info.noteCount, "note")} · ${formatCount(info.cardCount, "card")}`;
  statEditability.textContent = `${formatCount(info.editableNoteCount, "editable note")} · ${formatCount(info.readonlyNoteCount, "read-only note")}`;

  statStudy.textContent = info.hasScheduling
    ? "Scheduling present"
    : "No scheduling history";
  statRevlog.textContent = `${formatCount(info.revlogCount, "review log entry", "review log entries")}`;

  statMedia.textContent = `${formatCount(info.mediaFileCount, "packaged media file")}`;
  statMediaRefs.textContent = `${info.mediaRefs.availableCount} of ${info.mediaRefs.referencedCount} referenced media present`;

  // Decks table
  decksCountHint.textContent = formatCount(info.decks.length, "deck");
  decksTableBody.replaceChildren();
  for (const deck of info.decks) {
    const tr = document.createElement("tr");
    const nameTh = document.createElement("th");
    nameTh.scope = "row";
    nameTh.textContent = deck.name;

    const notesTd = document.createElement("td");
    notesTd.dataset.label = "Notes";
    notesTd.textContent = deck.noteCount.toLocaleString("en-US");

    const cardsTd = document.createElement("td");
    cardsTd.dataset.label = "Cards";
    cardsTd.textContent = deck.cardCount.toLocaleString("en-US");

    tr.append(nameTh, notesTd, cardsTd);
    decksTableBody.append(tr);
  }

  // Note types table
  notetypesCountHint.textContent = formatCount(info.notetypes.length, "note type");
  notetypesTableBody.replaceChildren();
  for (const nt of info.notetypes) {
    const tr = document.createElement("tr");

    const nameTh = document.createElement("th");
    nameTh.scope = "row";
    nameTh.textContent = nt.name;

    const kindTd = document.createElement("td");
    kindTd.dataset.label = "Kind";
    kindTd.textContent = nt.kind === "cloze" ? "Cloze" : "Normal";

    const supportTd = document.createElement("td");
    supportTd.dataset.label = "Editor support";
    supportTd.textContent =
      nt.eligibility === "readonly" && nt.readonlyReason
        ? `Read-only (${nt.readonlyReason})`
        : formatEligibilityLabel(nt.eligibility);

    const fieldsTd = document.createElement("td");
    fieldsTd.dataset.label = "Fields";
    fieldsTd.textContent = nt.fieldNames.join(", ") || "—";

    const notesTd = document.createElement("td");
    notesTd.dataset.label = "Notes";
    notesTd.textContent = nt.noteCount.toLocaleString("en-US");

    const cardsTd = document.createElement("td");
    cardsTd.dataset.label = "Cards";
    cardsTd.textContent = nt.cardCount.toLocaleString("en-US");

    tr.append(nameTh, kindTd, supportTd, fieldsTd, notesTd, cardsTd);
    notetypesTableBody.append(tr);
  }

  // Missing media
  currentMissingNames = [...info.missingMediaNames];
  missingMediaFilter.value = "";
  if (currentMissingNames.length === 0) {
    missingMediaBadge.className = "pill pill-reviewed";
    missingMediaBadge.textContent = "0 missing";
    missingMediaSummary.textContent =
      info.mediaRefs.referencedCount === 0
        ? "No local image or audio filenames were referenced in note fields."
        : `All ${formatCount(info.mediaRefs.referencedCount, "referenced media file")} are present in this package.`;
    missingMediaFilterWrap.hidden = true;
    missingMediaList.hidden = true;
  } else {
    missingMediaBadge.className = "pill pill-error";
    missingMediaBadge.textContent = `${formatCount(currentMissingNames.length, "missing file")}`;
    missingMediaSummary.textContent =
      "These image and audio filenames are referenced in note fields (<img> or [sound:...]) but are missing from the archive:";
    missingMediaFilterWrap.hidden = currentMissingNames.length < 5;
    renderMissingMediaList();
  }
}

function clearInspector(message: string): void {
  client.terminate();
  currentMissingNames = [];
  fileInput.value = "";
  missingMediaFilter.value = "";
  errorCard.hidden = true;
  inspectorShell.hidden = true;
  dropHero.closest(".workstation")?.classList.remove("has-package");
  clearDeckBtn.hidden = true;
  clearDeckBtn.disabled = true;
  setStatus(message, "info");
}

async function inspectFile(file: File): Promise<void> {
  if (file.size > PACKAGE_LIMITS.maxArchiveBytes) {
    showError(
      "ARCHIVE_TOO_LARGE",
      `Package is ${formatBytes(file.size)}, exceeding the ${PACKAGE_LIMITS.maxArchiveBytes / (1024 * 1024)} MiB browser limit.`
    );
    return;
  }

  client.terminate();
  errorCard.hidden = true;
  inspectorShell.hidden = true;
  setStatus(`Inspecting "${file.name}" (${formatBytes(file.size)}) locally…`, "info");

  try {
    const info = await client.open(file);
    renderInspection(info);
    setStatus(
      `Inspected "${info.fileName}" (${formatPackageFormat(info.format)}): ${formatCount(info.noteCount, "note")}, ${formatCount(info.cardCount, "card")}.`,
      "info"
    );
  } catch (err) {
    if (err instanceof WorkerClientError) {
      if (err.code !== "CANCELLED") {
        showError(err.code, err.message);
      }
      return;
    }
    showError(
      "CORRUPT_PACKAGE",
      err instanceof Error ? err.message : "Failed to inspect .apkg package."
    );
  }
}

fileInput.addEventListener("change", () => {
  const file = fileInput.files?.[0];
  if (file) {
    void inspectFile(file);
  }
});

bindDropTarget(dropHero, (file) => {
  void inspectFile(file);
});

clearDeckBtn.addEventListener("click", () => {
  clearInspector("Cleared inspection results. Choose another .apkg file to inspect.");
});

missingMediaFilter.addEventListener("input", () => {
  renderMissingMediaList();
});
