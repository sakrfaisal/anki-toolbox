import { PACKAGE_LIMITS } from "./engine/limits.ts";
import type { PackageInspection } from "./engine/types.ts";
import {
  bindToolAnchorHandoffs,
  loadSampleDeckFile,
  savePendingDeckHandoff,
} from "./ui/deck-handoff.ts";
import {
  bindDropTarget,
  formatBytes,
  formatCount,
  formatPackageFormatFriendly,
  setSelectedFileIndicator,
  setupFaqAccordions,
  setupResponsiveNav,
  setupWindowDropTarget,
  updateProgressBar,
} from "./ui/dom.ts";
import {
  renderPackageErrorCard,
  renderPackageTechnicalDetails,
} from "./ui/guidance.ts";
import { setupThemeToggle } from "./ui/theme.ts";
import { ApkgWorkerClient, WorkerClientError } from "./ui/worker-client.ts";

setupResponsiveNav(document.getElementById("site-header"));
setupThemeToggle(document.getElementById("theme-toggle") as HTMLButtonElement | null);
setupFaqAccordions();

const heroSection = document.getElementById("hub-hero") as HTMLElement | null;
const heroChooseFileBtn = document.getElementById("hero-choose-file-btn") as HTMLButtonElement | null;
const heroCardFlip = document.getElementById("hero-card-flip") as HTMLButtonElement | null;
const benchCardStage = document.querySelector<HTMLElement>(".bench-card-stage");
const dropZone = document.getElementById("hub-drop-zone") as HTMLElement | null;
const fileInput = document.getElementById("hub-apkg-file") as HTMLInputElement | null;
const filePickerName = document.getElementById("hub-file-picker-name") as HTMLSpanElement | null;
const filePickerCta = document.getElementById("hub-file-picker-cta") as HTMLSpanElement | null;
const sampleBtn = document.getElementById("hub-sample-btn") as HTMLButtonElement | null;
const clearBtn = document.getElementById("hub-clear-btn") as HTMLButtonElement | null;
const statusEl = document.getElementById("hub-status") as HTMLParagraphElement | null;
const progressBarEl = document.getElementById("hub-progress-bar") as HTMLElement | null;
const errorBox = document.getElementById("hub-error-box") as HTMLElement | null;
const quickSummary = document.getElementById("hub-quick-summary") as HTMLDivElement | null;

const summaryHeadline = document.getElementById("hub-summary-headline") as HTMLHeadingElement | null;
const formatTag = document.getElementById("hub-format-tag") as HTMLSpanElement | null;
const countsPill = document.getElementById("hub-counts-pill") as HTMLSpanElement | null;
const editablePill = document.getElementById("hub-editable-pill") as HTMLSpanElement | null;
const mediaPill = document.getElementById("hub-media-pill") as HTMLSpanElement | null;
const studyPill = document.getElementById("hub-study-pill") as HTMLSpanElement | null;
const fileMeta = document.getElementById("hub-file-meta") as HTMLParagraphElement | null;
const openEditorBtn = document.getElementById("hub-open-editor-btn") as HTMLButtonElement | null;
const openInspectorBtn = document.getElementById("hub-open-inspector-btn") as HTMLButtonElement | null;
const openExporterBtn = document.getElementById("hub-open-exporter-btn") as HTMLButtonElement | null;
const openDiffBtn = document.getElementById("hub-open-diff-btn") as HTMLButtonElement | null;
const editorMeta = document.getElementById("hub-editor-meta") as HTMLSpanElement | null;
const inspectorMeta = document.getElementById("hub-inspector-meta") as HTMLSpanElement | null;
const exporterMeta = document.getElementById("hub-exporter-meta") as HTMLSpanElement | null;
const techDetails = document.getElementById("hub-tech-details") as HTMLDetailsElement | null;

const benchFileName = document.getElementById("bench-file-name") as HTMLElement | null;
const benchFormatExt = document.getElementById("bench-format-ext") as HTMLElement | null;
const benchSchemaTag = document.getElementById("bench-schema-tag") as HTMLElement | null;
const benchExampleTag = document.getElementById("bench-example-tag") as HTMLElement | null;
const benchPkgState = document.getElementById("bench-pkg-state") as HTMLElement | null;
const benchStatNotes = document.getElementById("bench-stat-notes") as HTMLElement | null;
const benchStatCards = document.getElementById("bench-stat-cards") as HTMLElement | null;
const benchStatSchedule = document.getElementById("bench-stat-schedule") as HTMLElement | null;
const benchStatMissing = document.getElementById("bench-stat-missing") as HTMLElement | null;
const benchSubdeckCount = document.getElementById("bench-subdeck-count") as HTMLElement | null;
const benchSubdeckTree = document.getElementById("bench-subdeck-tree") as HTMLElement | null;
const benchSideFoot = document.getElementById("bench-side-foot") as HTMLElement | null;
const benchTelemetryTime = document.getElementById("bench-telemetry-time") as HTMLElement | null;
const benchWasmState = document.getElementById("bench-wasm-state") as HTMLElement | null;
const benchReadMs = document.getElementById("bench-read-ms") as HTMLElement | null;
const benchIntegrityPct = document.getElementById("bench-integrity-pct") as HTMLElement | null;
const benchBarPrimary = document.getElementById("bench-bar-primary") as HTMLElement | null;
const benchBarSecondary = document.getElementById("bench-bar-secondary") as HTMLElement | null;
const benchExportDemoBtn = document.getElementById("bench-export-demo-btn") as HTMLButtonElement | null;

// Lazy worker client: never loads Web Worker or SQLite WASM until user selects/drops a file or clicks Try sample deck.
const client = new ApkgWorkerClient();
let currentFile: File | null = null;
let busy = false;
let openSeq = 0;

interface BenchSnapshot {
  element: HTMLElement;
  nodes: Node[];
  className: string;
}

function captureBenchSnapshot(element: HTMLElement | null): BenchSnapshot | null {
  if (!element) return null;
  return {
    element,
    nodes: Array.from(element.childNodes, (node) => node.cloneNode(true)),
    className: element.className,
  };
}

function restoreBenchSnapshot(snapshot: BenchSnapshot | null): void {
  if (!snapshot) return;
  snapshot.element.replaceChildren(
    ...snapshot.nodes.map((node) => node.cloneNode(true))
  );
  snapshot.element.className = snapshot.className;
}

const initialBenchSnapshots: Array<BenchSnapshot | null> = [
  benchFileName,
  benchFormatExt,
  benchSchemaTag,
  benchPkgState,
  benchStatNotes,
  benchStatCards,
  benchStatSchedule,
  benchStatMissing,
  benchSubdeckCount,
  benchSubdeckTree,
  benchSideFoot,
  benchTelemetryTime,
  benchWasmState,
  benchReadMs,
  benchIntegrityPct,
  benchExportDemoBtn,
].map(captureBenchSnapshot);

const initialBarPrimaryWidth = benchBarPrimary?.style.width ?? "";
const initialBarSecondaryWidth = benchBarSecondary?.style.width ?? "";

function restoreInitialBenchPreview(): void {
  for (const snapshot of initialBenchSnapshots) {
    restoreBenchSnapshot(snapshot);
  }
  if (benchExampleTag) benchExampleTag.hidden = false;
  if (benchBarPrimary) benchBarPrimary.style.width = initialBarPrimaryWidth;
  if (benchBarSecondary) benchBarSecondary.style.width = initialBarSecondaryWidth;
}

function setButtonText(button: HTMLButtonElement | null, label: string): void {
  if (!button) return;
  const textNode = Array.from(button.childNodes).find(
    (node) =>
      node.nodeType === Node.TEXT_NODE && (node.textContent ?? "").trim().length > 0
  ) as Text | undefined;
  if (textNode) {
    const raw = textNode.textContent ?? "";
    const leading = raw.match(/^\s*/)?.[0] ?? "";
    const trailing = raw.match(/\s*$/)?.[0] ?? "";
    textNode.textContent = `${leading}${label}${trailing}`;
    return;
  }
  button.append(document.createTextNode(label));
}

function setCardFlipped(flipped: boolean): void {
  heroCardFlip?.classList.toggle("is-flipped", flipped);
  benchCardStage?.classList.toggle("is-flipped", flipped);
  if (heroCardFlip) {
    heroCardFlip.setAttribute("aria-pressed", String(flipped));
    heroCardFlip.textContent = flipped ? "Show front" : "Flip card";
  }
}

function setStatus(message: string, tone: "info" | "error" = "info"): void {
  if (!statusEl) return;
  statusEl.textContent = message;
  statusEl.dataset.tone = tone;
}

function setBusy(nextBusy: boolean): void {
  busy = nextBusy;
  if (sampleBtn) sampleBtn.disabled = nextBusy;
  if (heroChooseFileBtn) heroChooseFileBtn.disabled = nextBusy;
  if (fileInput) fileInput.disabled = nextBusy;
  if (clearBtn) clearBtn.disabled = nextBusy || Boolean(clearBtn.hidden);
  if (openEditorBtn) openEditorBtn.disabled = nextBusy || !currentFile;
  if (openInspectorBtn) openInspectorBtn.disabled = nextBusy || !currentFile;
  if (openExporterBtn) openExporterBtn.disabled = nextBusy || !currentFile;
  if (openDiffBtn) openDiffBtn.disabled = nextBusy || !currentFile;
  for (const toolButton of toolModeButtons) {
    toolButton.disabled = nextBusy;
  }
}

function showHubError(code: string, message: string, file?: File): void {
  currentFile = null;
  if (quickSummary) quickSummary.hidden = true;
  if (errorBox) {
    renderPackageErrorCard(errorBox, code, message, {
      fileName: file?.name,
      fileSizeBytes: file?.size,
      titleId: "hub-error-title",
      messageId: "hub-error-message",
      codeBadgeId: "hub-error-code-badge",
      onTrySample: () => triggerSampleLoad(false),
      onClear: () => {
        clearQuickHub("Cleared. Choose another .apkg file anytime.");
        fileInput?.focus();
      },
    });
  }
  if (clearBtn) {
    clearBtn.hidden = false;
    clearBtn.disabled = false;
  }
  setStatus(message, "error");
}

function renderQuickSummary(info: PackageInspection, elapsedMs: number): void {
  if (errorBox) {
    errorBox.hidden = true;
    errorBox.replaceChildren();
  }
  if (quickSummary) quickSummary.hidden = false;
  if (clearBtn) {
    clearBtn.hidden = false;
    clearBtn.disabled = false;
  }

  const friendlyFormat = formatPackageFormatFriendly(info.format);
  if (summaryHeadline) {
    if (info.missingMediaNames.length > 0) {
      summaryHeadline.textContent = `${friendlyFormat} — ${formatCount(info.missingMediaNames.length, "missing media file")} found`;
    } else if (info.editableNoteCount === 0) {
      summaryHeadline.textContent = `${friendlyFormat} — read-only notes only`;
    } else {
      summaryHeadline.textContent = `${friendlyFormat} — ready to edit or export`;
    }
  }

  if (formatTag) formatTag.textContent = friendlyFormat;
  if (countsPill) {
    countsPill.textContent = `${formatCount(info.noteCount, "note")} · ${formatCount(info.cardCount, "card")}`;
  }
  if (editablePill) {
    editablePill.textContent = `${formatCount(info.editableNoteCount, "editable note")}`;
  }
  if (mediaPill) {
    const missingCount = info.missingMediaNames.length;
    mediaPill.className = missingCount === 0 ? "pill pill-reviewed" : "pill pill-error";
    mediaPill.textContent =
      missingCount === 0
        ? "0 missing media"
        : `${formatCount(missingCount, "missing media file")}`;
  }
  if (studyPill) {
    studyPill.textContent = info.hasScheduling
      ? `${formatCount(info.revlogCount, "review")} preserved`
      : "No scheduling history";
  }
  if (fileMeta) {
    fileMeta.textContent = `${info.fileName} · ${formatBytes(info.fileSizeBytes)} · ${formatCount(info.deckCount, "deck")} · ${formatCount(info.mediaFileCount, "packaged media file")}`;
  }

  if (editorMeta) {
    editorMeta.textContent =
      info.editableNoteCount > 0
        ? `${formatCount(info.editableNoteCount, "note")} ready to edit safely`
        : "Read-only preview only";
  }
  if (inspectorMeta) {
    const issues: string[] = [];
    if (info.missingMediaNames.length > 0) {
      issues.push(`${formatCount(info.missingMediaNames.length, "missing media file")}`);
    }
    if (info.duplicateGroups.length > 0) {
      issues.push(`${formatCount(info.duplicateGroups.length, "duplicate group")}`);
    }
    inspectorMeta.textContent =
      issues.length > 0
        ? `Recommended · ${issues.join(" · ")}`
        : `${formatCount(info.mediaFileCount, "media file")} · ${formatCount(info.notetypes.length, "note type")}`;
  }
  if (exporterMeta) {
    exporterMeta.textContent = `${formatCount(info.noteCount, "note")} across ${formatCount(info.deckCount, "deck")}`;
  }

  const recommendInspector =
    info.missingMediaNames.length > 0 || info.duplicateGroups.length > 0;
  openInspectorBtn?.classList.toggle("is-recommended", recommendInspector);
  openEditorBtn?.classList.toggle(
    "is-recommended",
    !recommendInspector && info.editableNoteCount > 0
  );

  if (techDetails) {
    renderPackageTechnicalDetails(techDetails, info);
  }

  const missingCount = info.missingMediaNames.length;

  if (benchFileName) benchFileName.textContent = info.fileName;
  if (benchFormatExt) benchFormatExt.textContent = `.${info.format}`;
  if (benchSchemaTag) {
    benchSchemaTag.textContent =
      info.format === "anki21b" ? "Schema 18 · Zstd" : "Schema 11 · SQLite";
  }
  if (benchExampleTag) benchExampleTag.hidden = true;
  if (benchPkgState) benchPkgState.textContent = "loaded";
  if (benchStatNotes) {
    benchStatNotes.textContent = info.noteCount.toLocaleString("en-US");
  }
  if (benchStatCards) {
    benchStatCards.textContent = info.cardCount.toLocaleString("en-US");
  }
  if (benchStatSchedule) {
    benchStatSchedule.textContent = info.hasScheduling
      ? `${info.revlogCount.toLocaleString("en-US")} reviews kept`
      : "No review history";
    benchStatSchedule.className = info.hasScheduling ? "v ok" : "v";
  }
  if (benchStatMissing) {
    const unit = document.createElement("span");
    unit.className = "u";
    unit.textContent = missingCount === 1 ? "file" : "files";
    benchStatMissing.replaceChildren(
      document.createTextNode(`${missingCount} `),
      unit
    );
    benchStatMissing.className = missingCount === 0 ? "v ok" : "v warn";
  }
  if (benchSubdeckCount) benchSubdeckCount.textContent = String(info.decks.length);
  if (benchSubdeckTree) {
    const rows = info.decks.slice(0, 6).map((deck, index) => {
      const row = document.createElement("div");
      row.className = index === 0 ? "tree-row on" : "tree-row";
      const caret = document.createElement("span");
      caret.className = "caret";
      caret.setAttribute("aria-hidden", "true");
      caret.textContent = "▾";
      const count = document.createElement("span");
      count.className = "count";
      count.textContent = deck.noteCount.toLocaleString("en-US");
      row.append(caret, document.createTextNode(deck.name), count);
      return row;
    });
    benchSubdeckTree.replaceChildren(...rows);
  }
  if (benchSideFoot) {
    benchSideFoot.textContent =
      missingCount === 0
        ? "Archive valid · all media linked"
        : `Archive valid · ${formatCount(missingCount, "missing media file")}`;
  }
  if (benchTelemetryTime) benchTelemetryTime.textContent = "live";
  if (benchWasmState) benchWasmState.textContent = "Worker ready";
  if (benchReadMs) benchReadMs.textContent = `${elapsedMs.toFixed(1)} ms`;

  const mediaLinkedPct =
    info.mediaRefs.referencedCount === 0
      ? 100
      : Math.round((info.mediaRefs.availableCount / info.mediaRefs.referencedCount) * 100);
  if (benchIntegrityPct) benchIntegrityPct.textContent = `${mediaLinkedPct}%`;
  if (benchBarPrimary) benchBarPrimary.style.width = `${mediaLinkedPct}%`;
  if (benchBarSecondary) {
    benchBarSecondary.style.width = "0%";
  }

  setButtonText(benchExportDemoBtn, "Open in Editor");
}

function clearQuickHub(message = ""): void {
  openSeq++;
  client.terminate();
  currentFile = null;
  updateProgressBar(progressBarEl, null);
  setSelectedFileIndicator(
    fileInput,
    filePickerName,
    filePickerCta,
    null,
    "Drop .apkg / .colpkg"
  );
  if (filePickerName) filePickerName.textContent = "or browse · ≤ 50 MiB";
  restoreInitialBenchPreview();
  setCardFlipped(false);
  setButtonText(benchExportDemoBtn, "Inspect sample");
  if (errorBox) {
    errorBox.hidden = true;
    errorBox.replaceChildren();
  }
  if (quickSummary) quickSummary.hidden = true;
  if (clearBtn) {
    clearBtn.hidden = true;
    clearBtn.disabled = true;
  }
  setBusy(false);
  setStatus(message, "info");
}

async function inspectQuickFile(file: File): Promise<void> {
  if (file.size > PACKAGE_LIMITS.maxArchiveBytes) {
    showHubError(
      "ARCHIVE_TOO_LARGE",
      `Package is ${formatBytes(file.size)}, exceeding the ${PACKAGE_LIMITS.maxArchiveBytes / (1024 * 1024)} MiB browser limit.`,
      file
    );
    return;
  }

  const seq = ++openSeq;
  client.terminate();
  currentFile = null;
  if (errorBox) errorBox.hidden = true;
  if (quickSummary) quickSummary.hidden = true;
  setBusy(true);
  updateProgressBar(progressBarEl, 5);
  setStatus(`Inspecting "${file.name}" (${formatBytes(file.size)}) locally…`, "info");

  try {
    const t0 = performance.now();
    const info = await client.open(file, (ev) => {
      if (seq === openSeq) {
        updateProgressBar(progressBarEl, ev.percent);
      }
    });
    const elapsedMs = performance.now() - t0;
    if (seq !== openSeq) return;
    currentFile = file;
    setSelectedFileIndicator(
      fileInput,
      filePickerName,
      filePickerCta,
      file,
      "Drop .apkg / .colpkg"
    );
    renderQuickSummary(info, elapsedMs);
    setStatus(
      `Ready: "${info.fileName}" (${formatCount(info.noteCount, "note")}, ${formatCount(info.missingMediaNames.length, "missing media file")}).`,
      "info"
    );
  } catch (err) {
    if (seq !== openSeq) return;
    if (err instanceof WorkerClientError) {
      if (err.code !== "CANCELLED") {
        showHubError(err.code, err.message, file);
      }
      return;
    }
    showHubError(
      "CORRUPT_PACKAGE",
      err instanceof Error ? err.message : "Could not inspect this .apkg package.",
      file
    );
  } finally {
    if (seq === openSeq) {
      updateProgressBar(progressBarEl, null);
      setBusy(false);
    }
  }
}

function triggerSampleLoad(scrollToSummary = false): void {
  if (busy) return;
  void (async () => {
    setBusy(true);
    setStatus("Loading built-in sample deck locally…", "info");
    if (scrollToSummary) {
      dropZone?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
    try {
      const sampleFile = await loadSampleDeckFile();
      await inspectQuickFile(sampleFile);
    } catch (err) {
      showHubError(
        "CORRUPT_PACKAGE",
        err instanceof Error ? err.message : "Could not load sample deck."
      );
      setBusy(false);
    }
  })();
}

async function handoffAndNavigate(
  targetPath:
    | "/anki-deck-editor/"
    | "/anki-deck-inspector/"
    | "/anki-apkg-to-csv/"
    | "/anki-deck-diff/"
): Promise<void> {
  if (!currentFile || busy) return;
  setBusy(true);
  setStatus(`Preparing local handoff for "${currentFile.name}"…`, "info");
  try {
    const saved = await savePendingDeckHandoff(currentFile);
    if (!saved) {
      setStatus("Local browser handoff storage is unavailable; opening tool directly.", "info");
    }
    window.location.assign(saved ? `${targetPath}?handoff=1` : targetPath);
  } finally {
    setBusy(false);
  }
}

fileInput?.addEventListener("change", () => {
  const file = fileInput.files?.[0];
  if (file) {
    void inspectQuickFile(file);
  }
});

if (dropZone) {
  bindDropTarget(dropZone, (file) => {
    void inspectQuickFile(file);
  });
}

if (heroSection) {
  bindDropTarget(heroSection, (file) => {
    void inspectQuickFile(file);
  });
}

setupWindowDropTarget((file) => {
  void inspectQuickFile(file);
});

heroChooseFileBtn?.addEventListener("click", () => {
  dropZone?.scrollIntoView({ behavior: "smooth", block: "center" });
  fileInput?.click();
});

heroCardFlip?.addEventListener("click", () => {
  setCardFlipped(!heroCardFlip.classList.contains("is-flipped"));
});

sampleBtn?.addEventListener("click", () => {
  triggerSampleLoad(false);
});

clearBtn?.addEventListener("click", () => {
  clearQuickHub("Cleared quick inspection.");
});

openEditorBtn?.addEventListener("click", () => {
  void handoffAndNavigate("/anki-deck-editor/");
});

openInspectorBtn?.addEventListener("click", () => {
  void handoffAndNavigate("/anki-deck-inspector/");
});

openExporterBtn?.addEventListener("click", () => {
  void handoffAndNavigate("/anki-apkg-to-csv/");
});

openDiffBtn?.addEventListener("click", () => {
  void handoffAndNavigate("/anki-deck-diff/");
});

benchExportDemoBtn?.addEventListener("click", () => {
  if (currentFile) {
    void handoffAndNavigate("/anki-deck-editor/");
  } else {
    triggerSampleLoad(false);
  }
});

type ToolRoute =
  | "/anki-deck-editor/"
  | "/anki-deck-inspector/"
  | "/anki-apkg-to-csv/"
  | "/anki-deck-diff/";

const TOOL_ROUTES: readonly ToolRoute[] = [
  "/anki-deck-editor/",
  "/anki-deck-inspector/",
  "/anki-apkg-to-csv/",
  "/anki-deck-diff/",
];

function isToolRoute(value: string): value is ToolRoute {
  return (TOOL_ROUTES as readonly string[]).includes(value);
}

const toolModeButtons = Array.from(
  document.querySelectorAll<HTMLButtonElement>(
    ".pane-right .tools .tool[data-tool-route]"
  )
);

for (const toolButton of toolModeButtons) {
  toolButton.addEventListener("click", () => {
    if (busy) return;
    const route = toolButton.dataset.toolRoute;
    if (!route || !isToolRoute(route)) return;
    for (const other of toolModeButtons) {
      other.classList.toggle("on", other === toolButton);
    }
    if (currentFile) {
      void handoffAndNavigate(route);
    } else {
      window.location.assign(route);
    }
  });
}

bindToolAnchorHandoffs(
  document.querySelectorAll<HTMLAnchorElement>("#site-menu a[href], .bento a[href]"),
  () => currentFile,
  {
    isBusy: () => busy,
    onStatus: (msg, tone = "info") => setStatus(msg, tone),
  }
);
