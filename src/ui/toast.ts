export interface ToastOptions {
  tone?: "info" | "success" | "error";
  actionLabel?: string;
  onAction?: () => void;
  durationMs?: number;
}

let toastRegion: HTMLElement | null = null;

function ensureToastRegion(): HTMLElement {
  if (toastRegion && toastRegion.isConnected) return toastRegion;
  toastRegion = document.createElement("div");
  toastRegion.className = "toast-region";
  toastRegion.setAttribute("aria-live", "polite");
  toastRegion.setAttribute("aria-relevant", "additions");
  document.body.append(toastRegion);
  return toastRegion;
}

/**
 * Displays a non-intrusive, accessible toast notification using safe DOM nodes.
 */
export function showToast(message: string, options: ToastOptions = {}): () => void {
  const region = ensureToastRegion();
  while (region.childElementCount >= 3) {
    region.firstElementChild?.remove();
  }

  const toast = document.createElement("div");
  toast.className = "toast";
  toast.setAttribute("role", options.tone === "error" ? "alert" : "status");
  if (options.tone) {
    toast.dataset.tone = options.tone;
  }

  const msgSpan = document.createElement("span");
  msgSpan.className = "toast-message";
  msgSpan.textContent = message;
  toast.append(msgSpan);

  let closed = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const dismiss = () => {
    if (closed) return;
    closed = true;
    if (timer) clearTimeout(timer);
    toast.remove();
  };

  if (options.actionLabel && options.onAction) {
    const actionBtn = document.createElement("button");
    actionBtn.type = "button";
    actionBtn.className = "toast-action";
    actionBtn.textContent = options.actionLabel;
    actionBtn.addEventListener("click", () => {
      options.onAction?.();
      dismiss();
    });
    toast.append(actionBtn);
  }

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "toast-close";
  closeBtn.setAttribute("aria-label", "Dismiss notification");
  closeBtn.textContent = "×";
  closeBtn.addEventListener("click", dismiss);
  toast.append(closeBtn);

  const durationMs = options.durationMs ?? (options.actionLabel ? 6500 : 4000);
  const scheduleDismiss = () => {
    if (timer) clearTimeout(timer);
    if (durationMs > 0) {
      timer = setTimeout(dismiss, durationMs);
    }
  };

  toast.addEventListener("mouseenter", () => {
    if (timer) clearTimeout(timer);
  });
  toast.addEventListener("mouseleave", scheduleDismiss);
  toast.addEventListener("focusin", () => {
    if (timer) clearTimeout(timer);
  });
  toast.addEventListener("focusout", scheduleDismiss);

  region.append(toast);
  scheduleDismiss();
  return dismiss;
}
