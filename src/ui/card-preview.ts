import { formatClozeCardText } from "../engine/cloze.ts";
import type { MediaFileResult, NoteDetail } from "../engine/types.ts";
import { bytesToBlob } from "./dom.ts";

const ALLOWED_TAGS = new Set([
  "div",
  "p",
  "br",
  "span",
  "b",
  "strong",
  "i",
  "em",
  "u",
  "s",
  "mark",
  "small",
  "sub",
  "sup",
  "ul",
  "ol",
  "li",
  "ruby",
  "rt",
  "rp",
  "code",
  "pre",
  "blockquote",
  "hr",
  "table",
  "thead",
  "tbody",
  "tr",
  "td",
  "th",
  "img",
]);

const SKIP_CONTENT_TAGS = new Set([
  "script",
  "style",
  "iframe",
  "object",
  "embed",
  "svg",
  "math",
  "noscript",
  "template",
]);

const SOUND_TOKEN_RE = /\[sound:([^\]]+)\]/gi;

export interface CardPreviewContext {
  getMedia: (fileName: string) => Promise<MediaFileResult | null>;
  registerBlobUrl: (key: string, url: string) => void;
  getCachedBlobUrl: (key: string) => string | undefined;
  createAudioChip: (fileName: string) => HTMLElement;
}

function parseUntrustedHtml(rawHtml: string): Document {
  return new DOMParser().parseFromString(rawHtml, "text/html");
}

function appendTextWithSounds(
  parent: Node,
  text: string,
  ctx: CardPreviewContext
): void {
  SOUND_TOKEN_RE.lastIndex = 0;
  let lastIdx = 0;
  let match: RegExpExecArray | null;
  while ((match = SOUND_TOKEN_RE.exec(text)) !== null) {
    if (match.index > lastIdx) {
      parent.appendChild(
        document.createTextNode(text.slice(lastIdx, match.index))
      );
    }
    const fileName = (match[1] ?? "").trim();
    if (fileName && !/^(?:https?:|data:|blob:)/i.test(fileName)) {
      parent.appendChild(ctx.createAudioChip(fileName));
    }
    lastIdx = match.index + match[0].length;
  }
  if (lastIdx < text.length) {
    parent.appendChild(document.createTextNode(text.slice(lastIdx)));
  }
}

function appendSanitizedChildren(
  sourceParent: Node,
  targetParent: Node,
  ctx: CardPreviewContext
): void {
  for (const child of Array.from(sourceParent.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE) {
      appendTextWithSounds(targetParent, child.textContent ?? "", ctx);
      continue;
    }

    if (child.nodeType !== Node.ELEMENT_NODE) continue;
    const el = child as Element;
    const tag = el.tagName.toLowerCase();

    if (SKIP_CONTENT_TAGS.has(tag)) {
      continue;
    }

    if (tag === "img") {
      const rawSrc = (el.getAttribute("src") ?? "").trim();
      if (!rawSrc) continue;
      if (/^(?:https?:|javascript:|data:|blob:)/i.test(rawSrc)) {
        const blocked = document.createElement("span");
        blocked.className = "preview-blocked-media";
        blocked.textContent = "[External image blocked for privacy]";
        targetParent.appendChild(blocked);
        continue;
      }

      const img = document.createElement("img");
      img.className = "preview-img";
      img.alt = el.getAttribute("alt") ?? rawSrc;

      const cached = ctx.getCachedBlobUrl(`img:${rawSrc}`);
      if (cached) {
        img.src = cached;
      } else {
        void ctx.getMedia(rawSrc).then((media) => {
          if (!img.isConnected) return;
          if (!media) {
            const missing = document.createElement("span");
            missing.className = "preview-missing-media";
            missing.textContent = `Missing image: ${rawSrc}`;
            img.replaceWith(missing);
            return;
          }
          const url = URL.createObjectURL(bytesToBlob(media.bytes, media.mimeType));
          ctx.registerBlobUrl(`img:${rawSrc}`, url);
          img.src = url;
        });
      }
      targetParent.appendChild(img);
      continue;
    }

    if (!ALLOWED_TAGS.has(tag)) {
      appendSanitizedChildren(el, targetParent, ctx);
      continue;
    }

    const safeEl = document.createElement(tag);
    const dir = el.getAttribute("dir");
    if (dir === "rtl" || dir === "ltr" || dir === "auto") {
      safeEl.setAttribute("dir", dir);
    }
    const lang = el.getAttribute("lang");
    if (lang && /^[a-zA-Z0-9-]{1,20}$/.test(lang)) {
      safeEl.setAttribute("lang", lang);
    }
    appendSanitizedChildren(el, safeEl, ctx);
    targetParent.appendChild(safeEl);
  }
}

function buildSanitizedFragment(
  rawHtml: string,
  ctx: CardPreviewContext
): DocumentFragment {
  const frag = document.createDocumentFragment();
  if (!rawHtml) return frag;
  const doc = parseUntrustedHtml(rawHtml);
  appendSanitizedChildren(doc.body, frag, ctx);
  return frag;
}

/**
 * Renders an interactive, XSS-safe, zero-external-request card study preview
 * inside `container` reflecting live draft field edits.
 */
export function renderNotePreview(
  container: HTMLElement,
  note: NoteDetail,
  draftValues: ReadonlyMap<number, string>,
  ctx: CardPreviewContext
): void {
  container.replaceChildren();
  const fieldValues = note.fields.map((f) => draftValues.get(f.index) ?? f.value);

  if (note.eligibility === "cloze") {
    const cardNums = Array.from(
      new Set(note.cards.map((c) => c.ord + 1))
    ).sort((a, b) => a - b);
    let activeNum = cardNums[0] ?? 1;
    let revealed = false;

    const controls = document.createElement("div");
    controls.className = "preview-controls";

    const cardPills = document.createElement("div");
    cardPills.className = "meta-badges";

    const revealBtn = document.createElement("button");
    revealBtn.type = "button";
    revealBtn.className = "button button-primary button-small";

    const cardBody = document.createElement("div");
    cardBody.className = "preview-study-card";
    cardBody.dir = "auto";

    const extraSection = document.createElement("div");
    extraSection.className = "preview-extra-fields";

    const renderClozeState = () => {
      for (const btn of cardPills.querySelectorAll<HTMLButtonElement>("button")) {
        btn.setAttribute("aria-pressed", String(Number(btn.dataset.clozeNum) === activeNum));
      }
      revealBtn.textContent = revealed ? "Hide answer" : "Show answer";
      const html = formatClozeCardText(fieldValues[0] ?? "", activeNum, revealed);
      cardBody.replaceChildren(buildSanitizedFragment(html, ctx));

      extraSection.replaceChildren();
      extraSection.hidden = !revealed;
      if (revealed) {
        for (let i = 1; i < note.fields.length; i++) {
          const val = fieldValues[i] ?? "";
          if (!val.trim()) continue;
          const block = document.createElement("div");
          block.className = "preview-extra-block";
          const cap = document.createElement("span");
          cap.className = "card-caption";
          cap.textContent = note.fields[i].name;
          const content = document.createElement("div");
          content.className = "preview-rich-text";
          content.dir = "auto";
          content.append(buildSanitizedFragment(val, ctx));
          block.append(cap, content);
          extraSection.append(block);
        }
      }
    };

    for (const num of cardNums) {
      const pillBtn = document.createElement("button");
      pillBtn.type = "button";
      pillBtn.className = "filter-chip";
      pillBtn.dataset.clozeNum = String(num);
      pillBtn.textContent = `Card c${num}`;
      pillBtn.addEventListener("click", () => {
        activeNum = num;
        revealed = false;
        renderClozeState();
      });
      cardPills.append(pillBtn);
    }

    revealBtn.addEventListener("click", () => {
      revealed = !revealed;
      renderClozeState();
    });

    controls.append(cardPills, revealBtn);
    container.append(controls, cardBody, extraSection);
    renderClozeState();
    return;
  }

  // Basic / Reversed / Custom note preview
  const hasReversedCard =
    (note.eligibility === "basic-reversed" ||
      note.eligibility === "basic-optional-reversed") &&
    note.cards.some((c) => c.ord === 1) &&
    note.fields.length >= 2;
  let activeOrd = 0;
  let flipped = false;
  const controls = document.createElement("div");
  controls.className = "preview-controls";
  const sideLabel = document.createElement("span");
  sideLabel.className = "hint";
  const flipBtn = document.createElement("button");
  flipBtn.type = "button";
  flipBtn.className = "button button-primary button-small";

  const cardPills = document.createElement("div");
  cardPills.className = "meta-badges";

  const cardBox = document.createElement("div");
  cardBox.className = "preview-study-card";

  const renderBasicState = () => {
    if (hasReversedCard) {
      for (const btn of cardPills.querySelectorAll<HTMLButtonElement>("button")) {
        btn.setAttribute("aria-pressed", String(Number(btn.dataset.cardOrd) === activeOrd));
      }
    }
    const frontIdx = hasReversedCard && activeOrd === 1 ? 1 : 0;
    const frontFieldName =
      note.fields[frontIdx]?.name ?? (frontIdx === 1 ? "Back" : "Front");

    flipBtn.textContent = flipped ? "Show Front" : "Show Answer";
    sideLabel.textContent = flipped
      ? activeOrd === 1
        ? "Showing Answer (Front & extra fields)"
        : "Showing Answer (Back & extra fields)"
      : `Showing Front (${frontFieldName})`;

    cardBox.replaceChildren();
    if (!flipped) {
      const cap = document.createElement("span");
      cap.className = "card-caption";
      cap.textContent = frontFieldName;
      const content = document.createElement("div");
      content.className = "preview-rich-text";
      content.dir = "auto";
      content.append(buildSanitizedFragment(fieldValues[frontIdx] ?? "", ctx));
      cardBox.append(cap, content);
      return;
    }

    const fieldOrder =
      hasReversedCard && activeOrd === 1
        ? [1, 0, ...note.fields.map((_, idx) => idx).filter((idx) => idx > 1)]
        : note.fields.map((_, idx) => idx);

    for (const i of fieldOrder) {
      const val = fieldValues[i] ?? "";
      if (!val.trim()) continue;
      if (note.eligibility === "basic-optional-reversed" && i === 2) continue;
      const block = document.createElement("div");
      block.className =
        i === frontIdx ? "preview-extra-block is-front-summary" : "preview-extra-block";
      const cap = document.createElement("span");
      cap.className = "card-caption";
      cap.textContent = note.fields[i].name;
      const content = document.createElement("div");
      content.className = "preview-rich-text";
      content.dir = "auto";
      content.append(buildSanitizedFragment(val, ctx));
      block.append(cap, content);
      cardBox.append(block);
    }
  };

  flipBtn.addEventListener("click", () => {
    flipped = !flipped;
    renderBasicState();
  });

  if (hasReversedCard) {
    const cardDefs = [
      {
        ord: 0,
        label: `Card 1 (${note.fields[0]?.name ?? "Front"} → ${note.fields[1]?.name ?? "Back"})`,
      },
      {
        ord: 1,
        label: `Card 2 (${note.fields[1]?.name ?? "Back"} → ${note.fields[0]?.name ?? "Front"})`,
      },
    ];
    for (const def of cardDefs) {
      const pillBtn = document.createElement("button");
      pillBtn.type = "button";
      pillBtn.className = "filter-chip";
      pillBtn.dataset.cardOrd = String(def.ord);
      pillBtn.textContent = def.label;
      pillBtn.addEventListener("click", () => {
        activeOrd = def.ord;
        flipped = false;
        renderBasicState();
      });
      cardPills.append(pillBtn);
    }
    const leftGroup = document.createElement("div");
    leftGroup.className = "meta-badges";
    leftGroup.append(cardPills, sideLabel);
    controls.append(leftGroup, flipBtn);
  } else {
    controls.append(sideLabel, flipBtn);
  }
  container.append(controls, cardBox);
  renderBasicState();
}
