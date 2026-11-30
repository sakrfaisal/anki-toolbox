import { PACKAGE_LIMITS } from "../engine/limits.ts";
import type {
  PackageInspection,
  TableExportFormat,
  TableExportOptions,
  TableExportResult,
} from "../engine/types.ts";
import {
  consumeHandoffFromLocation,
  loadSampleDeckFile,
  savePendingDeckHandoff,
} from "../ui/deck-handoff.ts";
import {
  bindDropTarget,
  formatBytes,
  formatCount,
  formatPackageFormatFriendly,
  setSelectedFileIndicator,
  setupResponsiveNav,
  setupWindowDropTarget,
  triggerFileDownload,
} from "../ui/dom.ts";
import {
  renderPackageErrorCard,
  renderPackageTechnicalDetails,
} from "../ui/guidance.ts";
import { setupThemeToggle } from "../ui/theme.ts";
import { ApkgWorkerClient, WorkerClientError } from "../ui/worker-client.ts";

const header = document.getElementById("site-header");
const themeToggleBtn = document.getElementById("theme-toggle") as HTMLButtonElement | null;
const dropHero = document.getElementById("drop-hero") as HTMLElement;
const fileInput = document.getElementById("apkg-file") as HTMLInputElement;
const filePickerName = document.getElementById("file-picker-name") as HTMLSpanElement | null;
const filePickerCta = document.getElementById("file-picker-cta") as HTMLSpanElement | null;
const trySampleBtn = document.getElementById("try-sample-btn") as HTMLButtonElement;
const clearDeckBtn = document.getElementById("clear-deck-btn") as HTMLButtonElement;
const statusBanner = document.getElementById("status-banner") as HTMLParagraphElement;

const errorCard = document.getElementById("error-card") as HTMLElement;

const exporterShell = document.getElementById("exporter-shell") as HTMLDivElement;
const expFormatTag = document.getElementById("exp-format-tag") as HTMLSpanElement;
const expCountsPill = document.getElementById("exp-counts-pill") as HTMLSpanElement;
const expFileMeta = document.getElementById("exp-file-meta") as HTMLSpanElement;
const exporterTechDetails = document.getElementById("exporter-tech-details") as HTMLDetailsElement | null;

const formatSelect = document.getElementById("export-format") as HTMLSelectElement;
const deckFilterSelect = document.getElementById("exp-deck-filter") as HTMLSelectElement;
const notetypeFilterSelect = document.getElementById("exp-notetype-filter") as HTMLSelectElement;
const optStripHtml = document.getElementById("opt-strip-html") as HTMLInputElement;
const optIncludeTags = document.getElementById("opt-include-tags") as HTMLInputElement;
const optIncludeDeck = document.getElementById("opt-include-deck") as HTMLInputElement;
const optIncludeNotetype = document.getElementById("opt-include-notetype") as HTMLInputElement;
const optIncludeStudy = document.getElementById("opt-include-study") as HTMLInputElement;
const optUtf8Bom = document.getElementById("opt-utf8-bom") as HTMLInputElement;
const optUtf8BomWrap = document.getElementById("opt-utf8-bom-wrap") as HTMLLabelElement;

const downloadTableBtn = document.getElementById("download-table-btn") as HTMLButtonElement;
const openEditorBtn = document.getElementById("exp-open-editor-btn") as HTMLButtonElement;
const openInspectorBtn = document.getElementById("exp-open-inspector-btn") as HTMLButtonElement;

const previewSummary = document.getElementById("preview-summary") as HTMLSpanElement;
const previewEmptyMsg = document.getElementById("preview-empty-msg") as HTMLParagraphElement;
const previewTableWrap = document.getElementById("preview-table-wrap") as HTMLDivElement;
const previewTableHead = document.getElementById("preview-table-head") as HTMLTableSectionElement;
const previewTableBody = document.getElementById("preview-table-body") as HTMLTableSectionElement;

setupResponsiveNav(header);
setupThemeToggle(themeToggleBtn);

// Lazy worker client: never creates a Worker until a file is opened or sample deck is chosen.
const client = new ApkgWorkerClient();

let currentFile: File | null = null;
let currentInspection: PackageInspection | null = null;
let latestResult: TableExportResult | null = null;
let busy = false;
let openSeq = 0;
let exportSeq = 0;

function setStatus(message: string, tone: "info" | "error" = "info"): void {
  statusBanner.textContent = message;
  statusBanner.dataset.tone = tone;
}

function formatLabel(format: TableExportFormat): string {
  switch (format) {
    case "csv":
      return "CSV";
    case "tsv":
      return "TSV";
    case "json":
      return "JSON";
    case "markdown":
      return "Markdown";
  }
}

function currentOptions(): TableExportOptions {
  return {
    format: (formatSelect.value as TableExportFormat) || "csv",
    deckFilter: deckFilterSelect.value || undefined,
    notetypeFilter: notetypeFilterSelect.value || undefined,
    stripHtml: optStripHtml.checked,
    includeTags: optIncludeTags.checked,
    includeDeck: optIncludeDeck.checked,
    includeNotetype: optIncludeNotetype.checked,
    includeStudyState: optIncludeStudy.checked,
    utf8Bom: optUtf8Bom.checked,
  };
}

function updateControlsState(): void {
  const hasDeck = Boolean(currentInspection);
  const fmt = (formatSelect.value as TableExportFormat) || "csv";
  const supportsBom = fmt === "csv" || fmt === "tsv";

  optUtf8Bom.disabled = !supportsBom || busy;
  optUtf8BomWrap.hidden = !supportsBom;

  trySampleBtn.disabled = busy;
  clearDeckBtn.hidden = !hasDeck;
  clearDeckBtn.disabled = !hasDeck || busy;
  openEditorBtn.disabled = busy || !currentFile;
  openInspectorBtn.disabled = busy || !currentFile;
  downloadTableBtn.disabled = busy || !hasDeck || !latestResult;

  if (latestResult) {
    downloadTableBtn.textContent = `Download ${formatLabel(fmt)} (${formatCount(latestResult.rowCount, "note")})`;
  } else {
    downloadTableBtn.textContent = `Download ${formatLabel(fmt)}`;
  }
}

function renderFilters(info: PackageInspection): void {
  deckFilterSelect.replaceChildren();
  const allDecks = document.createElement("option");
  allDecks.value = "";
  allDecks.textContent = `All decks (${info.deckCount})`;
  deckFilterSelect.append(allDecks);
  for (const name of info.deckNames) {
    const opt = document.createElement("option");
    opt.value = name;
    opt.textContent = name;
    deckFilterSelect.append(opt);
  }

  notetypeFilterSelect.replaceChildren();
  const allTypes = document.createElement("option");
  allTypes.value = "";
  allTypes.textContent = `All note types (${info.notetypes.length})`;
  notetypeFilterSelect.append(allTypes);
  for (const nt of info.notetypes) {
    const opt = document.createElement("option");
    opt.value = nt.name;
    opt.textContent = `${nt.name} (${formatCount(nt.noteCount, "note")})`;
    notetypeFilterSelect.append(opt);
  }
}

function renderPreviewTable(result: TableExportResult): void {
  previewTableHead.replaceChildren();
  previewTableBody.replaceChildren();

  const shownCount = result.previewRows.length;
  previewSummary.textContent =
    result.rowCount === 0
      ? "0 matching notes"
      : `Showing ${shownCount} of ${formatCount(result.rowCount, "note")} · ${formatCount(result.columnNames.length, "column")} · ${formatBytes(result.bytes.byteLength)}`;

  if (result.rowCount === 0) {
    previewEmptyMsg.hidden = false;
    previewTableWrap.hidden = true;
    return;
  }

  previewEmptyMsg.hidden = true;
  previewTableWrap.hidden = false;

  const headRow = document.createElement("tr");
  for (const col of result.columnNames) {
    const th = document.createElement("th");
    th.scope = "col";
    th.textContent = col;
    headRow.append(th);
  }
  previewTableHead.append(headRow);

  for (const row of result.previewRows) {
    const tr = document.createElement("tr");
    for (let i = 0; i < result.columnNames.length; i++) {
      const colName = result.columnNames[i] ?? `Column ${i + 1}`;
      const val = row[i] ?? "";
      if (i === 0) {
        const th = document.createElement("th");
        th.scope = "row";
        th.textContent = val || "—";
        tr.append(th);
      } else {
        const td = document.createElement("td");
        td.dataset.label = colName;
        td.textContent = val || "—";
        tr.append(td);
      }
    }
    previewTableBody.append(tr);
  }
}

async function refreshExportPreview(): Promise<void> {
  if (!currentInspection) return;
  const seq = ++exportSeq;
  latestResult = null;
  updateControlsState();

  try {
    const result = await client.exportTable(currentOptions());
    if (seq !== exportSeq) return;
    latestResult = result;
    renderPreviewTable(result);
  } catch (err) {
    if (seq !== exportSeq) return;
    if (err instanceof WorkerClientError && err.code !== "CANCELLED") {
      setStatus(err.message, "error");
    }
  } finally {
    if (seq === exportSeq) {
      updateControlsState();
    }
  }
}

function clearExporter(message = ""): void {
  openSeq++;
  exportSeq++;
  client.terminate();
  currentFile = null;
  currentInspection = null;
  latestResult = null;
  busy = false;
  setSelectedFileIndicator(fileInput, filePickerName, filePickerCta, null);
  errorCard.hidden = true;
  errorCard.replaceChildren();
  exporterShell.hidden = true;
  dropHero.closest(".workstation")?.classList.remove("has-package");
  previewTableHead.replaceChildren();
  previewTableBody.replaceChildren();
  updateControlsState();
  setStatus(message, "info");
}

function showError(code: string, message: string, file?: File): void {
  currentFile = null;
  currentInspection = null;
  latestResult = null;
  exporterShell.hidden = true;
  dropHero.closest(".workstation")?.classList.remove("has-package");
  renderPackageErrorCard(errorCard, code, message, {
    fileName: file?.name,
    fileSizeBytes: file?.size,
    onTrySample: () => triggerSampleLoad(),
    onClear: () => {
      clearExporter("Choose another .apkg file when ready.");
      fileInput.focus();
    },
  });
  updateControlsState();
  clearDeckBtn.hidden = false;
  clearDeckBtn.disabled = false;
  setStatus(message, "error");
}

async function openDeckFile(file: File): Promise<void> {
  if (file.size > PACKAGE_LIMITS.maxArchiveBytes) {
    showError(
      "ARCHIVE_TOO_LARGE",
      `Package is ${formatBytes(file.size)}, exceeding the ${PACKAGE_LIMITS.maxArchiveBytes / (1024 * 1024)} MiB browser limit.`,
      file
    );
    return;
  }

  const seq = ++openSeq;
  exportSeq++;
  client.terminate();
  currentFile = null;
  currentInspection = null;
  latestResult = null;
  errorCard.hidden = true;
  errorCard.replaceChildren();
  exporterShell.hidden = true;
  busy = true;
  updateControlsState();
  setStatus(`Loading "${file.name}" (${formatBytes(file.size)}) locally…`, "info");

  try {
    const info = await client.open(file);
    if (seq !== openSeq) return;

    currentFile = file;
    currentInspection = info;
    setSelectedFileIndicator(fileInput, filePickerName, filePickerCta, file);
    dropHero.closest(".workstation")?.classList.add("has-package");
    exporterShell.hidden = false;

    expFormatTag.textContent = formatPackageFormatFriendly(info.format);
    expCountsPill.textContent = `${formatCount(info.noteCount, "note")} · ${formatCount(info.deckCount, "deck")}`;
    expFileMeta.textContent = `${info.fileName} (${formatBytes(info.fileSizeBytes)})`;

    if (exporterTechDetails) {
      renderPackageTechnicalDetails(exporterTechDetails, info);
    }

    renderFilters(info);
    await refreshExportPreview();
    if (seq !== openSeq) return;

    setStatus(
      `Ready to export "${info.fileName}" (${formatCount(info.noteCount, "note")}).`,
      "info"
    );
  } catch (err) {
    if (seq !== openSeq) return;
    if (err instanceof WorkerClientError) {
      if (err.code !== "CANCELLED") {
        showError(err.code, err.message, file);
      }
      return;
    }
    showError(
      "CORRUPT_PACKAGE",
      err instanceof Error ? err.message : "Could not open .apkg package.",
      file
    );
  } finally {
    if (seq === openSeq) {
      busy = false;
      updateControlsState();
    }
  }
}

function triggerSampleLoad(): void {
  if (busy) return;
  void (async () => {
    busy = true;
    updateControlsState();
    setStatus("Loading built-in sample deck locally…", "info");
    try {
      const sampleFile = await loadSampleDeckFile();
      await openDeckFile(sampleFile);
    } catch (err) {
      showError(
        "CORRUPT_PACKAGE",
        err instanceof Error ? err.message : "Could not load sample deck."
      );
      busy = false;
      updateControlsState();
    }
  })();
}

async function handoffTo(targetPath: "/anki-deck-editor/" | "/anki-deck-inspector/"): Promise<void> {
  if (!currentFile || busy) return;
  busy = true;
  updateControlsState();
  setStatus(`Preparing local handoff for "${currentFile.name}"…`, "info");
  try {
    const saved = await savePendingDeckHandoff(currentFile);
    window.location.assign(saved ? `${targetPath}?handoff=1` : targetPath);
  } finally {
    busy = false;
    updateControlsState();
  }
}

fileInput.addEventListener("change", () => {
  const file = fileInput.files?.[0];
  if (file) {
    void openDeckFile(file);
  }
});

bindDropTarget(dropHero, (file) => {
  void openDeckFile(file);
});

setupWindowDropTarget((file) => {
  void openDeckFile(file);
});

trySampleBtn.addEventListener("click", () => {
  triggerSampleLoad();
});

clearDeckBtn.addEventListener("click", () => {
  clearExporter("Cleared deck. Drop or choose another .apkg file anytime.");
});

for (const el of [
  formatSelect,
  deckFilterSelect,
  notetypeFilterSelect,
  optStripHtml,
  optIncludeTags,
  optIncludeDeck,
  optIncludeNotetype,
  optIncludeStudy,
  optUtf8Bom,
]) {
  el.addEventListener("change", () => {
    void refreshExportPreview();
  });
}

downloadTableBtn.addEventListener("click", () => {
  if (!latestResult || busy) return;
  triggerFileDownload(latestResult.bytes, latestResult.fileName, latestResult.mimeType);
  setStatus(
    `Downloaded "${latestResult.fileName}" (${formatCount(latestResult.rowCount, "note")}).`,
    "info"
  );
});

openEditorBtn.addEventListener("click", () => {
  void handoffTo("/anki-deck-editor/");
});

openInspectorBtn.addEventListener("click", () => {
  void handoffTo("/anki-deck-inspector/");
});

void consumeHandoffFromLocation().then((file) => {
  if (file) {
    void openDeckFile(file);
  }
});
