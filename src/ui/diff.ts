export interface DiffSegment {
  type: "same" | "del" | "ins";
  text: string;
}

const MAX_DIFF_CHARS = 8000;
const MAX_DP_CELLS = 250000;

function tokenizeForDiff(input: string): string[] {
  if (!input) return [];
  return input.match(/\s+|[^\s\w]+|\w+/gu) ?? [input];
}

function pushSegment(out: DiffSegment[], type: DiffSegment["type"], text: string): void {
  if (!text) return;
  const last = out[out.length - 1];
  if (last && last.type === type) {
    last.text += text;
  } else {
    out.push({ type, text });
  }
}

/**
 * Computes a word/punctuation-level diff between two strings while capping DP memory
 * for very large fields by falling back to prefix/suffix matching.
 */
export function computeWordDiff(before: string, after: string): DiffSegment[] {
  if (before === after) {
    return before ? [{ type: "same", text: before }] : [];
  }

  const aTokens = tokenizeForDiff(before);
  const bTokens = tokenizeForDiff(after);

  let prefix = 0;
  const minLen = Math.min(aTokens.length, bTokens.length);
  while (prefix < minLen && aTokens[prefix] === bTokens[prefix]) {
    prefix++;
  }

  let suffix = 0;
  while (
    suffix < aTokens.length - prefix &&
    suffix < bTokens.length - prefix &&
    aTokens[aTokens.length - 1 - suffix] === bTokens[bTokens.length - 1 - suffix]
  ) {
    suffix++;
  }

  const out: DiffSegment[] = [];
  if (prefix > 0) {
    pushSegment(out, "same", aTokens.slice(0, prefix).join(""));
  }

  const midA = aTokens.slice(prefix, aTokens.length - suffix);
  const midB = bTokens.slice(prefix, bTokens.length - suffix);

  if (
    before.length > MAX_DIFF_CHARS ||
    after.length > MAX_DIFF_CHARS ||
    midA.length * midB.length > MAX_DP_CELLS
  ) {
    if (midA.length > 0) pushSegment(out, "del", midA.join(""));
    if (midB.length > 0) pushSegment(out, "ins", midB.join(""));
  } else if (midA.length > 0 || midB.length > 0) {
    const m = midA.length;
    const n = midB.length;
    const dp = new Int32Array((m + 1) * (n + 1));
    const stride = n + 1;

    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        if (midA[i] === midB[j]) {
          dp[i * stride + j] = dp[(i + 1) * stride + (j + 1)] + 1;
        } else {
          const down = dp[(i + 1) * stride + j];
          const right = dp[i * stride + (j + 1)];
          dp[i * stride + j] = down >= right ? down : right;
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midA[i] === midB[j]) {
        pushSegment(out, "same", midA[i]);
        i++;
        j++;
      } else if (dp[(i + 1) * stride + j] >= dp[i * stride + (j + 1)]) {
        pushSegment(out, "del", midA[i]);
        i++;
      } else {
        pushSegment(out, "ins", midB[j]);
        j++;
      }
    }
    while (i < m) {
      pushSegment(out, "del", midA[i++]);
    }
    while (j < n) {
      pushSegment(out, "ins", midB[j++]);
    }
  }

  if (suffix > 0) {
    pushSegment(out, "same", aTokens.slice(aTokens.length - suffix).join(""));
  }

  return out;
}

/**
 * Renders before/after DocumentFragments highlighting deleted and inserted words safely via DOM nodes.
 */
export function renderDiffNodes(
  before: string,
  after: string
): { beforeFrag: DocumentFragment; afterFrag: DocumentFragment } {
  const segments = computeWordDiff(before, after);
  const beforeFrag = document.createDocumentFragment();
  const afterFrag = document.createDocumentFragment();

  for (const seg of segments) {
    if (seg.type === "same") {
      beforeFrag.append(document.createTextNode(seg.text));
      afterFrag.append(document.createTextNode(seg.text));
    } else if (seg.type === "del") {
      const del = document.createElement("del");
      del.className = "diff-del";
      del.textContent = seg.text;
      beforeFrag.append(del);
    } else {
      const ins = document.createElement("ins");
      ins.className = "diff-ins";
      ins.textContent = seg.text;
      afterFrag.append(ins);
    }
  }

  return { beforeFrag, afterFrag };
}
