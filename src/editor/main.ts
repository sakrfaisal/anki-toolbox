import { stripHtmlPreservingMediaFilenames } from "../engine/anki-text.ts";
import { validateAndNormalizeTags } from "../engine/apkg-engine.ts";
import { PACKAGE_LIMITS } from "../engine/limits.ts";
import type {
  BatchNoteEdit,
  BatchTagEdit,
  BulkReplacePreviewResult,
  BulkTagPreviewResult,
  FieldEditError,
  NoteDetail,
  NoteDiffSummary,
  NoteListItem,
  NoteSoundRef,
  PackageInspection,
  SearchQuickFilter,
  SearchSortBy,
  TagDiffSummary,
} from "../engine/types.ts";
import { renderNotePreview } from "../ui/card-preview.ts";
import {
  bindToolAnchorHandoffs,
  consumeHandoffFromLocation,
  loadSampleDeckFile,
  savePendingDeckHandoff,
  savePendingDeckPairHandoff,
} from "../ui/deck-handoff.ts";
import { renderDiffNodes } from "../ui/diff.ts";
import {
  bindDropTarget,
  bytesToBlob,
  formatBytes,
  formatCount,
  formatEligibilityLabel,
  formatPackageFormatFriendly,
  setFieldErrorState,
  setSelectedFileIndicator,
  setupDialogLightDismiss,
  setupFaqAccordions,
  setupResponsiveNav,
  setupWindowDropTarget,
  triggerApkgDownload,
  updateProgressBar,
} from "../ui/dom.ts";
import {
  clearDeckDrafts,
  computeDeckFingerprint,
  loadDeckDrafts,
  saveDeckDrafts,
  type SavedDraftRecord,
} from "../ui/draft-store.ts";
import {
  describeLockedField,
  renderPackageErrorCard,
  renderPackageTechnicalDetails,
  renderReadonlyNoteGuidance,
} from "../ui/guidance.ts";
import { setupThemeToggle } from "../ui/theme.ts";
import { showToast } from "../ui/toast.ts";
import { ApkgWorkerClient, WorkerClientError } from "../ui/worker-client.ts";

const PAGE_SIZE = 50;
const MAX_HISTORY_SNAPSHOTS = 30;

type EditorQuickFilter = SearchQuickFilter | "edited" | "errors";

interface DraftSnapshot {
  drafts: Map<number, Map<number, string>>;
  tagDrafts: Map<number, string[]>;
}

const header = document.getElementById("site-header");
const themeToggleBtn = document.getElementById("theme-toggle") as HTMLButtonElement | null;
const dropHero = document.getElementById("drop-hero") as HTMLElement;
const fileInput = document.getElementById("apkg-file") as HTMLInputElement;
const filePickerName = document.getElementById("file-picker-name") as HTMLSpanElement | null;
const filePickerCta = document.getElementById("file-picker-cta") as HTMLSpanElement | null;
const trySampleBtn = document.getElementById("try-sample-btn") as HTMLButtonElement;
const clearDeckBtn = document.getElementById("clear-deck-btn") as HTMLButtonElement;
const statusBanner = document.getElementById("status-banner") as HTMLParagraphElement;
const progressBar = document.getElementById("progress-bar") as HTMLElement | null;
const draftRecoveryBanner = document.getElementById("draft-recovery-banner") as HTMLDivElement | null;
const draftRecoveryText = document.getElementById("draft-recovery-text") as HTMLSpanElement | null;
const restoreDraftsBtn = document.getElementById("restore-drafts-btn") as HTMLButtonElement | null;
const discardSavedDraftsBtn = document.getElementById("discard-saved-drafts-btn") as HTMLButtonElement | null;
const errorCard = document.getElementById("error-card") as HTMLElement;
const formAnnouncer = document.getElementById("form-error-announcer") as HTMLDivElement;

const editorShell = document.getElementById("editor-shell") as HTMLDivElement;
const deckFormatTag = document.getElementById("deck-format-tag") as HTMLSpanElement;
const deckCountsPill = document.getElementById("deck-counts-pill") as HTMLSpanElement;
const deckMissingMediaBtn = document.getElementById("deck-missing-media-btn") as HTMLButtonElement | null;
const deckDraftsPill = document.getElementById("deck-drafts-pill") as HTMLSpanElement;
const deckErrorsPill = document.getElementById("deck-errors-pill") as HTMLSpanElement;
const deckFileMeta = document.getElementById("deck-file-meta") as HTMLSpanElement;
const editorTechDetails = document.getElementById("editor-tech-details") as HTMLDetailsElement | null;

const openInspectorCrossBtn = document.getElementById("editor-open-inspector-btn") as HTMLButtonElement | null;
const openExporterCrossBtn = document.getElementById("editor-open-exporter-btn") as HTMLButtonElement | null;
const compareDiffCrossBtn = document.getElementById("editor-compare-diff-btn") as HTMLButtonElement | null;
const openShortcutsBtn = document.getElementById("open-shortcuts-btn") as HTMLButtonElement | null;

const searchForm = document.getElementById("search-form") as HTMLFormElement;
const searchInput = document.getElementById("search-input") as HTMLInputElement;
const deckFilter = document.getElementById("deck-filter") as HTMLSelectElement;
const notetypeFilter = document.getElementById("notetype-filter") as HTMLSelectElement;
const sortSelect = document.getElementById("sort-select") as HTMLSelectElement | null;
const resetFiltersBtn = document.getElementById("reset-filters-btn") as HTMLButtonElement;
const openBulkReplaceBtn = document.getElementById("open-bulk-replace-btn") as HTMLButtonElement;
const openBulkTagsBtn = document.getElementById("open-bulk-tags-btn") as HTMLButtonElement | null;
const filterChips = document.getElementById("filter-chips") as HTMLDivElement | null;

const searchResultsSummary = document.getElementById("search-results-summary") as HTMLSpanElement;
const emptySearchMsg = document.getElementById("empty-search-msg") as HTMLParagraphElement;
const noteList = document.getElementById("note-list") as HTMLUListElement;
const paginationBar = document.getElementById("pagination-bar") as HTMLDivElement;
const pageIndicator = document.getElementById("page-indicator") as HTMLSpanElement;
const prevPageBtn = document.getElementById("prev-page-btn") as HTMLButtonElement;
const nextPageBtn = document.getElementById("next-page-btn") as HTMLButtonElement;

const activeNoteHeading = document.getElementById("active-note-heading") as HTMLHeadingElement;
const activeNoteSubtitle = document.getElementById("active-note-subtitle") as HTMLParagraphElement;
const prevNoteBtn = document.getElementById("prev-note-btn") as HTMLButtonElement | null;
const nextNoteBtn = document.getElementById("next-note-btn") as HTMLButtonElement | null;
const modeEditBtn = document.getElementById("mode-edit-btn") as HTMLButtonElement;
const modePreviewBtn = document.getElementById("mode-preview-btn") as HTMLButtonElement;
const mobileBackToListBtn = document.getElementById("mobile-back-to-list-btn") as HTMLButtonElement | null;
const undoNoteBtn = document.getElementById("undo-note-btn") as HTMLButtonElement;
const noNoteSelected = document.getElementById("no-note-selected") as HTMLParagraphElement;
const noteDetailContainer = document.getElementById("note-detail-container") as HTMLDivElement;
const activeNoteBadges = document.getElementById("active-note-badges") as HTMLDivElement;
const noteTagsList = document.getElementById("note-tags-list") as HTMLDivElement | null;
const noteTagInput = document.getElementById("note-tag-input") as HTMLInputElement | null;
const noteTagAddBtn = document.getElementById("note-tag-add-btn") as HTMLButtonElement | null;
const deckTagsDatalist = document.getElementById("deck-tags-datalist") as HTMLDataListElement | null;
const readonlyReasonBox = document.getElementById("readonly-reason-box") as HTMLDivElement;
const noteFieldsContainer = document.getElementById("note-fields-container") as HTMLDivElement;
const notePreviewContainer = document.getElementById("note-preview-container") as HTMLDivElement;
const noteDiffPreview = document.getElementById("note-diff-preview") as HTMLElement;
const noteDiffList = document.getElementById("note-diff-list") as HTMLDivElement;
const noteCardsDetails = document.getElementById("note-cards-details") as HTMLDetailsElement;
const noteCardsSummary = document.getElementById("note-cards-summary") as HTMLElement;
const noteCardsBody = document.getElementById("note-cards-body") as HTMLDivElement;

const batchBarEl = document.querySelector<HTMLElement>(".batch-bar");
const batchStatusTitle = document.getElementById("batch-status-title") as HTMLElement;
const batchStatusDetail = document.getElementById("batch-status-detail") as HTMLSpanElement;
const exportNoopBtn = document.getElementById("export-noop-btn") as HTMLButtonElement;
const undoBulkBtn = document.getElementById("undo-bulk-btn") as HTMLButtonElement;
const redoBtn = document.getElementById("redo-btn") as HTMLButtonElement | null;
const reviewDiffsBtn = document.getElementById("review-diffs-btn") as HTMLButtonElement;
const exportBatchBtn = document.getElementById("export-batch-btn") as HTMLButtonElement;

const diffDialog = document.getElementById("diff-dialog") as HTMLDialogElement;
const diffDialogClose = document.getElementById("diff-dialog-close") as HTMLButtonElement;
const diffDialogCancel = document.getElementById("diff-dialog-cancel") as HTMLButtonElement;
const diffDialogExport = document.getElementById("diff-dialog-export") as HTMLButtonElement;
const diffDialogSummary = document.getElementById("diff-dialog-summary") as HTMLParagraphElement;
const diffDialogErrorBanner = document.getElementById("diff-dialog-error-banner") as HTMLParagraphElement;
const diffDialogList = document.getElementById("diff-dialog-list") as HTMLDivElement;

const replaceDialog = document.getElementById("replace-dialog") as HTMLDialogElement;
const replaceKeepBtn = document.getElementById("replace-keep-btn") as HTMLButtonElement;
const replaceConfirmBtn = document.getElementById("replace-confirm-btn") as HTMLButtonElement;

const bulkReplaceDialog = document.getElementById("bulk-replace-dialog") as HTMLDialogElement;
const bulkReplaceClose = document.getElementById("bulk-replace-close") as HTMLButtonElement;
const bulkReplaceCancel = document.getElementById("bulk-replace-cancel") as HTMLButtonElement;
const bulkFindInput = document.getElementById("bulk-find-input") as HTMLInputElement;
const bulkReplaceInput = document.getElementById("bulk-replace-input") as HTMLInputElement;
const bulkScopeSelect = document.getElementById("bulk-scope-select") as HTMLSelectElement;
const bulkFieldSelect = document.getElementById("bulk-field-select") as HTMLSelectElement;
const bulkCaseCheck = document.getElementById("bulk-case-check") as HTMLInputElement;
const bulkWholeWordCheck = document.getElementById("bulk-whole-word-check") as HTMLInputElement;
const bulkRegexCheck = document.getElementById("bulk-regex-check") as HTMLInputElement;
const bulkPreviewBtn = document.getElementById("bulk-preview-btn") as HTMLButtonElement;
const bulkApplyBtn = document.getElementById("bulk-apply-btn") as HTMLButtonElement;
const bulkReplaceSummary = document.getElementById("bulk-replace-summary") as HTMLParagraphElement;
const bulkReplaceError = document.getElementById("bulk-replace-error") as HTMLParagraphElement;
const bulkReplaceSamples = document.getElementById("bulk-replace-samples") as HTMLDivElement;

const bulkTagsDialog = document.getElementById("bulk-tags-dialog") as HTMLDialogElement | null;
const bulkTagsClose = document.getElementById("bulk-tags-close") as HTMLButtonElement | null;
const bulkTagsCancel = document.getElementById("bulk-tags-cancel") as HTMLButtonElement | null;
const bulkTagActionSelect = document.getElementById("bulk-tag-action") as HTMLSelectElement | null;
const bulkTagScopeSelect = document.getElementById("bulk-tag-scope") as HTMLSelectElement | null;
const bulkTagInput = document.getElementById("bulk-tag-input") as HTMLInputElement | null;
const bulkTagNewWrap = document.getElementById("bulk-tag-new-wrap") as HTMLDivElement | null;
const bulkTagNewInput = document.getElementById("bulk-tag-new-input") as HTMLInputElement | null;
const bulkTagsPreviewBtn = document.getElementById("bulk-tags-preview-btn") as HTMLButtonElement | null;
const bulkTagsApplyBtn = document.getElementById("bulk-tags-apply-btn") as HTMLButtonElement | null;
const bulkTagsSummary = document.getElementById("bulk-tags-summary") as HTMLParagraphElement | null;
const bulkTagsError = document.getElementById("bulk-tags-error") as HTMLParagraphElement | null;
const bulkTagsSamples = document.getElementById("bulk-tags-samples") as HTMLDivElement | null;

const shortcutsDialog = document.getElementById("shortcuts-dialog") as HTMLDialogElement | null;
const shortcutsClose = document.getElementById("shortcuts-close") as HTMLButtonElement | null;

setupResponsiveNav(header);
setupThemeToggle(themeToggleBtn);
setupFaqAccordions();
setupDialogLightDismiss();

// Lazy worker client: never spawns a Worker until a file is selected or dropped.
const client = new ApkgWorkerClient();

interface EditorState {
  inspection: PackageInspection | null;
  query: string;
  deckFilter: string;
  notetypeFilter: string;
  quickFilter: EditorQuickFilter;
  sortBy: SearchSortBy;
  viewMode: "edit" | "preview";
  page: number;
  totalMatches: number;
  items: NoteListItem[];
  activeNoteId: number | null;
  activeNote: NoteDetail | null;
  drafts: Map<number, Map<number, string>>;
  tagDrafts: Map<number, string[]>;
  fieldErrors: FieldEditError[];
  diffs: NoteDiffSummary[];
  tagDiffs: TagDiffSummary[];
  busy: boolean;
  validating: boolean;
}

const state: EditorState = {
  inspection: null,
  query: "",
  deckFilter: "",
  notetypeFilter: "",
  quickFilter: "all",
  sortBy: "default",
  viewMode: "edit",
  page: 0,
  totalMatches: 0,
  items: [],
  activeNoteId: null,
  activeNote: null,
  drafts: new Map(),
  tagDrafts: new Map(),
  fieldErrors: [],
  diffs: [],
  tagDiffs: [],
  busy: false,
  validating: false,
};

let validateTimer: ReturnType<typeof setTimeout> | null = null;
let searchDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let autoSaveTimer: ReturnType<typeof setTimeout> | null = null;
let announceTimer: ReturnType<typeof setTimeout> | null = null;
let pendingReplaceAction: (() => void) | null = null;
let currentFile: File | null = null;
let currentFingerprint: string | null = null;
let pendingSavedRecord: SavedDraftRecord | null = null;
let searchSeq = 0;
let noteSeq = 0;
let validateSeq = 0;
let bulkSeq = 0;
let bulkTagSeq = 0;
let openSeq = 0;
let pendingBulkPreview: BulkReplacePreviewResult | null = null;
let pendingBulkTagPreview: BulkTagPreviewResult | null = null;
let undoStack: DraftSnapshot[] = [];
let redoStack: DraftSnapshot[] = [];
let lastExportedSignature: string | null = null;
let suppressBeforeUnload = false;

function cloneDrafts(
  drafts: ReadonlyMap<number, ReadonlyMap<number, string>>
): Map<number, Map<number, string>> {
  const copy = new Map<number, Map<number, string>>();
  for (const [noteId, fieldMap] of drafts) {
    if (fieldMap.size > 0) {
      copy.set(noteId, new Map(fieldMap));
    }
  }
  return copy;
}

function cloneTagDrafts(
  tagDrafts: ReadonlyMap<number, readonly string[]>
): Map<number, string[]> {
  const copy = new Map<number, string[]>();
  for (const [noteId, tags] of tagDrafts) {
    copy.set(noteId, [...tags]);
  }
  return copy;
}

function captureSnapshot(): DraftSnapshot {
  return {
    drafts: cloneDrafts(state.drafts),
    tagDrafts: cloneTagDrafts(state.tagDrafts),
  };
}

function pushUndoSnapshot(): void {
  undoStack.push(captureSnapshot());
  if (undoStack.length > MAX_HISTORY_SNAPSHOTS) {
    undoStack.shift();
  }
  redoStack = [];
}

function applySnapshot(snap: DraftSnapshot): void {
  state.drafts = cloneDrafts(snap.drafts);
  state.tagDrafts = cloneTagDrafts(snap.tagDrafts);
  scheduleAutoSave();
  renderActiveNote();
  void runSearch(state.page);
  void runBatchValidation(false);
}

const activeAudioUrls = new Map<string, string>();
let activePlayback: {
  audio: HTMLAudioElement;
  button: HTMLButtonElement;
  setPlayingUi: (playing: boolean) => void;
} | null = null;

function stopActiveAudioPlayback(): void {
  if (!activePlayback) return;
  activePlayback.audio.pause();
  activePlayback.audio.currentTime = 0;
  activePlayback.setPlayingUi(false);
  activePlayback = null;
}

function revokeAllAudioUrls(): void {
  stopActiveAudioPlayback();
  for (const url of activeAudioUrls.values()) {
    URL.revokeObjectURL(url);
  }
  activeAudioUrls.clear();
}

function formatAudioDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

function createAudioIcon(kind: "play" | "pause"): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "15");
  svg.setAttribute("height", "15");
  svg.setAttribute("fill", "currentColor");
  svg.setAttribute("aria-hidden", "true");
  if (kind === "play") {
    const poly = document.createElementNS(ns, "polygon");
    poly.setAttribute("points", "6 4 20 12 6 20 6 4");
    svg.append(poly);
  } else {
    const r1 = document.createElementNS(ns, "rect");
    r1.setAttribute("x", "6");
    r1.setAttribute("y", "4");
    r1.setAttribute("width", "4");
    r1.setAttribute("height", "16");
    const r2 = document.createElementNS(ns, "rect");
    r2.setAttribute("x", "14");
    r2.setAttribute("y", "4");
    r2.setAttribute("width", "4");
    r2.setAttribute("height", "16");
    svg.append(r1, r2);
  }
  return svg;
}

function createSingleAudioChip(fileName: string): HTMLElement {
  const chip = document.createElement("div");
  chip.className = "audio-chip";

  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "audio-play-btn";
  btn.setAttribute("aria-label", `Play ${fileName}`);

  const info = document.createElement("div");
  info.className = "audio-chip-info";

  const top = document.createElement("div");
  top.className = "audio-chip-top";
  const nameSpan = document.createElement("span");
  nameSpan.className = "audio-chip-name";
  nameSpan.textContent = fileName;
  const timeSpan = document.createElement("span");
  timeSpan.className = "audio-time";
  timeSpan.textContent = "Play";
  top.append(nameSpan, timeSpan);

  const progressTrack = document.createElement("div");
  progressTrack.className = "audio-progress";
  const progressFill = document.createElement("span");
  progressFill.className = "audio-progress-fill";
  progressTrack.append(progressFill);

  info.append(top, progressTrack);
  chip.append(btn, info);

  let audioEl: HTMLAudioElement | null = null;
  let loading = false;

  const setPlayingUi = (playing: boolean) => {
    chip.classList.toggle("is-playing", playing);
    btn.setAttribute("aria-label", playing ? `Pause ${fileName}` : `Play ${fileName}`);
    btn.replaceChildren(createAudioIcon(playing ? "pause" : "play"));
  };
  setPlayingUi(false);

  btn.addEventListener("click", () => {
    if (loading) return;

    if (audioEl && !audioEl.paused) {
      audioEl.pause();
      setPlayingUi(false);
      if (activePlayback?.audio === audioEl) {
        activePlayback = null;
      }
      return;
    }

    stopActiveAudioPlayback();

    void (async () => {
      try {
        if (!audioEl) {
          loading = true;
          btn.disabled = true;
          timeSpan.textContent = "Loading…";
          let url = activeAudioUrls.get(`audio:${fileName}`);
          if (!url) {
            const media = await client.getMedia(fileName);
            if (!media) {
              timeSpan.textContent = "Unavailable";
              return;
            }
            url = URL.createObjectURL(bytesToBlob(media.bytes, media.mimeType));
            activeAudioUrls.set(`audio:${fileName}`, url);
          }

          audioEl = new Audio(url);
          audioEl.preload = "metadata";
          audioEl.addEventListener("loadedmetadata", () => {
            if (audioEl && Number.isFinite(audioEl.duration)) {
              timeSpan.textContent = formatAudioDuration(audioEl.duration);
            }
          });
          audioEl.addEventListener("timeupdate", () => {
            if (!audioEl || !Number.isFinite(audioEl.duration) || audioEl.duration <= 0) return;
            const pct = Math.min(100, Math.max(0, (audioEl.currentTime / audioEl.duration) * 100));
            progressFill.style.width = `${pct.toFixed(1)}%`;
            timeSpan.textContent = `${formatAudioDuration(audioEl.currentTime)} / ${formatAudioDuration(audioEl.duration)}`;
          });
          audioEl.addEventListener("ended", () => {
            progressFill.style.width = "0%";
            setPlayingUi(false);
            if (audioEl && Number.isFinite(audioEl.duration)) {
              timeSpan.textContent = formatAudioDuration(audioEl.duration);
            }
            if (activePlayback?.audio === audioEl) {
              activePlayback = null;
            }
          });
        }

        activePlayback = { audio: audioEl, button: btn, setPlayingUi };
        setPlayingUi(true);
        try {
          await audioEl.play();
        } catch {
          setPlayingUi(false);
          if (activePlayback?.audio === audioEl) {
            activePlayback = null;
          }
          timeSpan.textContent = "Ready";
        }
      } catch {
        setPlayingUi(false);
        timeSpan.textContent = "Error";
      } finally {
        loading = false;
        btn.disabled = false;
      }
    })();
  });

  return chip;
}

function renderFieldAudioPlayers(soundRefs: readonly NoteSoundRef[]): HTMLElement | null {
  if (soundRefs.length === 0) return null;

  const list = document.createElement("div");
  list.className = "field-audio-list";

  for (const ref of soundRefs) {
    if (!ref.available) {
      const missing = document.createElement("div");
      missing.className = "audio-chip is-missing";
      const missingTitle = document.createElement("strong");
      missingTitle.textContent = `Missing audio: ${ref.fileName}`;
      const missingHelp = document.createElement("span");
      missingHelp.className = "audio-missing-help";
      missingHelp.textContent =
        'Missing from this .apkg file — the rest of this note is safe to edit. Re-export from Anki with "Include media" checked or remove the [sound:...] tag.';
      missing.append(missingTitle, missingHelp);
      list.append(missing);
      continue;
    }

    list.append(createSingleAudioChip(ref.fileName));
  }

  return list;
}

function renderFieldImageThumbs(imageRefs: readonly NoteSoundRef[]): HTMLElement | null {
  if (imageRefs.length === 0) return null;

  const list = document.createElement("div");
  list.className = "field-image-list";

  for (const ref of imageRefs) {
    const chip = document.createElement("div");
    chip.className = ref.available ? "image-thumb-chip" : "image-thumb-chip is-missing";

    if (!ref.available) {
      const label = document.createElement("span");
      label.textContent = `Missing image: ${ref.fileName}`;
      chip.append(label);
      list.append(chip);
      continue;
    }

    const img = document.createElement("img");
    img.className = "image-thumb-preview";
    img.alt = ref.fileName;
    const cachedUrl = activeAudioUrls.get(`img:${ref.fileName}`);
    if (cachedUrl) {
      img.src = cachedUrl;
    } else {
      void client.getMedia(ref.fileName).then((media) => {
        if (!media || !img.isConnected) return;
        const url = URL.createObjectURL(bytesToBlob(media.bytes, media.mimeType));
        activeAudioUrls.set(`img:${ref.fileName}`, url);
        img.src = url;
      });
    }
    const nameSpan = document.createElement("span");
    nameSpan.className = "image-thumb-name";
    nameSpan.textContent = ref.fileName;
    chip.append(img, nameSpan);
    list.append(chip);
  }

  return list;
}

function setStatus(message: string, tone: "info" | "error" = "info"): void {
  statusBanner.textContent = message;
  statusBanner.dataset.tone = tone;
}

function announceErrorPolitely(message: string): void {
  if (announceTimer) clearTimeout(announceTimer);
  formAnnouncer.textContent = "";
  announceTimer = setTimeout(() => {
    formAnnouncer.textContent = message;
  }, 350);
}

function hasUnsavedDrafts(): boolean {
  for (const fieldMap of state.drafts.values()) {
    if (fieldMap.size > 0) return true;
  }
  return state.tagDrafts.size > 0;
}

function computeDraftSignature(): string {
  const fieldParts: string[] = [];
  for (const noteId of Array.from(state.drafts.keys()).sort((a, b) => a - b)) {
    const map = state.drafts.get(noteId);
    if (!map || map.size === 0) continue;
    for (const idx of Array.from(map.keys()).sort((a, b) => a - b)) {
      fieldParts.push(`${noteId}:${idx}=${JSON.stringify(map.get(idx) ?? "")}`);
    }
  }
  const tagParts: string[] = [];
  for (const noteId of Array.from(state.tagDrafts.keys()).sort((a, b) => a - b)) {
    tagParts.push(`${noteId}=${JSON.stringify(state.tagDrafts.get(noteId) ?? [])}`);
  }
  return `${fieldParts.join("|")}#${tagParts.join("|")}`;
}

function hasUnexportedDrafts(): boolean {
  if (!hasUnsavedDrafts()) return false;
  return lastExportedSignature === null || computeDraftSignature() !== lastExportedSignature;
}

function buildBatchEdits(): BatchNoteEdit[] {
  const edits: BatchNoteEdit[] = [];
  for (const [noteId, fieldMap] of state.drafts) {
    for (const [fieldIndex, newValue] of fieldMap) {
      edits.push({ noteId, fieldIndex, newValue });
    }
  }
  return edits;
}

function buildBatchTagEdits(): BatchTagEdit[] {
  const edits: BatchTagEdit[] = [];
  for (const [noteId, tags] of state.tagDrafts) {
    edits.push({ noteId, tags: [...tags] });
  }
  return edits;
}

function scheduleAutoSave(): void {
  if (!currentFingerprint) return;
  const fp = currentFingerprint;
  const fileName = currentFile?.name ?? state.inspection?.fileName ?? "deck.apkg";
  const fileSizeBytes = currentFile?.size ?? state.inspection?.fileSizeBytes ?? 0;

  if (autoSaveTimer) clearTimeout(autoSaveTimer);
  autoSaveTimer = setTimeout(() => {
    autoSaveTimer = null;
    if (!hasUnexportedDrafts()) {
      void clearDeckDrafts(fp);
      return;
    }
    void saveDeckDrafts(
      fp,
      fileName,
      fileSizeBytes,
      buildBatchEdits(),
      buildBatchTagEdits()
    );
  }, 800);
}

function getDraftValue(noteId: number, fieldIndex: number, fallback: string): string {
  return state.drafts.get(noteId)?.get(fieldIndex) ?? fallback;
}

function getEffectiveNoteTags(note: NoteDetail): string[] {
  return state.tagDrafts.get(note.noteId) ?? note.tags;
}

function getFieldError(noteId: number, fieldIndex: number): string | null {
  const found = state.fieldErrors.find(
    (err) => err.noteId === noteId && (err.fieldIndex === undefined || err.fieldIndex === fieldIndex)
  );
  return found ? found.message : null;
}

function noteHasError(noteId: number): boolean {
  return state.fieldErrors.some((err) => err.noteId === noteId);
}

function noteHasDraft(noteId: number): boolean {
  const map = state.drafts.get(noteId);
  return Boolean((map && map.size > 0) || state.tagDrafts.has(noteId));
}

function getEditedNoteIds(): Set<number> {
  const ids = new Set<number>();
  for (const [id, map] of state.drafts) {
    if (map.size > 0) ids.add(id);
  }
  for (const id of state.tagDrafts.keys()) {
    ids.add(id);
  }
  return ids;
}

function updateNoteNavButtons(): void {
  if (!prevNoteBtn || !nextNoteBtn) return;
  if (!state.activeNoteId || state.items.length === 0) {
    prevNoteBtn.disabled = true;
    nextNoteBtn.disabled = true;
    return;
  }
  const idx = state.items.findIndex((i) => i.noteId === state.activeNoteId);
  prevNoteBtn.disabled = state.busy || idx <= 0;
  nextNoteBtn.disabled = state.busy || idx === -1 || idx >= state.items.length - 1;
}

function updateBatchControls(): void {
  const editedIds = getEditedNoteIds();
  const editedNotesCount = editedIds.size;
  const changedFieldsCount = state.diffs.filter((d) => d.changed).length;
  const changedTagNotesCount = state.tagDiffs.filter((d) => d.changed).length;
  const errorCount = state.fieldErrors.length;
  const hasDeck = Boolean(state.inspection);
  const hasUnexported = hasUnexportedDrafts();

  trySampleBtn.disabled = state.busy;
  clearDeckBtn.hidden = !hasDeck;
  clearDeckBtn.disabled = !hasDeck || state.busy;

  if (openInspectorCrossBtn) openInspectorCrossBtn.disabled = !hasDeck || state.busy;
  if (openExporterCrossBtn) openExporterCrossBtn.disabled = !hasDeck || state.busy;
  if (compareDiffCrossBtn) compareDiffCrossBtn.disabled = !hasDeck || state.busy || errorCount > 0;

  if (editedNotesCount > 0 && hasUnexported) {
    deckDraftsPill.hidden = false;
    deckDraftsPill.className = "pill pill-edited";
    deckDraftsPill.textContent = `${formatCount(editedNotesCount, "note")} edited`;
  } else if (editedNotesCount > 0) {
    deckDraftsPill.hidden = false;
    deckDraftsPill.className = "pill pill-reviewed";
    deckDraftsPill.textContent = `${formatCount(editedNotesCount, "note")} exported`;
  } else {
    deckDraftsPill.hidden = true;
    deckDraftsPill.className = "pill pill-edited";
    deckDraftsPill.textContent = "";
  }

  if (errorCount > 0) {
    deckErrorsPill.hidden = false;
    deckErrorsPill.textContent = `${formatCount(errorCount, "error")} blocking export`;
  } else {
    deckErrorsPill.hidden = true;
    deckErrorsPill.textContent = "";
  }

  if (batchBarEl) {
    batchBarEl.dataset.state =
      errorCount > 0
        ? "error"
        : hasUnexported
          ? "dirty"
          : editedNotesCount > 0
            ? "exported"
            : "clean";
  }

  if (errorCount > 0) {
    batchStatusTitle.textContent = `Export blocked: ${formatCount(errorCount, "validation error")}`;
    batchStatusDetail.textContent = state.fieldErrors[0]?.message ?? "Fix all field errors before exporting.";
  } else if (state.validating && editedNotesCount > 0) {
    const totalDraftFields = Array.from(state.drafts.values()).reduce((acc, m) => acc + m.size, 0);
    batchStatusTitle.textContent = `Validating ${formatCount(editedNotesCount, "note")} (${formatCount(totalDraftFields + changedTagNotesCount, "change")})…`;
    batchStatusDetail.textContent = "Checking Cloze, Basic, and tag constraints in worker memory.";
  } else if (editedNotesCount > 0 && hasUnexported) {
    const displayChanges = Math.max(changedFieldsCount + changedTagNotesCount, editedNotesCount);
    batchStatusTitle.textContent = `${formatCount(editedNotesCount, "note")} (${formatCount(displayChanges, "change")}) ready to export`;
    batchStatusDetail.textContent =
      "Unexported drafts auto-save locally in this browser (up to 14 days) until exported or discarded.";
  } else if (editedNotesCount > 0) {
    batchStatusTitle.textContent = "All edits exported";
    batchStatusDetail.textContent = `Exported ${formatCount(editedNotesCount, "edited note")}. Your changes stay loaded if you want to keep refining, or use Download original copy for the unmodified deck.`;
  } else {
    batchStatusTitle.textContent = "No unsaved edits";
    batchStatusDetail.textContent = "Downloading now returns an exact byte-for-byte copy of your original deck.";
  }

  const exportBlocked = !hasDeck || state.busy || state.validating || errorCount > 0;
  exportBatchBtn.disabled = exportBlocked;
  diffDialogExport.disabled = exportBlocked;
  exportNoopBtn.disabled = !hasDeck || state.busy;
  undoBulkBtn.hidden = undoStack.length === 0;
  undoBulkBtn.disabled = undoStack.length === 0 || state.busy;
  if (redoBtn) {
    redoBtn.hidden = redoStack.length === 0;
    redoBtn.disabled = redoStack.length === 0 || state.busy;
  }
  reviewDiffsBtn.disabled = !hasDeck || state.busy || editedNotesCount === 0;
  reviewDiffsBtn.textContent = `Review diffs (${editedNotesCount})`;
  exportBatchBtn.textContent =
    editedNotesCount > 0 && hasUnexported
      ? `Download .apkg (${editedNotesCount})`
      : "Download .apkg";

  const totalPages = Math.max(1, Math.ceil(state.totalMatches / PAGE_SIZE));
  prevPageBtn.disabled = !hasDeck || state.busy || state.page <= 0;
  nextPageBtn.disabled = !hasDeck || state.busy || state.page + 1 >= totalPages;

  if (state.activeNote) {
    const activeDirty = noteHasDraft(state.activeNote.noteId);
    undoNoteBtn.hidden = !activeDirty;
    undoNoteBtn.disabled = !activeDirty || state.busy;
  } else {
    undoNoteBtn.hidden = true;
    undoNoteBtn.disabled = true;
  }

  openBulkReplaceBtn.disabled = !hasDeck || state.busy;
  if (openBulkTagsBtn) openBulkTagsBtn.disabled = !hasDeck || state.busy;
  modeEditBtn.disabled = !state.activeNote;
  modePreviewBtn.disabled = !state.activeNote;
  updateNoteNavButtons();
  syncFilterChipsUi(editedNotesCount, new Set(state.fieldErrors.map((e) => e.noteId)).size);
}

function syncFilterChipsUi(editedNotesCount: number, errorNotesCount: number): void {
  if (!filterChips) return;
  const dupCount = state.inspection?.duplicateNoteCount ?? 0;
  for (const btn of filterChips.querySelectorAll<HTMLButtonElement>(".filter-chip")) {
    const filterKey = btn.dataset.filter as EditorQuickFilter | undefined;
    if (!filterKey) continue;
    btn.setAttribute("aria-pressed", String(state.quickFilter === filterKey));
    if (filterKey === "edited") {
      btn.textContent = `Edited (${editedNotesCount})`;
    } else if (filterKey === "errors") {
      btn.textContent = `Errors (${errorNotesCount})`;
    } else if (filterKey === "duplicates") {
      btn.textContent = `Duplicates (${dupCount})`;
    }
  }
}

function renderFilterOptions(inspection: PackageInspection): void {
  deckFilter.replaceChildren();
  const allDecksOpt = document.createElement("option");
  allDecksOpt.value = "";
  allDecksOpt.textContent = `All decks (${inspection.deckCount})`;
  deckFilter.append(allDecksOpt);
  for (const name of inspection.deckNames) {
    const opt = document.createElement("option");
    opt.value = name;
    opt.textContent = name;
    deckFilter.append(opt);
  }
  deckFilter.value = state.deckFilter;

  notetypeFilter.replaceChildren();
  const allTypesOpt = document.createElement("option");
  allTypesOpt.value = "";
  allTypesOpt.textContent = `All note types (${inspection.notetypes.length})`;
  notetypeFilter.append(allTypesOpt);
  for (const nt of inspection.notetypes) {
    const opt = document.createElement("option");
    opt.value = nt.name;
    opt.textContent = `${nt.name} (${formatEligibilityLabel(nt.eligibility)})`;
    notetypeFilter.append(opt);
  }
  notetypeFilter.value = state.notetypeFilter;

  if (deckTagsDatalist) {
    deckTagsDatalist.replaceChildren();
    for (const tagItem of inspection.allTags.slice(0, 200)) {
      const opt = document.createElement("option");
      opt.value = tagItem.name;
      deckTagsDatalist.append(opt);
    }
  }
}

function populateNoteListButton(btn: HTMLButtonElement, item: NoteListItem): void {
  if (state.activeNoteId === item.noteId) {
    btn.setAttribute("aria-current", "true");
  } else {
    btn.removeAttribute("aria-current");
  }

  if (noteHasError(item.noteId)) {
    btn.dataset.hasError = "true";
  } else {
    delete btn.dataset.hasError;
  }

  const frontSpan = btn.querySelector<HTMLSpanElement>(".note-list-front");
  if (frontSpan) {
    frontSpan.textContent = item.previewFront || `(Note ${item.noteId})`;
  }

  const pillsWrap = btn.querySelector<HTMLSpanElement>(".meta-badges");
  if (pillsWrap) {
    pillsWrap.replaceChildren();
    if (noteHasError(item.noteId)) {
      const errPill = document.createElement("span");
      errPill.className = "pill pill-error";
      errPill.textContent = "Error";
      pillsWrap.append(errPill);
    } else if (noteHasDraft(item.noteId)) {
      const edPill = document.createElement("span");
      edPill.className = "pill pill-edited";
      edPill.textContent = "Edited";
      pillsWrap.append(edPill);
    }
    if (item.eligibility === "readonly") {
      const roPill = document.createElement("span");
      roPill.className = "pill pill-readonly";
      roPill.textContent = "Read-only";
      pillsWrap.append(roPill);
    }
    if (item.hasReviewedCard) {
      const revPill = document.createElement("span");
      revPill.className = "pill pill-reviewed";
      revPill.textContent = "Reviewed";
      pillsWrap.append(revPill);
    }
  }

  const sub = btn.querySelector<HTMLSpanElement>(".note-list-sub");
  if (sub) {
    sub.textContent = item.previewBackOrText || "—";
  }

  const meta = btn.querySelector<HTMLSpanElement>(".note-list-meta");
  if (meta) {
    const tags = state.tagDrafts.get(item.noteId) ?? item.tags;
    const tagsPart = tags.length > 0 ? ` · #${tags.slice(0, 3).join(" #")}` : "";
    meta.textContent = `${item.deckName} · ${item.notetypeName}${tagsPart}`;
  }
}

function patchNoteListItems(): void {
  const buttons = noteList.querySelectorAll<HTMLButtonElement>(".note-list-btn");
  if (buttons.length !== state.items.length) {
    renderNoteList();
    return;
  }
  const byId = new Map(state.items.map((item) => [item.noteId, item]));
  for (const btn of buttons) {
    const id = Number(btn.dataset.noteId);
    const item = byId.get(id);
    if (!item) {
      renderNoteList();
      return;
    }
    populateNoteListButton(btn, item);
  }
}

function renderNoteList(): void {
  noteList.replaceChildren();

  const total = state.totalMatches;
  const startIdx = total === 0 ? 0 : state.page * PAGE_SIZE + 1;
  const endIdx = Math.min(total, (state.page + 1) * PAGE_SIZE);
  searchResultsSummary.textContent =
    total === 0
      ? "0 matching notes"
      : `Showing ${startIdx}–${endIdx} of ${formatCount(total, "note")}`;

  emptySearchMsg.hidden = total > 0;

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  paginationBar.hidden = total <= PAGE_SIZE;
  pageIndicator.textContent = `Page ${state.page + 1} of ${totalPages}`;
  prevPageBtn.disabled = state.busy || state.page <= 0;
  nextPageBtn.disabled = state.busy || state.page + 1 >= totalPages;

  for (const item of state.items) {
    const li = document.createElement("li");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "note-list-btn";
    btn.dataset.noteId = String(item.noteId);

    const top = document.createElement("div");
    top.className = "note-list-top";

    const frontSpan = document.createElement("span");
    frontSpan.className = "note-list-front";
    frontSpan.dir = "auto";
    top.append(frontSpan);

    const pillsWrap = document.createElement("span");
    pillsWrap.className = "meta-badges";
    top.append(pillsWrap);

    const sub = document.createElement("span");
    sub.className = "note-list-sub";
    sub.dir = "auto";

    const meta = document.createElement("span");
    meta.className = "note-list-meta";

    btn.append(top, sub, meta);
    populateNoteListButton(btn, item);

    btn.addEventListener("click", () => {
      void loadNote(item.noteId, true);
    });
    li.append(btn);
    noteList.append(li);
  }
}

function createDiffCard(diff: {
  label: string;
  beforeValue: string;
  afterValue: string;
}): HTMLElement {
  const item = document.createElement("div");
  item.className = "diff-review-item";

  const head = document.createElement("div");
  head.className = "diff-review-head";
  const title = document.createElement("strong");
  title.textContent = diff.label;
  head.append(title);

  const grid = document.createElement("div");
  grid.className = "diff-section";

  const { beforeFrag, afterFrag } = renderDiffNodes(diff.beforeValue, diff.afterValue);

  const beforeCard = document.createElement("div");
  beforeCard.className = "card-face card-before";
  const beforeCap = document.createElement("span");
  beforeCap.className = "card-caption";
  beforeCap.textContent = "Before";
  const beforePre = document.createElement("pre");
  beforePre.className = "note-content is-monospace";
  beforePre.dir = "auto";
  beforePre.append(beforeFrag);
  beforeCard.append(beforeCap, beforePre);

  const afterCard = document.createElement("div");
  afterCard.className = "card-face card-after";
  const afterCap = document.createElement("span");
  afterCap.className = "card-caption";
  afterCap.textContent = "After";
  const afterPre = document.createElement("pre");
  afterPre.className = "note-content is-monospace";
  afterPre.dir = "auto";
  afterPre.append(afterFrag);
  afterCard.append(afterCap, afterPre);

  grid.append(beforeCard, afterCard);
  item.append(head, grid);
  return item;
}

function createTagDiffCard(tDiff: {
  label: string;
  beforeTags: readonly string[];
  afterTags: readonly string[];
  added: readonly string[];
  removed: readonly string[];
}): HTMLElement {
  const item = document.createElement("div");
  item.className = "diff-review-item";

  const head = document.createElement("div");
  head.className = "diff-review-head";
  const title = document.createElement("strong");
  title.textContent = tDiff.label;
  head.append(title);

  const badges = document.createElement("div");
  badges.className = "meta-badges";
  for (const t of tDiff.added) {
    const s = document.createElement("span");
    s.className = "pill tag-pill-added";
    s.textContent = `+ #${t}`;
    badges.append(s);
  }
  for (const t of tDiff.removed) {
    const s = document.createElement("span");
    s.className = "pill tag-pill-removed";
    s.textContent = `- #${t}`;
    badges.append(s);
  }

  const line = document.createElement("p");
  line.className = "hint";
  line.textContent = `${tDiff.beforeTags.join(" ") || "(none)"} → ${tDiff.afterTags.join(" ") || "(none)"}`;

  item.append(head, badges, line);
  return item;
}

function renderActiveNoteDiffPreview(): void {
  noteDiffList.replaceChildren();
  const note = state.activeNote;
  if (!note) {
    noteDiffPreview.hidden = true;
    return;
  }

  let anyShown = false;
  const fieldMap = state.drafts.get(note.noteId);
  if (fieldMap && fieldMap.size > 0) {
    for (const field of note.fields) {
      if (!fieldMap.has(field.index)) continue;
      const afterValue = fieldMap.get(field.index)!;
      if (afterValue === field.value) continue;
      anyShown = true;
      noteDiffList.append(
        createDiffCard({
          label: field.name,
          beforeValue: field.value,
          afterValue,
        })
      );
    }
  }

  const tagDraft = state.tagDrafts.get(note.noteId);
  if (tagDraft) {
    const beforeSet = new Set(note.tags);
    const afterSet = new Set(tagDraft);
    const added = tagDraft.filter((t) => !beforeSet.has(t));
    const removed = note.tags.filter((t) => !afterSet.has(t));
    if (added.length > 0 || removed.length > 0 || tagDraft.length !== note.tags.length) {
      anyShown = true;
      noteDiffList.append(
        createTagDiffCard({
          label: "Tags",
          beforeTags: note.tags,
          afterTags: tagDraft,
          added,
          removed,
        })
      );
    }
  }

  noteDiffPreview.hidden = !anyShown;
}

function syncViewModeUi(): void {
  const isPreview = state.viewMode === "preview";
  modeEditBtn.setAttribute("aria-pressed", String(!isPreview));
  modePreviewBtn.setAttribute("aria-pressed", String(isPreview));
  noteFieldsContainer.hidden = isPreview;
  notePreviewContainer.hidden = !isPreview;
}

function renderActiveNotePreview(): void {
  const note = state.activeNote;
  if (!note || state.viewMode !== "preview") {
    notePreviewContainer.replaceChildren();
    return;
  }
  const draftMap = state.drafts.get(note.noteId) ?? new Map<number, string>();
  renderNotePreview(notePreviewContainer, note, draftMap, {
    getMedia: (fileName) => client.getMedia(fileName),
    registerBlobUrl: (key, url) => activeAudioUrls.set(key, url),
    getCachedBlobUrl: (key) => activeAudioUrls.get(key),
    createAudioChip: (fileName) => createSingleAudioChip(fileName),
  });
}

function formatCardStateLabel(card: { type: number; queue: number; ivl: number }): string {
  if (card.queue === -1) return "Suspended";
  if (card.queue === -2 || card.queue === -3) return "Buried";
  if (card.type === 0) return "New";
  if (card.type === 1 || card.type === 3) return "Learning";
  if (card.type === 2) {
    return card.ivl > 0 ? `Review (${card.ivl}d)` : "Review";
  }
  return "New";
}

function renderActiveNoteCards(note: NoteDetail): void {
  noteCardsBody.replaceChildren();
  if (note.cards.length === 0) {
    noteCardsDetails.hidden = true;
    return;
  }

  noteCardsDetails.hidden = false;
  noteCardsSummary.textContent = `Generated cards (${note.cards.length})`;

  const ul = document.createElement("ul");
  ul.className = "note-cards-list";
  for (const c of note.cards) {
    const li = document.createElement("li");
    li.className = "note-card-row";

    const main = document.createElement("div");
    main.className = "note-card-row-main";
    const cardTitle = document.createElement("strong");
    cardTitle.textContent = `Card ${c.ord + 1}`;
    const deckSpan = document.createElement("span");
    deckSpan.textContent = c.deckName;
    const statePill = document.createElement("span");
    statePill.className = "pill pill-readonly";
    statePill.textContent = formatCardStateLabel(c);
    main.append(cardTitle, deckSpan, statePill);

    const stats = document.createElement("span");
    stats.className = "note-card-row-stats";
    const ivlPart = c.type === 2 && c.ivl > 0 ? ` · ${c.ivl}d interval` : "";
    stats.textContent = `${c.reps} reps · ${c.lapses} lapses${ivlPart}`;

    li.append(main, stats);
    ul.append(li);
  }
  noteCardsBody.append(ul);
}

function formatActiveNoteHeading(note: NoteDetail): string {
  const raw = state.drafts.get(note.noteId)?.get(0) ?? note.fields[0]?.value ?? "";
  const plain = stripHtmlPreservingMediaFilenames(raw).replace(/\s+/g, " ").trim();
  if (!plain) return `Note ${note.noteId}`;
  return plain.length > 72 ? `${plain.slice(0, 71)}…` : plain;
}

function syncActiveNoteHeadingText(note: NoteDetail): void {
  activeNoteHeading.dir = "auto";
  activeNoteHeading.textContent = formatActiveNoteHeading(note);
  activeNoteSubtitle.textContent = `${note.deckName} · ${note.notetypeName} · ${formatCount(note.cards.length, "card")} · ID ${note.noteId}`;
}

function syncActiveItemPreviewInList(): void {
  const note = state.activeNote;
  if (!note) return;
  syncActiveNoteHeadingText(note);
  const item = state.items.find((i) => i.noteId === note.noteId);
  if (!item) return;

  const draftMap = state.drafts.get(note.noteId);
  const effectiveFields = note.fields.map((f) => draftMap?.get(f.index) ?? f.value);
  const stripped = effectiveFields.map((f) =>
    stripHtmlPreservingMediaFilenames(f).replace(/\s+/g, " ").trim()
  );
  item.previewFront = stripped[0] || effectiveFields[0] || "";
  item.previewBackOrText =
    note.eligibility === "cloze"
      ? stripped[1] || effectiveFields[0] || ""
      : stripped[1] || effectiveFields[1] || stripped[0] || "";
  item.tags = [...getEffectiveNoteTags(note)];
  patchNoteListItems();
}

function tagsArraysEqual(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((t, i) => t === b[i]);
}

function updateNoteTagsDraft(note: NoteDetail, nextTags: string[]): void {
  pushUndoSnapshot();
  if (tagsArraysEqual(nextTags, note.tags)) {
    state.tagDrafts.delete(note.noteId);
  } else {
    state.tagDrafts.set(note.noteId, nextTags);
  }
  scheduleAutoSave();
  renderActiveNoteTags(note);
  syncActiveItemPreviewInList();
  renderActiveNoteDiffPreview();
  updateBatchControls();
  void runBatchValidation(false);
}

function renderActiveNoteTags(note: NoteDetail): void {
  if (!noteTagsList) return;
  noteTagsList.replaceChildren();
  const tags = getEffectiveNoteTags(note);
  if (tags.length === 0) {
    const empty = document.createElement("span");
    empty.className = "hint";
    empty.textContent = "No tags";
    noteTagsList.append(empty);
    return;
  }

  for (const tag of tags) {
    const chip = document.createElement("span");
    chip.className = "tag-chip";
    const textSpan = document.createElement("span");
    textSpan.textContent = `#${tag}`;
    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "tag-chip-remove";
    removeBtn.setAttribute("aria-label", `Remove tag ${tag}`);
    removeBtn.textContent = "×";
    removeBtn.addEventListener("click", () => {
      const current = getEffectiveNoteTags(note);
      updateNoteTagsDraft(
        note,
        current.filter((t) => t !== tag)
      );
    });
    chip.append(textSpan, removeBtn);
    noteTagsList.append(chip);
  }
}

function addTagsFromInput(): void {
  const note = state.activeNote;
  if (!note || !noteTagInput) return;
  const rawParts = noteTagInput.value
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (rawParts.length === 0) return;

  const current = getEffectiveNoteTags(note);
  const check = validateAndNormalizeTags([...current, ...rawParts]);
  if (!check.valid) {
    setStatus(check.error, "error");
    showToast(check.error, { tone: "error" });
    return;
  }
  noteTagInput.value = "";
  updateNoteTagsDraft(note, check.tags);
}

function applyTextareaWrap(
  textarea: HTMLTextAreaElement,
  note: NoteDetail,
  fieldIndex: number,
  originalValue: string,
  prefix: string,
  suffix: string
): void {
  const start = textarea.selectionStart ?? textarea.value.length;
  const end = textarea.selectionEnd ?? textarea.value.length;
  const selected = textarea.value.slice(start, end);
  const replacement = `${prefix}${selected}${suffix}`;
  textarea.setRangeText(replacement, start, end, "select");
  textarea.focus();
  onFieldEdited(note, fieldIndex, originalValue, textarea.value);
}

function applyClozeHintHelper(
  textarea: HTMLTextAreaElement,
  note: NoteDetail,
  fieldIndex: number,
  originalValue: string
): void {
  const pos = textarea.selectionStart ?? 0;
  const val = textarea.value;
  // Find enclosing {{cN::...}} around cursor
  const openIdx = val.lastIndexOf("{{c", pos);
  if (openIdx === -1) {
    showToast("Place cursor inside a {{c1::...}} deletion to add or edit a hint.", {
      tone: "info",
    });
    return;
  }
  const colonIdx = val.indexOf("::", openIdx);
  const closeIdx = val.indexOf("}}", openIdx);
  if (colonIdx === -1 || closeIdx === -1 || closeIdx < pos) {
    showToast("Place cursor inside a {{c1::...}} deletion to add or edit a hint.", {
      tone: "info",
    });
    return;
  }
  const inner = val.slice(colonIdx + 2, closeIdx);
  const hintSep = inner.indexOf("::");
  if (hintSep !== -1) {
    // Select existing hint text for quick editing
    const absStart = colonIdx + 2 + hintSep + 2;
    textarea.focus();
    textarea.setSelectionRange(absStart, closeIdx);
    return;
  }
  textarea.setRangeText("::hint", closeIdx, closeIdx, "select");
  textarea.focus();
  textarea.setSelectionRange(closeIdx + 2, closeIdx + 6);
  onFieldEdited(note, fieldIndex, originalValue, textarea.value);
}

function createFieldToolbar(
  textarea: HTMLTextAreaElement,
  note: NoteDetail,
  fieldIndex: number,
  originalValue: string
): HTMLElement {
  const bar = document.createElement("div");
  bar.className = "field-toolbar";
  bar.setAttribute("role", "toolbar");
  bar.setAttribute("aria-label", "Field formatting tools");

  const makeBtn = (label: string, title: string, onClick: () => void) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "field-tool-btn";
    b.textContent = label;
    b.title = title;
    b.addEventListener("click", onClick);
    return b;
  };

  bar.append(
    makeBtn("B", "Wrap selection in <b>...</b>", () =>
      applyTextareaWrap(textarea, note, fieldIndex, originalValue, "<b>", "</b>")
    ),
    makeBtn("I", "Wrap selection in <i>...</i>", () =>
      applyTextareaWrap(textarea, note, fieldIndex, originalValue, "<i>", "</i>")
    ),
    makeBtn("BR", "Insert <br> line break", () =>
      applyTextareaWrap(textarea, note, fieldIndex, originalValue, "<br>", "")
    )
  );

  if (note.eligibility === "cloze" && fieldIndex === 0) {
    bar.append(
      makeBtn("Hint", "Add or select Cloze ::hint inside active deletion", () =>
        applyClozeHintHelper(textarea, note, fieldIndex, originalValue)
      )
    );
  }

  return bar;
}

function renderActiveNote(): void {
  revokeAllAudioUrls();
  const note = state.activeNote;
  if (!note) {
    activeNoteHeading.textContent = "Select a note";
    activeNoteSubtitle.textContent = "";
    noNoteSelected.hidden = false;
    noteDetailContainer.hidden = true;
    notePreviewContainer.replaceChildren();
    noteCardsDetails.hidden = true;
    noteCardsBody.replaceChildren();
    updateBatchControls();
    return;
  }

  noNoteSelected.hidden = true;
  noteDetailContainer.hidden = false;
  syncViewModeUi();

  syncActiveNoteHeadingText(note);

  activeNoteBadges.replaceChildren();
  const eligBadge = document.createElement("span");
  eligBadge.className = "format-tag";
  eligBadge.textContent = formatEligibilityLabel(note.eligibility);
  activeNoteBadges.append(eligBadge);

  if (note.hasReviewedCard) {
    const revBadge = document.createElement("span");
    revBadge.className = "pill pill-reviewed";
    revBadge.textContent = "Study history preserved";
    activeNoteBadges.append(revBadge);
  }

  renderActiveNoteTags(note);

  if (note.eligibility === "readonly") {
    renderReadonlyNoteGuidance(readonlyReasonBox, note.readonlyReason);
  } else {
    readonlyReasonBox.hidden = true;
    readonlyReasonBox.replaceChildren();
  }

  noteFieldsContainer.replaceChildren();

  for (const field of note.fields) {
    const wrapper = document.createElement("div");
    wrapper.className = "field";

    const fieldId = `note-${note.noteId}-field-${field.index}`;
    const hintId = `${fieldId}-hint`;
    const errId = `${fieldId}-err`;

    if (field.editable) {
      const label = document.createElement("label");
      label.setAttribute("for", fieldId);
      label.textContent = field.name;

      const textarea = document.createElement("textarea");
      textarea.id = fieldId;
      textarea.rows = note.eligibility === "cloze" && field.index === 0 ? 5 : 3;
      textarea.autocomplete = "off";
      textarea.dir = "auto";
      textarea.dataset.error = errId;
      textarea.dataset.fieldIndex = String(field.index);
      if (note.eligibility === "cloze" || field.hasHtml || field.hasMedia) {
        textarea.className = "is-monospace";
      }
      textarea.value = getDraftValue(note.noteId, field.index, field.value);

      const toolbar = createFieldToolbar(textarea, note, field.index, field.value);

      const hint = document.createElement("span");
      hint.id = hintId;
      hint.className = "hint";
      if (note.eligibility === "cloze" && field.index === 0) {
        hint.textContent =
          "Raw Cloze syntax: edit hidden text, context, or hints while keeping deletion numbers, marker order, and nesting unchanged. Original HTML and media tags are preserved.";
      } else {
        hint.textContent =
          "Original HTML markup and media references (<img>, [sound:...]) remain valid when edited.";
      }
      textarea.setAttribute("aria-describedby", hintId);

      const errSpan = document.createElement("span");
      errSpan.id = errId;
      errSpan.className = "error-text";
      errSpan.hidden = true;

      const existingErr = getFieldError(note.noteId, field.index);
      setFieldErrorState(textarea, errSpan, existingErr);

      textarea.addEventListener("input", () => {
        onFieldEdited(note, field.index, field.value, textarea.value);
      });

      wrapper.append(label, toolbar, textarea, hint, errSpan);
      const imageThumbs = renderFieldImageThumbs(field.imageRefs);
      if (imageThumbs) {
        wrapper.append(imageThumbs);
      }
      const audioPlayers = renderFieldAudioPlayers(field.soundRefs);
      if (audioPlayers) {
        wrapper.append(audioPlayers);
      }
    } else {
      const labelSpan = document.createElement("span");
      labelSpan.className = "field-label";
      labelSpan.textContent = field.name;
      const small = document.createElement("small");
      small.textContent = field.locked ? "Locked" : "Read-only";
      labelSpan.append(small);

      const pre = document.createElement("pre");
      pre.dir = "auto";
      pre.className =
        field.hasHtml || field.hasMedia || note.eligibility === "cloze"
          ? "note-content is-monospace"
          : "note-content";
      pre.textContent = field.value || "(empty)";

      wrapper.append(labelSpan, pre);

      const imageThumbs = renderFieldImageThumbs(field.imageRefs);
      if (imageThumbs) {
        wrapper.append(imageThumbs);
      }
      const audioPlayers = renderFieldAudioPlayers(field.soundRefs);
      if (audioPlayers) {
        wrapper.append(audioPlayers);
      }

      if (field.lockReason || field.locked) {
        const lockHint = document.createElement("span");
        lockHint.className = "hint";
        lockHint.textContent = describeLockedField(field.name, field.lockReason);
        wrapper.append(lockHint);
      }
    }

    noteFieldsContainer.append(wrapper);
  }

  renderActiveNotePreview();
  renderActiveNoteDiffPreview();
  renderActiveNoteCards(note);
  updateBatchControls();
}

function syncActiveFieldErrors(): void {
  const note = state.activeNote;
  if (!note) return;

  for (const field of note.fields) {
    if (!field.editable) continue;
    const fieldId = `note-${note.noteId}-field-${field.index}`;
    const errId = `${fieldId}-err`;
    const textarea = document.getElementById(fieldId) as HTMLTextAreaElement | null;
    const errSpan = document.getElementById(errId);
    if (!textarea || !errSpan) continue;
    const msg = getFieldError(note.noteId, field.index);
    setFieldErrorState(textarea, errSpan, msg);
  }
}

async function runBatchValidation(announceErrors: boolean): Promise<void> {
  if (!state.inspection) return;
  const seq = ++validateSeq;
  const edits = buildBatchEdits();
  const tagEdits = buildBatchTagEdits();
  if (edits.length === 0 && tagEdits.length === 0) {
    state.fieldErrors = [];
    state.diffs = [];
    state.tagDiffs = [];
    state.validating = false;
    syncActiveFieldErrors();
    patchNoteListItems();
    updateBatchControls();
    return;
  }

  state.validating = true;
  updateBatchControls();

  try {
    const result = await client.validateBatch(edits, tagEdits);
    if (seq !== validateSeq) return;
    state.fieldErrors = result.fieldErrors;
    state.diffs = result.diffs;
    state.tagDiffs = result.tagDiffs;
    syncActiveFieldErrors();
    patchNoteListItems();
    updateBatchControls();

    if (announceErrors && result.fieldErrors.length > 0) {
      announceErrorPolitely(result.fieldErrors[0].message);
    }
    if (result.fieldErrors.length > 0) {
      setStatus(result.fieldErrors[0].message, "error");
    } else if (statusBanner.dataset.tone === "error") {
      setStatus("Validation errors resolved.", "info");
    }
  } catch (err) {
    if (seq !== validateSeq) return;
    if (err instanceof WorkerClientError && err.code !== "CANCELLED") {
      setStatus(err.message, "error");
    }
  } finally {
    if (seq === validateSeq) {
      state.validating = false;
      updateBatchControls();
    }
  }
}

function onFieldEdited(
  note: NoteDetail,
  fieldIndex: number,
  originalValue: string,
  nextValue: string
): void {
  let noteMap = state.drafts.get(note.noteId);
  if (nextValue === originalValue) {
    if (noteMap) {
      noteMap.delete(fieldIndex);
      if (noteMap.size === 0) {
        state.drafts.delete(note.noteId);
      }
    }
  } else {
    if (!noteMap) {
      noteMap = new Map();
      state.drafts.set(note.noteId, noteMap);
    }
    noteMap.set(fieldIndex, nextValue);
  }

  scheduleAutoSave();
  updateBatchControls();

  if (validateTimer) clearTimeout(validateTimer);
  validateTimer = setTimeout(() => {
    renderActiveNoteDiffPreview();
    syncActiveItemPreviewInList();
    void runBatchValidation(true);
  }, 150);
}

async function loadNote(noteId: number, scrollOnMobile = false): Promise<void> {
  if (!state.inspection) return;
  const seq = ++noteSeq;
  try {
    const detail = await client.getNote(noteId);
    if (seq !== noteSeq) return;
    state.activeNoteId = detail.noteId;
    state.activeNote = detail;
    patchNoteListItems();
    renderActiveNote();
    if (scrollOnMobile && window.matchMedia("(max-width: 56rem)").matches) {
      document.querySelector(".note-editor-panel")?.scrollIntoView({
        behavior: "smooth",
        block: "start",
      });
    }
  } catch (err) {
    if (seq !== noteSeq) return;
    if (err instanceof WorkerClientError && err.code !== "CANCELLED") {
      setStatus(err.message, "error");
    }
  }
}

function navigateAdjacentNote(delta: -1 | 1): void {
  if (!state.activeNoteId || state.items.length === 0) return;
  const idx = state.items.findIndex((i) => i.noteId === state.activeNoteId);
  if (idx === -1) return;
  const next = state.items[idx + delta];
  if (next) {
    void loadNote(next.noteId);
  }
}

async function runSearch(page = 0): Promise<void> {
  if (!state.inspection) return;
  const seq = ++searchSeq;
  state.page = page;
  state.busy = true;
  noteList.setAttribute("aria-busy", "true");
  updateBatchControls();

  let quickFilter: SearchQuickFilter | undefined;
  let onlyNoteIds: number[] | undefined;
  if (state.quickFilter === "edited") {
    onlyNoteIds = Array.from(getEditedNoteIds());
  } else if (state.quickFilter === "errors") {
    onlyNoteIds = Array.from(new Set(state.fieldErrors.map((e) => e.noteId)));
  } else if (state.quickFilter !== "all") {
    quickFilter = state.quickFilter;
  }

  try {
    const res = await client.search({
      query: state.query,
      deckFilter: state.deckFilter || undefined,
      notetypeFilter: state.notetypeFilter || undefined,
      quickFilter,
      sortBy: state.sortBy,
      onlyNoteIds,
      currentDrafts: buildBatchEdits(),
      currentTagDrafts: buildBatchTagEdits(),
      page: state.page,
      pageSize: PAGE_SIZE,
    });
    if (seq !== searchSeq) return;
    state.totalMatches = res.totalMatches;
    state.items = res.items;

    const currentVisible = res.items.some((item) => item.noteId === state.activeNoteId);
    renderNoteList();
    if (!currentVisible && res.items.length > 0) {
      await loadNote(res.items[0].noteId);
    } else if (res.items.length === 0 && !state.activeNote) {
      renderActiveNote();
    } else {
      updateNoteNavButtons();
    }
  } catch (err) {
    if (seq !== searchSeq) return;
    if (err instanceof WorkerClientError && err.code !== "CANCELLED") {
      setStatus(err.message, "error");
    }
  } finally {
    if (seq === searchSeq) {
      state.busy = false;
      noteList.removeAttribute("aria-busy");
      updateBatchControls();
    }
  }
}

function hideDraftRecoveryBanner(): void {
  pendingSavedRecord = null;
  if (draftRecoveryBanner) draftRecoveryBanner.hidden = true;
}

function resetDeckState(message: string): void {
  if (validateTimer) clearTimeout(validateTimer);
  if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
  if (autoSaveTimer) clearTimeout(autoSaveTimer);
  revokeAllAudioUrls();
  searchSeq++;
  noteSeq++;
  validateSeq++;
  openSeq++;
  noteList.removeAttribute("aria-busy");
  updateProgressBar(progressBar, null);
  hideDraftRecoveryBanner();
  client.terminate();
  currentFile = null;
  currentFingerprint = null;
  state.inspection = null;
  state.query = "";
  state.deckFilter = "";
  state.notetypeFilter = "";
  state.quickFilter = "all";
  state.sortBy = "default";
  state.page = 0;
  state.totalMatches = 0;
  state.items = [];
  state.activeNoteId = null;
  state.activeNote = null;
  state.drafts.clear();
  state.tagDrafts.clear();
  lastExportedSignature = null;
  undoStack = [];
  redoStack = [];
  state.fieldErrors = [];
  state.diffs = [];
  state.tagDiffs = [];
  state.busy = false;
  state.validating = false;

  setSelectedFileIndicator(fileInput, filePickerName, filePickerCta, null);
  searchInput.value = "";
  if (sortSelect) sortSelect.value = "default";
  dropHero.closest(".workstation")?.classList.remove("has-package");
  editorShell.hidden = true;
  errorCard.hidden = true;
  errorCard.replaceChildren();
  if (deckMissingMediaBtn) deckMissingMediaBtn.hidden = true;
  noteList.replaceChildren();
  noteFieldsContainer.replaceChildren();
  updateBatchControls();
  setStatus(message, "info");
}

function showEditorError(code: string, message: string, file?: File): void {
  resetDeckState("");
  renderPackageErrorCard(errorCard, code, message, {
    fileName: file?.name,
    fileSizeBytes: file?.size,
    onTrySample: () => triggerSampleDeck(),
    onClear: () => {
      errorCard.hidden = true;
      errorCard.replaceChildren();
      setStatus("Choose another .apkg file when ready.", "info");
      fileInput.focus();
    },
  });
  setStatus(message, "error");
}

async function openPackageFile(
  file: File,
  initialFilters?: {
    query?: string;
    deckFilter?: string;
    notetypeFilter?: string;
    quickFilter?: EditorQuickFilter;
  }
): Promise<void> {
  if (file.size > PACKAGE_LIMITS.maxArchiveBytes) {
    showEditorError(
      "ARCHIVE_TOO_LARGE",
      `File is ${formatBytes(file.size)}, which exceeds the ${PACKAGE_LIMITS.maxArchiveBytes / (1024 * 1024)} MiB browser limit.`,
      file
    );
    return;
  }

  if (validateTimer) clearTimeout(validateTimer);
  if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
  if (autoSaveTimer) clearTimeout(autoSaveTimer);
  revokeAllAudioUrls();
  searchSeq++;
  noteSeq++;
  validateSeq++;
  const seq = ++openSeq;
  noteList.removeAttribute("aria-busy");
  hideDraftRecoveryBanner();
  client.terminate();
  currentFile = null;
  currentFingerprint = null;
  errorCard.hidden = true;
  errorCard.replaceChildren();
  state.inspection = null;
  state.drafts.clear();
  state.tagDrafts.clear();
  lastExportedSignature = null;
  undoStack = [];
  redoStack = [];
  state.fieldErrors = [];
  state.diffs = [];
  state.tagDiffs = [];
  state.activeNoteId = null;
  state.activeNote = null;
  state.query = initialFilters?.query ?? "";
  state.deckFilter = initialFilters?.deckFilter ?? "";
  state.notetypeFilter = initialFilters?.notetypeFilter ?? "";
  state.quickFilter = initialFilters?.quickFilter ?? "all";
  state.sortBy = "default";
  state.viewMode = "edit";
  state.page = 0;
  searchInput.value = state.query;
  if (sortSelect) sortSelect.value = "default";

  state.busy = true;
  updateProgressBar(progressBar, 5);
  updateBatchControls();
  setStatus(`Opening "${file.name}" (${formatBytes(file.size)}) locally…`, "info");

  try {
    const [inspection, fingerprint] = await Promise.all([
      client.open(file, (ev) => {
        if (seq === openSeq) updateProgressBar(progressBar, ev.percent);
      }),
      computeDeckFingerprint(file),
    ]);
    if (seq !== openSeq) return;

    currentFile = file;
    currentFingerprint = fingerprint;
    state.inspection = inspection;

    setSelectedFileIndicator(fileInput, filePickerName, filePickerCta, file);
    dropHero.closest(".workstation")?.classList.add("has-package");
    editorShell.hidden = false;

    deckFormatTag.textContent = formatPackageFormatFriendly(inspection.format);
    deckCountsPill.textContent = `${formatCount(inspection.editableNoteCount, "editable note")} · ${formatCount(inspection.readonlyNoteCount, "read-only note")}`;
    deckFileMeta.textContent = `${inspection.fileName} (${formatBytes(inspection.fileSizeBytes)})`;

    if (deckMissingMediaBtn) {
      if (inspection.missingMediaNames.length > 0) {
        deckMissingMediaBtn.hidden = false;
        deckMissingMediaBtn.textContent = `${formatCount(inspection.missingMediaNames.length, "missing media file")} · inspect →`;
      } else {
        deckMissingMediaBtn.hidden = true;
      }
    }

    if (editorTechDetails) {
      renderPackageTechnicalDetails(editorTechDetails, inspection);
    }

    renderFilterOptions(inspection);
    await runSearch(0);
    if (seq !== openSeq) return;

    const saved = await loadDeckDrafts(fingerprint);
    if (seq === openSeq && saved && draftRecoveryBanner && draftRecoveryText) {
      pendingSavedRecord = saved;
      const savedNotes = new Set<number>([
        ...saved.fieldDrafts.map((d) => d.noteId),
        ...saved.tagDrafts.map((d) => d.noteId),
      ]);
      const when = new Date(saved.updatedAt).toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
      });
      draftRecoveryText.textContent = `Found unsaved local edits from ${when} (${formatCount(savedNotes.size, "note")}) for "${file.name}".`;
      draftRecoveryBanner.hidden = false;
    }

    setStatus(
      `Loaded "${inspection.fileName}" with ${formatCount(inspection.noteCount, "note")} across ${formatCount(inspection.deckCount, "deck")}.`,
      "info"
    );
  } catch (err) {
    if (seq !== openSeq) return;
    const code = err instanceof WorkerClientError ? err.code : "CORRUPT_PACKAGE";
    const msg =
      err instanceof Error ? err.message : "Could not open this .apkg package.";
    if (code !== "CANCELLED") {
      showEditorError(code, msg, file);
    }
  } finally {
    if (seq === openSeq) {
      updateProgressBar(progressBar, null);
      state.busy = false;
      updateBatchControls();
    }
  }
}

restoreDraftsBtn?.addEventListener("click", () => {
  if (!pendingSavedRecord || !state.inspection) return;
  const saved = pendingSavedRecord;
  hideDraftRecoveryBanner();
  pushUndoSnapshot();
  state.drafts.clear();
  for (const edit of saved.fieldDrafts) {
    if (edit.fieldIndex === undefined) continue;
    let map = state.drafts.get(edit.noteId);
    if (!map) {
      map = new Map();
      state.drafts.set(edit.noteId, map);
    }
    map.set(edit.fieldIndex, edit.newValue);
  }
  state.tagDrafts.clear();
  for (const tEdit of saved.tagDrafts) {
    state.tagDrafts.set(tEdit.noteId, [...tEdit.tags]);
  }
  renderActiveNote();
  void runSearch(state.page);
  void runBatchValidation(false);
  showToast("Restored local drafts from browser storage.", { tone: "success" });
});

discardSavedDraftsBtn?.addEventListener("click", () => {
  if (currentFingerprint) {
    void clearDeckDrafts(currentFingerprint);
  }
  hideDraftRecoveryBanner();
  showToast("Discarded saved recovery drafts.", { tone: "info" });
});

function requestWithDirtyGuard(action: () => void): void {
  if (!hasUnexportedDrafts()) {
    action();
    return;
  }
  pendingReplaceAction = action;
  replaceDialog.showModal();
}

replaceKeepBtn.addEventListener("click", () => {
  pendingReplaceAction = null;
  fileInput.value = "";
  replaceDialog.close("keep");
});

replaceConfirmBtn.addEventListener("click", () => {
  const action = pendingReplaceAction;
  pendingReplaceAction = null;
  if (currentFingerprint) {
    void clearDeckDrafts(currentFingerprint);
  }
  replaceDialog.close("discard");
  action?.();
});

replaceDialog.addEventListener("close", () => {
  if (replaceDialog.returnValue !== "discard") {
    pendingReplaceAction = null;
    fileInput.value = "";
  }
  replaceDialog.returnValue = "";
});

fileInput.addEventListener("change", () => {
  const file = fileInput.files?.[0];
  if (!file) return;
  requestWithDirtyGuard(() => {
    void openPackageFile(file);
  });
});

bindDropTarget(dropHero, (file) => {
  requestWithDirtyGuard(() => {
    void openPackageFile(file);
  });
});

setupWindowDropTarget((file) => {
  requestWithDirtyGuard(() => {
    void openPackageFile(file);
  });
});

clearDeckBtn.addEventListener("click", () => {
  requestWithDirtyGuard(() => {
    if (currentFingerprint) {
      void clearDeckDrafts(currentFingerprint);
    }
    resetDeckState("Closed the deck. Open another .apkg file whenever you are ready.");
  });
});

function triggerSampleDeck(): void {
  if (state.busy) return;
  requestWithDirtyGuard(() => {
    void (async () => {
      state.busy = true;
      updateBatchControls();
      setStatus("Loading built-in sample deck locally…", "info");
      try {
        const sampleFile = await loadSampleDeckFile();
        await openPackageFile(sampleFile);
      } catch (err) {
        showEditorError(
          "CORRUPT_PACKAGE",
          err instanceof Error ? err.message : "Could not load built-in sample deck."
        );
        state.busy = false;
        updateBatchControls();
      }
    })();
  });
}

trySampleBtn.addEventListener("click", () => {
  triggerSampleDeck();
});

function handoffEditorFile(targetPath: "/anki-deck-inspector/" | "/anki-apkg-to-csv/", query?: string): void {
  if (!currentFile || state.busy) return;
  const fileToHandoff = currentFile;
  requestWithDirtyGuard(() => {
    void (async () => {
      setStatus(`Preparing local handoff for "${fileToHandoff.name}"…`, "info");
      const saved = await savePendingDeckHandoff(fileToHandoff);
      if (!saved) {
        const msg = "Local browser handoff storage is unavailable. Open the tool directly and re-select your file.";
        setStatus(msg, "error");
        showToast(msg, { tone: "error" });
        return;
      }
      const search = new URLSearchParams(query || "");
      search.set("handoff", "1");
      const qs = search.toString();
      suppressBeforeUnload = true;
      window.location.assign(qs ? `${targetPath}?${qs}` : targetPath);
      setTimeout(() => {
        suppressBeforeUnload = false;
      }, 1500);
    })();
  });
}

deckMissingMediaBtn?.addEventListener("click", () => {
  handoffEditorFile("/anki-deck-inspector/");
});

openInspectorCrossBtn?.addEventListener("click", () => {
  handoffEditorFile("/anki-deck-inspector/");
});

openExporterCrossBtn?.addEventListener("click", () => {
  handoffEditorFile("/anki-apkg-to-csv/");
});

compareDiffCrossBtn?.addEventListener("click", () => {
  if (!currentFile || !state.inspection || state.busy) return;
  if (!hasUnsavedDrafts()) {
    const fileToHandoff = currentFile;
    void (async () => {
      const saved = await savePendingDeckHandoff(fileToHandoff);
      if (!saved) {
        const msg = "Could not store local handoff in browser storage.";
        setStatus(msg, "error");
        showToast(msg, { tone: "error" });
        return;
      }
      suppressBeforeUnload = true;
      window.location.assign("/anki-deck-diff/?handoff=1");
      setTimeout(() => {
        suppressBeforeUnload = false;
      }, 1500);
    })();
    return;
  }
  const origFile = currentFile;
  state.busy = true;
  updateProgressBar(progressBar, 15);
  updateBatchControls();
  setStatus("Exporting draft copy for Deck Diff comparison…", "info");
  void (async () => {
    try {
      if (autoSaveTimer) {
        clearTimeout(autoSaveTimer);
        autoSaveTimer = null;
      }
      if (currentFingerprint && hasUnexportedDrafts()) {
        await saveDeckDrafts(
          currentFingerprint,
          origFile.name,
          origFile.size,
          buildBatchEdits(),
          buildBatchTagEdits()
        );
      }
      const res = await client.exportBatch(
        buildBatchEdits(),
        buildBatchTagEdits(),
        (ev) => updateProgressBar(progressBar, ev.percent)
      );
      const editedFile = new File([bytesToBlob(res.bytes, "application/octet-stream")], res.fileName, {
        type: "application/octet-stream",
      });
      const saved = await savePendingDeckPairHandoff(origFile, editedFile);
      if (!saved) {
        const msg = "Could not store local diff handoff in browser storage. Try downloading the edited .apkg and loading both files in Deck Diff.";
        setStatus(msg, "error");
        showToast(msg, { tone: "error" });
        return;
      }
      setStatus("Opening Deck Diff…", "info");
      suppressBeforeUnload = true;
      window.location.assign("/anki-deck-diff/?handoff=pair");
      setTimeout(() => {
        suppressBeforeUnload = false;
      }, 1500);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : "Could not prepare diff comparison.", "error");
    } finally {
      updateProgressBar(progressBar, null);
      state.busy = false;
      updateBatchControls();
    }
  })();
});

bindToolAnchorHandoffs(
  document.querySelectorAll<HTMLAnchorElement>("#site-menu a[href]"),
  () => currentFile,
  {
    isBusy: () => state.busy,
    onBeforeNavigate: (_path, proceed) => {
      requestWithDirtyGuard(() => {
        suppressBeforeUnload = true;
        proceed();
      });
    },
    onStatus: (msg, tone = "info") => {
      setStatus(msg, tone);
      if (tone === "error") showToast(msg, { tone: "error" });
    },
  }
);

searchForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (searchDebounceTimer) {
    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = null;
  }
  state.query = searchInput.value;
  state.deckFilter = deckFilter.value;
  state.notetypeFilter = notetypeFilter.value;
  if (sortSelect) state.sortBy = (sortSelect.value as SearchSortBy) || "default";
  void runSearch(0);
});

searchInput.addEventListener("input", () => {
  state.query = searchInput.value;
  if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
  searchDebounceTimer = setTimeout(() => {
    searchDebounceTimer = null;
    void runSearch(0);
  }, 180);
});

filterChips?.addEventListener("click", (event) => {
  const btn = (event.target as HTMLElement | null)?.closest<HTMLButtonElement>(".filter-chip");
  if (!btn) return;
  const filterKey = btn.dataset.filter as EditorQuickFilter | undefined;
  if (!filterKey || state.quickFilter === filterKey) return;
  state.quickFilter = filterKey;
  updateBatchControls();
  void runSearch(0);
});

deckFilter.addEventListener("change", () => {
  state.deckFilter = deckFilter.value;
  void runSearch(0);
});

notetypeFilter.addEventListener("change", () => {
  state.notetypeFilter = notetypeFilter.value;
  void runSearch(0);
});

sortSelect?.addEventListener("change", () => {
  state.sortBy = (sortSelect.value as SearchSortBy) || "default";
  void runSearch(0);
});

resetFiltersBtn.addEventListener("click", () => {
  if (searchDebounceTimer) {
    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = null;
  }
  searchInput.value = "";
  deckFilter.value = "";
  notetypeFilter.value = "";
  if (sortSelect) sortSelect.value = "default";
  state.query = "";
  state.deckFilter = "";
  state.notetypeFilter = "";
  state.quickFilter = "all";
  state.sortBy = "default";
  updateBatchControls();
  void runSearch(0);
});

mobileBackToListBtn?.addEventListener("click", () => {
  document.querySelector(".note-list-panel")?.scrollIntoView({
    behavior: "smooth",
    block: "start",
  });
  const currentBtn = noteList.querySelector<HTMLButtonElement>('.note-list-btn[aria-current="true"]');
  (currentBtn ?? noteList.querySelector<HTMLButtonElement>(".note-list-btn"))?.focus();
});

prevNoteBtn?.addEventListener("click", () => navigateAdjacentNote(-1));
nextNoteBtn?.addEventListener("click", () => navigateAdjacentNote(1));

prevPageBtn.addEventListener("click", () => {
  if (state.page > 0) {
    void runSearch(state.page - 1);
  }
});

nextPageBtn.addEventListener("click", () => {
  const totalPages = Math.max(1, Math.ceil(state.totalMatches / PAGE_SIZE));
  if (state.page + 1 < totalPages) {
    void runSearch(state.page + 1);
  }
});

// Keyboard Up/Down navigation inside the note list
noteList.addEventListener("keydown", (event) => {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const buttons = Array.from(
    noteList.querySelectorAll<HTMLButtonElement>(".note-list-btn")
  );
  const currentIdx = buttons.findIndex((b) => b === document.activeElement);
  if (currentIdx === -1) return;
  event.preventDefault();
  const nextIdx =
    event.key === "ArrowDown"
      ? Math.min(buttons.length - 1, currentIdx + 1)
      : Math.max(0, currentIdx - 1);
  buttons[nextIdx]?.focus();
});

noteTagAddBtn?.addEventListener("click", () => addTagsFromInput());
noteTagInput?.addEventListener("keydown", (event) => {
  if (event.key === "Enter" || event.key === ",") {
    event.preventDefault();
    addTagsFromInput();
  }
});

undoNoteBtn.addEventListener("click", () => {
  const note = state.activeNote;
  if (!note) return;
  state.drafts.delete(note.noteId);
  state.tagDrafts.delete(note.noteId);
  scheduleAutoSave();
  syncActiveItemPreviewInList();
  renderActiveNote();
  void runBatchValidation(false);
  setStatus(`Reverted unsaved edits for Note ${note.noteId}.`, "info");
});

function performUndo(): void {
  const prev = undoStack.pop();
  if (!prev) return;
  redoStack.push(captureSnapshot());
  applySnapshot(prev);
  setStatus("Undid last edit batch.", "info");
}

function performRedo(): void {
  const next = redoStack.pop();
  if (!next) return;
  undoStack.push(captureSnapshot());
  if (undoStack.length > MAX_HISTORY_SNAPSHOTS) {
    undoStack.shift();
  }
  applySnapshot(next);
  setStatus("Redid edit batch.", "info");
}

undoBulkBtn.addEventListener("click", performUndo);
redoBtn?.addEventListener("click", performRedo);

function openDiffReviewDialog(): void {
  diffDialogList.replaceChildren();
  const changedDiffs = state.diffs.filter((d) => d.changed);
  const changedTagDiffs = state.tagDiffs.filter((d) => d.changed);
  const errorCount = state.fieldErrors.length;
  const touchedNotes = new Set<number>([
    ...changedDiffs.map((d) => d.noteId),
    ...changedTagDiffs.map((d) => d.noteId),
  ]);

  diffDialogSummary.textContent = `${formatCount(changedDiffs.length, "changed field")}${
    changedTagDiffs.length > 0 ? ` and ${formatCount(changedTagDiffs.length, "tag update")}` : ""
  } across ${formatCount(touchedNotes.size, "note")}.`;

  if (errorCount > 0) {
    diffDialogErrorBanner.hidden = false;
    diffDialogErrorBanner.textContent = `${formatCount(errorCount, "validation error")} must be fixed before export: ${state.fieldErrors[0].message}`;
  } else {
    diffDialogErrorBanner.hidden = true;
    diffDialogErrorBanner.textContent = "";
  }

  for (const diff of changedDiffs) {
    const card = createDiffCard({
      label: `Note ${diff.noteId} · ${diff.deckName} · ${diff.fieldName}`,
      beforeValue: diff.beforeValue,
      afterValue: diff.afterValue,
    });
    const jumpBtn = document.createElement("button");
    jumpBtn.type = "button";
    jumpBtn.className = "button button-outline button-small";
    jumpBtn.textContent = "Edit note";
    jumpBtn.addEventListener("click", () => {
      diffDialog.close("jump");
      void loadNote(diff.noteId);
    });
    card.querySelector(".diff-review-head")?.append(jumpBtn);
    diffDialogList.append(card);
  }

  for (const tDiff of changedTagDiffs) {
    const card = createTagDiffCard({
      label: `Note ${tDiff.noteId} · ${tDiff.deckName} · Tags`,
      beforeTags: tDiff.beforeTags,
      afterTags: tDiff.afterTags,
      added: tDiff.added,
      removed: tDiff.removed,
    });
    const jumpBtn = document.createElement("button");
    jumpBtn.type = "button";
    jumpBtn.className = "button button-outline button-small";
    jumpBtn.textContent = "Edit note";
    jumpBtn.addEventListener("click", () => {
      diffDialog.close("jump");
      void loadNote(tDiff.noteId);
    });
    card.querySelector(".diff-review-head")?.append(jumpBtn);
    diffDialogList.append(card);
  }

  updateBatchControls();
  diffDialog.showModal();
}

reviewDiffsBtn.addEventListener("click", () => {
  void runBatchValidation(false).then(() => {
    openDiffReviewDialog();
  });
});

diffDialogClose.addEventListener("click", () => diffDialog.close("close"));
diffDialogCancel.addEventListener("click", () => diffDialog.close("cancel"));
diffDialog.addEventListener("close", () => {
  diffDialog.returnValue = "";
});

async function handleExport(
  edits: BatchNoteEdit[],
  tagEdits: BatchTagEdit[],
  fromDialog = false
): Promise<void> {
  if (!state.inspection) return;
  if (validateTimer) {
    clearTimeout(validateTimer);
    validateTimer = null;
  }

  state.busy = true;
  updateProgressBar(progressBar, 5);
  updateBatchControls();

  try {
    if (edits.length > 0 || tagEdits.length > 0) {
      const validation = await client.validateBatch(edits, tagEdits);
      state.fieldErrors = validation.fieldErrors;
      state.diffs = validation.diffs;
      state.tagDiffs = validation.tagDiffs;
      if (!validation.valid) {
        syncActiveFieldErrors();
        patchNoteListItems();
        updateBatchControls();
        const firstErr = validation.fieldErrors[0];
        setStatus(firstErr?.message ?? "Fix validation errors before exporting.", "error");
        if (firstErr) {
          announceErrorPolitely(firstErr.message);
          if (state.activeNoteId !== firstErr.noteId) {
            await loadNote(firstErr.noteId);
          }
        }
        return;
      }
    }

    const result = await client.exportBatch(edits, tagEdits, (ev) =>
      updateProgressBar(progressBar, ev.percent)
    );
    triggerApkgDownload(result.bytes, result.fileName);

    if (edits.length > 0 || tagEdits.length > 0) {
      lastExportedSignature = computeDraftSignature();
    }

    if (autoSaveTimer) {
      clearTimeout(autoSaveTimer);
      autoSaveTimer = null;
    }
    if (currentFingerprint) {
      void clearDeckDrafts(currentFingerprint);
      hideDraftRecoveryBanner();
    }

    if (fromDialog && diffDialog.open) {
      diffDialog.close("exported");
    }

    const msg =
      result.mode === "noop" || result.editedNoteCount === 0
        ? `Exported "${result.fileName}" (exact copy of original deck).`
        : `Exported "${result.fileName}" with edits to ${formatCount(result.editedNoteCount, "note")} (${formatPackageFormatFriendly(result.format)}).`;
    setStatus(msg, "info");
    showToast(msg, { tone: "success" });
  } catch (err) {
    if (err instanceof WorkerClientError) {
      if (err.fieldErrors.length > 0) {
        state.fieldErrors = err.fieldErrors;
        syncActiveFieldErrors();
        patchNoteListItems();
      }
      if (err.code !== "CANCELLED") {
        setStatus(err.message, "error");
      }
    } else {
      setStatus("Unexpected error while exporting package.", "error");
    }
  } finally {
    updateProgressBar(progressBar, null);
    state.busy = false;
    updateBatchControls();
  }
}

exportBatchBtn.addEventListener("click", () => {
  void handleExport(buildBatchEdits(), buildBatchTagEdits(), false);
});

diffDialogExport.addEventListener("click", () => {
  void handleExport(buildBatchEdits(), buildBatchTagEdits(), true);
});

exportNoopBtn.addEventListener("click", () => {
  void handleExport([], [], false);
});

modeEditBtn.addEventListener("click", () => {
  if (state.viewMode === "edit") return;
  state.viewMode = "edit";
  syncViewModeUi();
});

modePreviewBtn.addEventListener("click", () => {
  if (state.viewMode === "preview") return;
  state.viewMode = "preview";
  syncViewModeUi();
  renderActiveNotePreview();
});

function getActiveQuickFilterParams(): {
  quickFilter?: SearchQuickFilter;
  onlyNoteIds?: number[];
} {
  if (state.quickFilter === "edited") {
    return { onlyNoteIds: Array.from(getEditedNoteIds()) };
  }
  if (state.quickFilter === "errors") {
    return { onlyNoteIds: Array.from(new Set(state.fieldErrors.map((e) => e.noteId))) };
  }
  if (state.quickFilter !== "all") {
    return { quickFilter: state.quickFilter };
  }
  return {};
}

function resetBulkReplaceDialog(): void {
  pendingBulkPreview = null;
  bulkApplyBtn.disabled = true;
  bulkReplaceSummary.textContent = "Enter text to find and click Preview matches.";
  bulkReplaceError.hidden = true;
  bulkReplaceError.textContent = "";
  bulkReplaceSamples.replaceChildren();
}

async function runBulkReplacePreview(): Promise<void> {
  if (!state.inspection) return;
  const seq = ++bulkSeq;
  pendingBulkPreview = null;
  bulkApplyBtn.disabled = true;
  bulkReplaceError.hidden = true;
  bulkReplaceSamples.replaceChildren();
  bulkReplaceSummary.textContent = "Scanning notes in worker…";

  const { quickFilter, onlyNoteIds } = getActiveQuickFilterParams();

  try {
    const res = await client.previewBulkReplace({
      find: bulkFindInput.value,
      replace: bulkReplaceInput.value,
      useRegex: bulkRegexCheck.checked,
      matchCase: bulkCaseCheck.checked,
      wholeWord: bulkWholeWordCheck.checked,
      scope: (bulkScopeSelect.value as "filtered" | "all") || "filtered",
      fieldTarget: (bulkFieldSelect.value as "all" | "front" | "back") || "all",
      query: state.query,
      deckFilter: state.deckFilter || undefined,
      notetypeFilter: state.notetypeFilter || undefined,
      quickFilter,
      onlyNoteIds,
      currentDrafts: buildBatchEdits(),
    });
    if (seq !== bulkSeq) return;

    if (res.error) {
      bulkReplaceError.hidden = false;
      bulkReplaceError.textContent = res.error;
      bulkReplaceSummary.textContent = "";
      return;
    }

    const skippedText =
      res.skippedReadonlyCount > 0
        ? ` · ${formatCount(res.skippedReadonlyCount, "read-only/locked field")} skipped`
        : "";
    bulkReplaceSummary.textContent =
      res.matchedFieldsCount === 0
        ? `0 editable fields matched${skippedText}.`
        : `${formatCount(res.matchedFieldsCount, "field")} across ${formatCount(res.matchedNotesCount, "note")} matched${skippedText}.`;

    if (!res.valid && res.validationErrors.length > 0) {
      bulkReplaceError.hidden = false;
      bulkReplaceError.textContent = `${formatCount(res.validationErrors.length, "validation error")} would block export: ${res.validationErrors[0].message}`;
    }

    for (const diff of res.sampleDiffs) {
      bulkReplaceSamples.append(
        createDiffCard({
          label: `Note ${diff.noteId} · ${diff.deckName} · ${diff.fieldName}`,
          beforeValue: diff.beforeValue,
          afterValue: diff.afterValue,
        })
      );
    }

    pendingBulkPreview = res;
    bulkApplyBtn.disabled = !res.valid || res.proposedEdits.length === 0;
  } catch (err) {
    if (seq !== bulkSeq) return;
    bulkReplaceError.hidden = false;
    bulkReplaceError.textContent =
      err instanceof Error ? err.message : "Could not preview bulk replacement.";
  }
}

openBulkReplaceBtn.addEventListener("click", () => {
  if (!state.inspection || state.busy) return;
  resetBulkReplaceDialog();
  bulkReplaceDialog.showModal();
  bulkFindInput.focus();
});

bulkPreviewBtn.addEventListener("click", () => {
  void runBulkReplacePreview();
});

bulkApplyBtn.addEventListener("click", () => {
  if (!pendingBulkPreview || !pendingBulkPreview.valid || pendingBulkPreview.proposedEdits.length === 0) {
    return;
  }
  const applied = pendingBulkPreview;
  pushUndoSnapshot();
  const revertedKeys = new Set(
    (applied.revertedTargets ?? []).map((t) => `${t.noteId}:${t.fieldIndex}`)
  );

  for (const edit of applied.proposedEdits) {
    if (edit.fieldIndex === undefined) continue;
    const targetKey = `${edit.noteId}:${edit.fieldIndex}`;
    if (revertedKeys.has(targetKey)) {
      const existingMap = state.drafts.get(edit.noteId);
      if (existingMap) {
        existingMap.delete(edit.fieldIndex);
        if (existingMap.size === 0) {
          state.drafts.delete(edit.noteId);
        }
      }
      continue;
    }
    let map = state.drafts.get(edit.noteId);
    if (!map) {
      map = new Map();
      state.drafts.set(edit.noteId, map);
    }
    map.set(edit.fieldIndex, edit.newValue);
  }
  scheduleAutoSave();
  bulkReplaceDialog.close("applied");
  if (state.activeNote) {
    renderActiveNote();
  }
  void runSearch(state.page);
  void runBatchValidation(true);
  const msg = `Applied bulk replacement to ${formatCount(applied.matchedFieldsCount, "field")} across ${formatCount(applied.matchedNotesCount, "note")} in drafts.`;
  setStatus(msg, "info");
  showToast(msg, {
    tone: "success",
    actionLabel: "Undo",
    onAction: performUndo,
  });
});

bulkReplaceClose.addEventListener("click", () => bulkReplaceDialog.close("close"));
bulkReplaceCancel.addEventListener("click", () => bulkReplaceDialog.close("cancel"));
bulkReplaceDialog.addEventListener("close", () => {
  bulkReplaceDialog.returnValue = "";
});

// Bulk Tags dialog
function resetBulkTagsDialog(): void {
  pendingBulkTagPreview = null;
  if (bulkTagsApplyBtn) bulkTagsApplyBtn.disabled = true;
  if (bulkTagsSummary) bulkTagsSummary.textContent = "Enter a tag name and click Preview tag changes.";
  if (bulkTagsError) {
    bulkTagsError.hidden = true;
    bulkTagsError.textContent = "";
  }
  bulkTagsSamples?.replaceChildren();
  if (bulkTagNewWrap && bulkTagActionSelect) {
    bulkTagNewWrap.hidden = bulkTagActionSelect.value !== "rename";
  }
}

async function runBulkTagsPreview(): Promise<void> {
  if (!state.inspection || !bulkTagActionSelect || !bulkTagScopeSelect || !bulkTagInput) return;
  const seq = ++bulkTagSeq;
  pendingBulkTagPreview = null;
  if (bulkTagsApplyBtn) bulkTagsApplyBtn.disabled = true;
  if (bulkTagsError) bulkTagsError.hidden = true;
  bulkTagsSamples?.replaceChildren();
  if (bulkTagsSummary) bulkTagsSummary.textContent = "Scanning tags in worker…";

  const { quickFilter, onlyNoteIds } = getActiveQuickFilterParams();
  try {
    const res = await client.previewBulkTags({
      action: (bulkTagActionSelect.value as "add" | "remove" | "rename") || "add",
      tag: bulkTagInput.value,
      newTag: bulkTagNewInput?.value ?? "",
      scope: (bulkTagScopeSelect.value as "filtered" | "all") || "filtered",
      query: state.query,
      deckFilter: state.deckFilter || undefined,
      notetypeFilter: state.notetypeFilter || undefined,
      quickFilter,
      onlyNoteIds,
      currentDrafts: buildBatchEdits(),
      currentTagDrafts: buildBatchTagEdits(),
    });
    if (seq !== bulkTagSeq) return;

    if (res.error) {
      if (bulkTagsError) {
        bulkTagsError.hidden = false;
        bulkTagsError.textContent = res.error;
      }
      if (bulkTagsSummary) bulkTagsSummary.textContent = "";
      return;
    }

    if (bulkTagsSummary) {
      bulkTagsSummary.textContent =
        res.matchedNotesCount === 0
          ? "0 notes would change tags."
          : `${formatCount(res.matchedNotesCount, "note")} will have tags updated.`;
    }

    for (const diff of res.sampleDiffs) {
      bulkTagsSamples?.append(
        createTagDiffCard({
          label: `Note ${diff.noteId} · ${diff.deckName}`,
          beforeTags: diff.beforeTags,
          afterTags: diff.afterTags,
          added: diff.added,
          removed: diff.removed,
        })
      );
    }

    pendingBulkTagPreview = res;
    if (bulkTagsApplyBtn) {
      bulkTagsApplyBtn.disabled = !res.valid || res.proposedEdits.length === 0;
    }
  } catch (err) {
    if (seq !== bulkTagSeq) return;
    if (bulkTagsError) {
      bulkTagsError.hidden = false;
      bulkTagsError.textContent = err instanceof Error ? err.message : "Could not preview tag changes.";
    }
  }
}

openBulkTagsBtn?.addEventListener("click", () => {
  if (!state.inspection || state.busy || !bulkTagsDialog) return;
  resetBulkTagsDialog();
  bulkTagsDialog.showModal();
  bulkTagInput?.focus();
});

bulkTagActionSelect?.addEventListener("change", () => {
  if (bulkTagNewWrap) {
    bulkTagNewWrap.hidden = bulkTagActionSelect.value !== "rename";
  }
});

bulkTagsPreviewBtn?.addEventListener("click", () => {
  void runBulkTagsPreview();
});

bulkTagsApplyBtn?.addEventListener("click", () => {
  if (!pendingBulkTagPreview || !pendingBulkTagPreview.valid || pendingBulkTagPreview.proposedEdits.length === 0) {
    return;
  }
  const applied = pendingBulkTagPreview;
  pushUndoSnapshot();
  for (const edit of applied.proposedEdits) {
    state.tagDrafts.set(edit.noteId, [...edit.tags]);
  }
  scheduleAutoSave();
  bulkTagsDialog?.close("applied");
  if (state.activeNote) {
    renderActiveNote();
  }
  void runSearch(state.page);
  void runBatchValidation(true);
  const msg = `Updated tags on ${formatCount(applied.matchedNotesCount, "note")} in drafts.`;
  setStatus(msg, "info");
  showToast(msg, {
    tone: "success",
    actionLabel: "Undo",
    onAction: performUndo,
  });
});

bulkTagsClose?.addEventListener("click", () => bulkTagsDialog?.close("close"));
bulkTagsCancel?.addEventListener("click", () => bulkTagsDialog?.close("cancel"));
bulkTagsDialog?.addEventListener("close", () => {
  if (bulkTagsDialog) bulkTagsDialog.returnValue = "";
});

openShortcutsBtn?.addEventListener("click", () => {
  shortcutsDialog?.showModal();
});
shortcutsClose?.addEventListener("click", () => shortcutsDialog?.close("close"));

window.addEventListener("beforeunload", (event) => {
  if (!suppressBeforeUnload && hasUnexportedDrafts()) {
    event.preventDefault();
    event.returnValue = "";
  }
});

window.addEventListener("pagehide", () => {
  revokeAllAudioUrls();
});

document.addEventListener("keydown", (event) => {
  if (document.querySelector("dialog[open]")) return;

  const active = document.activeElement as HTMLElement | null;
  const isTypingTarget =
    active &&
    (active.tagName === "INPUT" ||
      active.tagName === "TEXTAREA" ||
      active.tagName === "SELECT" ||
      active.isContentEditable);

  if (event.key === "?" && !isTypingTarget && !event.ctrlKey && !event.metaKey && !event.altKey) {
    event.preventDefault();
    shortcutsDialog?.showModal();
    return;
  }

  if (!state.inspection) return;

  if (
    event.key === "/" &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    !event.shiftKey &&
    !isTypingTarget
  ) {
    event.preventDefault();
    searchInput.focus();
    searchInput.select();
    return;
  }

  if (event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
    event.preventDefault();
    navigateAdjacentNote(event.key === "ArrowDown" ? 1 : -1);
    return;
  }

  if (event.altKey && event.key.toLowerCase() === "p" && state.activeNote) {
    event.preventDefault();
    state.viewMode = state.viewMode === "edit" ? "preview" : "edit";
    syncViewModeUi();
    if (state.viewMode === "preview") {
      renderActiveNotePreview();
    }
    return;
  }

  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z" && !isTypingTarget) {
    if (event.shiftKey && redoStack.length > 0) {
      event.preventDefault();
      performRedo();
      return;
    }
    if (!event.shiftKey && undoStack.length > 0) {
      event.preventDefault();
      performUndo();
      return;
    }
  }

  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
    event.preventDefault();
    if (hasUnsavedDrafts()) {
      void runBatchValidation(false).then(() => {
        openDiffReviewDialog();
      });
    } else if (!exportBatchBtn.disabled) {
      void handleExport([], [], false);
    }
  }
});

const initialParams = new URLSearchParams(window.location.search);
const handoffQuery = initialParams.get("q") || undefined;
const handoffDeckFilter = initialParams.get("deck") || undefined;
const handoffNotetypeFilter = initialParams.get("notetype") || undefined;
const handoffFilterParam = initialParams.get("filter");
const handoffQuickFilter: EditorQuickFilter | undefined =
  handoffFilterParam === "duplicates"
    ? "duplicates"
    : handoffFilterParam === "media"
      ? "media"
      : undefined;

if (
  initialParams.has("q") ||
  initialParams.has("deck") ||
  initialParams.has("notetype") ||
  initialParams.has("filter")
) {
  initialParams.delete("q");
  initialParams.delete("deck");
  initialParams.delete("notetype");
  initialParams.delete("filter");
  const rem = initialParams.toString();
  window.history.replaceState(
    null,
    "",
    window.location.pathname + (rem ? `?${rem}` : "") + window.location.hash
  );
}

void consumeHandoffFromLocation().then((file) => {
  if (file) {
    void openPackageFile(file, {
      query: handoffQuery,
      deckFilter: handoffDeckFilter,
      notetypeFilter: handoffNotetypeFilter,
      quickFilter: handoffQuickFilter,
    });
  }
});
