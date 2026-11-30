import { PACKAGE_LIMITS } from "../engine/limits.ts";
import type { PackageInspection } from "../engine/types.ts";
import {
  formatBytes,
  formatCount,
  formatPackageFormatTechnical,
} from "./dom.ts";

export interface PackageErrorGuidance {
  title: string;
  whatFailed: string;
  safetyNote: string;
  nextSteps: string[];
  technicalCode: string;
  technicalDetail: string;
}

export function describePackageError(
  code: string,
  rawMessage: string,
  context?: { fileName?: string; fileSizeBytes?: number }
): PackageErrorGuidance {
  const maxMiB = Math.round(PACKAGE_LIMITS.maxArchiveBytes / (1024 * 1024));
  const fileLabel = context?.fileName ? `"${context.fileName}"` : "This file";
  const sizeLabel =
    typeof context?.fileSizeBytes === "number"
      ? ` (${formatBytes(context.fileSizeBytes)})`
      : "";

  switch (code) {
    case "ARCHIVE_TOO_LARGE":
    case "EXPANDED_TOO_LARGE":
    case "TOO_MANY_ENTRIES":
      return {
        title: "This deck is too large for browser memory",
        whatFailed:
          code === "ARCHIVE_TOO_LARGE"
            ? `${fileLabel}${sizeLabel} exceeds the ${maxMiB} MiB browser limit, so opening it was stopped before loading.`
            : `${fileLabel}${sizeLabel} expands beyond safe browser memory or entry limits, so opening it was stopped.`,
        safetyNote: "Your original file is safe and was not modified or uploaded.",
        nextSteps: [
          "In Anki Desktop, export a smaller subdeck (File → Export → Anki Deck Package .apkg).",
          'If you only need text edits or CSV export, uncheck "Include media" when exporting from Anki.',
          `For large media-heavy decks over ${maxMiB} MiB, edit directly in Anki Desktop.`,
        ],
        technicalCode: code,
        technicalDetail: rawMessage,
      };

    case "COLLECTION_BACKUP":
      return {
        title: "This is a full collection backup (.colpkg), not a single deck",
        whatFailed:
          "Full Anki profile backups bundle multiple collections and settings, so this browser tool leaves them unopened to avoid accidental changes.",
        safetyNote: "Your backup file is safe and untouched on your device.",
        nextSteps: [
          "Open Anki Desktop, click the gear icon next to the deck you want, and choose Export.",
          'Select "Anki Deck Package (.apkg)" instead of "Anki Collection Package (.colpkg)".',
          "Open the exported .apkg file here.",
        ],
        technicalCode: code,
        technicalDetail: rawMessage,
      };

    case "NOT_A_ZIP":
      return {
        title: "Could not open this file as an Anki deck",
        whatFailed:
          "This file is not a valid .apkg archive (it may be a spreadsheet, text file, or an incomplete download).",
        safetyNote: "Your original file is safe and unchanged on your device.",
        nextSteps: [
          "Check that the file ends in .apkg and was exported from Anki.",
          "If you downloaded it from AnkiWeb or cloud storage, download it again to ensure it finished completely.",
          "Try the built-in sample deck to test the tool with a known good package.",
        ],
        technicalCode: code,
        technicalDetail: rawMessage,
      };

    case "UNSUPPORTED_SCHEMA":
      return {
        title: "This deck uses an unsupported Anki database format",
        whatFailed:
          "The internal database schema or custom triggers inside this package are not recognized, so opening it could risk breaking card scheduling.",
        safetyNote: "Your original file is safe and was not altered.",
        nextSteps: [
          "Import the deck into the latest Anki Desktop, then export it again as a fresh .apkg.",
          "Try opening the newly exported .apkg file here.",
        ],
        technicalCode: code,
        technicalDetail: rawMessage,
      };

    case "CORRUPT_PACKAGE":
      return {
        title: "This deck file appears damaged or incomplete",
        whatFailed:
          "Part of the archive (its collection database, compressed data, or media index) could not be read cleanly.",
        safetyNote: "Your original file was only read locally and has not been modified.",
        nextSteps: [
          "Re-download the .apkg if it came from the web or cloud storage — partial downloads are the most common cause.",
          "If you exported it yourself, run Tools → Check Database in Anki Desktop and export the deck again.",
          "Try the built-in sample deck to verify everything works in your browser.",
        ],
        technicalCode: code,
        technicalDetail: rawMessage,
      };

    default:
      return {
        title: "Could not finish opening this file",
        whatFailed:
          "The browser encountered an unexpected problem while reading this package.",
        safetyNote: "Your original file is safe and untouched on your device.",
        nextSteps: [
          "Refresh the page and choose the file again.",
          `If this deck is close to ${maxMiB} MiB on a phone, try opening it on a desktop browser with more memory.`,
        ],
        technicalCode: code || "INTERNAL_ERROR",
        technicalDetail: rawMessage,
      };
  }
}

export interface RenderPackageErrorOptions {
  fileName?: string;
  fileSizeBytes?: number;
  titleId?: string;
  messageId?: string;
  codeBadgeId?: string;
  onTrySample?: () => void;
  onClear?: () => void;
}

export function renderPackageErrorCard(
  container: HTMLElement,
  code: string,
  rawMessage: string,
  options: RenderPackageErrorOptions = {}
): void {
  const guidance = describePackageError(code, rawMessage, {
    fileName: options.fileName,
    fileSizeBytes: options.fileSizeBytes,
  });

  container.replaceChildren();
  container.hidden = false;

  const heading = document.createElement("h2");
  heading.id = options.titleId ?? "error-card-title";
  heading.textContent = guidance.title;

  const whatFailed = document.createElement("p");
  whatFailed.id = options.messageId ?? "error-card-message";
  whatFailed.className = "error-what-failed";
  whatFailed.textContent = guidance.whatFailed;

  const safety = document.createElement("p");
  safety.className = "error-safety-callout";
  safety.textContent = guidance.safetyNote;

  const stepsWrap = document.createElement("div");
  stepsWrap.className = "error-steps-wrap";
  const stepsLabel = document.createElement("p");
  stepsLabel.className = "error-steps-label";
  stepsLabel.textContent = "What you can try next";
  const stepsList = document.createElement("ul");
  stepsList.className = "error-steps-list";
  for (const step of guidance.nextSteps) {
    const li = document.createElement("li");
    li.textContent = step;
    stepsList.append(li);
  }
  stepsWrap.append(stepsLabel, stepsList);

  container.append(heading, whatFailed, safety, stepsWrap);

  if (options.onTrySample || options.onClear) {
    const actionsRow = document.createElement("div");
    actionsRow.className = "error-actions-row";
    if (options.onTrySample) {
      const sampleBtn = document.createElement("button");
      sampleBtn.type = "button";
      sampleBtn.className = "button button-primary button-small";
      sampleBtn.textContent = "Try sample deck";
      sampleBtn.addEventListener("click", () => {
        options.onTrySample?.();
      });
      actionsRow.append(sampleBtn);
    }
    if (options.onClear) {
      const clearBtn = document.createElement("button");
      clearBtn.type = "button";
      clearBtn.className = "button button-outline button-small";
      clearBtn.textContent = "Choose another file";
      clearBtn.addEventListener("click", () => {
        options.onClear?.();
      });
      actionsRow.append(clearBtn);
    }
    container.append(actionsRow);
  }

  const techDetails = document.createElement("details");
  techDetails.className = "tech-details";
  const summary = document.createElement("summary");
  summary.textContent = "Technical details";
  const body = document.createElement("div");
  body.className = "tech-details-body";

  const badge = document.createElement("span");
  badge.id = options.codeBadgeId ?? "error-code-badge";
  badge.className = "pill pill-error";
  badge.textContent = guidance.technicalCode;

  const rawP = document.createElement("p");
  rawP.className = "tech-detail-raw";
  rawP.textContent = guidance.technicalDetail;

  body.append(badge, rawP);
  techDetails.append(summary, body);
  container.append(techDetails);
}

export interface ReadonlyNoteGuidance {
  headline: string;
  explanation: string;
  safetyNote: string;
  nextStep: string;
  technicalReason: string;
}

export function describeReadonlyNote(reason?: string): ReadonlyNoteGuidance {
  const raw = reason?.trim() || "This note type or card structure is read-only.";
  const lower = raw.toLowerCase();

  let headline = "Read-only note — protected from card structure changes";
  let explanation =
    "Editing this note here could cause Anki to add, remove, or mismatch cards tied to its template.";

  if (lower.includes("image occlusion")) {
    headline = "Image Occlusion note — read-only in browser";
    explanation =
      "Image Occlusion masks and coordinates depend on Anki's built-in occlusion editor.";
  } else if (lower.includes("cloze")) {
    headline = "Cloze note is locked to protect its cards";
    explanation =
      "Its existing cards do not match the Cloze markers in its text, so editing here could orphan review cards.";
  } else if (lower.includes("no generated cards")) {
    headline = "Note has no active cards — read-only";
    explanation =
      "This note currently produces zero cards, so it stays read-only to avoid unexpected card generation.";
  } else if (lower.includes("ordinal") || lower.includes("template") || lower.includes("topology")) {
    headline = "Custom card template — read-only to protect layout";
    explanation =
      "This note uses card templates or conditional rules that could change card counts if edited outside Anki.";
  } else if (lower.includes("field count") || lower.includes("unknown note type")) {
    headline = "Unusual note structure — read-only";
    explanation =
      "This note's fields do not line up cleanly with a known note type definition.";
  }

  return {
    headline,
    explanation,
    safetyNote:
      "This note and its review history are preserved untouched when you export.",
    nextStep:
      "You can still read and preview it here, edit other notes in this deck, or edit this note directly in Anki Desktop.",
    technicalReason: raw,
  };
}

export function renderReadonlyNoteGuidance(
  container: HTMLElement,
  reason?: string
): void {
  const info = describeReadonlyNote(reason);
  container.replaceChildren();
  container.hidden = false;

  const title = document.createElement("strong");
  title.className = "readonly-guidance-title";
  title.textContent = info.headline;

  const exp = document.createElement("p");
  exp.textContent = `${info.explanation} ${info.safetyNote}`;

  const next = document.createElement("p");
  next.className = "hint";
  next.textContent = info.nextStep;

  const details = document.createElement("details");
  details.className = "tech-details tech-details-inline";
  const summary = document.createElement("summary");
  summary.textContent = "Technical reason";
  const body = document.createElement("div");
  body.className = "tech-details-body";
  const raw = document.createElement("p");
  raw.className = "tech-detail-raw";
  raw.textContent = info.technicalReason;
  body.append(raw);
  details.append(summary, body);

  container.append(title, exp, next, details);
}

export function describeLockedField(fieldName: string, _reason?: string): string {
  return `${fieldName} is locked so Anki won't accidentally add or remove a reverse card or reset your review progress. You can still safely edit the other fields above.`;
}

export function renderPackageTechnicalDetails(
  detailsEl: HTMLDetailsElement,
  info: PackageInspection,
  extraRows: { label: string; value: string }[] = []
): void {
  const tech = formatPackageFormatTechnical(info.format);
  let summaryEl = detailsEl.querySelector(":scope > summary");
  if (!summaryEl) {
    summaryEl = document.createElement("summary");
    summaryEl.textContent = "Technical details";
  }

  detailsEl.replaceChildren(summaryEl);

  const body = document.createElement("div");
  body.className = "tech-details-body";

  const dl = document.createElement("dl");
  dl.className = "tech-dl";

  const rows: { label: string; value: string }[] = [
    { label: "Package format", value: tech.summary },
    { label: "Database schema", value: tech.schema },
    { label: "Packaging", value: tech.storage },
    {
      label: "File size",
      value: `${info.fileName} (${formatBytes(info.fileSizeBytes)})`,
    },
    {
      label: "Media archive",
      value: `${formatCount(info.mediaFileCount, "packaged file")} · ${info.mediaRefs.availableCount}/${info.mediaRefs.referencedCount} referenced present`,
    },
    {
      label: "Study presets",
      value: info.presetNames.length > 0 ? info.presetNames.join(", ") : "Default",
    },
    ...extraRows,
  ];

  for (const row of rows) {
    const dt = document.createElement("dt");
    dt.textContent = row.label;
    const dd = document.createElement("dd");
    dd.textContent = row.value;
    dl.append(dt, dd);
  }

  const nextP = document.createElement("p");
  nextP.className = "tech-next-step";
  nextP.textContent = tech.nextStep;

  body.append(dl, nextP);
  detailsEl.append(body);
}
