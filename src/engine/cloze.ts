import { validateFieldStringSafety } from "./anki-text.ts";
import { PACKAGE_LIMITS } from "./limits.ts";

export interface ClozeAstNode {
  numbers: number[];
  hiddenText: string;
  hint?: string;
  start: number;
  end: number;
  contentStart: number;
  contentEnd: number;
  children: ClozeAstNode[];
}

export interface ClozeSignatureNode {
  numbers: number[];
  children: ClozeSignatureNode[];
}

export interface ClozeParseResult {
  valid: boolean;
  errors: string[];
  nodes: ClozeAstNode[];
  cardOrds: number[];
  signature: ClozeSignatureNode[];
}

interface ClozeFrame {
  numbers: number[];
  openStart: number;
  contentStart: number;
  hintSepOffset: number;
  inMathjax: boolean;
  braceDepthAtOpen: number;
  children: ClozeAstNode[];
}

interface MathjaxState {
  closer: "\\)" | "\\]";
  braceDepth: number;
  clozeDepthAtStart: number;
}

const CLOZE_OPEN_RE = /^\{\{c(\d+(?:,\d+)*)::/;
const MALFORMED_CLOZE_IN_MATHJAX_RE = /^\{\{c[^}]*::/;

function isEvenPrecedingBackslashes(text: string, pos: number): boolean {
  let count = 0;
  for (let i = pos - 1; i >= 0 && text[i] === "\\"; i--) {
    count++;
  }
  return (count & 1) === 0;
}

function isUnescapedDelim(text: string, pos: number, delim: string): boolean {
  return text.startsWith(delim, pos) && isEvenPrecedingBackslashes(text, pos);
}

function findLastUnescaped(text: string, delim: string): number {
  let idx = text.lastIndexOf(delim);
  while (idx >= 0) {
    if (isEvenPrecedingBackslashes(text, idx)) {
      return idx;
    }
    idx = idx > 0 ? text.lastIndexOf(delim, idx - 1) : -1;
  }
  return -1;
}

function toSignature(nodes: ClozeAstNode[]): ClozeSignatureNode[] {
  return nodes.map((node) => ({
    numbers: node.numbers,
    children: toSignature(node.children),
  }));
}

function collectOrds(nodes: ClozeAstNode[], out: Set<number>): void {
  for (const node of nodes) {
    for (const num of node.numbers) {
      if (num >= 1 && num <= PACKAGE_LIMITS.maxClozeNumber) {
        out.add(num - 1);
      }
    }
    collectOrds(node.children, out);
  }
}

function signaturesEqual(a: ClozeSignatureNode[], b: ClozeSignatureNode[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const na = a[i];
    const nb = b[i];
    if (na.numbers.length !== nb.numbers.length) return false;
    for (let j = 0; j < na.numbers.length; j++) {
      if (na.numbers[j] !== nb.numbers[j]) return false;
    }
    if (!signaturesEqual(na.children, nb.children)) return false;
  }
  return true;
}

/**
 * Single-pass O(n) Cloze AST parser with MathJax `\(...\)` / `\[...\]` brace protection
 * and strict validation for deletion numbers (1..500), depth (<= 3), hints, and balance.
 */
export function parseClozeField(text: string): ClozeParseResult {
  const errors: string[] = [];
  const rootNodes: ClozeAstNode[] = [];
  const stack: ClozeFrame[] = [];
  let mathjax: MathjaxState | null = null;

  const lastParenCloser = findLastUnescaped(text, "\\)");
  const lastBracketCloser = findLastUnescaped(text, "\\]");

  const closeTopFrame = (closePos: number) => {
    const frame = stack.pop()!;
    const hasHint = frame.hintSepOffset !== -1;
    const contentEnd = hasHint ? frame.hintSepOffset : closePos;
    const hiddenText = text.slice(frame.contentStart, contentEnd);
    const hint = hasHint ? text.slice(frame.hintSepOffset + 2, closePos) : undefined;

    if (hiddenText.trim().length === 0) {
      errors.push("Cloze deletion cannot have empty hidden text.");
    }

    const node: ClozeAstNode = {
      numbers: frame.numbers,
      hiddenText,
      hint,
      start: frame.openStart,
      end: closePos + 2,
      contentStart: frame.contentStart,
      contentEnd,
      children: frame.children,
    };
    const parent = stack[stack.length - 1];
    if (parent) {
      parent.children.push(node);
    } else {
      rootNodes.push(node);
    }
  };

  let pos = 0;
  while (pos < text.length) {
    if (mathjax !== null) {
      if (isUnescapedDelim(text, pos, mathjax.closer)) {
        if (stack.length > mathjax.clozeDepthAtStart) {
          errors.push("Cloze deletion crosses a MathJax boundary.");
        }
        mathjax = null;
        pos += 2;
        continue;
      }

      if (text[pos] === "\\") {
        const next = text[pos + 1];
        if (next === "\\" || next === "{" || next === "}") {
          pos += 2;
          continue;
        }
      }

      if (text.startsWith("{{", pos)) {
        const slice = text.slice(pos);
        const m = CLOZE_OPEN_RE.exec(slice);
        if (m) {
          const numbers = m[1].split(",").map(Number);
          for (const n of numbers) {
            if (!Number.isSafeInteger(n) || n === 0) {
              errors.push("Cloze deletion c0 is invalid (must be c1..c500).");
            } else if (n > PACKAGE_LIMITS.maxClozeNumber) {
              errors.push(
                `Cloze deletion c${n} exceeds maximum c${PACKAGE_LIMITS.maxClozeNumber}.`
              );
            }
          }
          if (stack.length + 1 > PACKAGE_LIMITS.maxClozeDepth) {
            errors.push(
              `Cloze nesting depth exceeds maximum of ${PACKAGE_LIMITS.maxClozeDepth}.`
            );
          }
          stack.push({
            numbers,
            openStart: pos,
            contentStart: pos + m[0].length,
            hintSepOffset: -1,
            inMathjax: true,
            braceDepthAtOpen: mathjax.braceDepth,
            children: [],
          });
          pos += m[0].length;
          continue;
        }
        if (MALFORMED_CLOZE_IN_MATHJAX_RE.test(slice)) {
          errors.push("Malformed cloze marker inside MathJax.");
          pos += 2;
          continue;
        }
        mathjax.braceDepth++;
        pos += 1;
        continue;
      }

      if (text[pos] === "{") {
        mathjax.braceDepth++;
        pos += 1;
        continue;
      }

      if (text.startsWith("}}", pos)) {
        const top = stack[stack.length - 1];
        if (top && top.inMathjax && mathjax.braceDepth === top.braceDepthAtOpen) {
          closeTopFrame(pos);
          pos += 2;
          continue;
        }
        if (mathjax.braceDepth > 0) {
          mathjax.braceDepth--;
          pos += 1;
          continue;
        }
        errors.push("Cloze closer '}}' appears inside MathJax before its closing delimiter.");
        pos += 2;
        continue;
      }

      if (text[pos] === "}") {
        if (mathjax.braceDepth > 0) {
          mathjax.braceDepth--;
        }
        pos += 1;
        continue;
      }

      const top = stack[stack.length - 1];
      if (
        top &&
        top.inMathjax &&
        mathjax.braceDepth === top.braceDepthAtOpen &&
        top.hintSepOffset === -1 &&
        text.startsWith("::", pos)
      ) {
        top.hintSepOffset = pos;
        pos += 2;
        continue;
      }

      pos += 1;
      continue;
    }

    // Outside MathJax mode
    if (isUnescapedDelim(text, pos, "\\(") && pos < lastParenCloser) {
      mathjax = {
        closer: "\\)",
        braceDepth: 0,
        clozeDepthAtStart: stack.length,
      };
      pos += 2;
      continue;
    }

    if (isUnescapedDelim(text, pos, "\\[") && pos < lastBracketCloser) {
      mathjax = {
        closer: "\\]",
        braceDepth: 0,
        clozeDepthAtStart: stack.length,
      };
      pos += 2;
      continue;
    }

    if (text.startsWith("{{", pos)) {
      const m = CLOZE_OPEN_RE.exec(text.slice(pos));
      if (!m) {
        errors.push("Malformed or unbalanced '{{' marker in cloze field.");
        pos += 2;
        continue;
      }
      const numbers = m[1].split(",").map(Number);
      for (const n of numbers) {
        if (!Number.isSafeInteger(n) || n === 0) {
          errors.push("Cloze deletion c0 is invalid (must be c1..c500).");
        } else if (n > PACKAGE_LIMITS.maxClozeNumber) {
          errors.push(
            `Cloze deletion c${n} exceeds maximum c${PACKAGE_LIMITS.maxClozeNumber}.`
          );
        }
      }
      if (stack.length + 1 > PACKAGE_LIMITS.maxClozeDepth) {
        errors.push(
          `Cloze nesting depth exceeds maximum of ${PACKAGE_LIMITS.maxClozeDepth}.`
        );
      }
      stack.push({
        numbers,
        openStart: pos,
        contentStart: pos + m[0].length,
        hintSepOffset: -1,
        inMathjax: false,
        braceDepthAtOpen: 0,
        children: [],
      });
      pos += m[0].length;
      continue;
    }

    if (text.startsWith("}}", pos)) {
      if (stack.length === 0) {
        errors.push("Stray '}}' without a matching cloze opener.");
        pos += 2;
        continue;
      }
      closeTopFrame(pos);
      pos += 2;
      continue;
    }

    const top = stack[stack.length - 1];
    if (top && !top.inMathjax && top.hintSepOffset === -1 && text.startsWith("::", pos)) {
      top.hintSepOffset = pos;
      pos += 2;
      continue;
    }

    pos += 1;
  }

  if (stack.length > 0) {
    errors.push("Unclosed '{{c...::' cloze marker.");
  }
  if (mathjax !== null) {
    errors.push("Unterminated MathJax delimiter.");
  }

  const ordsSet = new Set<number>();
  collectOrds(rootNodes, ordsSet);
  const cardOrds = Array.from(ordsSet).sort((a, b) => a - b);

  return {
    valid: errors.length === 0,
    errors,
    nodes: rootNodes,
    cardOrds,
    signature: toSignature(rootNodes),
  };
}

export interface ClozeEditValidation {
  valid: boolean;
  error?: string;
}

/**
 * Validates a proposed edit to a Cloze note's primary cloze field, ensuring string safety,
 * valid AST syntax, identical structural signature (deletion numbers, order, comma groups,
 * nesting tree), and identical resulting card ordinals.
 */
export function validateClozeEdit(
  beforeText: string,
  afterText: string,
  expectedCardOrds: readonly number[],
  fieldLabel = "Text"
): ClozeEditValidation {
  const safetyErr = validateFieldStringSafety(afterText, fieldLabel);
  if (safetyErr) {
    return { valid: false, error: safetyErr };
  }

  const beforeParsed = parseClozeField(beforeText);
  if (!beforeParsed.valid || beforeParsed.nodes.length === 0) {
    return {
      valid: false,
      error: beforeParsed.errors[0] ?? "Source cloze syntax is ambiguous and read-only.",
    };
  }

  const afterParsed = parseClozeField(afterText);
  if (!afterParsed.valid) {
    return { valid: false, error: afterParsed.errors[0] ?? "Invalid cloze syntax." };
  }

  if (afterParsed.nodes.length === 0) {
    return {
      valid: false,
      error: "Cloze deletions cannot be removed.",
    };
  }

  if (!signaturesEqual(beforeParsed.signature, afterParsed.signature)) {
    return {
      valid: false,
      error:
        "Cloze structure changed: deletion numbers, marker order, comma groups, and nesting must stay identical.",
    };
  }

  if (
    afterParsed.cardOrds.length !== expectedCardOrds.length ||
    afterParsed.cardOrds.some((ord, idx) => ord !== expectedCardOrds[idx])
  ) {
    return {
      valid: false,
      error: "Cloze edit would alter the generated card ordinals.",
    };
  }

  return { valid: true };
}

function escapeHintText(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * Renders a Cloze field for a given 1-based card number using AST spans so nested
 * deletions, MathJax braces, and outer HTML tags stay intact.
 */
export function formatClozeCardText(
  raw: string,
  activeCardNum: number,
  revealed: boolean
): string {
  const parsed = parseClozeField(raw);
  if (!parsed.valid || parsed.nodes.length === 0) return raw;

  const renderSpan = (
    spanStart: number,
    spanEnd: number,
    nodes: readonly ClozeAstNode[]
  ): string => {
    let out = "";
    let cursor = spanStart;
    for (const node of nodes) {
      if (node.start > cursor) {
        out += raw.slice(cursor, node.start);
      }
      const inner = renderSpan(node.contentStart, node.contentEnd, node.children);
      if (node.numbers.includes(activeCardNum)) {
        if (revealed) {
          out += `<mark>${inner}</mark>`;
        } else if (node.hint) {
          out += `<mark>[${escapeHintText(node.hint)}]</mark>`;
        } else {
          out += "<mark>[...]</mark>";
        }
      } else {
        out += inner;
      }
      cursor = node.end;
    }
    if (cursor < spanEnd) {
      out += raw.slice(cursor, spanEnd);
    }
    return out;
  };

  return renderSpan(0, raw.length, parsed.nodes);
}
