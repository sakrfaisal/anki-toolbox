import { stripHtmlPreservingMediaFilenames } from "./anki-text.ts";
import type {
  DeckDiffFieldChange,
  DeckDiffMatchMode,
  DeckDiffNoteEntry,
  DeckDiffReport,
  PackageFormat,
} from "./types.ts";

export interface DeckDiffSnapshotNote {
  noteId: number;
  guid: string;
  deckName: string;
  notetypeName: string;
  fieldNames: string[];
  fields: string[];
  tags: string[];
  previewFront: string;
  previewBackOrText: string;
}

export interface DeckDiffSnapshot {
  fileName: string;
  fileSizeBytes: number;
  format: PackageFormat;
  noteCount: number;
  cardCount: number;
  deckNames: string[];
  notetypeNames: string[];
  mediaNames: string[];
  notes: DeckDiffSnapshotNote[];
}

function normalizeFirstFieldKey(note: DeckDiffSnapshotNote): string {
  const plain = stripHtmlPreservingMediaFilenames(note.fields[0] ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  return plain || `empty:${note.guid}`;
}

interface NotePairingResult {
  paired: { key: string; noteA: DeckDiffSnapshotNote; noteB: DeckDiffSnapshotNote }[];
  added: { key: string; noteB: DeckDiffSnapshotNote }[];
  removed: { key: string; noteA: DeckDiffSnapshotNote }[];
}

function buildGuidMap(
  notes: readonly DeckDiffSnapshotNote[]
): Map<string, DeckDiffSnapshotNote> {
  const map = new Map<string, DeckDiffSnapshotNote>();
  const counts = new Map<string, number>();
  for (const note of notes) {
    const seen = counts.get(note.guid) ?? 0;
    counts.set(note.guid, seen + 1);
    const key = seen === 0 ? note.guid : `${note.guid}#${seen}`;
    map.set(key, note);
  }
  return map;
}

function noteSignature(
  note: DeckDiffSnapshotNote,
  includeTags: boolean,
  includeDeck: boolean
): string {
  const parts = [note.notetypeName, note.fields.join("\x1f")];
  if (includeTags) {
    parts.push([...note.tags].sort().join("\x1f"));
  }
  if (includeDeck) {
    parts.push(note.deckName);
  }
  return parts.join("\x1e");
}

function scoreNoteSimilarity(a: DeckDiffSnapshotNote, b: DeckDiffSnapshotNote): number {
  const maxLen = Math.max(a.fields.length, b.fields.length);
  let matchingFields = 0;
  for (let i = 0; i < maxLen; i++) {
    if ((a.fields[i] ?? "") === (b.fields[i] ?? "")) {
      matchingFields++;
    }
  }
  return (
    matchingFields * 10 +
    (a.notetypeName === b.notetypeName ? 5 : 0) +
    (a.deckName === b.deckName ? 2 : 0)
  );
}

function pairBucketByBestMatch(
  bucketKey: string,
  listA: readonly DeckDiffSnapshotNote[],
  listB: readonly DeckDiffSnapshotNote[],
  out: NotePairingResult
): void {
  const matchedA = new Set<number>();
  const matchedB = new Set<number>();
  let pairSeq = 0;

  const makeKey = () => (pairSeq++ === 0 ? bucketKey : `${bucketKey}#${pairSeq - 1}`);

  const runSignaturePass = (includeTags: boolean, includeDeck: boolean) => {
    const bySigA = new Map<string, number[]>();
    for (let i = 0; i < listA.length; i++) {
      if (matchedA.has(i)) continue;
      const sig = noteSignature(listA[i], includeTags, includeDeck);
      let queue = bySigA.get(sig);
      if (!queue) {
        queue = [];
        bySigA.set(sig, queue);
      }
      queue.push(i);
    }
    for (let j = 0; j < listB.length; j++) {
      if (matchedB.has(j)) continue;
      const sig = noteSignature(listB[j], includeTags, includeDeck);
      const queue = bySigA.get(sig);
      if (queue && queue.length > 0) {
        const i = queue.shift()!;
        matchedA.add(i);
        matchedB.add(j);
        out.paired.push({ key: makeKey(), noteA: listA[i], noteB: listB[j] });
      }
    }
  };

  // Pass 1: exact (notetype, fields, tags, deck)
  runSignaturePass(true, true);
  // Pass 2: exact (notetype, fields, tags) ignoring deck move
  runSignaturePass(true, false);
  // Pass 3: exact (notetype, fields) ignoring tags & deck
  runSignaturePass(false, false);

  // Pass 4: greedy similarity pairing for remaining unmatched notes in the same bucket
  const remA: number[] = [];
  const remB: number[] = [];
  for (let i = 0; i < listA.length; i++) {
    if (!matchedA.has(i)) remA.push(i);
  }
  for (let j = 0; j < listB.length; j++) {
    if (!matchedB.has(j)) remB.push(j);
  }
  if (remA.length > 0 && remB.length > 0) {
    const candidates: { i: number; j: number; score: number }[] = [];
    for (const i of remA) {
      for (const j of remB) {
        candidates.push({
          i,
          j,
          score: scoreNoteSimilarity(listA[i], listB[j]),
        });
      }
    }
    candidates.sort((x, y) => y.score - x.score || x.i - y.i || x.j - y.j);
    for (const cand of candidates) {
      if (matchedA.has(cand.i) || matchedB.has(cand.j)) continue;
      matchedA.add(cand.i);
      matchedB.add(cand.j);
      out.paired.push({ key: makeKey(), noteA: listA[cand.i], noteB: listB[cand.j] });
    }
  }

  for (let j = 0; j < listB.length; j++) {
    if (!matchedB.has(j)) {
      out.added.push({ key: makeKey(), noteB: listB[j] });
    }
  }
  for (let i = 0; i < listA.length; i++) {
    if (!matchedA.has(i)) {
      out.removed.push({ key: makeKey(), noteA: listA[i] });
    }
  }
}

function pairNotes(
  notesA: readonly DeckDiffSnapshotNote[],
  notesB: readonly DeckDiffSnapshotNote[],
  matchMode: DeckDiffMatchMode
): NotePairingResult {
  const result: NotePairingResult = { paired: [], added: [], removed: [] };

  if (matchMode === "guid") {
    const mapA = buildGuidMap(notesA);
    const mapB = buildGuidMap(notesB);
    for (const [key, noteB] of mapB) {
      const noteA = mapA.get(key);
      if (noteA) {
        result.paired.push({ key, noteA, noteB });
      } else {
        result.added.push({ key, noteB });
      }
    }
    for (const [key, noteA] of mapA) {
      if (!mapB.has(key)) {
        result.removed.push({ key, noteA });
      }
    }
    return result;
  }

  const bucketsA = new Map<string, DeckDiffSnapshotNote[]>();
  const bucketsB = new Map<string, DeckDiffSnapshotNote[]>();
  const bucketOrder: string[] = [];
  const seenBuckets = new Set<string>();

  for (const note of notesB) {
    const key = normalizeFirstFieldKey(note);
    if (!seenBuckets.has(key)) {
      seenBuckets.add(key);
      bucketOrder.push(key);
    }
    let list = bucketsB.get(key);
    if (!list) {
      list = [];
      bucketsB.set(key, list);
    }
    list.push(note);
  }
  for (const note of notesA) {
    const key = normalizeFirstFieldKey(note);
    if (!seenBuckets.has(key)) {
      seenBuckets.add(key);
      bucketOrder.push(key);
    }
    let list = bucketsA.get(key);
    if (!list) {
      list = [];
      bucketsA.set(key, list);
    }
    list.push(note);
  }

  for (const key of bucketOrder) {
    const listA = bucketsA.get(key) ?? [];
    const listB = bucketsB.get(key) ?? [];
    pairBucketByBestMatch(key, listA, listB, result);
  }

  return result;
}

function diffSets(a: readonly string[], b: readonly string[]): {
  added: string[];
  removed: string[];
} {
  const setA = new Set(a);
  const setB = new Set(b);
  const added = Array.from(setB).filter((item) => !setA.has(item)).sort();
  const removed = Array.from(setA).filter((item) => !setB.has(item)).sort();
  return { added, removed };
}

function diffNoteFields(
  noteA: DeckDiffSnapshotNote,
  noteB: DeckDiffSnapshotNote
): DeckDiffFieldChange[] {
  const maxLen = Math.max(noteA.fields.length, noteB.fields.length);
  const changes: DeckDiffFieldChange[] = [];
  for (let i = 0; i < maxLen; i++) {
    const beforeValue = noteA.fields[i] ?? "";
    const afterValue = noteB.fields[i] ?? "";
    if (beforeValue !== afterValue) {
      const fieldName =
        noteB.fieldNames[i] ?? noteA.fieldNames[i] ?? `Field ${i + 1}`;
      changes.push({
        fieldIndex: i,
        fieldName,
        beforeValue,
        afterValue,
      });
    }
  }
  return changes;
}

/**
 * Compares two lightweight Anki deck snapshots by GUID or normalized first field,
 * reporting added, removed, modified, and tag-only note changes plus deck/notetype/media deltas.
 */
export function compareDeckSnapshots(
  a: DeckDiffSnapshot,
  b: DeckDiffSnapshot,
  matchMode: DeckDiffMatchMode,
  maxEntries = 2000
): DeckDiffReport {
  const pairing = pairNotes(a.notes, b.notes, matchMode);

  let addedCount = 0;
  let removedCount = 0;
  let modifiedCount = 0;
  let tagsOnlyCount = 0;
  let movedCount = 0;
  let unchangedCount = 0;
  let truncatedEntries = false;
  const entries: DeckDiffNoteEntry[] = [];

  const pushEntry = (entry: DeckDiffNoteEntry) => {
    if (entries.length < maxEntries) {
      entries.push(entry);
    } else {
      truncatedEntries = true;
    }
  };

  for (const { key, noteB } of pairing.added) {
    addedCount++;
    pushEntry({
      kind: "added",
      matchKey: key,
      guid: noteB.guid,
      noteIdAfter: noteB.noteId,
      deckAfter: noteB.deckName,
      notetypeAfter: noteB.notetypeName,
      previewTitle: noteB.previewFront || `(Note ${noteB.noteId})`,
      previewSubtitle: noteB.previewBackOrText || "—",
      fieldChanges: [],
      tagsAdded: [...noteB.tags].sort(),
      tagsRemoved: [],
      fieldsSnapshot: noteB.fields.map((value, idx) => ({
        name: noteB.fieldNames[idx] ?? `Field ${idx + 1}`,
        value,
      })),
    });
  }

  for (const { key, noteA, noteB } of pairing.paired) {
    const fieldChanges = diffNoteFields(noteA, noteB);
    const { added: tagsAdded, removed: tagsRemoved } = diffSets(
      noteA.tags,
      noteB.tags
    );
    const hasFieldChange = fieldChanges.length > 0;
    const hasTagChange = tagsAdded.length > 0 || tagsRemoved.length > 0;
    const hasDeckChange = noteA.deckName !== noteB.deckName;

    if (hasFieldChange) {
      modifiedCount++;
      pushEntry({
        kind: "modified",
        matchKey: key,
        guid: noteB.guid,
        noteIdBefore: noteA.noteId,
        noteIdAfter: noteB.noteId,
        deckBefore: noteA.deckName,
        deckAfter: noteB.deckName,
        notetypeBefore: noteA.notetypeName,
        notetypeAfter: noteB.notetypeName,
        previewTitle:
          noteB.previewFront || noteA.previewFront || `(Note ${noteB.noteId})`,
        previewSubtitle: noteB.previewBackOrText || noteA.previewBackOrText || "—",
        fieldChanges,
        tagsAdded,
        tagsRemoved,
      });
    } else if (hasTagChange) {
      tagsOnlyCount++;
      pushEntry({
        kind: "tags-only",
        matchKey: key,
        guid: noteB.guid,
        noteIdBefore: noteA.noteId,
        noteIdAfter: noteB.noteId,
        deckBefore: noteA.deckName,
        deckAfter: noteB.deckName,
        notetypeBefore: noteA.notetypeName,
        notetypeAfter: noteB.notetypeName,
        previewTitle: noteB.previewFront || `(Note ${noteB.noteId})`,
        previewSubtitle: noteB.previewBackOrText || "—",
        fieldChanges: [],
        tagsAdded,
        tagsRemoved,
      });
    } else if (hasDeckChange) {
      movedCount++;
      pushEntry({
        kind: "moved",
        matchKey: key,
        guid: noteB.guid,
        noteIdBefore: noteA.noteId,
        noteIdAfter: noteB.noteId,
        deckBefore: noteA.deckName,
        deckAfter: noteB.deckName,
        notetypeBefore: noteA.notetypeName,
        notetypeAfter: noteB.notetypeName,
        previewTitle: noteB.previewFront || `(Note ${noteB.noteId})`,
        previewSubtitle: noteB.previewBackOrText || "—",
        fieldChanges: [],
        tagsAdded: [],
        tagsRemoved: [],
      });
    } else {
      unchangedCount++;
    }
  }

  for (const { key, noteA } of pairing.removed) {
    removedCount++;
    pushEntry({
      kind: "removed",
      matchKey: key,
      guid: noteA.guid,
      noteIdBefore: noteA.noteId,
      deckBefore: noteA.deckName,
      notetypeBefore: noteA.notetypeName,
      previewTitle: noteA.previewFront || `(Note ${noteA.noteId})`,
      previewSubtitle: noteA.previewBackOrText || "—",
      fieldChanges: [],
      tagsAdded: [],
      tagsRemoved: [...noteA.tags].sort(),
      fieldsSnapshot: noteA.fields.map((value, idx) => ({
        name: noteA.fieldNames[idx] ?? `Field ${idx + 1}`,
        value,
      })),
    });
  }

  const decksDiff = diffSets(a.deckNames, b.deckNames);
  const notetypesDiff = diffSets(a.notetypeNames, b.notetypeNames);
  const mediaDiff = diffSets(a.mediaNames, b.mediaNames);

  return {
    matchMode,
    deckA: {
      fileName: a.fileName,
      fileSizeBytes: a.fileSizeBytes,
      format: a.format,
      noteCount: a.noteCount,
      cardCount: a.cardCount,
      deckCount: a.deckNames.length,
      mediaFileCount: a.mediaNames.length,
    },
    deckB: {
      fileName: b.fileName,
      fileSizeBytes: b.fileSizeBytes,
      format: b.format,
      noteCount: b.noteCount,
      cardCount: b.cardCount,
      deckCount: b.deckNames.length,
      mediaFileCount: b.mediaNames.length,
    },
    addedCount,
    removedCount,
    modifiedCount,
    tagsOnlyCount,
    movedCount,
    unchangedCount,
    decksAdded: decksDiff.added,
    decksRemoved: decksDiff.removed,
    notetypesAdded: notetypesDiff.added,
    notetypesRemoved: notetypesDiff.removed,
    mediaAdded: mediaDiff.added,
    mediaRemoved: mediaDiff.removed,
    entries,
    truncatedEntries,
  };
}

/**
 * Formats a DeckDiffReport as a human-readable Markdown changelog.
 */
export function formatDiffMarkdown(report: DeckDiffReport): string {
  const lines: string[] = [
    `# Anki Deck Diff Report`,
    "",
    `- **Original (Deck A):** \`${report.deckA.fileName}\` (${report.deckA.noteCount} notes, ${report.deckA.cardCount} cards)`,
    `- **Updated (Deck B):** \`${report.deckB.fileName}\` (${report.deckB.noteCount} notes, ${report.deckB.cardCount} cards)`,
    `- **Match mode:** \`${report.matchMode}\``,
    "",
    "## Summary",
    "",
    `| Change Type | Count |`,
    `| --- | --- |`,
    `| Added notes | ${report.addedCount} |`,
    `| Removed notes | ${report.removedCount} |`,
    `| Modified notes | ${report.modifiedCount} |`,
    `| Tags-only updates | ${report.tagsOnlyCount} |`,
    `| Moved notes | ${report.movedCount} |`,
    `| Unchanged notes | ${report.unchangedCount} |`,
    `| Media added / removed | +${report.mediaAdded.length} / -${report.mediaRemoved.length} |`,
    "",
  ];

  if (report.decksAdded.length || report.decksRemoved.length) {
    lines.push("## Decks", "");
    for (const d of report.decksAdded) lines.push(`- + ${d}`);
    for (const d of report.decksRemoved) lines.push(`- - ${d}`);
    lines.push("");
  }

  if (report.mediaAdded.length || report.mediaRemoved.length) {
    lines.push("## Media Changes", "");
    for (const m of report.mediaAdded.slice(0, 50)) lines.push(`- + \`${m}\``);
    for (const m of report.mediaRemoved.slice(0, 50)) lines.push(`- - \`${m}\``);
    lines.push("");
  }

  if (report.entries.length > 0) {
    lines.push("## Note Changes", "");
    for (const entry of report.entries) {
      lines.push(`### [${entry.kind.toUpperCase()}] ${entry.previewTitle}`);
      if (
        entry.deckBefore &&
        entry.deckAfter &&
        entry.deckBefore !== entry.deckAfter
      ) {
        lines.push(`- Deck moved: \`${entry.deckBefore}\` → \`${entry.deckAfter}\``);
      }
      if (entry.fieldChanges.length > 0) {
        for (const fc of entry.fieldChanges) {
          lines.push(`- **${fc.fieldName}**`);
          lines.push(`  - Before: ${fc.beforeValue.replace(/\r?\n/g, " ")}`);
          lines.push(`  - After: ${fc.afterValue.replace(/\r?\n/g, " ")}`);
        }
      }
      if (entry.tagsAdded.length > 0) {
        lines.push(`- Tags added: ${entry.tagsAdded.map((t) => `\`+${t}\``).join(", ")}`);
      }
      if (entry.tagsRemoved.length > 0) {
        lines.push(`- Tags removed: ${entry.tagsRemoved.map((t) => `\`-${t}\``).join(", ")}`);
      }
      lines.push("");
    }
  }

  return lines.join("\n");
}

/**
 * Formats a DeckDiffReport as indented JSON.
 */
export function formatDiffJson(report: DeckDiffReport): string {
  return JSON.stringify(report, null, 2) + "\n";
}
