import {
  CHAR_WORDS,
  BI_WORDS,
  TRI_WORDS,
  INITIAL_CAPACITY,
  MAX_INDEXED_JOBS,
  HASH_MULT,
  type ReviewState,
  type IndexRow,
} from "./review-index-state";

/**
 * Extracts decoded text values matching `explanationMatch`:
 * `f.type='text' AND (f.key IN ('summary','short','explanation') OR f.path IN ('$.reasons','$.gaps'))`.
 */
export function extractFitTexts(jsonStr: string | null, out: string[]): void {
  if (!jsonStr) return;
  let root: unknown;
  try {
    root = JSON.parse(jsonStr);
  } catch {
    return;
  }
  if (!root || typeof root !== "object") return;
  const walk = (value: unknown, isTopReasonsOrGaps: boolean): void => {
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) {
        const item: unknown = value[i];
        if (typeof item === "string") {
          if (isTopReasonsOrGaps) out.push(item);
        } else if (item && typeof item === "object") {
          walk(item, false);
        }
      }
      return;
    }
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record);
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i]!;
      const item = record[key];
      if (typeof item === "string") {
        if (key === "summary" || key === "short" || key === "explanation") {
          out.push(item);
        }
      } else if (item && typeof item === "object") {
        walk(item, false);
      }
    }
  };
  if (Array.isArray(root)) {
    walk(root, false);
    return;
  }
  const record = root as Record<string, unknown>;
  const keys = Object.keys(record);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]!;
    const item = record[key];
    if (typeof item === "string") {
      if (key === "summary" || key === "short" || key === "explanation") {
        out.push(item);
      }
    } else if (item && typeof item === "object") {
      walk(item, Array.isArray(item) && (key === "reasons" || key === "gaps"));
    }
  }
}

function byteOf(code: number): number {
  return code < 128
    ? code >= 65 && code <= 90
      ? code + 32
      : code
    : (code & 0x7f) | 0x80;
}

function indexStringIntoSlot(
  charRow: Uint32Array,
  biRow: Uint32Array,
  triRow: Uint32Array,
  cOff: number,
  bOff: number,
  tOff: number,
  text: string,
): void {
  const len = text.length;
  if (len === 0) return;
  const c0 = byteOf(text.charCodeAt(0));
  charRow[cOff + (c0 >>> 5)]! |= 1 << (c0 & 31);
  if (len === 1) return;
  const c1 = byteOf(text.charCodeAt(1));
  charRow[cOff + (c1 >>> 5)]! |= 1 << (c1 & 31);
  let win = (c0 << 8) | c1;
  let hb = Math.imul(win, HASH_MULT) >>> 21;
  biRow[bOff + (hb >>> 5)]! |= 1 << (hb & 31);
  for (let i = 2; i < len; i++) {
    const x = byteOf(text.charCodeAt(i));
    charRow[cOff + (x >>> 5)]! |= 1 << (x & 31);
    win = ((win << 8) | x) & 0xffffff;
    hb = Math.imul(win & 0xffff, HASH_MULT) >>> 21;
    biRow[bOff + (hb >>> 5)]! |= 1 << (hb & 31);
    const ht = Math.imul(win, HASH_MULT) >>> 20;
    triRow[tOff + (ht >>> 5)]! |= 1 << (ht & 31);
  }
}

export function ensureCapacity(state: ReviewState, needed: number): void {
  if (needed <= state.capacity) return;
  let next = state.capacity === 0 ? INITIAL_CAPACITY : state.capacity;
  while (next < needed) next *= 2;
  if (next > MAX_INDEXED_JOBS) next = Math.max(needed, MAX_INDEXED_JOBS);

  const slotToJob = new Float64Array(next);
  const charRow = new Uint32Array(next * CHAR_WORDS);
  const biRow = new Uint32Array(next * BI_WORDS);
  const triRow = new Uint32Array(next * TRI_WORDS);
  if (state.count > 0) {
    slotToJob.set(state.slotToJob.subarray(0, state.count));
    charRow.set(state.charRow.subarray(0, state.count * CHAR_WORDS));
    biRow.set(state.biRow.subarray(0, state.count * BI_WORDS));
    triRow.set(state.triRow.subarray(0, state.count * TRI_WORDS));
  }
  state.capacity = next;
  state.slotToJob = slotToJob;
  state.charRow = charRow;
  state.biRow = biRow;
  state.triRow = triRow;
}

export function indexJobRow(
  state: ReviewState,
  row: IndexRow,
  historyTexts: readonly string[] | undefined,
  tmpFit: string[],
): void {
  let slot = state.jobToSlot.get(row.id);
  if (slot === undefined) {
    slot = state.count++;
    ensureCapacity(state, state.count);
    state.jobToSlot.set(row.id, slot);
    state.slotToJob[slot] = row.id;
  }
  const cOff = slot * CHAR_WORDS;
  const bOff = slot * BI_WORDS;
  const tOff = slot * TRI_WORDS;
  state.charRow.fill(0, cOff, cOff + CHAR_WORDS);
  state.biRow.fill(0, bOff, bOff + BI_WORDS);
  state.triRow.fill(0, tOff, tOff + TRI_WORDS);

  indexStringIntoSlot(
    state.charRow,
    state.biRow,
    state.triRow,
    cOff,
    bOff,
    tOff,
    row.title,
  );
  indexStringIntoSlot(
    state.charRow,
    state.biRow,
    state.triRow,
    cOff,
    bOff,
    tOff,
    row.company,
  );
  indexStringIntoSlot(
    state.charRow,
    state.biRow,
    state.triRow,
    cOff,
    bOff,
    tOff,
    row.location,
  );
  indexStringIntoSlot(
    state.charRow,
    state.biRow,
    state.triRow,
    cOff,
    bOff,
    tOff,
    row.description,
  );
  if (row.fit_json) {
    tmpFit.length = 0;
    extractFitTexts(row.fit_json, tmpFit);
    for (let i = 0; i < tmpFit.length; i++) {
      indexStringIntoSlot(
        state.charRow,
        state.biRow,
        state.triRow,
        cOff,
        bOff,
        tOff,
        tmpFit[i]!,
      );
    }
  }
  if (historyTexts) {
    for (let i = 0; i < historyTexts.length; i++) {
      indexStringIntoSlot(
        state.charRow,
        state.biRow,
        state.triRow,
        cOff,
        bOff,
        tOff,
        historyTexts[i]!,
      );
    }
  }
}

export function removeJobSlot(state: ReviewState, jobId: number): void {
  const slot = state.jobToSlot.get(jobId);
  if (slot === undefined) return;
  state.jobToSlot.delete(jobId);
  const last = --state.count;
  if (slot !== last) {
    const movedId = state.slotToJob[last]!;
    state.slotToJob[slot] = movedId;
    state.jobToSlot.set(movedId, slot);
    state.charRow.copyWithin(
      slot * CHAR_WORDS,
      last * CHAR_WORDS,
      (last + 1) * CHAR_WORDS,
    );
    state.biRow.copyWithin(
      slot * BI_WORDS,
      last * BI_WORDS,
      (last + 1) * BI_WORDS,
    );
    state.triRow.copyWithin(
      slot * TRI_WORDS,
      last * TRI_WORDS,
      (last + 1) * TRI_WORDS,
    );
  }
}

export interface BloomQuery {
  triW: number[];
  triM: number[];
  biW: number[];
  biM: number[];
  chW: number[];
  chM: number[];
  allExact1CharAscii: boolean;
}

export function buildBloomQuery(terms: readonly string[]): BloomQuery {
  const charMap = new Map<number, number>();
  const biMap = new Map<number, number>();
  const triMap = new Map<number, number>();
  let allExact1CharAscii = true;

  for (let t = 0; t < terms.length; t++) {
    const term = terms[t]!;
    const len = term.length;
    if (len === 1) {
      const code = term.charCodeAt(0);
      if (code >= 128) allExact1CharAscii = false;
      const b = byteOf(code);
      const w = b >>> 5;
      charMap.set(w, (charMap.get(w) ?? 0) | (1 << (b & 31)));
    } else if (len === 2) {
      allExact1CharAscii = false;
      const a = byteOf(term.charCodeAt(0));
      const b = byteOf(term.charCodeAt(1));
      const hb = Math.imul((a << 8) | b, HASH_MULT) >>> 21;
      const w = hb >>> 5;
      biMap.set(w, (biMap.get(w) ?? 0) | (1 << (hb & 31)));
    } else {
      allExact1CharAscii = false;
      for (let i = 0; i <= len - 3; i++) {
        const a = byteOf(term.charCodeAt(i));
        const b = byteOf(term.charCodeAt(i + 1));
        const c = byteOf(term.charCodeAt(i + 2));
        const ht = Math.imul((a << 16) | (b << 8) | c, HASH_MULT) >>> 20;
        const w = ht >>> 5;
        triMap.set(w, (triMap.get(w) ?? 0) | (1 << (ht & 31)));
      }
    }
  }
  return {
    triW: [...triMap.keys()],
    triM: [...triMap.values()],
    biW: [...biMap.keys()],
    biM: [...biMap.values()],
    chW: [...charMap.keys()],
    chM: [...charMap.values()],
    allExact1CharAscii,
  };
}

export function slotMatchesBloom(
  state: ReviewState,
  slot: number,
  q: BloomQuery,
): boolean {
  if (q.triW.length > 0) {
    const off = slot * TRI_WORDS;
    for (let k = 0; k < q.triW.length; k++) {
      if ((state.triRow[off + q.triW[k]!]! & q.triM[k]!) !== q.triM[k]!) {
        return false;
      }
    }
  }
  if (q.biW.length > 0) {
    const off = slot * BI_WORDS;
    for (let k = 0; k < q.biW.length; k++) {
      if ((state.biRow[off + q.biW[k]!]! & q.biM[k]!) !== q.biM[k]!) {
        return false;
      }
    }
  }
  if (q.chW.length > 0) {
    const off = slot * CHAR_WORDS;
    for (let k = 0; k < q.chW.length; k++) {
      if ((state.charRow[off + q.chW[k]!]! & q.chM[k]!) !== q.chM[k]!) {
        return false;
      }
    }
  }
  return true;
}
