import { fieldIsEmpty } from "./anki-text.ts";
import { parseClozeField } from "./cloze.ts";
import { decodeNotetypeConfig, decodeTemplateConfig } from "./protobuf.ts";
import type { NoteEligibility } from "./types.ts";

export interface NotetypeFieldInfo {
  ord: number;
  name: string;
}

export interface NotetypeTemplateInfo {
  ord: number;
  name: string;
  qFormat: string;
  aFormat: string;
  rendersQuestion?: (nonempty: Set<string>) => boolean;
}

export interface NotetypeClassification {
  id: number;
  name: string;
  kind: "normal" | "cloze";
  sortFieldIdx: number;
  originalStockKind: number;
  eligibility: NoteEligibility;
  readonlyReason?: string;
  fieldNames: string[];
  templates: NotetypeTemplateInfo[];
}

export interface NoteEligibilityResult {
  eligibility: NoteEligibility;
  readonlyReason?: string;
  editableFieldIndices: number[];
  lockedFieldIndices: number[];
  lockReasons: Record<number, string>;
}

const SPECIAL_TEMPLATE_KEYS = new Set([
  "FrontSide",
  "Tags",
  "Type",
  "Deck",
  "Subdeck",
  "Card",
  "CardFlag",
  "CardID",
]);

type AstNode =
  | { type: "field"; field: string }
  | { type: "section"; key: string; negated: boolean; children: AstNode[] };

export interface TemplateAstResult {
  valid: boolean;
  hasNegation: boolean;
  hasTypingFilter: boolean;
  hasAltSyntax: boolean;
  hasFrontSide: boolean;
  clozeFields: string[];
  referencedFields: Set<string>;
  unknownFields: string[];
  renders: (nonempty: Set<string>) => boolean;
}

function stripHtmlComments(template: string): string {
  return template.replace(/<!--[\s\S]*?-->/g, "");
}

function evalAst(nodes: AstNode[], nonempty: Set<string>): boolean {
  for (const node of nodes) {
    if (node.type === "field") {
      if (nonempty.has(node.field)) {
        return true;
      }
    } else {
      const cond = nonempty.has(node.key);
      const active = node.negated ? !cond : cond;
      if (active && evalAst(node.children, nonempty)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Parses an Anki Mustache template into an AST for structural eligibility analysis.
 */
export function parseTemplateAst(
  template: string,
  knownFieldNames: ReadonlySet<string>
): TemplateAstResult {
  const cleaned = stripHtmlComments(template);
  let valid = true;
  let hasNegation = false;
  let hasTypingFilter = false;
  let hasAltSyntax = false;
  let hasFrontSide = false;
  const clozeFields: string[] = [];
  const referencedFields = new Set<string>();
  const unknownFields = new Set<string>();

  const rootChildren: AstNode[] = [];
  const sectionStack: { key: string; negated: boolean; children: AstNode[] }[] = [];

  const currentList = () =>
    sectionStack.length > 0 ? sectionStack[sectionStack.length - 1].children : rootChildren;

  const recordFieldName = (rawField: string) => {
    const field = rawField.trim();
    if (!field || SPECIAL_TEMPLATE_KEYS.has(field)) {
      if (field === "FrontSide") hasFrontSide = true;
      return;
    }
    referencedFields.add(field);
    if (!knownFieldNames.has(field)) {
      unknownFields.add(field);
    }
  };

  let pos = 0;
  while (pos < cleaned.length) {
    const open = cleaned.indexOf("{{", pos);
    if (open === -1) {
      if (cleaned.indexOf("}}", pos) !== -1) {
        valid = false;
      }
      break;
    }
    if (cleaned.indexOf("}}", pos) !== -1 && cleaned.indexOf("}}", pos) < open) {
      valid = false;
    }

    const isTriple = cleaned.startsWith("{{{", open);
    const closeDelim = isTriple ? "}}}" : "}}";
    const startInner = open + (isTriple ? 3 : 2);
    const close = cleaned.indexOf(closeDelim, startInner);
    if (close === -1) {
      valid = false;
      break;
    }

    const rawTag = cleaned.slice(startInner, close).trim();
    pos = close + closeDelim.length;

    if (!rawTag) {
      valid = false;
      continue;
    }

    if (rawTag.startsWith("!")) {
      // Mustache comment
      continue;
    }

    if (rawTag.startsWith("=") && rawTag.endsWith("=")) {
      hasAltSyntax = true;
      continue;
    }

    const sigil = rawTag[0];
    if (sigil === "#" || sigil === "^") {
      const key = rawTag.slice(1).trim();
      if (sigil === "^") {
        hasNegation = true;
      }
      recordFieldName(key);
      const secNode: { type: "section"; key: string; negated: boolean; children: AstNode[] } = {
        type: "section",
        key,
        negated: sigil === "^",
        children: [],
      };
      currentList().push(secNode);
      sectionStack.push({ key, negated: sigil === "^", children: secNode.children });
      continue;
    }

    if (sigil === "/") {
      const key = rawTag.slice(1).trim();
      const top = sectionStack.pop();
      if (!top || top.key !== key) {
        valid = false;
      }
      continue;
    }

    // Filter or field reference
    const colonIdx = rawTag.lastIndexOf(":");
    if (colonIdx !== -1) {
      const filterPart = rawTag.slice(0, colonIdx).trim();
      const fieldPart = rawTag.slice(colonIdx + 1).trim();
      const filters = filterPart.split(":").map((f) => f.trim().toLowerCase());
      if (filters.includes("type")) {
        hasTypingFilter = true;
      }
      if (filters.some((f) => f === "cloze" || f === "cloze-only")) {
        if (!clozeFields.includes(fieldPart)) {
          clozeFields.push(fieldPart);
        }
      }
      recordFieldName(fieldPart);
      if (!SPECIAL_TEMPLATE_KEYS.has(fieldPart)) {
        currentList().push({ type: "field", field: fieldPart });
      }
    } else {
      recordFieldName(rawTag);
      if (!SPECIAL_TEMPLATE_KEYS.has(rawTag)) {
        currentList().push({ type: "field", field: rawTag });
      }
    }
  }

  if (sectionStack.length > 0) {
    valid = false;
  }

  return {
    valid,
    hasNegation,
    hasTypingFilter,
    hasAltSyntax,
    hasFrontSide,
    clozeFields,
    referencedFields,
    unknownFields: Array.from(unknownFields),
    renders: (nonempty: Set<string>) => evalAst(rootChildren, nonempty),
  };
}

function setsEqual(a: ReadonlySet<string>, b: readonly string[]): boolean {
  if (a.size !== b.length) return false;
  for (const item of b) {
    if (!a.has(item)) return false;
  }
  return true;
}

function isSubset(sub: ReadonlySet<string>, superset: readonly string[]): boolean {
  const sup = new Set(superset);
  for (const item of sub) {
    if (!sup.has(item)) return false;
  }
  return true;
}

/**
 * Classifies a notetype structurally from its config, fields, and Mustache templates
 * (independent of localized English/Arabic/German/Japanese names).
 */
export function classifyNotetype(
  id: number,
  name: string,
  configBytes: Uint8Array,
  fields: readonly NotetypeFieldInfo[],
  templates: readonly { ord: number; name: string; config: Uint8Array }[]
): NotetypeClassification {
  const cfg = decodeNotetypeConfig(configBytes);
  const kind: "normal" | "cloze" = cfg.kind === 1 ? "cloze" : "normal";
  const sortedFields = [...fields].sort((a, b) => a.ord - b.ord);
  const fieldNames = sortedFields.map((f) => f.name);
  const knownFieldSet = new Set(fieldNames);

  const sortedTemplates = [...templates]
    .sort((a, b) => a.ord - b.ord)
    .map((t) => {
      const tCfg = decodeTemplateConfig(t.config);
      return {
        ord: t.ord,
        name: t.name,
        qFormat: tCfg.qFormat,
        aFormat: tCfg.aFormat,
      };
    });

  const makeReadonly = (reason: string): NotetypeClassification => ({
    id,
    name,
    kind,
    sortFieldIdx: cfg.sortFieldIdx,
    originalStockKind: cfg.originalStockKind,
    eligibility: "readonly",
    readonlyReason: reason,
    fieldNames,
    templates: sortedTemplates,
  });

  if (cfg.kind !== 0 && cfg.kind !== 1) {
    return makeReadonly(`Unsupported notetype kind (${cfg.kind}).`);
  }

  if (cfg.originalStockKind === 6) {
    return makeReadonly("Image Occlusion note types are read-only.");
  }

  if (sortedTemplates.length === 0) {
    return makeReadonly("Notetype has no card templates.");
  }

  for (let i = 0; i < sortedTemplates.length; i++) {
    if (sortedTemplates[i].ord !== i) {
      return makeReadonly("Notetype template ordinals are non-contiguous.");
    }
    if (
      /anki\.imageOcclusion/i.test(sortedTemplates[i].qFormat) ||
      /anki\.imageOcclusion/i.test(sortedTemplates[i].aFormat)
    ) {
      return makeReadonly("Image Occlusion templates are read-only.");
    }
  }

  const parsedTemplates = sortedTemplates.map((t) => ({
    ord: t.ord,
    q: parseTemplateAst(t.qFormat, knownFieldSet),
    a: parseTemplateAst(t.aFormat, knownFieldSet),
  }));

  for (const pt of parsedTemplates) {
    if (!pt.q.valid || !pt.a.valid) {
      return makeReadonly("Template contains unsupported or unbalanced Mustache syntax.");
    }
    if (pt.q.hasAltSyntax || pt.a.hasAltSyntax) {
      return makeReadonly("Templates using alternative Mustache delimiters are read-only.");
    }
    if (pt.q.hasNegation || pt.a.hasNegation) {
      return makeReadonly("Templates using negated sections ({{^...}}) are read-only.");
    }
    if (pt.q.hasTypingFilter || pt.a.hasTypingFilter) {
      return makeReadonly("Type-in-the-answer templates ({{type:...}}) are read-only.");
    }
    if (pt.q.unknownFields.length > 0 || pt.a.unknownFields.length > 0) {
      return makeReadonly("Template references an unknown field.");
    }
  }

  if (kind === "cloze") {
    if (fieldNames.length < 1) {
      return makeReadonly("Cloze notetype has no fields.");
    }
    if (parsedTemplates.length !== 1) {
      return makeReadonly("Cloze notetypes with multiple card templates are read-only.");
    }
    const [f0] = fieldNames;
    const { q, a } = parsedTemplates[0];
    if (q.clozeFields.length !== 1 || q.clozeFields[0] !== f0) {
      return makeReadonly("Cloze front template must use {{cloze:...}} on Field 1.");
    }
    if (!setsEqual(q.referencedFields, [f0])) {
      return makeReadonly("Cloze front template references extra fields and is read-only.");
    }
    if (!a.clozeFields.includes(f0) && !a.hasFrontSide) {
      return makeReadonly("Cloze back template does not render the cloze field.");
    }
    if (!isSubset(a.referencedFields, fieldNames)) {
      return makeReadonly("Cloze back template references unsupported fields.");
    }
    return {
      id,
      name,
      kind,
      sortFieldIdx: cfg.sortFieldIdx,
      originalStockKind: cfg.originalStockKind,
      eligibility: "cloze",
      fieldNames,
      templates: sortedTemplates.map((t, idx) => ({
        ...t,
        rendersQuestion: parsedTemplates[idx].q.renders,
      })),
    };
  }

  // Normal (non-cloze) kind
  for (const pt of parsedTemplates) {
    if (pt.q.clozeFields.length > 0 || pt.a.clozeFields.length > 0) {
      return makeReadonly("Normal notetype template unexpectedly uses {{cloze:...}}.");
    }
  }

  if (fieldNames.length === 0) {
    return makeReadonly(`Notetype "${name}" has no fields.`);
  }

  const templatesWithRenderer = sortedTemplates.map((t, idx) => ({
    ...t,
    rendersQuestion: parsedTemplates[idx].q.renders,
  }));

  if (fieldNames.length === 2 && parsedTemplates.length === 1) {
    const [f0, f1] = fieldNames;
    const { q, a } = parsedTemplates[0];
    if (
      setsEqual(q.referencedFields, [f0]) &&
      q.renders(new Set([f0])) &&
      !q.renders(new Set()) &&
      !q.renders(new Set([f1])) &&
      a.referencedFields.has(f1) &&
      isSubset(a.referencedFields, [f0, f1])
    ) {
      return {
        id,
        name,
        kind,
        sortFieldIdx: cfg.sortFieldIdx,
        originalStockKind: cfg.originalStockKind,
        eligibility: "basic",
        fieldNames,
        templates: templatesWithRenderer,
      };
    }
  }

  if (fieldNames.length === 2 && parsedTemplates.length === 2) {
    const [f0, f1] = fieldNames;
    const [t0, t1] = parsedTemplates;
    const ok0 =
      setsEqual(t0.q.referencedFields, [f0]) &&
      t0.q.renders(new Set([f0])) &&
      !t0.q.renders(new Set()) &&
      !t0.q.renders(new Set([f1])) &&
      t0.a.referencedFields.has(f1) &&
      isSubset(t0.a.referencedFields, [f0, f1]);

    const ok1 =
      setsEqual(t1.q.referencedFields, [f1]) &&
      t1.q.renders(new Set([f1])) &&
      !t1.q.renders(new Set()) &&
      !t1.q.renders(new Set([f0])) &&
      t1.a.referencedFields.has(f0) &&
      isSubset(t1.a.referencedFields, [f0, f1]);

    if (ok0 && ok1) {
      return {
        id,
        name,
        kind,
        sortFieldIdx: cfg.sortFieldIdx,
        originalStockKind: cfg.originalStockKind,
        eligibility: "basic-reversed",
        fieldNames,
        templates: templatesWithRenderer,
      };
    }
  }

  if (fieldNames.length === 3 && parsedTemplates.length === 2) {
    const [f0, f1, f2] = fieldNames;
    const [t0, t1] = parsedTemplates;
    const ok0 =
      setsEqual(t0.q.referencedFields, [f0]) &&
      t0.q.renders(new Set([f0])) &&
      !t0.q.renders(new Set()) &&
      !t0.q.renders(new Set([f1])) &&
      !t0.q.renders(new Set([f2])) &&
      t0.a.referencedFields.has(f1) &&
      isSubset(t0.a.referencedFields, [f0, f1]);

    const ok1 =
      setsEqual(t1.q.referencedFields, [f1, f2]) &&
      t1.q.renders(new Set([f1, f2])) &&
      !t1.q.renders(new Set([f1])) &&
      !t1.q.renders(new Set([f2])) &&
      !t1.q.renders(new Set([f0, f1])) &&
      t1.a.referencedFields.has(f0) &&
      isSubset(t1.a.referencedFields, [f0, f1, f2]);

    if (ok0 && ok1) {
      return {
        id,
        name,
        kind,
        sortFieldIdx: cfg.sortFieldIdx,
        originalStockKind: cfg.originalStockKind,
        eligibility: "basic-optional-reversed",
        fieldNames,
        templates: templatesWithRenderer,
      };
    }
  }

  return {
    id,
    name,
    kind,
    sortFieldIdx: cfg.sortFieldIdx,
    originalStockKind: cfg.originalStockKind,
    eligibility: "custom",
    fieldNames,
    templates: templatesWithRenderer,
  };
}

/**
 * Computes the expected card ordinals for an eligible Basic variant given field values.
 */
export function expectedBasicCardOrds(
  eligibility: "basic" | "basic-reversed" | "basic-optional-reversed",
  fields: readonly string[]
): number[] {
  const ords: number[] = [];
  if (!fieldIsEmpty(fields[0] ?? "")) {
    ords.push(0);
  }
  if (eligibility === "basic-reversed" && !fieldIsEmpty(fields[1] ?? "")) {
    ords.push(1);
  } else if (
    eligibility === "basic-optional-reversed" &&
    !fieldIsEmpty(fields[1] ?? "") &&
    !fieldIsEmpty(fields[2] ?? "")
  ) {
    ords.push(1);
  }
  return ords;
}

/**
 * Evaluates note-level eligibility from its notetype classification, actual cards, and fields.
 */
export function evaluateNoteEligibility(
  nt: NotetypeClassification,
  fields: readonly string[],
  cardOrds: readonly number[]
): NoteEligibilityResult {
  const makeReadonly = (reason: string): NoteEligibilityResult => ({
    eligibility: "readonly",
    readonlyReason: reason,
    editableFieldIndices: [],
    lockedFieldIndices: [],
    lockReasons: {},
  });

  if (nt.eligibility === "readonly") {
    return makeReadonly(nt.readonlyReason ?? "Notetype is read-only.");
  }

  if (fields.length !== nt.fieldNames.length) {
    return makeReadonly(
      `Note field count (${fields.length}) does not match notetype (${nt.fieldNames.length}).`
    );
  }

  if (cardOrds.length === 0) {
    return makeReadonly("Note has no generated cards.");
  }

  for (let i = 0; i < cardOrds.length; i++) {
    if (cardOrds[i] < 0 || (i > 0 && cardOrds[i] <= cardOrds[i - 1])) {
      return makeReadonly("Note has duplicate or invalid card ordinals.");
    }
  }

  if (nt.eligibility === "cloze") {
    const clozeField = fields[0] ?? "";
    const parsed = parseClozeField(clozeField);
    if (!parsed.valid) {
      return makeReadonly(
        parsed.errors[0] ?? "Source cloze syntax is malformed or ambiguous."
      );
    }
    if (parsed.nodes.length === 0) {
      return makeReadonly("Cloze note contains no valid cloze deletions.");
    }
    if (
      parsed.cardOrds.length !== cardOrds.length ||
      parsed.cardOrds.some((ord, idx) => ord !== cardOrds[idx])
    ) {
      return makeReadonly(
        "Cloze deletion numbers do not match the note's existing cards."
      );
    }
    return {
      eligibility: "cloze",
      editableFieldIndices: fields.map((_, idx) => idx),
      lockedFieldIndices: [],
      lockReasons: {},
    };
  }

  if (nt.eligibility === "custom") {
    if (cardOrds.some((ord) => ord < 0 || ord >= nt.templates.length)) {
      return makeReadonly(
        "Note card ordinals do not match its notetype templates."
      );
    }
    return {
      eligibility: "custom",
      editableFieldIndices: fields.map((_, idx) => idx),
      lockedFieldIndices: [],
      lockReasons: {},
    };
  }

  // Basic variants
  const expectedOrds = expectedBasicCardOrds(nt.eligibility, fields);
  if (
    expectedOrds.length !== cardOrds.length ||
    expectedOrds.some((ord, idx) => ord !== cardOrds[idx])
  ) {
    return makeReadonly(
      "Note card ordinals do not match its template topology."
    );
  }

  if (nt.eligibility === "basic" || nt.eligibility === "basic-reversed") {
    return {
      eligibility: nt.eligibility,
      editableFieldIndices: [0, 1],
      lockedFieldIndices: [],
      lockReasons: {},
    };
  }

  // basic-optional-reversed: lock Field 2 (Add Reverse)
  const addReverseName = nt.fieldNames[2] ?? "Add Reverse";
  return {
    eligibility: "basic-optional-reversed",
    editableFieldIndices: [0, 1],
    lockedFieldIndices: [2],
    lockReasons: {
      2: `Field "${addReverseName}" is locked so reverse card topology stays intact.`,
    },
  };
}

/**
 * Verifies that editing a custom normal note neither empties an existing card's front
 * template nor causes a previously blank card template to start rendering a missing card.
 */
export function validateCustomNoteTopology(
  templates: readonly NotetypeTemplateInfo[],
  fieldNames: readonly string[],
  beforeFields: readonly string[],
  afterFields: readonly string[],
  cardOrds: readonly number[]
): string | null {
  const beforeNonempty = new Set<string>();
  const afterNonempty = new Set<string>();
  for (let i = 0; i < fieldNames.length; i++) {
    const name = fieldNames[i];
    if (!fieldIsEmpty(beforeFields[i] ?? "")) beforeNonempty.add(name);
    if (!fieldIsEmpty(afterFields[i] ?? "")) afterNonempty.add(name);
  }

  const existingOrds = new Set(cardOrds);
  for (const t of templates) {
    if (!t.rendersQuestion) continue;
    const wasRendered = t.rendersQuestion(beforeNonempty);
    const nowRendered = t.rendersQuestion(afterNonempty);
    if (existingOrds.has(t.ord) && wasRendered && !nowRendered) {
      return `Edit would leave card template "${t.name}" empty and break existing card topology.`;
    }
    if (!existingOrds.has(t.ord) && !wasRendered && nowRendered) {
      return `Edit would require generating a new card for template "${t.name}", which is not supported in-place.`;
    }
  }
  return null;
}
