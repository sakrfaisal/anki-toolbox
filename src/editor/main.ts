import { PACKAGE_LIMITS } from "../engine/limits.ts";
import type {
  BatchNoteEdit,
  FieldEditError,
  NoteDetail,
  NoteDiffSummary,
  NoteListItem,
  PackageInspection,
} from "../engine/types.ts";
import {
  bindDropTarget,
  formatBytes,
  formatCount,
  formatEligibilityLabel,
  formatPackageFormat,
  setFieldErrorState,
  setupDialogLightDismiss,
  setupResponsiveNav,
  triggerApkgDownload,
} from "../ui/dom.ts";
import { ApkgWorkerClient, WorkerClientError } from "../ui/worker-client.ts";

const PAGE_SIZE = 50;

const header = document.getElementById("site-header");
const dropHero = document.getElementById("drop-hero") as HTMLElement;
const fileInput = document.getElementById("apkg-file") as HTMLInputElement;
const clearDeckBtn = document.getElementById("clear-deck-btn") as HTMLButtonElement;
const statusBanner = document.getElementById("status-banner") as HTMLParagraphElement;
const formAnnouncer = document.getElementById("form-error-announcer") as HTMLDivElement;

const editorShell = document.getElementById("editor-shell") as HTMLDivElement;
const deckFormatTag = document.getElementById("deck-format-tag") as HTMLSpanElement;
const deckCountsPill = document.getElementById("deck-counts-pill") as HTMLSpanElement;
const deckDraftsPill = document.getElementById("deck-drafts-pill") as HTMLSpanElement;
const deckErrorsPill = document.getElementById("deck-errors-pill") as HTMLSpanElement;
const deckFileMeta = document.getElementById("deck-file-meta") as HTMLSpanElement;

const searchForm = document.getElementById("search-form") as HTMLFormElement;
const searchInput = document.getElementById("search-input") as HTMLInputElement;
const deckFilter = document.getElementById("deck-filter") as HTMLSelectElement;
const notetypeFilter = document.getElementById("notetype-filter") as HTMLSelectElement;
const resetFiltersBtn = document.getElementById("reset-filters-btn") as HTMLButtonElement;

const searchResultsSummary = document.getElementById("search-results-summary") as HTMLSpanElement;
const emptySearchMsg = document.getElementById("empty-search-msg") as HTMLParagraphElement;
const noteList = document.getElementById("note-list") as HTMLUListElement;
const paginationBar = document.getElementById("pagination-bar") as HTMLDivElement;
const pageIndicator = document.getElementById("page-indicator") as HTMLSpanElement;
const prevPageBtn = document.getElementById("prev-page-btn") as HTMLButtonElement;
const nextPageBtn = document.getElementById("next-page-btn") as HTMLButtonElement;

const activeNoteHeading = document.getElementById("active-note-heading") as HTMLHeadingElement;
const activeNoteSubtitle = document.getElementById("active-note-subtitle") as HTMLParagraphElement;
const undoNoteBtn = document.getElementById("undo-note-btn") as HTMLButtonElement;
const noNoteSelected = document.getElementById("no-note-selected") as HTMLParagraphElement;
const noteDetailContainer = document.getElementById("note-detail-container") as HTMLDivElement;
const activeNoteBadges = document.getElementById("active-note-badges") as HTMLDivElement;
const readonlyReasonBox = document.getElementById("readonly-reason-box") as HTMLParagraphElement;
const noteFieldsContainer = document.getElementById("note-fields-container") as HTMLDivElement;
const noteDiffPreview = document.getElementById("note-diff-preview") as HTMLElement;
const noteDiffList = document.getElementById("note-diff-list") as HTMLDivElement;

const batchStatusTitle = document.getElementById("batch-status-title") as HTMLElement;
const batchStatusDetail = document.getElementById("batch-status-detail") as HTMLSpanElement;
const exportNoopBtn = document.getElementById("export-noop-btn") as HTMLButtonElement;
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

setupResponsiveNav(header);
setupDialogLightDismiss();

// Lazy worker client: never spawns a Worker until a file is selected or dropped.
const client = new ApkgWorkerClient();

interface EditorState {
  inspection: PackageInspection | null;
  query: string;
  deckFilter: string;
  notetypeFilter: string;
  page: number;
  totalMatches: number;
  items: NoteListItem[];
  activeNoteId: number | null;
  activeNote: NoteDetail | null;
  // Tab-memory drafts keyed by noteId -> fieldIndex -> edited value
  drafts: Map<number, Map<number, string>>;
  // Cached original note details for drafted notes (for UI diff display & undo)
  noteSnapshots: Map<number, NoteDetail>;
  fieldErrors: FieldEditError[];
  diffs: NoteDiffSummary[];
  busy: boolean;
  validating: boolean;
}

const state: EditorState = {
  inspection: null,
  query: "",
  deckFilter: "",
  notetypeFilter: "",
  page: 0,
  totalMatches: 0,
  items: [],
  activeNoteId: null,
  activeNote: null,
  drafts: new Map(),
  noteSnapshots: new Map(),
  fieldErrors: [],
  diffs: [],
  busy: false,
  validating: false,
};

let validateTimer: ReturnType<typeof setTimeout> | null = null;
let announceTimer: ReturnType<typeof setTimeout> | null = null;
let pendingReplaceAction: (() => void) | null = null;
let searchSeq = 0;
let noteSeq = 0;
let validateSeq = 0;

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
  return false;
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

function getDraftValue(noteId: number, fieldIndex: number, fallback: string): string {
  return state.drafts.get(noteId)?.get(fieldIndex) ?? fallback;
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
  return Boolean(map && map.size > 0);
}

function updateBatchControls(): void {
  const editedNotesCount = Array.from(state.drafts.values()).filter((m) => m.size > 0).length;
  const changedFieldsCount = state.diffs.filter((d) => d.changed).length;
  const errorCount = state.fieldErrors.length;
  const hasDeck = Boolean(state.inspection);

  clearDeckBtn.hidden = !hasDeck;
  clearDeckBtn.disabled = !hasDeck || state.busy;

  if (editedNotesCount > 0) {
    deckDraftsPill.hidden = false;
    deckDraftsPill.textContent = `${formatCount(editedNotesCount, "note")} edited`;
  } else {
    deckDraftsPill.hidden = true;
    deckDraftsPill.textContent = "";
  }

  if (errorCount > 0) {
    deckErrorsPill.hidden = false;
    deckErrorsPill.textContent = `${formatCount(errorCount, "error")} blocking export`;
  } else {
    deckErrorsPill.hidden = true;
    deckErrorsPill.textContent = "";
  }

  if (errorCount > 0) {
    batchStatusTitle.textContent = `Export blocked: ${formatCount(errorCount, "validation error")}`;
    batchStatusDetail.textContent = state.fieldErrors[0]?.message ?? "Fix all field errors before exporting.";
  } else if (state.validating && editedNotesCount > 0) {
    const totalDraftFields = Array.from(state.drafts.values()).reduce((acc, m) => acc + m.size, 0);
    batchStatusTitle.textContent = `Validating ${formatCount(editedNotesCount, "note")} (${formatCount(totalDraftFields, "field")})…`;
    batchStatusDetail.textContent = "Checking Cloze and Basic field constraints in worker memory.";
  } else if (editedNotesCount > 0) {
    const displayFields = Math.max(changedFieldsCount, editedNotesCount);
    batchStatusTitle.textContent = `${formatCount(editedNotesCount, "note")} (${formatCount(displayFields, "field")}) ready to export`;
    batchStatusDetail.textContent = "All drafts validated cleanly. Review diffs or download one updated .apkg.";
  } else {
    batchStatusTitle.textContent = "No unsaved edits";
    batchStatusDetail.textContent = "Downloading now returns an exact byte-for-byte copy of your original deck.";
  }

  const exportBlocked = !hasDeck || state.busy || state.validating || errorCount > 0;
  exportBatchBtn.disabled = exportBlocked;
  diffDialogExport.disabled = exportBlocked;
  exportNoopBtn.disabled = !hasDeck || state.busy;
  reviewDiffsBtn.disabled = !hasDeck || state.busy || editedNotesCount === 0;
  reviewDiffsBtn.textContent = `Review diffs (${editedNotesCount})`;
  exportBatchBtn.textContent =
    editedNotesCount > 0 ? `Download .apkg (${editedNotesCount})` : "Download .apkg";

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
    if (state.activeNoteId === item.noteId) {
      btn.setAttribute("aria-current", "true");
    }
    if (noteHasError(item.noteId)) {
      btn.dataset.hasError = "true";
    }

    const top = document.createElement("div");
    top.className = "note-list-top";

    const frontSpan = document.createElement("span");
    frontSpan.className = "note-list-front";
    frontSpan.textContent = item.previewFront || `(Note ${item.noteId})`;
    top.append(frontSpan);

    const pillsWrap = document.createElement("span");
    pillsWrap.className = "meta-badges";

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

    top.append(pillsWrap);

    const sub = document.createElement("span");
    sub.className = "note-list-sub";
    sub.textContent = item.previewBackOrText || "—";

    const meta = document.createElement("span");
    meta.className = "note-list-meta";
    const tagsPart = item.tags.length > 0 ? ` · #${item.tags.slice(0, 3).join(" #")}` : "";
    meta.textContent = `${item.deckName} · ${item.notetypeName}${tagsPart}`;

    btn.append(top, sub, meta);
    btn.addEventListener("click", () => {
      void loadNote(item.noteId);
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

  const beforeCard = document.createElement("div");
  beforeCard.className = "card-face card-before";
  const beforeCap = document.createElement("span");
  beforeCap.className = "card-caption";
  beforeCap.textContent = "Before";
  const beforePre = document.createElement("pre");
  beforePre.className = "note-content is-monospace";
  beforePre.textContent = diff.beforeValue;
  beforeCard.append(beforeCap, beforePre);

  const afterCard = document.createElement("div");
  afterCard.className = "card-face card-after";
  const afterCap = document.createElement("span");
  afterCap.className = "card-caption";
  afterCap.textContent = "After";
  const afterPre = document.createElement("pre");
  afterPre.className = "note-content is-monospace";
  afterPre.textContent = diff.afterValue;
  afterCard.append(afterCap, afterPre);

  grid.append(beforeCard, afterCard);
  item.append(head, grid);
  return item;
}

function renderActiveNoteDiffPreview(): void {
  noteDiffList.replaceChildren();
  const note = state.activeNote;
  if (!note) {
    noteDiffPreview.hidden = true;
    return;
  }

  const fieldMap = state.drafts.get(note.noteId);
  if (!fieldMap || fieldMap.size === 0) {
    noteDiffPreview.hidden = true;
    return;
  }

  let anyShown = false;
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
  noteDiffPreview.hidden = !anyShown;
}

function renderActiveNote(): void {
  const note = state.activeNote;
  if (!note) {
    activeNoteHeading.textContent = "Select a note";
    activeNoteSubtitle.textContent = "";
    noNoteSelected.hidden = false;
    noteDetailContainer.hidden = true;
    updateBatchControls();
    return;
  }

  noNoteSelected.hidden = true;
  noteDetailContainer.hidden = false;

  activeNoteHeading.textContent = `Note ${note.noteId}`;
  activeNoteSubtitle.textContent = `${note.deckName} · ${note.notetypeName} · ${formatCount(note.cards.length, "card")}`;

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

  if (note.tags.length > 0) {
    const tagsBadge = document.createElement("span");
    tagsBadge.className = "pill pill-readonly";
    tagsBadge.textContent = `Tags: ${note.tags.join(", ")}`;
    activeNoteBadges.append(tagsBadge);
  }

  if (note.eligibility === "readonly") {
    readonlyReasonBox.hidden = false;
    readonlyReasonBox.textContent =
      note.readonlyReason ?? "This note type or card structure is read-only.";
  } else {
    readonlyReasonBox.hidden = true;
    readonlyReasonBox.textContent = "";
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
      textarea.dataset.error = errId;
      textarea.dataset.fieldIndex = String(field.index);
      if (note.eligibility === "cloze" || field.hasHtml || field.hasMedia) {
        textarea.className = "is-monospace";
      }
      textarea.value = getDraftValue(note.noteId, field.index, field.value);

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

      wrapper.append(label, textarea, hint, errSpan);
    } else {
      const labelSpan = document.createElement("span");
      labelSpan.className = "field-label";
      labelSpan.textContent = field.name;
      const small = document.createElement("small");
      small.textContent = field.locked ? "Locked" : "Read-only";
      labelSpan.append(small);

      const pre = document.createElement("pre");
      pre.className =
        field.hasHtml || field.hasMedia || note.eligibility === "cloze"
          ? "note-content is-monospace"
          : "note-content";
      pre.textContent = field.value || "(empty)";

      wrapper.append(labelSpan, pre);

      if (field.lockReason) {
        const lockHint = document.createElement("span");
        lockHint.className = "hint";
        lockHint.textContent = field.lockReason;
        wrapper.append(lockHint);
      }
    }

    noteFieldsContainer.append(wrapper);
  }

  renderActiveNoteDiffPreview();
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
  if (edits.length === 0) {
    state.fieldErrors = [];
    state.diffs = [];
    state.validating = false;
    syncActiveFieldErrors();
    renderNoteList();
    updateBatchControls();
    return;
  }

  state.validating = true;
  updateBatchControls();

  try {
    const result = await client.validateBatch(edits);
    if (seq !== validateSeq) return;
    state.fieldErrors = result.fieldErrors;
    state.diffs = result.diffs;
    syncActiveFieldErrors();
    renderNoteList();
    updateBatchControls();

    if (announceErrors && result.fieldErrors.length > 0) {
      announceErrorPolitely(result.fieldErrors[0].message);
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
        state.noteSnapshots.delete(note.noteId);
      }
    }
  } else {
    if (!noteMap) {
      noteMap = new Map();
      state.drafts.set(note.noteId, noteMap);
    }
    noteMap.set(fieldIndex, nextValue);
    state.noteSnapshots.set(note.noteId, note);
  }

  renderActiveNoteDiffPreview();
  updateBatchControls();

  if (validateTimer) clearTimeout(validateTimer);
  validateTimer = setTimeout(() => {
    void runBatchValidation(true);
  }, 150);
}

async function loadNote(noteId: number): Promise<void> {
  if (!state.inspection) return;
  const seq = ++noteSeq;
  try {
    const detail = await client.getNote(noteId);
    if (seq !== noteSeq) return;
    state.activeNoteId = detail.noteId;
    state.activeNote = detail;
    renderNoteList();
    renderActiveNote();
  } catch (err) {
    if (seq !== noteSeq) return;
    if (err instanceof WorkerClientError && err.code !== "CANCELLED") {
      setStatus(err.message, "error");
    }
  }
}

async function runSearch(page = 0): Promise<void> {
  if (!state.inspection) return;
  const seq = ++searchSeq;
  state.page = page;
  state.busy = true;
  noteList.setAttribute("aria-busy", "true");
  updateBatchControls();

  try {
    const res = await client.search({
      query: state.query,
      deckFilter: state.deckFilter || undefined,
      notetypeFilter: state.notetypeFilter || undefined,
      page: state.page,
      pageSize: PAGE_SIZE,
    });
    if (seq !== searchSeq) return;
    state.totalMatches = res.totalMatches;
    state.items = res.items;

    const currentVisible = res.items.some((item) => item.noteId === state.activeNoteId);
    if (!currentVisible && res.items.length > 0) {
      await loadNote(res.items[0].noteId);
    } else {
      renderNoteList();
      if (res.items.length === 0 && !state.activeNote) {
        renderActiveNote();
      }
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

function resetDeckState(message: string): void {
  if (validateTimer) clearTimeout(validateTimer);
  searchSeq++;
  noteSeq++;
  validateSeq++;
  noteList.removeAttribute("aria-busy");
  client.terminate();
  state.inspection = null;
  state.query = "";
  state.deckFilter = "";
  state.notetypeFilter = "";
  state.page = 0;
  state.totalMatches = 0;
  state.items = [];
  state.activeNoteId = null;
  state.activeNote = null;
  state.drafts.clear();
  state.noteSnapshots.clear();
  state.fieldErrors = [];
  state.diffs = [];
  state.busy = false;
  state.validating = false;

  fileInput.value = "";
  searchInput.value = "";
  dropHero.closest(".workstation")?.classList.remove("has-package");
  editorShell.hidden = true;
  noteList.replaceChildren();
  noteFieldsContainer.replaceChildren();
  updateBatchControls();
  setStatus(message, "info");
}

async function openPackageFile(file: File): Promise<void> {
  if (file.size > PACKAGE_LIMITS.maxArchiveBytes) {
    setStatus(
      `File is ${formatBytes(file.size)}, which exceeds the ${PACKAGE_LIMITS.maxArchiveBytes / (1024 * 1024)} MiB browser limit.`,
      "error"
    );
    return;
  }

  if (validateTimer) clearTimeout(validateTimer);
  searchSeq++;
  noteSeq++;
  validateSeq++;
  noteList.removeAttribute("aria-busy");
  client.terminate();
  state.inspection = null;
  state.drafts.clear();
  state.noteSnapshots.clear();
  state.fieldErrors = [];
  state.diffs = [];
  state.activeNoteId = null;
  state.activeNote = null;
  state.query = "";
  state.deckFilter = "";
  state.notetypeFilter = "";
  state.page = 0;
  searchInput.value = "";

  state.busy = true;
  updateBatchControls();
  setStatus(`Opening "${file.name}" (${formatBytes(file.size)}) locally…`, "info");

  try {
    const inspection = await client.open(file);
    state.inspection = inspection;

    dropHero.closest(".workstation")?.classList.add("has-package");
    editorShell.hidden = false;

    deckFormatTag.textContent = formatPackageFormat(inspection.format);
    deckCountsPill.textContent = `${formatCount(inspection.editableNoteCount, "editable note")} · ${formatCount(inspection.readonlyNoteCount, "read-only note")}`;
    deckFileMeta.textContent = `${inspection.fileName} (${formatBytes(inspection.fileSizeBytes)})`;

    renderFilterOptions(inspection);
    await runSearch(0);

    setStatus(
      `Loaded "${inspection.fileName}" with ${formatCount(inspection.noteCount, "note")} across ${formatCount(inspection.deckCount, "deck")}.`,
      "info"
    );
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : "Could not open this .apkg package.";
    resetDeckState("");
    setStatus(msg, "error");
  } finally {
    state.busy = false;
    updateBatchControls();
  }
}

function requestWithDirtyGuard(action: () => void): void {
  if (!hasUnsavedDrafts()) {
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

clearDeckBtn.addEventListener("click", () => {
  requestWithDirtyGuard(() => {
    resetDeckState("Closed the deck. Open another .apkg file whenever you are ready.");
  });
});

searchForm.addEventListener("submit", (event) => {
  event.preventDefault();
  state.query = searchInput.value;
  state.deckFilter = deckFilter.value;
  state.notetypeFilter = notetypeFilter.value;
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

resetFiltersBtn.addEventListener("click", () => {
  searchInput.value = "";
  deckFilter.value = "";
  notetypeFilter.value = "";
  state.query = "";
  state.deckFilter = "";
  state.notetypeFilter = "";
  void runSearch(0);
});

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

undoNoteBtn.addEventListener("click", () => {
  const note = state.activeNote;
  if (!note) return;
  state.drafts.delete(note.noteId);
  state.noteSnapshots.delete(note.noteId);
  renderActiveNote();
  void runBatchValidation(false);
  setStatus(`Reverted unsaved edits for Note ${note.noteId}.`, "info");
});

function openDiffReviewDialog(): void {
  diffDialogList.replaceChildren();
  const changedDiffs = state.diffs.filter((d) => d.changed);
  const errorCount = state.fieldErrors.length;

  diffDialogSummary.textContent = `${formatCount(changedDiffs.length, "changed field")} across ${formatCount(
    new Set(changedDiffs.map((d) => d.noteId)).size,
    "note"
  )}.`;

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

async function handleExport(edits: BatchNoteEdit[], fromDialog = false): Promise<void> {
  if (!state.inspection) return;
  if (validateTimer) {
    clearTimeout(validateTimer);
    validateTimer = null;
  }

  state.busy = true;
  updateBatchControls();

  try {
    if (edits.length > 0) {
      const validation = await client.validateBatch(edits);
      state.fieldErrors = validation.fieldErrors;
      state.diffs = validation.diffs;
      if (!validation.valid) {
        syncActiveFieldErrors();
        renderNoteList();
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

    const result = await client.exportBatch(edits);
    triggerApkgDownload(result.bytes, result.fileName);

    if (fromDialog && diffDialog.open) {
      diffDialog.close("exported");
    }

    setStatus(
      result.mode === "noop" || result.editedNoteCount === 0
        ? `Exported "${result.fileName}" (exact copy of original deck).`
        : `Exported "${result.fileName}" with edits to ${formatCount(result.editedNoteCount, "note")} in ${formatPackageFormat(result.format)}.`,
      "info"
    );
  } catch (err) {
    if (err instanceof WorkerClientError) {
      if (err.fieldErrors.length > 0) {
        state.fieldErrors = err.fieldErrors;
        syncActiveFieldErrors();
        renderNoteList();
      }
      if (err.code !== "CANCELLED") {
        setStatus(err.message, "error");
      }
    } else {
      setStatus("Unexpected error while exporting package.", "error");
    }
  } finally {
    state.busy = false;
    updateBatchControls();
  }
}

exportBatchBtn.addEventListener("click", () => {
  void handleExport(buildBatchEdits(), false);
});

diffDialogExport.addEventListener("click", () => {
  void handleExport(buildBatchEdits(), true);
});

exportNoopBtn.addEventListener("click", () => {
  void handleExport([], false);
});
