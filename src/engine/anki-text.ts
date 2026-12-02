import { PACKAGE_LIMITS } from "./limits.ts";

/**
 * Legacy HTML4 named entities shipped by htmlescape 0.3.1 (pinned by Anki).
 */
export const NAMED_ENTITIES: Record<string, string> = {
  AElig: "Æ",
  Aacute: "Á",
  Acirc: "Â",
  Agrave: "À",
  Alpha: "Α",
  Aring: "Å",
  Atilde: "Ã",
  Auml: "Ä",
  Beta: "Β",
  Ccedil: "Ç",
  Chi: "Χ",
  Dagger: "‡",
  Delta: "Δ",
  ETH: "Ð",
  Eacute: "É",
  Ecirc: "Ê",
  Egrave: "È",
  Epsilon: "Ε",
  Eta: "Η",
  Euml: "Ë",
  Gamma: "Γ",
  Iacute: "Í",
  Icirc: "Î",
  Igrave: "Ì",
  Iota: "Ι",
  Iuml: "Ï",
  Kappa: "Κ",
  Lambda: "Λ",
  Mu: "Μ",
  Ntilde: "Ñ",
  Nu: "Ν",
  OElig: "Œ",
  Oacute: "Ó",
  Ocirc: "Ô",
  Ograve: "Ò",
  Omega: "Ω",
  Omicron: "Ο",
  Oslash: "Ø",
  Otilde: "Õ",
  Ouml: "Ö",
  Phi: "Φ",
  Pi: "Π",
  Prime: "″",
  Psi: "Ψ",
  Rho: "Ρ",
  Scaron: "Š",
  Sigma: "Σ",
  THORN: "Þ",
  Tau: "Τ",
  Theta: "Θ",
  Uacute: "Ú",
  Ucirc: "Û",
  Ugrave: "Ù",
  Upsilon: "Υ",
  Uuml: "Ü",
  Xi: "Ξ",
  Yacute: "Ý",
  Yuml: "Ÿ",
  Zeta: "Ζ",
  aacute: "á",
  acirc: "â",
  acute: "´",
  aelig: "æ",
  agrave: "à",
  alefsym: "ℵ",
  alpha: "α",
  amp: "&",
  and: "∧",
  ang: "∠",
  aring: "å",
  asymp: "≈",
  atilde: "ã",
  auml: "ä",
  bdquo: "„",
  beta: "β",
  brvbar: "¦",
  bull: "•",
  cap: "∩",
  ccedil: "ç",
  cedil: "¸",
  cent: "¢",
  chi: "χ",
  circ: "ˆ",
  clubs: "♣",
  cong: "≅",
  copy: "©",
  crarr: "↵",
  cup: "∪",
  curren: "¤",
  dArr: "⇓",
  dagger: "†",
  darr: "↓",
  deg: "°",
  delta: "δ",
  diams: "♦",
  divide: "÷",
  eacute: "é",
  ecirc: "ê",
  egrave: "è",
  empty: "∅",
  emsp: " ",
  ensp: " ",
  epsilon: "ε",
  equiv: "≡",
  eta: "η",
  eth: "ð",
  euml: "ë",
  euro: "€",
  exist: "∃",
  fnof: "ƒ",
  forall: "∀",
  frac12: "½",
  frac14: "¼",
  frac34: "¾",
  frasl: "⁄",
  gamma: "γ",
  ge: "≥",
  gt: ">",
  hArr: "⇔",
  harr: "↔",
  hearts: "♥",
  hellip: "…",
  iacute: "í",
  icirc: "î",
  iexcl: "¡",
  igrave: "ì",
  image: "ℑ",
  infin: "∞",
  int: "∫",
  iota: "ι",
  iquest: "¿",
  isin: "∈",
  iuml: "ï",
  kappa: "κ",
  lArr: "⇐",
  lambda: "λ",
  lang: "〈",
  laquo: "«",
  larr: "←",
  lceil: "⌈",
  ldquo: "“",
  le: "≤",
  lfloor: "⌊",
  lowast: "∗",
  loz: "◊",
  lrm: "‎",
  lsaquo: "‹",
  lsquo: "‘",
  lt: "<",
  macr: "¯",
  mdash: "—",
  micro: "µ",
  middot: "·",
  minus: "−",
  mu: "μ",
  nabla: "∇",
  nbsp: " ",
  ndash: "–",
  ne: "≠",
  ni: "∋",
  not: "¬",
  notin: "∉",
  nsub: "⊄",
  ntilde: "ñ",
  nu: "ν",
  oacute: "ó",
  ocirc: "ô",
  oelig: "œ",
  ograve: "ò",
  oline: "‾",
  omega: "ω",
  omicron: "ο",
  oplus: "⊕",
  or: "∨",
  ordf: "ª",
  ordm: "º",
  oslash: "ø",
  otilde: "õ",
  otimes: "⊗",
  ouml: "ö",
  para: "¶",
  part: "∂",
  permil: "‰",
  perp: "⊥",
  phi: "φ",
  pi: "π",
  piv: "ϖ",
  plusmn: "±",
  pound: "£",
  prime: "′",
  prod: "∏",
  prop: "∝",
  psi: "ψ",
  quot: '"',
  rArr: "⇒",
  radic: "√",
  rang: "〉",
  raquo: "»",
  rarr: "→",
  rceil: "⌉",
  rdquo: "”",
  real: "ℜ",
  reg: "®",
  rfloor: "⌋",
  rho: "ρ",
  rlm: "‏",
  rsaquo: "›",
  rsquo: "’",
  sbquo: "‚",
  scaron: "š",
  sdot: "⋅",
  sect: "§",
  shy: "­",
  sigma: "σ",
  sigmaf: "ς",
  sim: "∼",
  spades: "♠",
  sub: "⊂",
  sube: "⊆",
  sum: "∑",
  sup: "⊃",
  sup1: "¹",
  sup2: "²",
  sup3: "³",
  supe: "⊇",
  szlig: "ß",
  tau: "τ",
  there4: "∴",
  theta: "θ",
  thetasym: "ϑ",
  thinsp: " ",
  thorn: "þ",
  tilde: "˜",
  times: "×",
  trade: "™",
  uArr: "⇑",
  uacute: "ú",
  uarr: "↑",
  ucirc: "û",
  ugrave: "ù",
  uml: "¨",
  upsih: "ϒ",
  upsilon: "υ",
  uuml: "ü",
  weierp: "℘",
  xi: "ξ",
  yacute: "ý",
  yen: "¥",
  yuml: "ÿ",
  zeta: "ζ",
  zwj: "‍",
  zwnj: "‌",
};

const RUST_WORD = "\\p{Alphabetic}\\p{M}\\p{Nd}\\p{Pc}\\p{Join_Control}";
const MEDIA_TAG_RE = new RegExp(
  `<(?:img|audio|video|object|source)(?![${RUST_WORD}])` +
    `(?:[^>]|"[^">]*>[^"]*"|'[^'>]*>[^']*')+?` +
    `(?<![${RUST_WORD}])(?:src|data)(?![${RUST_WORD}])=` +
    `(?:"([^"]+?)"[^>]*>|'([^']+?)'[^>]*>|([^>]+?)(?: [^>]*>|>))`,
  "gisu"
);

const LONG_S_FOLD: Record<string, string> = { s: "ſ" };
const NON_BREAKING_SPACE_RE = /\u00a0/g;
const EMPTY_FIELD_RE = /^(?:[\t\n\v\f\r ]|<\/?(?:br|div) ?\/?>)*$/i;

function foldsTo(char: string, lowerAscii: string): boolean {
  return (
    char === lowerAscii ||
    char.toLowerCase() === lowerAscii ||
    LONG_S_FOLD[lowerAscii] === char
  );
}

function matchesAt(text: string, at: number, lower: string): boolean {
  if (at + lower.length > text.length) return false;
  for (let i = 0; i < lower.length; i++) {
    if (!foldsTo(text[at + i], lower[i])) return false;
  }
  return true;
}

function indexOfCaseless(text: string, lower: string, from: number): number {
  for (let at = text.indexOf("<", from); at >= 0; at = text.indexOf("<", at + 1)) {
    if (matchesAt(text, at, lower)) return at;
  }
  return -1;
}

function closingBlock(text: string, open: number, closer: string): number {
  const gt = text.indexOf(">", open + 1);
  if (gt < 0) return -1;
  const close = indexOfCaseless(text, closer, gt + 1);
  return close < 0 ? -1 : close + closer.length;
}

function stripHtmlTags(text: string): string {
  let out = "";
  let at = 0;
  let noComment = false;
  let noStyle = false;
  let noScript = false;

  for (;;) {
    const open = text.indexOf("<", at);
    if (open < 0) break;
    let end = -1;
    if (!noComment && text.startsWith("<!--", open)) {
      end = text.indexOf("-->", open + 4);
      if (end < 0) noComment = true;
      else end += 3;
    } else if (!noStyle && matchesAt(text, open, "<style")) {
      end = closingBlock(text, open, "</style>");
      if (end < 0) noStyle = true;
    } else if (!noScript && matchesAt(text, open, "<script")) {
      end = closingBlock(text, open, "</script>");
      if (end < 0) noScript = true;
    }
    if (end < 0) {
      const gt = text.indexOf(">", open + 1);
      if (gt < 0) break;
      end = gt + 1;
    }
    out += text.slice(at, open);
    at = end;
  }
  return out + text.slice(at);
}

const isDigit = (ch: string) => ch >= "0" && ch <= "9";
const isHexDigit = (ch: string) =>
  isDigit(ch) || (ch >= "a" && ch <= "f") || (ch >= "A" && ch <= "F");

function decodeCodePoint(digits: string, radix: number): string | undefined {
  if (digits.length === 0) return undefined;
  const code = Number.parseInt(digits, radix);
  if (code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return undefined;
  return String.fromCodePoint(code);
}

/**
 * Exact Anki/htmlescape 0.3.1 entity decoder with U+00A0 space fold on success.
 */
export function decodeHtmlEntities(text: string): string {
  if (!text.includes("&")) return text;
  let state: "normal" | "entity" | "named" | "numeric" | "dec" | "hex" = "normal";
  let out = "";
  let buf = "";

  for (const ch of text) {
    switch (state) {
      case "normal":
        if (ch === "&") state = "entity";
        else out += ch;
        break;
      case "entity":
        if (ch === "#") state = "numeric";
        else if (ch === ";") return text;
        else {
          state = "named";
          buf += ch;
        }
        break;
      case "named":
        if (ch !== ";") {
          buf += ch;
          break;
        }
        if (!Object.hasOwn(NAMED_ENTITIES, buf)) return text;
        out += NAMED_ENTITIES[buf];
        buf = "";
        state = "normal";
        break;
      case "numeric":
        if (isDigit(ch)) {
          state = "dec";
          buf += ch;
        } else if (ch === "x") {
          state = "hex";
        } else {
          return text;
        }
        break;
      case "dec":
      case "hex": {
        const radix = state === "hex" ? 16 : 10;
        if (ch === ";") {
          const decoded = decodeCodePoint(buf, radix);
          if (decoded === undefined) return text;
          out += decoded;
          buf = "";
          state = "normal";
        } else if (radix === 16 ? isHexDigit(ch) : isDigit(ch)) {
          buf += ch;
        } else {
          return text;
        }
        break;
      }
    }
  }

  if (state !== "normal") return text;
  return out.replace(NON_BREAKING_SPACE_RE, " ");
}

/**
 * Decodes HTML entities inside an extracted media filename reference and normalizes to NFC.
 */
export function decodeHtmlEntitiesForMedia(ref: string): string {
  return decodeHtmlEntities(ref).normalize("NFC");
}

/**
 * Exact Anki `strip_html_preserving_media_filenames` (feeds `sfld` and `csum`).
 */
export function stripHtmlPreservingMediaFilenames(text: string): string {
  const withFilenames = text.replace(
    MEDIA_TAG_RE,
    (_match, dq?: string, sq?: string, bare?: string) => ` ${dq ?? sq ?? bare ?? ""} `
  );
  return decodeHtmlEntities(stripHtmlTags(withFilenames));
}

/**
 * Exact Anki `field_checksum`: big-endian u32 of SHA-1(UTF-8(strippedField0)).
 */
export async function fieldChecksum(firstFieldPlain: string): Promise<number> {
  const utf8 = new TextEncoder().encode(firstFieldPlain);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-1", utf8));
  return new DataView(digest.buffer).getUint32(0, false);
}

/**
 * Exact Anki `field_is_empty`: blank whitespace or `<br>`/`<div>` spacers only.
 */
export function fieldIsEmpty(text: string): boolean {
  return EMPTY_FIELD_RE.test(text);
}

/**
 * Validates field string safety against NUL, U+001F separator, lone UTF-16 surrogates,
 * and maximum character length. Returns error message or `null` if safe.
 */
export function validateFieldStringSafety(value: string, fieldLabel: string): string | null {
  if (value.includes("\0")) {
    return `${fieldLabel} cannot contain NUL characters.`;
  }
  if (value.includes("\x1f")) {
    return `${fieldLabel} cannot contain the Anki field separator (U+001F).`;
  }
  if (value.length > PACKAGE_LIMITS.maxFieldChars) {
    return `${fieldLabel} exceeds the ${PACKAGE_LIMITS.maxFieldChars.toLocaleString()} character limit.`;
  }
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) {
        return `${fieldLabel} contains an invalid Unicode surrogate.`;
      }
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return `${fieldLabel} contains an invalid Unicode surrogate.`;
    }
  }
  return null;
}

const IMG_OR_MEDIA_ATTR_RE =
  /<(?:img|audio|video|object|source)\b[^>]*?\b(?:src|data)\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi;
const SOUND_RE = /\[sound:([^\]]+)\]/gi;

/**
 * Extracts local media filenames referenced by a field, decoding HTML entities
 * and normalizing to NFC while ignoring `https?:`, `data:`, and `blob:` URIs.
 */
export function extractFieldMediaRefs(field: string): string[] {
  const refs: string[] = [];
  IMG_OR_MEDIA_ATTR_RE.lastIndex = 0;
  let imgMatch: RegExpExecArray | null;
  while ((imgMatch = IMG_OR_MEDIA_ATTR_RE.exec(field)) !== null) {
    const raw = (imgMatch[1] ?? imgMatch[2] ?? imgMatch[3] ?? "").trim();
    if (raw && !/^(?:https?:|data:|blob:)/i.test(raw)) {
      refs.push(decodeHtmlEntitiesForMedia(raw));
    }
  }

  SOUND_RE.lastIndex = 0;
  let soundMatch: RegExpExecArray | null;
  while ((soundMatch = SOUND_RE.exec(field)) !== null) {
    const raw = (soundMatch[1] ?? "").trim();
    if (raw && !/^(?:https?:|data:|blob:)/i.test(raw)) {
      refs.push(decodeHtmlEntitiesForMedia(raw));
    }
  }
  return refs;
}

/**
 * Extracts deduplicated local `[sound:...]` filenames referenced by a field in appearance order.
 */
export function extractFieldSoundRefs(field: string): string[] {
  const seen = new Set<string>();
  const refs: string[] = [];
  SOUND_RE.lastIndex = 0;
  let soundMatch: RegExpExecArray | null;
  while ((soundMatch = SOUND_RE.exec(field)) !== null) {
    const raw = (soundMatch[1] ?? "").trim();
    if (raw && !/^(?:https?:|data:|blob:)/i.test(raw)) {
      const normalized = decodeHtmlEntitiesForMedia(raw);
      if (!seen.has(normalized)) {
        seen.add(normalized);
        refs.push(normalized);
      }
    }
  }
  return refs;
}

const IMG_TAG_SRC_RE = /<img\b[^>]*?\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi;

/**
 * Extracts deduplicated local `<img src="...">` filenames referenced by a field in appearance order.
 */
export function extractFieldImageRefs(field: string): string[] {
  const seen = new Set<string>();
  const refs: string[] = [];
  IMG_TAG_SRC_RE.lastIndex = 0;
  let imgMatch: RegExpExecArray | null;
  while ((imgMatch = IMG_TAG_SRC_RE.exec(field)) !== null) {
    const raw = (imgMatch[1] ?? imgMatch[2] ?? imgMatch[3] ?? "").trim();
    if (raw && !/^(?:https?:|data:|blob:)/i.test(raw)) {
      const normalized = decodeHtmlEntitiesForMedia(raw);
      if (!seen.has(normalized)) {
        seen.add(normalized);
        refs.push(normalized);
      }
    }
  }
  return refs;
}
