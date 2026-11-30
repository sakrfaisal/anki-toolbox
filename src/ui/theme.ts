const THEME_STORAGE_KEY = "anki-toolbox-color-scheme";

type ThemeScheme = "light" | "dark";
type ThemeChoice = ThemeScheme | "auto";

function getSystemScheme(): ThemeScheme {
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  return "light";
}

function readStoredChoice(): ThemeChoice {
  try {
    const val = localStorage.getItem(THEME_STORAGE_KEY);
    return val === "light" || val === "dark" ? val : "auto";
  } catch {
    return "auto";
  }
}

function writeStoredChoice(choice: ThemeChoice): void {
  try {
    if (choice === "auto") {
      localStorage.removeItem(THEME_STORAGE_KEY);
    } else {
      localStorage.setItem(THEME_STORAGE_KEY, choice);
    }
  } catch {
    // Ignore storage errors (e.g., private browsing restrictions)
  }
}

function applyChoiceMeta(choice: ThemeChoice): void {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  if (!meta) return;
  meta.content = choice === "auto" ? "light dark" : choice;
}

function choiceDisplayName(choice: ThemeChoice): string {
  switch (choice) {
    case "dark":
      return "Dark Mode";
    case "light":
      return "Light Mode";
    case "auto":
      return `Auto (${getSystemScheme() === "dark" ? "dark" : "light"})`;
  }
}

function syncThemeUi(
  button: HTMLButtonElement,
  menu: HTMLElement | null,
  choice: ThemeChoice
): void {
  const label = `Theme: ${choiceDisplayName(choice)}`;
  button.setAttribute("aria-label", label);
  button.title = label;

  if (!menu) return;
  for (const option of menu.querySelectorAll<HTMLButtonElement>("[data-theme-choice]")) {
    const optionChoice = option.dataset.themeChoice as ThemeChoice | undefined;
    option.setAttribute("aria-checked", String(optionChoice === choice));
  }
}

function closeThemeMenu(button: HTMLButtonElement, menu: HTMLElement | null): void {
  if (!menu) return;
  if (typeof menu.hidePopover === "function" && menu.matches(":popover-open")) {
    try {
      menu.hidePopover();
    } catch {
      // ignore if already closed
    }
  }
  menu.classList.remove("is-fallback-open");
  button.setAttribute("aria-expanded", "false");
}

/**
 * Configures an icon-only header theme menu button with three explicit options
 * (`Dark Mode`, `Light Mode`, `Auto`) backed by `<meta name="color-scheme">` and `localStorage`.
 */
export function setupThemeToggle(button: HTMLButtonElement | null): void {
  let currentChoice = readStoredChoice();
  applyChoiceMeta(currentChoice);

  if (!button) return;
  const controlsId = button.getAttribute("aria-controls") || "theme-menu";
  const menu = document.getElementById(controlsId);
  syncThemeUi(button, menu, currentChoice);

  if (menu) {
    const hasNativePopover = Object.hasOwn(HTMLElement.prototype, "popover");
    if (hasNativePopover) {
      menu.addEventListener("toggle", (event) => {
        const isOpen = (event as ToggleEvent).newState === "open";
        button.setAttribute("aria-expanded", String(isOpen));
      });
    } else {
      menu.removeAttribute("popover");
      button.addEventListener("click", (event) => {
        event.stopPropagation();
        const open = menu.classList.toggle("is-fallback-open");
        button.setAttribute("aria-expanded", String(open));
      });
      document.addEventListener("click", (event) => {
        if (!menu.classList.contains("is-fallback-open")) return;
        const target = event.target as Node | null;
        if (target && !menu.contains(target) && !button.contains(target)) {
          closeThemeMenu(button, menu);
        }
      });
      document.addEventListener("keydown", (event) => {
        if (event.key === "Escape" && menu.classList.contains("is-fallback-open")) {
          closeThemeMenu(button, menu);
          button.focus();
        }
      });
    }

    for (const option of menu.querySelectorAll<HTMLButtonElement>("[data-theme-choice]")) {
      option.addEventListener("click", () => {
        const chosen = option.dataset.themeChoice as ThemeChoice | undefined;
        if (!chosen) return;
        currentChoice = chosen;
        writeStoredChoice(chosen);
        applyChoiceMeta(chosen);
        syncThemeUi(button, menu, chosen);
        closeThemeMenu(button, menu);
      });
    }
  }

  window.addEventListener("storage", (event) => {
    if (event.key !== THEME_STORAGE_KEY) return;
    currentChoice = readStoredChoice();
    applyChoiceMeta(currentChoice);
    syncThemeUi(button, menu, currentChoice);
  });

  if (typeof window.matchMedia === "function") {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    mq.addEventListener("change", () => {
      syncThemeUi(button, menu, currentChoice);
    });
  }
}
