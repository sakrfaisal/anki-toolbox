import { PACKAGE_LIMITS } from "./engine/limits.ts";
import type { PackageInspection } from "./engine/types.ts";
import { loadSampleDeckFile, savePendingDeckHandoff } from "./ui/deck-handoff.ts";
import {
  bindDropTarget,
  formatBytes,
  formatCount,
  formatPackageFormatFriendly,
  setSelectedFileIndicator,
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

const heroSection = document.getElementById("hub-hero") as HTMLElement | null;
const heroChooseFileBtn = document.getElementById("hero-choose-file-btn") as HTMLButtonElement | null;
const heroTrySampleBtn = document.getElementById("hero-try-sample-btn") as HTMLButtonElement | null;
const heroCardFlip = document.getElementById("hero-card-flip") as HTMLButtonElement | null;
const heroCardSampleBtn = document.getElementById("hero-card-sample-btn") as HTMLButtonElement | null;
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

// Lazy worker client: never loads Web Worker or SQLite WASM until user selects/drops a file or clicks Try sample deck.
const client = new ApkgWorkerClient();
let currentFile: File | null = null;
let busy = false;
let openSeq = 0;

function setStatus(message: string, tone: "info" | "error" = "info"): void {
  if (!statusEl) return;
  statusEl.textContent = message;
  statusEl.dataset.tone = tone;
}

function setBusy(nextBusy: boolean): void {
  busy = nextBusy;
  if (sampleBtn) sampleBtn.disabled = nextBusy;
  if (heroTrySampleBtn) heroTrySampleBtn.disabled = nextBusy;
  if (heroCardSampleBtn) heroCardSampleBtn.disabled = nextBusy;
  if (heroChooseFileBtn) heroChooseFileBtn.disabled = nextBusy;
  if (fileInput) fileInput.disabled = nextBusy;
  if (clearBtn) clearBtn.disabled = nextBusy || Boolean(clearBtn.hidden);
  if (openEditorBtn) openEditorBtn.disabled = nextBusy || !currentFile;
  if (openInspectorBtn) openInspectorBtn.disabled = nextBusy || !currentFile;
  if (openExporterBtn) openExporterBtn.disabled = nextBusy || !currentFile;
  if (openDiffBtn) openDiffBtn.disabled = nextBusy || !currentFile;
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

function renderQuickSummary(info: PackageInspection): void {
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
}

function clearQuickHub(message = ""): void {
  openSeq++;
  client.terminate();
  currentFile = null;
  updateProgressBar(progressBarEl, null);
  setSelectedFileIndicator(fileInput, filePickerName, filePickerCta, null);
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
    const info = await client.open(file, (ev) => {
      if (seq === openSeq) {
        updateProgressBar(progressBarEl, ev.percent);
      }
    });
    if (seq !== openSeq) return;
    currentFile = file;
    setSelectedFileIndicator(fileInput, filePickerName, filePickerCta, file);
    renderQuickSummary(info);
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

heroTrySampleBtn?.addEventListener("click", () => {
  triggerSampleLoad(true);
});

heroCardSampleBtn?.addEventListener("click", () => {
  triggerSampleLoad(true);
});

heroCardFlip?.addEventListener("click", () => {
  const flipped = heroCardFlip.classList.toggle("is-flipped");
  heroCardFlip.setAttribute("aria-pressed", String(flipped));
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
