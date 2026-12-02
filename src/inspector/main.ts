import { PACKAGE_LIMITS } from "../engine/limits.ts";
import type { EngineErrorCode, PackageInspection } from "../engine/types.ts";
import {
  consumeHandoffFromLocation,
  loadSampleDeckFile,
  savePendingDeckHandoff,
} from "../ui/deck-handoff.ts";
import {
  bindDropTarget,
  formatBytes,
  formatCount,
  formatEligibilityLabel,
  formatPackageFormat,
  formatPackageFormatDetail,
  formatPackageFormatFriendly,
  setSelectedFileIndicator,
  setupResponsiveNav,
  setupWindowDropTarget,
  triggerApkgDownload,
  triggerFileDownload,
  updateProgressBar,
} from "../ui/dom.ts";
import {
  renderPackageErrorCard,
  renderPackageTechnicalDetails,
} from "../ui/guidance.ts";
import { setupThemeToggle } from "../ui/theme.ts";
import { showToast } from "../ui/toast.ts";
import { ApkgWorkerClient, WorkerClientError } from "../ui/worker-client.ts";

const header = document.getElementById("site-header");
const themeToggleBtn = document.getElementById("theme-toggle") as HTMLButtonElement | null;
const dropHero = document.getElementById("drop-hero") as HTMLElement;
const fileInput = document.getElementById("apkg-file") as HTMLInputElement;
const filePickerName = document.getElementById("file-picker-name") as HTMLSpanElement | null;
const filePickerCta = document.getElementById("file-picker-cta") as HTMLSpanElement | null;
const trySampleBtn = document.getElementById("try-sample-btn") as HTMLButtonElement;
const clearDeckBtn = document.getElementById("clear-deck-btn") as HTMLButtonElement;
const inspectorOpenEditorLink = document.getElementById("inspector-open-editor-link") as HTMLAnchorElement | null;
const inspectorOpenExporterLink = document.getElementById("inspector-open-exporter-link") as HTMLAnchorElement | null;
const inspectorOpenDiffLink = document.getElementById("inspector-open-diff-link") as HTMLAnchorElement | null;
const statusBanner = document.getElementById("status-banner") as HTMLParagraphElement;
const progressBar = document.getElementById("progress-bar") as HTMLElement | null;

const errorCard = document.getElementById("error-card") as HTMLElement;

const inspectorShell = document.getElementById("inspector-shell") as HTMLDivElement;
const inspectorTechDetails = document.getElementById("inspector-tech-details") as HTMLDetailsElement | null;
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
const notetypesReadonlyNote = document.getElementById("notetypes-readonly-note") as HTMLParagraphElement | null;

const missingMediaBadge = document.getElementById("missing-media-badge") as HTMLSpanElement;
const copyMissingMediaBtn = document.getElementById("copy-missing-media-btn") as HTMLButtonElement;
const missingMediaSummary = document.getElementById("missing-media-summary") as HTMLParagraphElement;
const missingMediaGuidance = document.getElementById("missing-media-guidance") as HTMLDivElement | null;
const missingMediaFilterWrap = document.getElementById("missing-media-filter-wrap") as HTMLDivElement;
const missingMediaFilter = document.getElementById("missing-media-filter") as HTMLInputElement;
const missingMediaList = document.getElementById("missing-media-list") as HTMLUListElement;

const cardStatesSummary = document.getElementById("card-states-summary") as HTMLSpanElement;
const cardStatesBar = document.getElementById("card-states-bar") as HTMLDivElement;
const cardStatesLegend = document.getElementById("card-states-legend") as HTMLUListElement;

const unusedMediaBadge = document.getElementById("unused-media-badge") as HTMLSpanElement;
const copyUnusedMediaBtn = document.getElementById("copy-unused-media-btn") as HTMLButtonElement | null;
const pruneUnusedMediaBtn = document.getElementById("prune-unused-media-btn") as HTMLButtonElement | null;
const unusedMediaSummary = document.getElementById("unused-media-summary") as HTMLParagraphElement;
const unusedMediaScriptWarning = document.getElementById("unused-media-script-warning") as HTMLParagraphElement | null;
const unusedMediaFilterWrap = document.getElementById("unused-media-filter-wrap") as HTMLDivElement | null;
const unusedMediaFilter = document.getElementById("unused-media-filter") as HTMLInputElement | null;
const unusedMediaList = document.getElementById("unused-media-list") as HTMLUListElement;
const largestMediaWrap = document.getElementById("largest-media-wrap") as HTMLDivElement;
const largestMediaTableBody = document.getElementById("largest-media-table-body") as HTMLTableSectionElement;

const duplicatesBadge = document.getElementById("duplicates-badge") as HTMLSpanElement;
const duplicatesSummary = document.getElementById("duplicates-summary") as HTMLParagraphElement;
const duplicatesTableWrap = document.getElementById("duplicates-table-wrap") as HTMLDivElement;
const duplicatesTableBody = document.getElementById("duplicates-table-body") as HTMLTableSectionElement;
const inspectorOpenDuplicatesLink = document.getElementById("inspector-open-duplicates-link") as HTMLAnchorElement;
const downloadAuditMdBtn = document.getElementById("download-audit-md-btn") as HTMLButtonElement;
const downloadAuditJsonBtn = document.getElementById("download-audit-json-btn") as HTMLButtonElement;

setupResponsiveNav(header);
setupThemeToggle(themeToggleBtn);

// Lazy worker client: never loads Web Worker or WASM until a file is chosen.
const client = new ApkgWorkerClient();
let currentMissingNames: string[] = [];
let currentUnusedNames: string[] = [];
let currentFile: File | null = null;
let currentInspection: PackageInspection | null = null;

function setStatus(message: string, tone: "info" | "error" = "info"): void {
  statusBanner.textContent = message;
  statusBanner.dataset.tone = tone;
}

function showError(code: EngineErrorCode, message: string, file?: File): void {
  currentFile = null;
  currentInspection = null;
  inspectorShell.hidden = true;
  dropHero.closest(".workstation")?.classList.remove("has-package");
  renderPackageErrorCard(errorCard, code, message, {
    fileName: file?.name,
    fileSizeBytes: file?.size,
    onTrySample: () => triggerSampleLoad(),
    onClear: () => {
      clearInspector("Choose another .apkg file to inspect.");
      fileInput.focus();
    },
  });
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

function renderUnusedMediaList(): void {
  const filter = (unusedMediaFilter?.value ?? "").trim().toLowerCase();
  const visible = filter
    ? currentUnusedNames.filter((name) => name.toLowerCase().includes(filter))
    : currentUnusedNames.slice(0, 50);

  unusedMediaList.replaceChildren();
  if (visible.length === 0) {
    unusedMediaList.hidden = true;
    return;
  }

  unusedMediaList.hidden = false;
  for (const name of visible) {
    const li = document.createElement("li");
    li.textContent = name;
    unusedMediaList.append(li);
  }
}

function handoffToEditorWithParams(params: Record<string, string>): void {
  if (!currentFile) return;
  const fileToHandoff = currentFile;
  void (async () => {
    setStatus(`Preparing local handoff for "${fileToHandoff.name}"…`, "info");
    const saved = await savePendingDeckHandoff(fileToHandoff);
    const search = new URLSearchParams();
    if (saved) search.set("handoff", "1");
    for (const [k, v] of Object.entries(params)) {
      if (v) search.set(k, v);
    }
    const qs = search.toString();
    window.location.assign(qs ? `/anki-deck-editor/?${qs}` : "/anki-deck-editor/");
  })();
}

function renderCardStates(info: PackageInspection): void {
  const cs = info.cardStates;
  const total =
    cs.newCount +
    cs.learningCount +
    cs.reviewCount +
    cs.suspendedCount +
    cs.buriedCount;

  cardStatesBar.replaceChildren();
  cardStatesLegend.replaceChildren();
  cardStatesSummary.textContent = `${formatCount(total, "card")} total`;

  const segments: { label: string; count: number; cls: string }[] = [
    { label: "New", count: cs.newCount, cls: "state-seg-new" },
    { label: "Learning", count: cs.learningCount, cls: "state-seg-learning" },
    { label: "Review", count: cs.reviewCount, cls: "state-seg-review" },
    { label: "Suspended", count: cs.suspendedCount, cls: "state-seg-suspended" },
    { label: "Buried", count: cs.buriedCount, cls: "state-seg-buried" },
  ];

  for (const seg of segments) {
    if (total > 0 && seg.count > 0) {
      const span = document.createElement("span");
      span.className = `state-seg ${seg.cls}`;
      span.style.width = `${((seg.count / total) * 100).toFixed(2)}%`;
      span.title = `${seg.label}: ${seg.count.toLocaleString("en-US")}`;
      cardStatesBar.append(span);
    }
    const li = document.createElement("li");
    li.className = "state-legend-item";
    const dot = document.createElement("span");
    dot.className = `state-dot ${seg.cls}`;
    dot.setAttribute("aria-hidden", "true");
    const txt = document.createElement("span");
    const pct = total > 0 ? Math.round((seg.count / total) * 100) : 0;
    txt.textContent = `${seg.label}: ${seg.count.toLocaleString("en-US")} (${pct}%)`;
    li.append(dot, txt);
    cardStatesLegend.append(li);
  }
}

function renderInspection(info: PackageInspection): void {
  currentInspection = info;
  errorCard.hidden = true;
  errorCard.replaceChildren();
  inspectorShell.hidden = false;
  dropHero.closest(".workstation")?.classList.add("has-package");
  clearDeckBtn.hidden = false;
  clearDeckBtn.disabled = false;

  statFormat.textContent = formatPackageFormatFriendly(info.format);
  statFileSize.textContent = `${formatPackageFormatDetail(info.format)} · ${formatBytes(info.fileSizeBytes)}`;

  statDecks.textContent = formatCount(info.deckCount, "deck");
  statPresets.textContent =
    info.presetNames.length > 0
      ? `Presets: ${info.presetNames.join(", ")}`
      : "No custom presets";

  statNotesCards.textContent = `${formatCount(info.noteCount, "note")} · ${formatCount(info.cardCount, "card")}`;
  statEditability.textContent = `${formatCount(info.editableNoteCount, "editable note")} · ${formatCount(info.readonlyNoteCount, "read-only note")}`;

  statStudy.textContent = info.hasScheduling
    ? "Review history preserved"
    : "No scheduling history";
  statRevlog.textContent = `${formatCount(info.revlogCount, "saved review")}`;

  statMedia.textContent = `${formatCount(info.mediaFileCount, "packaged media file")}`;
  statMediaRefs.textContent = `${info.mediaRefs.availableCount} of ${info.mediaRefs.referencedCount} referenced media present`;

  if (inspectorTechDetails) {
    renderPackageTechnicalDetails(inspectorTechDetails, info);
  }

  renderCardStates(info);

  // Decks table
  decksCountHint.textContent = formatCount(info.decks.length, "deck");
  decksTableBody.replaceChildren();
  for (const deck of info.decks) {
    const tr = document.createElement("tr");
    const nameTh = document.createElement("th");
    nameTh.scope = "row";
    const deckBtn = document.createElement("button");
    deckBtn.type = "button";
    deckBtn.className = "table-handoff-link";
    deckBtn.textContent = deck.name;
    deckBtn.title = `Open "${deck.name}" in Deck Editor`;
    deckBtn.addEventListener("click", () => {
      handoffToEditorWithParams({ deck: deck.name });
    });
    nameTh.append(deckBtn);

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
    const ntBtn = document.createElement("button");
    ntBtn.type = "button";
    ntBtn.className = "table-handoff-link";
    ntBtn.textContent = nt.name;
    ntBtn.title = `Open "${nt.name}" notes in Deck Editor`;
    ntBtn.addEventListener("click", () => {
      handoffToEditorWithParams({ notetype: nt.name });
    });
    nameTh.append(ntBtn);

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

  if (notetypesReadonlyNote) {
    if (info.readonlyNoteCount > 0) {
      notetypesReadonlyNote.hidden = false;
      notetypesReadonlyNote.textContent = `Read-only notes (${formatCount(info.readonlyNoteCount, "note")}) stay completely untouched if you edit this deck. Edit those specific notes in Anki Desktop.`;
    } else {
      notetypesReadonlyNote.hidden = true;
      notetypesReadonlyNote.textContent = "";
    }
  }

  // Missing media
  currentMissingNames = [...info.missingMediaNames];
  missingMediaFilter.value = "";
  copyMissingMediaBtn.hidden = currentMissingNames.length === 0;
  if (currentMissingNames.length === 0) {
    missingMediaBadge.className = "pill pill-reviewed";
    missingMediaBadge.textContent = "0 missing";
    missingMediaSummary.textContent =
      info.mediaRefs.referencedCount === 0
        ? "No local image or audio filenames were referenced in note fields."
        : `All ${formatCount(info.mediaRefs.referencedCount, "referenced media file")} are present in this package.`;
    if (missingMediaGuidance) {
      missingMediaGuidance.hidden = true;
      missingMediaGuidance.replaceChildren();
    }
    missingMediaFilterWrap.hidden = true;
    missingMediaList.hidden = true;
  } else {
    missingMediaBadge.className = "pill pill-error";
    missingMediaBadge.textContent = `${formatCount(currentMissingNames.length, "missing file")}`;
    missingMediaSummary.textContent =
      "These image and audio filenames are referenced in note fields (<img> or [sound:...]) but are missing from the archive:";
    if (missingMediaGuidance) {
      missingMediaGuidance.replaceChildren();
      missingMediaGuidance.hidden = false;
      const p1 = document.createElement("p");
      p1.textContent =
        "Your card text and review history are intact — only these media files won't display or play until restored.";
      const p2 = document.createElement("p");
      p2.className = "hint";
      p2.textContent =
        'Copy this list, run Tools → Check Media in Anki Desktop, and re-export with "Include media" checked — or open notes with media in Deck Editor to clean up broken references.';
      const actRow = document.createElement("div");
      actRow.className = "error-actions-row";
      const openMediaBtn = document.createElement("button");
      openMediaBtn.type = "button";
      openMediaBtn.className = "button button-outline button-small";
      openMediaBtn.textContent = "Inspect media notes in Editor";
      openMediaBtn.addEventListener("click", () => {
        handoffToEditorWithParams({ filter: "media" });
      });
      actRow.append(openMediaBtn);
      missingMediaGuidance.append(p1, p2, actRow);
    }
    missingMediaFilterWrap.hidden = currentMissingNames.length < 5;
    renderMissingMediaList();
  }

  // Unused & largest packaged media
  currentUnusedNames = [...info.unusedMediaNames];
  if (unusedMediaFilter) unusedMediaFilter.value = "";
  if (copyUnusedMediaBtn) copyUnusedMediaBtn.hidden = currentUnusedNames.length === 0;
  if (pruneUnusedMediaBtn) {
    pruneUnusedMediaBtn.hidden = currentUnusedNames.length === 0;
    pruneUnusedMediaBtn.disabled = false;
    pruneUnusedMediaBtn.textContent =
      info.unusedMediaTotalBytes > 0
        ? `Export without unused media (save ${formatBytes(info.unusedMediaTotalBytes)})`
        : "Export without unused media";
  }
  if (unusedMediaScriptWarning) {
    unusedMediaScriptWarning.hidden =
      currentUnusedNames.length === 0 || !info.hasDynamicTemplateScripts;
  }
  if (unusedMediaFilterWrap) {
    unusedMediaFilterWrap.hidden = currentUnusedNames.length < 5;
  }

  if (info.unusedMediaNames.length === 0) {
    unusedMediaBadge.className = "pill pill-reviewed";
    unusedMediaBadge.textContent = "0 unused";
    unusedMediaSummary.textContent =
      info.mediaFileCount === 0
        ? "No packaged media files in this archive."
        : "Every packaged media file is referenced by at least one note or card template.";
    unusedMediaList.hidden = true;
    unusedMediaList.replaceChildren();
  } else {
    unusedMediaBadge.className = "pill pill-readonly";
    unusedMediaBadge.textContent = `${formatCount(info.unusedMediaNames.length, "unused file")}`;
    unusedMediaSummary.textContent =
      info.unusedMediaNames.length > 50
        ? `Packaged media files not referenced by any note field or card template (showing 50 of ${info.unusedMediaNames.length}; use filter or Copy list for all):`
        : "Packaged media files not referenced by any note field or card template:";
    renderUnusedMediaList();
  }

  largestMediaTableBody.replaceChildren();
  if (info.largestMediaFiles.length > 0) {
    largestMediaWrap.hidden = false;
    for (const item of info.largestMediaFiles) {
      const tr = document.createElement("tr");
      const nameTh = document.createElement("th");
      nameTh.scope = "row";
      nameTh.textContent = item.name;
      const sizeTd = document.createElement("td");
      sizeTd.dataset.label = "Uncompressed size";
      sizeTd.textContent = formatBytes(item.bytes);
      const statusTd = document.createElement("td");
      statusTd.dataset.label = "Status";
      statusTd.textContent = item.referenced ? "Referenced" : "Unused";
      tr.append(nameTh, sizeTd, statusTd);
      largestMediaTableBody.append(tr);
    }
  } else {
    largestMediaWrap.hidden = true;
  }

  // Duplicate notes
  duplicatesTableBody.replaceChildren();
  if (info.duplicateGroups.length === 0) {
    duplicatesBadge.className = "pill pill-reviewed";
    duplicatesBadge.textContent = "0 duplicates";
    duplicatesSummary.textContent =
      "No duplicate notes detected by normalized sort field.";
    duplicatesTableWrap.hidden = true;
    inspectorOpenDuplicatesLink.hidden = true;
  } else {
    duplicatesBadge.className = "pill pill-edited";
    duplicatesBadge.textContent = `${formatCount(info.duplicateGroups.length, "group")} · ${formatCount(info.duplicateNoteCount, "note")}`;
    duplicatesSummary.textContent =
      "Notes sharing identical normalized sort-field text (showing up to 25 groups):";
    duplicatesTableWrap.hidden = false;
    inspectorOpenDuplicatesLink.hidden = false;
    for (const grp of info.duplicateGroups.slice(0, 25)) {
      const tr = document.createElement("tr");
      const textTh = document.createElement("th");
      textTh.scope = "row";
      const dupBtn = document.createElement("button");
      dupBtn.type = "button";
      dupBtn.className = "table-handoff-link";
      dupBtn.textContent = grp.displayText;
      dupBtn.title = `Open "${grp.displayText}" duplicates in Deck Editor`;
      dupBtn.addEventListener("click", () => {
        handoffToEditorWithParams({ filter: "duplicates", q: grp.displayText });
      });
      textTh.append(dupBtn);
      const countTd = document.createElement("td");
      countTd.dataset.label = "Duplicates";
      countTd.textContent = grp.count.toLocaleString("en-US");
      const idsTd = document.createElement("td");
      idsTd.dataset.label = "Note IDs";
      idsTd.textContent = grp.noteIds.slice(0, 5).join(", ") + (grp.noteIds.length > 5 ? "…" : "");
      tr.append(textTh, countTd, idsTd);
      duplicatesTableBody.append(tr);
    }
  }
}

function clearInspector(message: string): void {
  client.terminate();
  currentFile = null;
  currentInspection = null;
  currentMissingNames = [];
  currentUnusedNames = [];
  updateProgressBar(progressBar, null);
  setSelectedFileIndicator(fileInput, filePickerName, filePickerCta, null);
  missingMediaFilter.value = "";
  if (unusedMediaFilter) unusedMediaFilter.value = "";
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
      `Package is ${formatBytes(file.size)}, exceeding the ${PACKAGE_LIMITS.maxArchiveBytes / (1024 * 1024)} MiB browser limit.`,
      file
    );
    return;
  }

  client.terminate();
  currentFile = null;
  errorCard.hidden = true;
  errorCard.replaceChildren();
  inspectorShell.hidden = true;
  trySampleBtn.disabled = true;
  updateProgressBar(progressBar, 5);
  setStatus(`Inspecting "${file.name}" (${formatBytes(file.size)}) locally…`, "info");

  try {
    const info = await client.open(file, (ev) => updateProgressBar(progressBar, ev.percent));
    currentFile = file;
    setSelectedFileIndicator(fileInput, filePickerName, filePickerCta, file);
    renderInspection(info);
    setStatus(
      `Inspected "${info.fileName}" (${formatPackageFormatFriendly(info.format)}): ${formatCount(info.noteCount, "note")}, ${formatCount(info.cardCount, "card")}.`,
      "info"
    );
  } catch (err) {
    if (err instanceof WorkerClientError) {
      if (err.code !== "CANCELLED") {
        showError(err.code, err.message, file);
      }
      return;
    }
    showError(
      "CORRUPT_PACKAGE",
      err instanceof Error ? err.message : "Failed to inspect .apkg package.",
      file
    );
  } finally {
    updateProgressBar(progressBar, null);
    trySampleBtn.disabled = false;
  }
}

function triggerSampleLoad(): void {
  if (trySampleBtn.disabled) return;
  void (async () => {
    trySampleBtn.disabled = true;
    setStatus("Loading built-in sample deck locally…", "info");
    try {
      const sampleFile = await loadSampleDeckFile();
      await inspectFile(sampleFile);
    } catch (err) {
      showError(
        "CORRUPT_PACKAGE",
        err instanceof Error ? err.message : "Could not load built-in sample deck."
      );
      trySampleBtn.disabled = false;
    }
  })();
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

setupWindowDropTarget((file) => {
  void inspectFile(file);
});

trySampleBtn.addEventListener("click", () => {
  triggerSampleLoad();
});

clearDeckBtn.addEventListener("click", () => {
  clearInspector("Cleared inspection results. Choose another .apkg file to inspect.");
});

missingMediaFilter.addEventListener("input", () => {
  renderMissingMediaList();
});

unusedMediaFilter?.addEventListener("input", () => {
  renderUnusedMediaList();
});

copyMissingMediaBtn.addEventListener("click", () => {
  if (currentMissingNames.length === 0) return;
  const text = currentMissingNames.join("\n");
  if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    void navigator.clipboard.writeText(text).then(
      () => {
        const msg = `Copied ${formatCount(currentMissingNames.length, "missing filename")} to clipboard.`;
        setStatus(msg, "info");
        showToast(msg, { tone: "success" });
      },
      () => {
        setStatus("Clipboard copy blocked by browser permissions.", "error");
      }
    );
  } else {
    setStatus("Clipboard API is unavailable in this browser context.", "error");
  }
});

copyUnusedMediaBtn?.addEventListener("click", () => {
  if (currentUnusedNames.length === 0) return;
  const text = currentUnusedNames.join("\n");
  if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    void navigator.clipboard.writeText(text).then(
      () => {
        const msg = `Copied ${formatCount(currentUnusedNames.length, "unused filename")} to clipboard.`;
        setStatus(msg, "info");
        showToast(msg, { tone: "success" });
      },
      () => {
        setStatus("Clipboard copy blocked by browser permissions.", "error");
      }
    );
  } else {
    setStatus("Clipboard API is unavailable in this browser context.", "error");
  }
});

pruneUnusedMediaBtn?.addEventListener("click", () => {
  if (!currentInspection || currentUnusedNames.length === 0) return;
  pruneUnusedMediaBtn.disabled = true;
  updateProgressBar(progressBar, 25);
  setStatus(`Removing ${formatCount(currentUnusedNames.length, "unused media file")} locally…`, "info");

  void (async () => {
    try {
      const res = await client.exportPrunedMedia(currentUnusedNames, (ev) =>
        updateProgressBar(progressBar, ev.percent)
      );
      triggerApkgDownload(res.bytes, res.fileName);
      const msg = `Downloaded "${res.fileName}" — removed ${formatCount(res.removedCount, "unused file")} (saved ${formatBytes(res.savedBytes)}).`;
      setStatus(msg, "info");
      showToast(msg, { tone: "success" });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not prune unused media.";
      setStatus(msg, "error");
      showToast(msg, { tone: "error" });
    } finally {
      updateProgressBar(progressBar, null);
      if (pruneUnusedMediaBtn) pruneUnusedMediaBtn.disabled = false;
    }
  })();
});

function escapeMarkdownCell(value: string): string {
  return value.replace(/\r?\n/g, " ").replace(/\|/g, "\\|");
}

function formatAuditMarkdown(info: PackageInspection): string {
  const cs = info.cardStates;
  const lines = [
    `# Anki Deck Audit Report: ${info.fileName}`,
    "",
    `- **Format:** ${formatPackageFormat(info.format)}`,
    `- **File size:** ${formatBytes(info.fileSizeBytes)}`,
    `- **Notes / Cards:** ${info.noteCount} notes · ${info.cardCount} cards (${info.editableNoteCount} editable, ${info.readonlyNoteCount} read-only)`,
    `- **Study history:** ${info.hasScheduling ? `Present (${info.revlogCount} revlog entries)` : "None"}`,
    `- **Card states:** New ${cs.newCount}, Learning ${cs.learningCount}, Review ${cs.reviewCount}, Suspended ${cs.suspendedCount}, Buried ${cs.buriedCount}`,
    `- **Media:** ${info.mediaFileCount} packaged · ${info.mediaRefs.availableCount}/${info.mediaRefs.referencedCount} referenced present · ${info.missingMediaNames.length} missing · ${info.unusedMediaNames.length} unused`,
    `- **Duplicate groups:** ${info.duplicateGroups.length} (${info.duplicateNoteCount} notes)`,
    "",
    "## Decks",
    "",
    "| Deck | Notes | Cards |",
    "| --- | --- | --- |",
    ...info.decks.map((d) => `| ${escapeMarkdownCell(d.name)} | ${d.noteCount} | ${d.cardCount} |`),
    "",
    "## Note Types",
    "",
    "| Name | Kind | Editor Support | Notes | Cards |",
    "| --- | --- | --- | --- | --- |",
    ...info.notetypes.map(
      (n) =>
        `| ${escapeMarkdownCell(n.name)} | ${n.kind} | ${escapeMarkdownCell(formatEligibilityLabel(n.eligibility))} | ${n.noteCount} | ${n.cardCount} |`
    ),
    "",
  ];
  if (info.missingMediaNames.length > 0) {
    lines.push("## Missing Media", "", ...info.missingMediaNames.map((m) => `- \`${m}\``), "");
  }
  if (info.unusedMediaNames.length > 0) {
    lines.push("## Unused Media", "", ...info.unusedMediaNames.map((m) => `- \`${m}\``), "");
  }
  if (info.duplicateGroups.length > 0) {
    lines.push(
      "## Duplicate Groups",
      "",
      ...info.duplicateGroups.map((g) => `- **${g.displayText}** (${g.count} notes: ${g.noteIds.join(", ")})`),
      ""
    );
  }
  return lines.join("\n");
}

downloadAuditMdBtn.addEventListener("click", () => {
  if (!currentInspection) return;
  const base = currentInspection.fileName.replace(/\.apkg$/i, "") || "deck";
  const bytes = new TextEncoder().encode(formatAuditMarkdown(currentInspection));
  triggerFileDownload(bytes, `${base}.audit.md`, "text/markdown;charset=utf-8");
});

downloadAuditJsonBtn.addEventListener("click", () => {
  if (!currentInspection) return;
  const base = currentInspection.fileName.replace(/\.apkg$/i, "") || "deck";
  const bytes = new TextEncoder().encode(JSON.stringify(currentInspection, null, 2) + "\n");
  triggerFileDownload(bytes, `${base}.audit.json`, "application/json;charset=utf-8");
});

inspectorOpenDuplicatesLink.addEventListener("click", (event) => {
  if (
    !currentFile ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey ||
    event.button !== 0
  ) {
    return;
  }
  event.preventDefault();
  handoffToEditorWithParams({ filter: "duplicates" });
});

function bindInspectorHandoffLink(
  link: HTMLAnchorElement | null,
  targetPath: "/anki-deck-editor/" | "/anki-apkg-to-csv/" | "/anki-deck-diff/"
): void {
  link?.addEventListener("click", (event) => {
    if (
      !currentFile ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      event.button !== 0
    ) {
      return;
    }
    event.preventDefault();
    const fileToHandoff = currentFile;
    void (async () => {
      setStatus(`Preparing local handoff for "${fileToHandoff.name}"…`, "info");
      const saved = await savePendingDeckHandoff(fileToHandoff);
      window.location.assign(saved ? `${targetPath}?handoff=1` : targetPath);
    })();
  });
}

bindInspectorHandoffLink(inspectorOpenEditorLink, "/anki-deck-editor/");
bindInspectorHandoffLink(inspectorOpenExporterLink, "/anki-apkg-to-csv/");
bindInspectorHandoffLink(inspectorOpenDiffLink, "/anki-deck-diff/");

void consumeHandoffFromLocation().then((file) => {
  if (file) {
    void inspectFile(file);
  }
});
