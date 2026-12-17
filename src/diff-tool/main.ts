import { formatDiffJson, formatDiffMarkdown } from "../engine/deck-diff.ts";
import { PACKAGE_LIMITS } from "../engine/limits.ts";
import type {
  DeckDiffMatchMode,
  DeckDiffNoteEntry,
  DeckDiffReport,
} from "../engine/types.ts";
import {
  consumeHandoffFromLocation,
  consumePairHandoffFromLocation,
  loadSampleDeckFile,
} from "../ui/deck-handoff.ts";
import { renderDiffNodes } from "../ui/diff.ts";
import {
  bindDropTarget,
  formatBytes,
  formatCount,
  formatPackageFormatFriendly,
  formatPackageFormatTechnical,
  setSelectedFileIndicator,
  setupFaqAccordions,
  setupResponsiveNav,
  triggerFileDownload,
  updateProgressBar,
} from "../ui/dom.ts";
import { renderPackageErrorCard } from "../ui/guidance.ts";
import { setupThemeToggle } from "../ui/theme.ts";
import { ApkgWorkerClient, WorkerClientError } from "../ui/worker-client.ts";

const PAGE_BATCH = 100;
type DiffFilterKind = "all" | "modified" | "added" | "removed" | "tags-only" | "moved";

const header = document.getElementById("site-header");
const themeToggleBtn = document.getElementById("theme-toggle") as HTMLButtonElement | null;
const dropZoneA = document.getElementById("drop-zone-a") as HTMLElement;
const dropZoneB = document.getElementById("drop-zone-b") as HTMLElement;
const fileInputA = document.getElementById("apkg-file-a") as HTMLInputElement;
const fileInputB = document.getElementById("apkg-file-b") as HTMLInputElement;
const fileNameA = document.getElementById("file-picker-name-a") as HTMLSpanElement;
const fileNameB = document.getElementById("file-picker-name-b") as HTMLSpanElement;
const fileCtaA = document.getElementById("file-picker-cta-a") as HTMLSpanElement;
const fileCtaB = document.getElementById("file-picker-cta-b") as HTMLSpanElement;

const matchModeSelect = document.getElementById("match-mode-select") as HTMLSelectElement;
const compareBtn = document.getElementById("compare-decks-btn") as HTMLButtonElement;
const swapBtn = document.getElementById("swap-decks-btn") as HTMLButtonElement;
const trySampleDiffBtn = document.getElementById("try-sample-diff-btn") as HTMLButtonElement;
const clearBtn = document.getElementById("clear-diff-btn") as HTMLButtonElement;
const statusBanner = document.getElementById("status-banner") as HTMLParagraphElement;
const progressBar = document.getElementById("progress-bar") as HTMLElement | null;

const errorCard = document.getElementById("error-card") as HTMLElement;

const resultsShell = document.getElementById("diff-results-shell") as HTMLDivElement;
const diffTechDetails = document.getElementById("diff-tech-details") as HTMLDetailsElement | null;
const statModified = document.getElementById("diff-stat-modified") as HTMLElement;
const statTags = document.getElementById("diff-stat-tags") as HTMLSpanElement;
const statAdded = document.getElementById("diff-stat-added") as HTMLElement;
const statDeckB = document.getElementById("diff-stat-deck-b") as HTMLSpanElement;
const statRemoved = document.getElementById("diff-stat-removed") as HTMLElement;
const statDeckA = document.getElementById("diff-stat-deck-a") as HTMLSpanElement;
const statUnchanged = document.getElementById("diff-stat-unchanged") as HTMLElement;
const statMatchMode = document.getElementById("diff-stat-match-mode") as HTMLSpanElement;
const statMedia = document.getElementById("diff-stat-media") as HTMLElement;
const statStructure = document.getElementById("diff-stat-structure") as HTMLSpanElement;

const deltasCard = document.getElementById("diff-deltas-card") as HTMLElement;
const deltasBody = document.getElementById("diff-deltas-body") as HTMLDivElement;

const diffFilterChips = document.getElementById("diff-filter-chips") as HTMLDivElement;
const diffSearchInput = document.getElementById("diff-search-input") as HTMLInputElement;
const downloadMdBtn = document.getElementById("download-diff-md-btn") as HTMLButtonElement;
const downloadJsonBtn = document.getElementById("download-diff-json-btn") as HTMLButtonElement;

const diffEntriesSummary = document.getElementById("diff-entries-summary") as HTMLSpanElement;
const diffEmptyMsg = document.getElementById("diff-empty-msg") as HTMLParagraphElement;
const diffEntriesList = document.getElementById("diff-entries-list") as HTMLDivElement;
const loadMoreWrap = document.getElementById("diff-load-more-wrap") as HTMLDivElement;
const loadMoreBtn = document.getElementById("diff-load-more-btn") as HTMLButtonElement;

setupResponsiveNav(header);
setupThemeToggle(themeToggleBtn);
setupFaqAccordions();

// Lazy worker client: never created until user selects/drops decks or clicks Try sample diff.
const client = new ApkgWorkerClient();

let fileA: File | null = null;
let fileB: File | null = null;
let currentReport: DeckDiffReport | null = null;
let activeFilter: DiffFilterKind = "all";
let visibleLimit = PAGE_BATCH;
let busy = false;
let diffSeq = 0;
let searchDebounceTimer: ReturnType<typeof setTimeout> | null = null;
const entryHaystackCache = new WeakMap<DeckDiffNoteEntry, string>();

function setStatus(message: string, tone: "info" | "error" = "info"): void {
  statusBanner.textContent = message;
  statusBanner.dataset.tone = tone;
}

function updateControls(): void {
  const hasAny = Boolean(fileA || fileB || currentReport);
  compareBtn.disabled = busy || !fileA || !fileB;
  swapBtn.disabled = busy || (!fileA && !fileB);
  trySampleDiffBtn.disabled = busy;
  matchModeSelect.disabled = busy;
  clearBtn.hidden = !hasAny;
  clearBtn.disabled = !hasAny || busy;
  downloadMdBtn.disabled = busy || !currentReport;
  downloadJsonBtn.disabled = busy || !currentReport;
}

function clearDiffState(message = ""): void {
  diffSeq++;
  if (searchDebounceTimer) {
    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = null;
  }
  client.terminate();
  fileA = null;
  fileB = null;
  currentReport = null;
  busy = false;
  updateProgressBar(progressBar, null);
  diffSearchInput.value = "";
  setSelectedFileIndicator(fileInputA, fileNameA, fileCtaA, null, "Choose Deck A");
  setSelectedFileIndicator(fileInputB, fileNameB, fileCtaB, null, "Choose Deck B");
  resultsShell.hidden = true;
  errorCard.hidden = true;
  errorCard.replaceChildren();
  updateControls();
  if (message) {
    setStatus(message, "info");
  }
}

function showError(code: string, message: string, file?: File): void {
  resultsShell.hidden = true;
  currentReport = null;
  renderPackageErrorCard(errorCard, code, message, {
    fileName: file?.name,
    fileSizeBytes: file?.size,
    onTrySample: () => triggerSampleDiff(),
    onClear: () => {
      clearDiffState("Cleared comparison. Pick two .apkg files whenever you are ready.");
    },
  });
  updateControls();
  setStatus(message, "error");
}

function renderDeltaBlock(
  title: string,
  added: readonly string[],
  removed: readonly string[]
): HTMLElement | null {
  if (added.length === 0 && removed.length === 0) return null;
  const card = document.createElement("div");
  card.className = "diff-delta-block";
  const h3 = document.createElement("h3");
  h3.textContent = title;
  const ul = document.createElement("ul");
  ul.className = "diff-delta-list";

  for (const item of added.slice(0, 25)) {
    const li = document.createElement("li");
    li.className = "diff-delta-added";
    li.textContent = `+ ${item}`;
    ul.append(li);
  }
  for (const item of removed.slice(0, 25)) {
    const li = document.createElement("li");
    li.className = "diff-delta-removed";
    li.textContent = `- ${item}`;
    ul.append(li);
  }
  if (added.length + removed.length > 50) {
    const li = document.createElement("li");
    li.className = "hint";
    li.textContent = `And ${added.length + removed.length - 50} more (download report for full list).`;
    ul.append(li);
  }

  card.append(h3, ul);
  return card;
}

function buildEntryCard(entry: DeckDiffNoteEntry): HTMLElement {
  const card = document.createElement("article");
  card.className = "diff-review-item diff-entry-card";

  const head = document.createElement("div");
  head.className = "diff-review-head";

  const titleWrap = document.createElement("div");
  titleWrap.className = "meta-badges";

  const kindBadge = document.createElement("span");
  if (entry.kind === "added") {
    kindBadge.className = "pill pill-reviewed";
    kindBadge.textContent = "Added";
  } else if (entry.kind === "removed") {
    kindBadge.className = "pill pill-error";
    kindBadge.textContent = "Removed";
  } else if (entry.kind === "modified") {
    kindBadge.className = "pill pill-edited";
    kindBadge.textContent = "Modified";
  } else if (entry.kind === "moved") {
    kindBadge.className = "pill pill-readonly";
    kindBadge.textContent = "Moved deck";
  } else {
    kindBadge.className = "pill pill-readonly";
    kindBadge.textContent = "Tags updated";
  }

  const titleEl = document.createElement("strong");
  titleEl.dir = "auto";
  titleEl.textContent = entry.previewTitle;
  titleWrap.append(kindBadge, titleEl);

  const metaEl = document.createElement("span");
  metaEl.className = "hint";
  const deckLabel =
    entry.deckBefore && entry.deckAfter && entry.deckBefore !== entry.deckAfter
      ? `${entry.deckBefore} → ${entry.deckAfter}`
      : entry.deckAfter ?? entry.deckBefore ?? "Default";
  const ntLabel = entry.notetypeAfter ?? entry.notetypeBefore ?? "";
  metaEl.textContent = ntLabel ? `${deckLabel} · ${ntLabel}` : deckLabel;

  head.append(titleWrap, metaEl);
  card.append(head);

  if (entry.tagsAdded.length > 0 || entry.tagsRemoved.length > 0) {
    const tagsRow = document.createElement("div");
    tagsRow.className = "meta-badges";
    for (const tag of entry.tagsAdded) {
      const span = document.createElement("span");
      span.className = "pill tag-pill-added";
      span.textContent = `+ #${tag}`;
      tagsRow.append(span);
    }
    for (const tag of entry.tagsRemoved) {
      const span = document.createElement("span");
      span.className = "pill tag-pill-removed";
      span.textContent = `- #${tag}`;
      tagsRow.append(span);
    }
    card.append(tagsRow);
  }

  if (entry.fieldChanges.length > 0) {
    for (const fc of entry.fieldChanges) {
      const grid = document.createElement("div");
      grid.className = "diff-section";
      const { beforeFrag, afterFrag } = renderDiffNodes(
        fc.beforeValue,
        fc.afterValue
      );

      const beforeCard = document.createElement("div");
      beforeCard.className = "card-face card-before";
      const beforeCap = document.createElement("span");
      beforeCap.className = "card-caption";
      beforeCap.textContent = `${fc.fieldName} (Before)`;
      const beforePre = document.createElement("pre");
      beforePre.className = "note-content is-monospace";
      beforePre.dir = "auto";
      beforePre.append(beforeFrag);
      beforeCard.append(beforeCap, beforePre);

      const afterCard = document.createElement("div");
      afterCard.className = "card-face card-after";
      const afterCap = document.createElement("span");
      afterCap.className = "card-caption";
      afterCap.textContent = `${fc.fieldName} (After)`;
      const afterPre = document.createElement("pre");
      afterPre.className = "note-content is-monospace";
      afterPre.dir = "auto";
      afterPre.append(afterFrag);
      afterCard.append(afterCap, afterPre);

      grid.append(beforeCard, afterCard);
      card.append(grid);
    }
  } else if (entry.fieldsSnapshot && entry.fieldsSnapshot.length > 0) {
    const snapshotWrap = document.createElement("div");
    snapshotWrap.className = "diff-snapshot-grid";
    for (const f of entry.fieldsSnapshot.filter((item) => item.value.trim().length > 0)) {
      const box = document.createElement("div");
      box.className =
        entry.kind === "added"
          ? "card-face card-after"
          : "card-face card-before";
      const cap = document.createElement("span");
      cap.className = "card-caption";
      cap.textContent = f.name;
      const pre = document.createElement("pre");
      pre.className = "note-content";
      pre.dir = "auto";
      pre.textContent = f.value;
      box.append(cap, pre);
      snapshotWrap.append(box);
    }
    card.append(snapshotWrap);
  }

  return card;
}

function getEntryHaystack(entry: DeckDiffNoteEntry): string {
  let hay = entryHaystackCache.get(entry);
  if (hay === undefined) {
    hay = [
      entry.previewTitle,
      entry.previewSubtitle,
      entry.deckBefore ?? "",
      entry.deckAfter ?? "",
      entry.notetypeBefore ?? "",
      entry.notetypeAfter ?? "",
      ...entry.tagsAdded,
      ...entry.tagsRemoved,
      ...entry.fieldChanges.flatMap((fc) => [fc.fieldName, fc.beforeValue, fc.afterValue]),
      ...(entry.fieldsSnapshot?.flatMap((f) => [f.name, f.value]) ?? []),
    ]
      .join("\n")
      .toLowerCase();
    entryHaystackCache.set(entry, hay);
  }
  return hay;
}

function entryMatchesQuery(entry: DeckDiffNoteEntry, query: string): boolean {
  if (!query) return true;
  return getEntryHaystack(entry).includes(query);
}

function renderEntries(): void {
  diffEntriesList.replaceChildren();
  if (!currentReport) return;

  const q = diffSearchInput.value.trim().toLowerCase();
  const filtered = currentReport.entries.filter((entry) => {
    if (activeFilter !== "all" && entry.kind !== activeFilter) return false;
    return entryMatchesQuery(entry, q);
  });

  const shown = filtered.slice(0, visibleLimit);
  diffEntriesSummary.textContent =
    filtered.length === 0
      ? "0 matching changes"
      : `Showing ${shown.length} of ${formatCount(filtered.length, "changed note")}${currentReport.truncatedEntries ? " (report truncated at 2,000 entries)" : ""}`;

  diffEmptyMsg.hidden = filtered.length > 0;
  for (const entry of shown) {
    diffEntriesList.append(buildEntryCard(entry));
  }

  loadMoreWrap.hidden = shown.length >= filtered.length;
}

function syncFilterChipCounts(report: DeckDiffReport): void {
  const totalChanges =
    report.addedCount +
    report.removedCount +
    report.modifiedCount +
    report.tagsOnlyCount +
    report.movedCount;
  for (const btn of diffFilterChips.querySelectorAll<HTMLButtonElement>(".filter-chip")) {
    const kind = btn.dataset.diffFilter as DiffFilterKind | undefined;
    if (!kind) continue;
    btn.setAttribute("aria-pressed", String(activeFilter === kind));
    if (kind === "all") btn.textContent = `All changes (${totalChanges})`;
    else if (kind === "modified") btn.textContent = `Modified (${report.modifiedCount})`;
    else if (kind === "added") btn.textContent = `Added (${report.addedCount})`;
    else if (kind === "removed") btn.textContent = `Removed (${report.removedCount})`;
    else if (kind === "tags-only") btn.textContent = `Tags only (${report.tagsOnlyCount})`;
    else if (kind === "moved") btn.textContent = `Moved (${report.movedCount})`;
  }
}

function renderDiffTechnicalDetails(report: DeckDiffReport): void {
  if (!diffTechDetails) return;
  let summaryEl = diffTechDetails.querySelector(":scope > summary");
  if (!summaryEl) {
    summaryEl = document.createElement("summary");
    summaryEl.textContent = "Technical package details";
  }
  diffTechDetails.replaceChildren(summaryEl);

  const body = document.createElement("div");
  body.className = "tech-details-body";
  const dl = document.createElement("dl");
  dl.className = "tech-dl";

  const techA = formatPackageFormatTechnical(report.deckA.format);
  const techB = formatPackageFormatTechnical(report.deckB.format);
  const rows = [
    {
      label: "Deck A format",
      value: `${techA.summary} · ${formatBytes(report.deckA.fileSizeBytes)} · ${formatCount(report.deckA.noteCount, "note")}`,
    },
    {
      label: "Deck B format",
      value: `${techB.summary} · ${formatBytes(report.deckB.fileSizeBytes)} · ${formatCount(report.deckB.noteCount, "note")}`,
    },
    {
      label: "Matching strategy",
      value:
        report.matchMode === "guid"
          ? "Note GUID (same-deck updates)"
          : "First field text (independent exports)",
    },
  ];
  for (const row of rows) {
    const dt = document.createElement("dt");
    dt.textContent = row.label;
    const dd = document.createElement("dd");
    dd.textContent = row.value;
    dl.append(dt, dd);
  }
  body.append(dl);
  diffTechDetails.append(body);
}

function renderReport(report: DeckDiffReport): void {
  errorCard.hidden = true;
  errorCard.replaceChildren();
  resultsShell.hidden = false;
  currentReport = report;
  activeFilter = "all";
  visibleLimit = PAGE_BATCH;

  statModified.textContent = formatCount(report.modifiedCount, "note");
  statTags.textContent =
    report.movedCount > 0
      ? `${formatCount(report.tagsOnlyCount, "tag-only update")} · ${formatCount(report.movedCount, "moved")}`
      : `${formatCount(report.tagsOnlyCount, "tag-only update")}`;

  statAdded.textContent = `+${report.addedCount.toLocaleString("en-US")}`;
  statDeckB.textContent = `Deck B: ${report.deckB.fileName} (${formatCount(report.deckB.noteCount, "note")})`;

  statRemoved.textContent = `-${report.removedCount.toLocaleString("en-US")}`;
  statDeckA.textContent = `Deck A: ${report.deckA.fileName} (${formatCount(report.deckA.noteCount, "note")})`;

  statUnchanged.textContent = formatCount(report.unchangedCount, "note");
  statMatchMode.textContent = `Matched by ${report.matchMode === "guid" ? "Note ID" : "first field"} · ${formatPackageFormatFriendly(report.deckB.format)}`;

  statMedia.textContent = `+${report.mediaAdded.length} / -${report.mediaRemoved.length}`;
  statStructure.textContent = `Decks: +${report.decksAdded.length}/-${report.decksRemoved.length} · Types: +${report.notetypesAdded.length}/-${report.notetypesRemoved.length}`;

  renderDiffTechnicalDetails(report);

  deltasBody.replaceChildren();
  const blocks = [
    renderDeltaBlock("Decks", report.decksAdded, report.decksRemoved),
    renderDeltaBlock("Note types", report.notetypesAdded, report.notetypesRemoved),
    renderDeltaBlock("Media files", report.mediaAdded, report.mediaRemoved),
  ].filter((el): el is HTMLElement => el !== null);
  for (const b of blocks) deltasBody.append(b);
  deltasCard.hidden = blocks.length === 0;

  syncFilterChipCounts(report);
  renderEntries();
  updateControls();
}

function assignDeckFile(slot: "a" | "b", file: File): void {
  if (file.size > PACKAGE_LIMITS.maxArchiveBytes) {
    showError(
      "ARCHIVE_TOO_LARGE",
      `"${file.name}" is ${formatBytes(file.size)}, exceeding the ${PACKAGE_LIMITS.maxArchiveBytes / (1024 * 1024)} MiB browser limit.`,
      file
    );
    return;
  }
  if (slot === "a") {
    fileA = file;
    setSelectedFileIndicator(fileInputA, fileNameA, fileCtaA, file, "Choose Deck A");
  } else {
    fileB = file;
    setSelectedFileIndicator(fileInputB, fileNameB, fileCtaB, file, "Choose Deck B");
  }
  updateControls();
  if (fileA && fileB) {
    void runComparison();
  } else {
    setStatus(
      `Selected "${file.name}" for Deck ${slot.toUpperCase()}. Choose the other deck to compare.`,
      "info"
    );
  }
}

async function runComparison(): Promise<void> {
  if (!fileA || !fileB) return;
  const seq = ++diffSeq;
  busy = true;
  errorCard.hidden = true;
  updateProgressBar(progressBar, 5);
  updateControls();
  setStatus(`Comparing "${fileA.name}" and "${fileB.name}" locally…`, "info");

  try {
    const mode = (matchModeSelect.value as DeckDiffMatchMode) || "guid";
    const report = await client.diffDecks(fileA, fileB, mode, (ev) => {
      if (seq === diffSeq) {
        updateProgressBar(progressBar, ev.percent);
      }
    });
    if (seq !== diffSeq) return;
    renderReport(report);
    const total =
      report.addedCount +
      report.removedCount +
      report.modifiedCount +
      report.tagsOnlyCount +
      report.movedCount;
    const movedNote = report.movedCount > 0 ? `, moved ${report.movedCount}` : "";
    setStatus(
      total === 0
        ? "No differences found between these two packages."
        : `Found ${formatCount(total, "note change")} (+${report.addedCount}, -${report.removedCount}, ~${report.modifiedCount + report.tagsOnlyCount}${movedNote}).`,
      "info"
    );
  } catch (err) {
    if (seq !== diffSeq) return;
    if (err instanceof WorkerClientError) {
      if (err.code !== "CANCELLED") {
        showError(err.code, err.message);
      }
      return;
    }
    showError(
      "CORRUPT_PACKAGE",
      err instanceof Error ? err.message : "Could not compare these .apkg files."
    );
  } finally {
    if (seq === diffSeq) {
      updateProgressBar(progressBar, null);
      busy = false;
      updateControls();
    }
  }
}

fileInputA.addEventListener("change", () => {
  const f = fileInputA.files?.[0];
  if (f) assignDeckFile("a", f);
});

fileInputB.addEventListener("change", () => {
  const f = fileInputB.files?.[0];
  if (f) assignDeckFile("b", f);
});

bindDropTarget(dropZoneA, (f) => assignDeckFile("a", f));
bindDropTarget(dropZoneB, (f) => assignDeckFile("b", f));

compareBtn.addEventListener("click", () => {
  void runComparison();
});

matchModeSelect.addEventListener("change", () => {
  if (fileA && fileB && !busy) {
    void runComparison();
  }
});

swapBtn.addEventListener("click", () => {
  if (busy) return;
  const prevA = fileA;
  fileA = fileB;
  fileB = prevA;
  setSelectedFileIndicator(fileInputA, fileNameA, fileCtaA, fileA, "Choose Deck A");
  setSelectedFileIndicator(fileInputB, fileNameB, fileCtaB, fileB, "Choose Deck B");
  updateControls();
  if (fileA && fileB) {
    void runComparison();
  }
});

clearBtn.addEventListener("click", () => {
  clearDiffState("Cleared comparison. Pick two .apkg files whenever you are ready.");
});

function triggerSampleDiff(): void {
  if (busy) return;
  const seq = ++diffSeq;
  busy = true;
  errorCard.hidden = true;
  errorCard.replaceChildren();
  updateControls();
  setStatus("Building sample before/after deck pair locally…", "info");

  void (async () => {
    try {
      const sampleFile = await loadSampleDeckFile();
      await client.open(sampleFile);
      const list = await client.search({ query: "", page: 0, pageSize: 10 });
      const edits = [];
      const basicNote = list.items.find((n) => n.eligibility === "basic");
      if (basicNote) {
        const detail = await client.getNote(basicNote.noteId);
        edits.push({
          noteId: detail.noteId,
          fieldIndex: 1,
          newValue: `${detail.fields[1]?.value ?? ""} (updated example)`,
        });
      }
      const clozeNote = list.items.find((n) => n.eligibility === "cloze");
      if (clozeNote) {
        const detail = await client.getNote(clozeNote.noteId);
        edits.push({
          noteId: detail.noteId,
          fieldIndex: 0,
          newValue: `${detail.fields[0]?.value ?? ""} [reviewed note]`,
        });
      }
      const exported = await client.exportBatch(edits);
      const safeCopy = new Uint8Array(exported.bytes.byteLength);
      safeCopy.set(exported.bytes);
      const updatedFile = new File([safeCopy.buffer], "japanese-essentials.v2.apkg", {
        type: "application/octet-stream",
      });
      if (seq !== diffSeq) return;
      fileA = sampleFile;
      fileB = updatedFile;
      setSelectedFileIndicator(fileInputA, fileNameA, fileCtaA, fileA, "Choose Deck A");
      setSelectedFileIndicator(fileInputB, fileNameB, fileCtaB, fileB, "Choose Deck B");
      const mode = (matchModeSelect.value as DeckDiffMatchMode) || "guid";
      const report = await client.diffDecks(fileA, fileB, mode);
      if (seq !== diffSeq) return;
      renderReport(report);
      setStatus(
        `Sample diff ready: comparing "${fileA.name}" vs "${fileB.name}" (${formatCount(report.modifiedCount, "modified note")}).`,
        "info"
      );
    } catch (err) {
      if (seq !== diffSeq) return;
      showError(
        "CORRUPT_PACKAGE",
        err instanceof Error ? err.message : "Could not generate sample diff."
      );
    } finally {
      if (seq === diffSeq) {
        busy = false;
        updateControls();
      }
    }
  })();
}

trySampleDiffBtn.addEventListener("click", () => {
  triggerSampleDiff();
});

diffFilterChips.addEventListener("click", (event) => {
  const btn = (event.target as HTMLElement | null)?.closest<HTMLButtonElement>(".filter-chip");
  const kind = btn?.dataset.diffFilter as DiffFilterKind | undefined;
  if (!kind || activeFilter === kind) return;
  activeFilter = kind;
  visibleLimit = PAGE_BATCH;
  if (currentReport) syncFilterChipCounts(currentReport);
  renderEntries();
});

diffSearchInput.addEventListener("input", () => {
  if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
  searchDebounceTimer = setTimeout(() => {
    searchDebounceTimer = null;
    visibleLimit = PAGE_BATCH;
    renderEntries();
  }, 150);
});

loadMoreBtn.addEventListener("click", () => {
  visibleLimit += PAGE_BATCH;
  renderEntries();
});

downloadMdBtn.addEventListener("click", () => {
  if (!currentReport) return;
  const md = formatDiffMarkdown(currentReport);
  const bytes = new TextEncoder().encode(md);
  triggerFileDownload(bytes, "deck-diff-changelog.md", "text/markdown;charset=utf-8");
});

downloadJsonBtn.addEventListener("click", () => {
  if (!currentReport) return;
  const json = formatDiffJson(currentReport);
  const bytes = new TextEncoder().encode(json);
  triggerFileDownload(bytes, "deck-diff-report.json", "application/json;charset=utf-8");
});

updateControls();

void consumePairHandoffFromLocation().then((pair) => {
  if (pair) {
    fileA = pair.fileA;
    fileB = pair.fileB;
    setSelectedFileIndicator(fileInputA, fileNameA, fileCtaA, fileA, "Choose Deck A");
    setSelectedFileIndicator(fileInputB, fileNameB, fileCtaB, fileB, "Choose Deck B");
    updateControls();
    void runComparison();
    return;
  }
  void consumeHandoffFromLocation().then((file) => {
    if (file) {
      assignDeckFile("a", file);
    }
  });
});
