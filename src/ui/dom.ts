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
    case "readonly":
      return "Read-only";
  }
}

export function triggerApkgDownload(bytes: Uint8Array, fileName: string): void {
  const safeBytes = new Uint8Array(bytes.byteLength);
  safeBytes.set(bytes);
  const blob = new Blob([safeBytes.buffer], {
    type: "application/octet-stream",
  });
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
