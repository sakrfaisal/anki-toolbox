import type { NoteEligibility, PackageFormat } from "../engine/types.ts";

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

export function formatCount(value: number, singular: string, plural?: string): string {
  const form = value === 1 ? singular : (plural ?? `${singular}s`);
  return `${value.toLocaleString("en-US")} ${form}`;
}

export function formatPackageFormat(format: PackageFormat): string {
  switch (format) {
    case "anki21b":
      return "Modern (.anki21b · Schema 18)";
    case "anki21":
      return "Legacy (.anki21 · Schema 11)";
    case "anki2":
      return "Classic (.anki2 · Schema 11)";
  }
}

export function formatPackageFormatFriendly(format: PackageFormat): string {
  switch (format) {
    case "anki21b":
      return "Supported modern deck";
    case "anki21":
      return "Supported standard deck";
    case "anki2":
      return "Supported classic deck";
  }
}

export function formatPackageFormatDetail(format: PackageFormat): string {
  switch (format) {
    case "anki21b":
      return "Anki 23.10+ · preserves review history";
    case "anki21":
      return "Anki 2.1 · preserves review history";
    case "anki2":
      return "Classic Anki · preserves review history";
  }
}

export interface TechnicalFormatInfo {
  extension: string;
  schema: string;
  storage: string;
  summary: string;
  nextStep: string;
}

export function formatPackageFormatTechnical(format: PackageFormat): TechnicalFormatInfo {
  switch (format) {
    case "anki21b":
      return {
        extension: ".anki21b",
        schema: "Schema 18",
        storage: "Zstd compression + Protobuf media index",
        summary: "Modern (.anki21b · Schema 18)",
        nextStep:
          "Exported decks stay in .anki21b format with all note IDs, card IDs, and review history preserved.",
      };
    case "anki21":
      return {
        extension: ".anki21",
        schema: "Schema 11",
        storage: "SQLite + JSON media index",
        summary: "Legacy (.anki21 · Schema 11)",
        nextStep:
          "Exported decks stay in .anki21 format so older and newer Anki versions can re-import them cleanly.",
      };
    case "anki2":
      return {
        extension: ".anki2",
        schema: "Schema 11",
        storage: "Classic SQLite + JSON media index",
        summary: "Classic (.anki2 · Schema 11)",
        nextStep:
          "Exported decks stay in classic .anki2 format with scheduling and review history preserved.",
      };
  }
}

export function formatEligibilityLabel(eligibility: NoteEligibility): string {
  switch (eligibility) {
    case "basic":
      return "Basic";
    case "basic-reversed":
      return "Basic (and reversed)";
    case "basic-optional-reversed":
      return "Basic (optional reversed)";
    case "cloze":
      return "Cloze";
    case "custom":
      return "Custom";
    case "readonly":
      return "Read-only";
  }
}

/**
 * Updates a custom file-picker display label and CTA so handoff, sample, and
 * drag-and-drop loads never leave the UI showing "No file chosen".
 */
export function setSelectedFileIndicator(
  fileInput: HTMLInputElement | null,
  nameEl: HTMLElement | null,
  ctaEl: HTMLElement | null,
  file: File | null,
  idleCta = "Choose .apkg file"
): void {
  if (nameEl) {
    nameEl.textContent = file ? file.name : "No file selected";
    nameEl.title = file?.name ?? "";
    nameEl.dataset.hasFile = file ? "true" : "false";
  }
  if (ctaEl) {
    ctaEl.textContent = file ? "Change file" : idleCta;
  }
  if (fileInput) {
    if (!file) {
      fileInput.value = "";
    } else if (typeof DataTransfer !== "undefined") {
      try {
        const dt = new DataTransfer();
        dt.items.add(file);
        fileInput.files = dt.files;
      } catch {
        // Some browsers disallow programmatic assignment to input.files; label still shows filename.
      }
    }
  }
}

/**
 * Wraps `bytes` in a `Blob` without copying when `bytes` owns the entire `ArrayBuffer`.
 */
export function bytesToBlob(
  bytes: Uint8Array,
  mimeType = "application/octet-stream"
): Blob {
  if (
    bytes.buffer instanceof ArrayBuffer &&
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength
  ) {
    return new Blob([bytes.buffer], { type: mimeType });
  }
  const safeBytes = new Uint8Array(bytes.byteLength);
  safeBytes.set(bytes);
  return new Blob([safeBytes.buffer], { type: mimeType });
}

export function triggerFileDownload(
  bytes: Uint8Array,
  fileName: string,
  mimeType = "application/octet-stream"
): void {
  const blob = bytesToBlob(bytes, mimeType);
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  anchor.style.display = "none";
  document.body.append(anchor);
  anchor.click();
  setTimeout(() => {
    anchor.remove();
    URL.revokeObjectURL(url);
  }, 1500);
}

/**
 * Updates or hides a progress bar element paired with a status banner.
 */
export function updateProgressBar(
  barEl: HTMLElement | null,
  percent: number | null
): void {
  if (!barEl) return;
  if (percent === null) {
    barEl.hidden = true;
    return;
  }
  barEl.hidden = false;
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  barEl.setAttribute("aria-valuenow", String(clamped));
  const fill = barEl.querySelector<HTMLElement>(".progress-track-fill");
  if (fill) {
    fill.style.width = `${clamped}%`;
  }
}

export function triggerApkgDownload(bytes: Uint8Array, fileName: string): void {
  triggerFileDownload(bytes, fileName, "application/octet-stream");
}

/**
 * Sets `aria-invalid` and manages `aria-describedby` linkage to an error message element.
 */
export function setFieldErrorState(
  field: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  errorEl: HTMLElement | null,
  errorMessage: string | null
): void {
  const errorId = field.dataset.error || errorEl?.id || "";
  const describedByIds = (field.getAttribute("aria-describedby") || "")
    .split(/\s+/)
    .filter((id) => id && id !== errorId);

  if (errorMessage) {
    field.setAttribute("aria-invalid", "true");
    if (errorEl) {
      errorEl.textContent = errorMessage;
      errorEl.hidden = false;
    }
    if (errorId) {
      describedByIds.push(errorId);
    }
  } else {
    field.setAttribute("aria-invalid", "false");
    if (errorEl) {
      errorEl.textContent = "";
      errorEl.hidden = true;
    }
  }

  if (describedByIds.length > 0) {
    field.setAttribute("aria-describedby", describedByIds.join(" "));
  } else {
    field.removeAttribute("aria-describedby");
  }
}

/**
 * Responsive header navigation using native Popover when narrow and inline layout when wide.
 */
export function setupResponsiveNav(header: HTMLElement | null): void {
  if (!header) return;
  const inner = header.querySelector<HTMLElement>(".header-inner");
  const menu = header.querySelector<HTMLElement>(".site-menu");
  const menuBtn = header.querySelector<HTMLButtonElement>(".menu-button");
  if (!inner || !menu || !menuBtn) return;

  if (!Object.hasOwn(HTMLElement.prototype, "popover")) {
    // Graceful fallback if popover is missing in older browsers
    menuBtn.addEventListener("click", () => {
      const open = menu.classList.toggle("is-fallback-open");
      menuBtn.setAttribute("aria-expanded", String(open));
    });
  }

  let lastMeasuredWidth = 0;

  const updateLayout = () => {
    const wasOpen =
      menu.matches(":popover-open") || menu.classList.contains("is-fallback-open");
    if (wasOpen && typeof menu.hidePopover === "function") {
      try {
        menu.hidePopover();
      } catch {
        // ignore if already closed
      }
    }

    header.classList.add("is-measuring", "is-wide");
    menu.removeAttribute("popover");
    const fits = inner.scrollWidth <= inner.clientWidth + 1;
    header.classList.toggle("is-wide", fits);
    if (fits) {
      menu.removeAttribute("popover");
      menu.classList.remove("is-fallback-open");
      menuBtn.setAttribute("aria-expanded", "false");
    } else {
      menu.setAttribute("popover", "auto");
      if (wasOpen && typeof menu.showPopover === "function") {
        try {
          menu.showPopover();
        } catch {
          // ignore
        }
      }
    }
    requestAnimationFrame(() => {
      header.classList.remove("is-measuring");
    });
    lastMeasuredWidth = header.clientWidth;
  };

  if (typeof ResizeObserver !== "undefined") {
    let scheduledRaf = 0;
    const observer = new ResizeObserver(() => {
      if (header.classList.contains("is-wide") || header.clientWidth > lastMeasuredWidth) {
        if (scheduledRaf) return;
        scheduledRaf = requestAnimationFrame(() => {
          scheduledRaf = 0;
          updateLayout();
        });
      } else {
        lastMeasuredWidth = header.clientWidth;
      }
    });
    observer.observe(header);
    observer.observe(menu);
  }
  updateLayout();
}

/**
 * Progressive-enhancement light-dismiss fallback for browsers lacking `<dialog closedby="any">`.
 */
export function setupDialogLightDismiss(): void {
  if ("closedBy" in HTMLDialogElement.prototype) return;

  const isOutside = (e: PointerEvent, dialog: HTMLDialogElement) => {
    const r = dialog.getBoundingClientRect();
    return (
      e.clientX < r.left ||
      e.clientX > r.right ||
      e.clientY < r.top ||
      e.clientY > r.bottom
    );
  };

  for (const dialog of document.querySelectorAll<HTMLDialogElement>(
    'dialog[closedby="any"]'
  )) {
    let pressedOutside = false;
    dialog.addEventListener("pointerdown", (e) => {
      pressedOutside = isOutside(e, dialog);
    });
    dialog.addEventListener("pointerup", (e) => {
      if (pressedOutside && isOutside(e, dialog)) {
        dialog.close("");
      }
    });
  }
}

export function bindDropTarget(
  target: HTMLElement,
  onFile: (file: File) => void
): void {
  target.addEventListener("dragover", (event) => {
    event.preventDefault();
    target.classList.add("is-drag-over");
  });
  target.addEventListener("dragleave", (event) => {
    if (event.relatedTarget && target.contains(event.relatedTarget as Node)) {
      return;
    }
    target.classList.remove("is-drag-over");
  });
  target.addEventListener("drop", (event) => {
    event.preventDefault();
    target.classList.remove("is-drag-over");
    const file = event.dataTransfer?.files?.[0];
    if (file) {
      onFile(file);
    }
  });
}

/**
 * Enables page-wide `.apkg` drag-and-drop with an accessible backdrop overlay,
 * yielding cleanly if an inner dropzone already handled the drop (`event.defaultPrevented`).
 */
export function setupWindowDropTarget(onFile: (file: File) => void): void {
  let dragDepth = 0;
  let overlay: HTMLDivElement | null = null;

  const hasFiles = (event: DragEvent): boolean =>
    Boolean(event.dataTransfer?.types && Array.from(event.dataTransfer.types).includes("Files"));

  const ensureOverlay = (): HTMLDivElement => {
    if (overlay) return overlay;
    overlay = document.createElement("div");
    overlay.className = "window-drop-overlay";
    overlay.setAttribute("aria-hidden", "true");
    const box = document.createElement("div");
    box.className = "window-drop-box";
    box.textContent = "Drop your .apkg file anywhere to open locally";
    overlay.append(box);
    document.body.append(overlay);
    return overlay;
  };

  const hideOverlay = () => {
    dragDepth = 0;
    overlay?.classList.remove("is-visible");
  };

  window.addEventListener("dragenter", (event) => {
    if (!hasFiles(event)) return;
    dragDepth++;
    ensureOverlay().classList.add("is-visible");
  });

  window.addEventListener("dragover", (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
  });

  window.addEventListener("dragleave", (event) => {
    if (!hasFiles(event)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) {
      hideOverlay();
    }
  });

  window.addEventListener("drop", (event) => {
    hideOverlay();
    if (event.defaultPrevented) return;
    const file = event.dataTransfer?.files?.[0];
    if (file) {
      event.preventDefault();
      onFile(file);
    }
  });

  window.addEventListener("blur", hideOverlay);
}

/**
 * Enhances `.faq-list` `<details>` elements with exclusive opening and smooth
 * slide transitions while keeping one item open by default.
 */
export function setupFaqAccordions(root: ParentNode = document): void {
  const FALLBACK_MS = 340;

  interface FaqItem {
    details: HTMLDetailsElement;
    summary: HTMLElement;
    answer: HTMLDivElement;
    inner: HTMLDivElement;
    state: "open" | "closed" | "opening" | "closing";
    rafId: number;
    fallbackTimer: ReturnType<typeof setTimeout> | null;
    onEnd: ((event: TransitionEvent) => void) | null;
  }

  const prefersReducedMotion = (): boolean =>
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const cancelPending = (item: FaqItem): void => {
    if (item.rafId) {
      cancelAnimationFrame(item.rafId);
      item.rafId = 0;
    }
    if (item.fallbackTimer !== null) {
      clearTimeout(item.fallbackTimer);
      item.fallbackTimer = null;
    }
    if (item.onEnd) {
      item.answer.removeEventListener("transitionend", item.onEnd);
      item.onEnd = null;
    }
  };

  const setImmediate = (item: FaqItem, shouldOpen: boolean): void => {
    cancelPending(item);
    item.details.open = shouldOpen;
    item.state = shouldOpen ? "open" : "closed";
    item.details.dataset.faqState = item.state;
    item.answer.style.height = shouldOpen ? "auto" : "0px";
  };

  for (const list of root.querySelectorAll<HTMLElement>(".faq-list")) {
    if (list.dataset.faqBound === "true") continue;
    list.dataset.faqBound = "true";

    const detailsList = Array.from(
      list.querySelectorAll<HTMLDetailsElement>(":scope > details")
    );
    if (detailsList.length === 0) continue;

    const firstOpen = detailsList.find((d) => d.open) ?? detailsList[0];
    for (const d of detailsList) {
      d.open = d === firstOpen;
    }

    const items: FaqItem[] = [];

    for (const details of detailsList) {
      const summary = details.querySelector<HTMLElement>(":scope > summary");
      if (!summary) continue;

      const answer = document.createElement("div");
      answer.className = "faq-answer";
      const inner = document.createElement("div");
      inner.className = "faq-answer-inner";

      const contentNodes = Array.from(details.childNodes).filter(
        (node) => node !== summary
      );
      inner.append(...contentNodes);
      answer.append(inner);
      details.append(answer);

      const isInitiallyOpen = details.open;
      const initialState = isInitiallyOpen ? "open" : "closed";
      details.dataset.faqState = initialState;
      answer.style.height = isInitiallyOpen ? "auto" : "0px";

      items.push({
        details,
        summary,
        answer,
        inner,
        state: initialState,
        rafId: 0,
        fallbackTimer: null,
        onEnd: null,
      });
    }

    if (items.length === 0) continue;

    const animateTransition = (
      toOpen: FaqItem | null,
      toClose: FaqItem[]
    ): void => {
      if (prefersReducedMotion()) {
        for (const item of toClose) {
          setImmediate(item, false);
        }
        if (toOpen) {
          setImmediate(toOpen, true);
        }
        return;
      }

      const closeOps: Array<{ item: FaqItem; startHeight: number }> = [];
      for (const item of toClose) {
        cancelPending(item);
        if (!item.details.open) {
          setImmediate(item, false);
          continue;
        }
        const startHeight = item.answer.getBoundingClientRect().height;
        item.state = "closing";
        item.answer.style.height = `${startHeight}px`;
        closeOps.push({ item, startHeight });
      }

      let openOp: {
        item: FaqItem;
        startHeight: number;
        targetHeight: number;
      } | null = null;
      if (toOpen) {
        cancelPending(toOpen);
        const wasOpen = toOpen.details.open;
        const startHeight = wasOpen
          ? toOpen.answer.getBoundingClientRect().height
          : 0;
        if (!wasOpen) {
          toOpen.details.dataset.faqState = "closed";
          toOpen.answer.style.height = "0px";
          toOpen.details.open = true;
        } else {
          toOpen.answer.style.height = `${startHeight}px`;
        }
        toOpen.state = "opening";
        const targetHeight = toOpen.inner.getBoundingClientRect().height;
        openOp = { item: toOpen, startHeight, targetHeight };
      }

      void list.offsetHeight;

      const involvedItems: FaqItem[] = [
        ...closeOps.map((op) => op.item),
        ...(openOp ? [openOp.item] : []),
      ];
      if (involvedItems.length === 0) return;

      const rafId = requestAnimationFrame(() => {
        for (const item of involvedItems) {
          item.rafId = 0;
        }

        for (const { item, startHeight } of closeOps) {
          if (startHeight <= 0.5) {
            setImmediate(item, false);
            continue;
          }
          item.state = "closing";
          item.details.dataset.faqState = "closing";
          item.answer.style.height = "0px";

          const finishClose = (): void => {
            cancelPending(item);
            item.state = "closed";
            item.details.dataset.faqState = "closed";
            item.details.open = false;
            item.answer.style.height = "0px";
          };

          item.onEnd = (event: TransitionEvent) => {
            if (event.target === item.answer && event.propertyName === "height") {
              finishClose();
            }
          };
          item.answer.addEventListener("transitionend", item.onEnd);
          item.fallbackTimer = setTimeout(finishClose, FALLBACK_MS);
        }

        if (openOp) {
          const { item, startHeight, targetHeight } = openOp;
          if (Math.abs(targetHeight - startHeight) <= 0.5) {
            setImmediate(item, true);
          } else {
            item.state = "opening";
            item.details.dataset.faqState = "open";
            item.answer.style.height = `${targetHeight}px`;

            const finishOpen = (): void => {
              cancelPending(item);
              item.state = "open";
              item.details.dataset.faqState = "open";
              item.answer.style.height = "auto";
            };

            item.onEnd = (event: TransitionEvent) => {
              if (
                event.target === item.answer &&
                event.propertyName === "height"
              ) {
                finishOpen();
              }
            };
            item.answer.addEventListener("transitionend", item.onEnd);
            item.fallbackTimer = setTimeout(finishOpen, FALLBACK_MS);
          }
        }
      });

      for (const item of involvedItems) {
        item.rafId = rafId;
      }
    };

    for (const item of items) {
      item.summary.addEventListener("click", (event) => {
        event.preventDefault();
        if (item.state === "open" || item.state === "opening") {
          animateTransition(null, [item]);
        } else {
          const siblingsToClose = items.filter(
            (other) =>
              other !== item &&
              (other.state === "open" ||
                other.state === "opening" ||
                other.details.open)
          );
          animateTransition(item, siblingsToClose);
        }
      });

      item.details.addEventListener("toggle", () => {
        if (item.details.open && item.state === "closed") {
          for (const other of items) {
            if (
              other !== item &&
              (other.state === "open" ||
                other.state === "opening" ||
                other.details.open)
            ) {
              setImmediate(other, false);
            }
          }
          setImmediate(item, true);
        }
      });
    }
  }
}
