import type { DatabaseSync, SQLOutputValue, StatementSync } from "node:sqlite";
import { JOB_FIT_BANDS, type JobFilter } from "@nestor/contracts";
import type { Statements } from "../shared/statements";
import { PREVIOUS_FIT_SCORE } from "../fit/fit-history";

// Literal substrings, even for C++, C#, .NET, quotes and SQL wildcards.
// Inspect decoded explanation strings, never JSON keys or fingerprints.
function explanationMatch(column: string) {
  return `EXISTS (SELECT 1 FROM json_tree(${column}) f
    WHERE f.type='text' AND (f.key IN ('summary','short','explanation')
      OR f.path IN ('$.reasons','$.gaps'))
      AND f.atom LIKE term.value ESCAPE '\\')`;
}

const matches = `SELECT j.id FROM jobs j JOIN job_details d ON d.job_id=j.id
  WHERE j.stage='found' AND NOT EXISTS (
    SELECT 1 FROM json_each(?) term WHERE NOT (
      j.title LIKE term.value ESCAPE '\\' OR j.company LIKE term.value ESCAPE '\\'
      OR j.location LIKE term.value ESCAPE '\\' OR d.description LIKE term.value ESCAPE '\\'
      OR ${explanationMatch("d.fit_json")}
      OR EXISTS (SELECT 1 FROM job_fit_history h WHERE h.job_id=j.id AND (
        ${explanationMatch("h.before_json")} OR ${explanationMatch("h.after_json")}))
    )
  )`;

function patterns(text: string) {
  return JSON.stringify(
    text
      .trim()
      .split(/\s+/u)
      .map((word) => `%${word.replace(/[\\%_]/gu, "\\$&")}%`),
  );
}

// Per-job compact Bloom signature sizes (800 bytes/job; zero descriptions held in JS).
// - charRow: 256 bits (0..127 exact ASCII lowercase, 128..255 hashed non-ASCII)
// - biRow:   2048 bits (hashed 2-grams)
// - triRow:  4096 bits (hashed 3-grams)
const CHAR_WORDS = 8;
const BI_WORDS = 64;
const TRI_WORDS = 128;
const INITIAL_CAPACITY = 256;
const MAX_INDEXED_JOBS = 50_000;
const SYNC_INDEX_LIMIT = 250;
const WARM_SLICE_ROWS = 360;
const WARM_YIELD_MS = 1;
const REBUILD_DIRTY_THRESHOLD = 512;
const RECENT_CACHE_LIMIT = 8;
const HASH_MULT = 0x9e3779b1;

const MATCH_NONE = Symbol("reviewMatchNone");
const MATCH_ALL_FOUND = Symbol("reviewMatchAllFound");
type MatchPayload = string | typeof MATCH_NONE | typeof MATCH_ALL_FOUND;

interface RecentEntry {
  key: string;
  termsLower: string[];
  ids: number[];
  version: number;
}

interface ReviewState {
  db: DatabaseSync;
  sql: Statements;
  trackingReady: boolean;
  functionsReady: boolean;
  dataVersion: number;
  schemaVersion: number;
  indexVersion: number;
  // Compact dense slot storage for indexed `stage = 'found'` jobs.
  capacity: number;
  count: number;
  jobToSlot: Map<number, number>;
  slotToJob: Float64Array;
  charRow: Uint32Array;
  biRow: Uint32Array;
  triRow: Uint32Array;
  // High-water mark of sequential PK warm-up; jobs with id <= builtThroughId
  // (or all found jobs when buildDone) are represented in jobToSlot.
  builtThroughId: number;
  buildDone: boolean;
  warmTimer: ReturnType<typeof setTimeout> | null;
  // Connection-private statements on temp._review_dirty.
  readDirtyStmt: StatementSync | null;
  clearDirtyStmt: StatementSync | null;
  // Synchronous single-query state for registered SQLite UDFs.
  activeRegexes: RegExp[] | null;
  pendingIndices: number[];
  // Cached match results for current indexVersion.
  last: { key: string; version: number; payload: MatchPayload } | undefined;
  recent: RecentEntry[];
}

const caches = new WeakMap<Statements, ReviewState>();
const matchIds = Symbol("savedJobMatches");

const TEMP_TRACKING_DDL = `
CREATE TEMP TABLE IF NOT EXISTS _review_dirty (job_id INTEGER PRIMARY KEY);
CREATE TEMP TRIGGER IF NOT EXISTS _review_jobs_ins AFTER INSERT ON main.jobs
WHEN NEW.stage = 'found' BEGIN
  INSERT OR IGNORE INTO temp._review_dirty(job_id) VALUES (NEW.id);
END;
CREATE TEMP TRIGGER IF NOT EXISTS _review_jobs_del AFTER DELETE ON main.jobs
WHEN OLD.stage = 'found' BEGIN
  INSERT OR IGNORE INTO temp._review_dirty(job_id) VALUES (OLD.id);
END;
CREATE TEMP TRIGGER IF NOT EXISTS _review_jobs_upd
AFTER UPDATE OF id, stage, title, company, location ON main.jobs
WHEN OLD.stage = 'found' OR NEW.stage = 'found' BEGIN
  INSERT OR IGNORE INTO temp._review_dirty(job_id) VALUES (OLD.id);
  INSERT OR IGNORE INTO temp._review_dirty(job_id) VALUES (NEW.id);
END;
CREATE TEMP TRIGGER IF NOT EXISTS _review_details_ins AFTER INSERT ON main.job_details
WHEN EXISTS (SELECT 1 FROM main.jobs WHERE id = NEW.job_id AND stage = 'found') BEGIN
  INSERT OR IGNORE INTO temp._review_dirty(job_id) VALUES (NEW.job_id);
END;
CREATE TEMP TRIGGER IF NOT EXISTS _review_details_del AFTER DELETE ON main.job_details BEGIN
  INSERT OR IGNORE INTO temp._review_dirty(job_id) VALUES (OLD.job_id);
END;
CREATE TEMP TRIGGER IF NOT EXISTS _review_details_upd
AFTER UPDATE OF job_id, description, fit_json ON main.job_details
WHEN (OLD.job_id <> NEW.job_id OR OLD.description IS NOT NEW.description OR OLD.fit_json IS NOT NEW.fit_json)
  AND (EXISTS (SELECT 1 FROM main.jobs WHERE id = NEW.job_id AND stage = 'found')
    OR EXISTS (SELECT 1 FROM main.jobs WHERE id = OLD.job_id AND stage = 'found')) BEGIN
  INSERT OR IGNORE INTO temp._review_dirty(job_id) VALUES (OLD.job_id);
  INSERT OR IGNORE INTO temp._review_dirty(job_id) VALUES (NEW.job_id);
END;
CREATE TEMP TRIGGER IF NOT EXISTS _review_history_ins AFTER INSERT ON main.job_fit_history
WHEN EXISTS (SELECT 1 FROM main.jobs WHERE id = NEW.job_id AND stage = 'found') BEGIN
  INSERT OR IGNORE INTO temp._review_dirty(job_id) VALUES (NEW.job_id);
END;
CREATE TEMP TRIGGER IF NOT EXISTS _review_history_del AFTER DELETE ON main.job_fit_history BEGIN
  INSERT OR IGNORE INTO temp._review_dirty(job_id) VALUES (OLD.job_id);
END;
CREATE TEMP TRIGGER IF NOT EXISTS _review_history_upd
AFTER UPDATE OF job_id, before_json, after_json ON main.job_fit_history
WHEN (OLD.job_id <> NEW.job_id OR OLD.before_json IS NOT NEW.before_json OR OLD.after_json IS NOT NEW.after_json)
  AND (EXISTS (SELECT 1 FROM main.jobs WHERE id = NEW.job_id AND stage = 'found')
    OR EXISTS (SELECT 1 FROM main.jobs WHERE id = OLD.job_id AND stage = 'found')) BEGIN
  INSERT OR IGNORE INTO temp._review_dirty(job_id) VALUES (OLD.job_id);
  INSERT OR IGNORE INTO temp._review_dirty(job_id) VALUES (NEW.job_id);
END;
`;

const DROP_TEMP_TRIGGERS_DDL = `
DROP TRIGGER IF EXISTS temp._review_jobs_ins;
DROP TRIGGER IF EXISTS temp._review_jobs_del;
DROP TRIGGER IF EXISTS temp._review_jobs_upd;
DROP TRIGGER IF EXISTS temp._review_details_ins;
DROP TRIGGER IF EXISTS temp._review_details_del;
DROP TRIGGER IF EXISTS temp._review_details_upd;
DROP TRIGGER IF EXISTS temp._review_history_ins;
DROP TRIGGER IF EXISTS temp._review_history_del;
DROP TRIGGER IF EXISTS temp._review_history_upd;
`;

const VERIFY_CANDIDATES_SQL = `SELECT json_group_array(id) AS ids FROM (
  SELECT j.id FROM json_each(?) c
  CROSS JOIN jobs j ON j.id = c.value
  WHERE +j.stage = 'found' AND CASE
    WHEN _review_match_meta(j.title, j.company, j.location) = 1
      THEN EXISTS (SELECT 1 FROM job_details d WHERE d.job_id = j.id)
    ELSE EXISTS (
      SELECT 1 FROM job_details d WHERE d.job_id = j.id
      AND CASE
        WHEN _review_match_detail(d.description, d.fit_json) = 1 THEN 1
        WHEN EXISTS (SELECT 1 FROM job_fit_history h WHERE h.job_id = j.id)
          THEN _review_match_history((
            SELECT json_group_array(json_array(h.before_json, h.after_json))
            FROM job_fit_history h WHERE h.job_id = j.id
          ))
        ELSE 0
      END = 1
    )
  END = 1
)`;

const SCAN_UNINDEXED_SQL = `SELECT json_group_array(id) AS ids FROM (
  SELECT j.id FROM jobs j
  WHERE j.id > ? AND +j.stage = 'found' AND CASE
    WHEN _review_match_meta(j.title, j.company, j.location) = 1
      THEN EXISTS (SELECT 1 FROM job_details d WHERE d.job_id = j.id)
    ELSE EXISTS (
      SELECT 1 FROM job_details d WHERE d.job_id = j.id
      AND CASE
        WHEN _review_match_detail(d.description, d.fit_json) = 1 THEN 1
        WHEN EXISTS (SELECT 1 FROM job_fit_history h WHERE h.job_id = j.id)
          THEN _review_match_history((
            SELECT json_group_array(json_array(h.before_json, h.after_json))
            FROM job_fit_history h WHERE h.job_id = j.id
          ))
        ELSE 0
      END = 1
    )
  END = 1
)`;

const SLICE_FOUND_SQL = `SELECT j.id, j.title, j.company, j.location, d.description, d.fit_json
  FROM jobs j CROSS JOIN job_details d ON d.job_id = j.id
  WHERE j.id > ? AND +j.stage = 'found'
  ORDER BY j.id
  LIMIT ?`;

const HISTORY_RANGE_SQL = `SELECT job_id, before_json, after_json
  FROM job_fit_history
  WHERE job_id >= ? AND job_id <= ?`;

const READ_DIRTY_JOBS_SQL = `SELECT j.id, j.title, j.company, j.location, d.description, d.fit_json
  FROM json_each(?) c
  CROSS JOIN jobs j ON j.id = c.value
  CROSS JOIN job_details d ON d.job_id = j.id
  WHERE +j.stage = 'found'`;

const READ_DIRTY_HISTORY_SQL = `SELECT job_id, before_json, after_json
  FROM job_fit_history
  WHERE job_id IN (SELECT value FROM json_each(?))`;

const VERSIONS_SQL = `SELECT
  (SELECT data_version FROM pragma_data_version) AS dataVersion,
  (SELECT schema_version FROM pragma_schema_version) AS schemaVersion`;

const FOUND_STAGE_COUNT_SQL = `SELECT n FROM job_stage_counts WHERE stage = 'found'`;

type IndexRow = {
  id: number;
  title: string;
  company: string;
  location: string;
  description: string;
  fit_json: string | null;
};

type HistoryRow = {
  job_id: number;
  before_json: string;
  after_json: string;
};

function asciiLower(text: string): string {
  return text.replace(/[A-Z]+/g, (part) => part.toLowerCase());
}

function parseTerms(text: string): {
  terms: string[];
  termsLower: string[];
  key: string;
} {
  const raw = text.trim().split(/\s+/u);
  const seen = new Set<string>();
  const terms: string[] = [];
  const termsLower: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    const term = raw[i]!;
    if (!term) continue;
    const lowered = asciiLower(term);
    if (seen.has(lowered)) continue;
    seen.add(lowered);
    terms.push(term);
    termsLower.push(lowered);
  }
  const key = JSON.stringify([...termsLower].sort());
  return { terms, termsLower, key };
}

/**
 * Compiles a literal substring matcher with exact SQLite LIKE case semantics:
 * ASCII A-Z folds to a-z; all non-ASCII code units and regex metacharacters
 * match literally.
 */
function termToExactRegex(term: string): RegExp {
  let pattern = "";
  for (let i = 0; i < term.length; i++) {
    const ch = term[i]!;
    const code = term.charCodeAt(i);
    if (code >= 65 && code <= 90) {
      pattern += `[${ch}${String.fromCharCode(code + 32)}]`;
    } else if (code >= 97 && code <= 122) {
      pattern += `[${String.fromCharCode(code - 32)}${ch}]`;
    } else if (/[.*+?^${}()|[\]\\]/.test(ch)) {
      pattern += `\\${ch}`;
    } else {
      pattern += ch;
    }
  }
  return new RegExp(pattern);
}

/**
 * Extracts decoded text values matching `explanationMatch`:
 * `f.type='text' AND (f.key IN ('summary','short','explanation') OR f.path IN ('$.reasons','$.gaps'))`.
 */
function extractFitTexts(jsonStr: string | null, out: string[]): void {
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

function ensureCapacity(state: ReviewState, needed: number): void {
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

function indexJobRow(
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

function removeJobSlot(state: ReviewState, jobId: number): void {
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

function cancelWarmup(state: ReviewState): void {
  if (state.warmTimer !== null) {
    clearTimeout(state.warmTimer);
    state.warmTimer = null;
  }
}

function resetIndex(state: ReviewState, releaseBuffers = false): void {
  cancelWarmup(state);
  state.jobToSlot.clear();
  state.count = 0;
  state.builtThroughId = 0;
  state.buildDone = false;
  state.last = undefined;
  state.recent = [];
  state.indexVersion++;
  if (releaseBuffers) {
    state.capacity = 0;
    state.slotToJob = new Float64Array(0);
    state.charRow = new Uint32Array(0);
    state.biRow = new Uint32Array(0);
    state.triRow = new Uint32Array(0);
  }
}

function readVersions(state: ReviewState): {
  dataVersion: number;
  schemaVersion: number;
} {
  return state.sql(VERSIONS_SQL).get() as {
    dataVersion: number;
    schemaVersion: number;
  };
}

function readFoundCount(sql: Statements): number {
  const row = sql(FOUND_STAGE_COUNT_SQL).get() as { n: number } | undefined;
  return row ? row.n : 0;
}

function ensureTracking(state: ReviewState): void {
  if (state.trackingReady) return;
  state.db.exec(TEMP_TRACKING_DDL);
  state.readDirtyStmt = state.db.prepare(
    "SELECT job_id FROM temp._review_dirty",
  );
  state.clearDirtyStmt = state.db.prepare("DELETE FROM temp._review_dirty");
  state.clearDirtyStmt.run();
  const versions = readVersions(state);
  state.dataVersion = versions.dataVersion;
  state.schemaVersion = versions.schemaVersion;
  state.trackingReady = true;
}

function ensureFunctions(state: ReviewState): void {
  if (state.functionsReady) return;
  const asStr = (value: SQLOutputValue): string =>
    typeof value === "string" ? value : "";
  const asNullableStr = (value: SQLOutputValue): string | null =>
    typeof value === "string" ? value : null;

  state.db.function(
    "_review_match_meta",
    { deterministic: false },
    (
      titleVal: SQLOutputValue,
      companyVal: SQLOutputValue,
      locationVal: SQLOutputValue,
    ) => {
      const regs = state.activeRegexes;
      if (!regs) return 0;
      const title = asStr(titleVal);
      const company = asStr(companyVal);
      const location = asStr(locationVal);
      let unmatched: number[] | null = null;
      for (let i = 0; i < regs.length; i++) {
        const re = regs[i]!;
        if (re.test(title) || re.test(company) || re.test(location)) continue;
        if (!unmatched) unmatched = [i];
        else unmatched.push(i);
      }
      if (!unmatched) return 1;
      state.pendingIndices = unmatched;
      return 0;
    },
  );

  state.db.function(
    "_review_match_detail",
    { deterministic: false },
    (descVal: SQLOutputValue, fitVal: SQLOutputValue) => {
      const regs = state.activeRegexes;
      const remaining = state.pendingIndices;
      if (!regs || remaining.length === 0) return 1;
      const desc = asStr(descVal);
      let write = 0;
      for (let u = 0; u < remaining.length; u++) {
        const idx = remaining[u]!;
        if (!regs[idx]!.test(desc)) remaining[write++] = idx;
      }
      remaining.length = write;
      if (write === 0) return 1;
      const fitJson = asNullableStr(fitVal);
      if (fitJson) {
        const texts: string[] = [];
        extractFitTexts(fitJson, texts);
        if (texts.length > 0) {
          let write2 = 0;
          for (let u = 0; u < remaining.length; u++) {
            const idx = remaining[u]!;
            const re = regs[idx]!;
            let hit = false;
            for (let t = 0; t < texts.length; t++) {
              if (re.test(texts[t]!)) {
                hit = true;
                break;
              }
            }
            if (!hit) remaining[write2++] = idx;
          }
          remaining.length = write2;
          if (write2 === 0) return 1;
        }
      }
      return 0;
    },
  );

  state.db.function(
    "_review_match_history",
    { deterministic: false },
    (pairsVal: SQLOutputValue) => {
      const regs = state.activeRegexes;
      const remaining = state.pendingIndices;
      const pairsJson = asNullableStr(pairsVal);
      if (!regs || remaining.length === 0 || !pairsJson) return 0;
      let pairs: unknown;
      try {
        pairs = JSON.parse(pairsJson);
      } catch {
        return 0;
      }
      if (!Array.isArray(pairs)) return 0;
      let remLen = remaining.length;
      const texts: string[] = [];
      for (let p = 0; p < pairs.length && remLen > 0; p++) {
        const pair: unknown = pairs[p];
        if (!Array.isArray(pair)) continue;
        texts.length = 0;
        extractFitTexts(typeof pair[0] === "string" ? pair[0] : null, texts);
        extractFitTexts(typeof pair[1] === "string" ? pair[1] : null, texts);
        if (texts.length === 0) continue;
        let write = 0;
        for (let u = 0; u < remLen; u++) {
          const idx = remaining[u]!;
          const re = regs[idx]!;
          let hit = false;
          for (let t = 0; t < texts.length; t++) {
            if (re.test(texts[t]!)) {
              hit = true;
              break;
            }
          }
          if (!hit) remaining[write++] = idx;
        }
        remLen = write;
      }
      return remLen === 0 ? 1 : 0;
    },
  );

  state.functionsReady = true;
}

function buildHistoryMap(
  rows: readonly HistoryRow[],
): Map<number, string[]> | null {
  if (rows.length === 0) return null;
  const map = new Map<number, string[]>();
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    let texts = map.get(row.job_id);
    if (!texts) {
      texts = [];
      map.set(row.job_id, texts);
    }
    extractFitTexts(row.before_json, texts);
    extractFitTexts(row.after_json, texts);
  }
  return map;
}

function syncState(state: ReviewState): void {
  ensureTracking(state);
  const versions = readVersions(state);
  if (versions.schemaVersion !== state.schemaVersion) {
    resetIndex(state);
    state.db.exec(TEMP_TRACKING_DDL);
    state.readDirtyStmt = state.db.prepare(
      "SELECT job_id FROM temp._review_dirty",
    );
    state.clearDirtyStmt = state.db.prepare("DELETE FROM temp._review_dirty");
    state.clearDirtyStmt.run();
    const refreshed = readVersions(state);
    state.dataVersion = refreshed.dataVersion;
    state.schemaVersion = refreshed.schemaVersion;
    return;
  }
  if (versions.dataVersion !== state.dataVersion) {
    resetIndex(state);
    state.clearDirtyStmt!.run();
    state.dataVersion = versions.dataVersion;
    return;
  }
  const dirtyRows = state.readDirtyStmt!.all() as { job_id: number }[];
  if (dirtyRows.length === 0) return;

  state.clearDirtyStmt!.run();
  state.last = undefined;
  state.recent = [];
  state.indexVersion++;

  if (dirtyRows.length > REBUILD_DIRTY_THRESHOLD) {
    resetIndex(state);
    return;
  }

  const relevantIds: number[] = [];
  for (let i = 0; i < dirtyRows.length; i++) {
    const id = dirtyRows[i]!.job_id;
    if (
      state.buildDone ||
      id <= state.builtThroughId ||
      state.jobToSlot.has(id)
    ) {
      relevantIds.push(id);
    }
  }
  if (relevantIds.length === 0) return;

  const idsJson = JSON.stringify(relevantIds);
  const currentRows = state.sql(READ_DIRTY_JOBS_SQL).all(idsJson) as IndexRow[];
  const foundSet = new Set<number>();
  const histRows =
    currentRows.length > 0
      ? (state.sql(READ_DIRTY_HISTORY_SQL).all(idsJson) as HistoryRow[])
      : [];
  const histMap = buildHistoryMap(histRows);
  const tmpFit: string[] = [];

  for (let i = 0; i < currentRows.length; i++) {
    const row = currentRows[i]!;
    foundSet.add(row.id);
    if (
      state.count < MAX_INDEXED_JOBS ||
      state.jobToSlot.has(row.id) ||
      row.id <= state.builtThroughId
    ) {
      indexJobRow(state, row, histMap?.get(row.id), tmpFit);
      if (state.buildDone && row.id > state.builtThroughId) {
        state.builtThroughId = row.id;
      }
    } else if (state.buildDone) {
      // Overflow past MAX_INDEXED_JOBS: leave rows above builtThroughId for exact UDF scan.
      state.buildDone = false;
    }
  }
  for (let i = 0; i < relevantIds.length; i++) {
    const id = relevantIds[i]!;
    if (!foundSet.has(id)) removeJobSlot(state, id);
  }
}

function indexNextSlice(state: ReviewState, limit: number): boolean {
  if (state.buildDone || state.count >= MAX_INDEXED_JOBS) {
    cancelWarmup(state);
    return false;
  }
  const remaining = MAX_INDEXED_JOBS - state.count;
  const take = Math.min(limit, remaining);
  const rows = state
    .sql(SLICE_FOUND_SQL)
    .all(state.builtThroughId, take) as IndexRow[];
  if (rows.length === 0) {
    state.buildDone = true;
    cancelWarmup(state);
    return false;
  }
  const minId = rows[0]!.id;
  const maxId = rows[rows.length - 1]!.id;
  const histRows = state
    .sql(HISTORY_RANGE_SQL)
    .all(minId, maxId) as HistoryRow[];
  const histMap = buildHistoryMap(histRows);
  const tmpFit: string[] = [];

  ensureCapacity(state, state.count + rows.length);
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    indexJobRow(state, row, histMap?.get(row.id), tmpFit);
  }
  state.builtThroughId = maxId;

  if (rows.length < take) {
    state.buildDone = true;
    cancelWarmup(state);
    return false;
  }
  if (state.count >= MAX_INDEXED_JOBS) {
    cancelWarmup(state);
    return false;
  }
  return true;
}

function scheduleWarmup(state: ReviewState): void {
  if (
    state.buildDone ||
    state.warmTimer !== null ||
    state.count >= MAX_INDEXED_JOBS ||
    !state.db.isOpen
  ) {
    return;
  }
  const step = () => {
    state.warmTimer = null;
    if (!state.db.isOpen) {
      resetIndex(state, true);
      return;
    }
    if (state.db.isTransaction) {
      scheduleWarmup(state);
      return;
    }
    try {
      syncState(state);
      if (indexNextSlice(state, WARM_SLICE_ROWS)) {
        scheduleWarmup(state);
      }
    } catch {
      cancelWarmup(state);
    }
  };
  const timer = setTimeout(step, WARM_YIELD_MS);
  timer.unref?.();
  state.warmTimer = timer;
}

interface BloomQuery {
  triW: number[];
  triM: number[];
  biW: number[];
  biM: number[];
  chW: number[];
  chM: number[];
  allExact1CharAscii: boolean;
}

function buildBloomQuery(terms: readonly string[]): BloomQuery {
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

function slotMatchesBloom(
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

function isSupersetQuery(
  prevTermsLower: readonly string[],
  curTermsLower: readonly string[],
): boolean {
  for (let i = 0; i < prevTermsLower.length; i++) {
    const prev = prevTermsLower[i]!;
    let covered = false;
    for (let j = 0; j < curTermsLower.length; j++) {
      if (curTermsLower[j]!.includes(prev)) {
        covered = true;
        break;
      }
    }
    if (!covered) return false;
  }
  return true;
}

function findSmallestSuperset(
  state: ReviewState,
  curTermsLower: readonly string[],
): RecentEntry | null {
  let best: RecentEntry | null = null;
  for (let i = 0; i < state.recent.length; i++) {
    const entry = state.recent[i]!;
    if (entry.version !== state.indexVersion) continue;
    if (!isSupersetQuery(entry.termsLower, curTermsLower)) continue;
    if (!best || entry.ids.length < best.ids.length) {
      best = entry;
      if (best.ids.length === 0) break;
    }
  }
  return best;
}

function recordRecent(
  state: ReviewState,
  key: string,
  termsLower: string[],
  ids: number[],
): void {
  const existingIdx = state.recent.findIndex((entry) => entry.key === key);
  if (existingIdx !== -1) state.recent.splice(existingIdx, 1);
  state.recent.push({ key, termsLower, ids, version: state.indexVersion });
  if (state.recent.length > RECENT_CACHE_LIMIT) state.recent.shift();
}

function runWithRegexes<T>(
  state: ReviewState,
  regexes: RegExp[],
  fn: () => T,
): T {
  ensureFunctions(state);
  state.activeRegexes = regexes;
  state.pendingIndices = [];
  try {
    return fn();
  } finally {
    state.activeRegexes = null;
    state.pendingIndices = [];
  }
}

export function registerReviewCache(sql: Statements, db: DatabaseSync): void {
  caches.set(sql, {
    db,
    sql,
    trackingReady: false,
    functionsReady: false,
    dataVersion: -1,
    schemaVersion: -1,
    indexVersion: 0,
    capacity: 0,
    count: 0,
    jobToSlot: new Map(),
    slotToJob: new Float64Array(0),
    charRow: new Uint32Array(0),
    biRow: new Uint32Array(0),
    triRow: new Uint32Array(0),
    builtThroughId: 0,
    buildDone: false,
    warmTimer: null,
    readDirtyStmt: null,
    clearDirtyStmt: null,
    activeRegexes: null,
    pendingIndices: [],
    last: undefined,
    recent: [],
  });
}

export function releaseReviewCache(sql: Statements): void {
  const state = caches.get(sql);
  if (!state) return;
  resetIndex(state, true);
  if (state.trackingReady && state.db.isOpen && !state.db.isTransaction) {
    try {
      state.db.exec(DROP_TEMP_TRIGGERS_DDL);
      state.db.exec("DELETE FROM temp._review_dirty");
    } catch {
      // Connection closing or temp table already gone.
    }
    state.readDirtyStmt = null;
    state.clearDirtyStmt = null;
    state.trackingReady = false;
  }
}

export function prepareReview<T extends JobFilter>(
  sql: Statements,
  filter: T,
): T {
  if (!filter.review || filter.stage !== "found") return filter;
  const state = caches.get(sql);
  // Never create triggers, drain dirty rows or publish matches from an
  // uncommitted transaction, including a nested savepoint.
  if (!state || !state.db.isOpen || state.db.isTransaction) return filter;

  if (!filter.text.trim()) {
    // Entering Review saved jobs: warm the compact signature index gently in
    // small non-blocking slices so the first typed search is already fast.
    if (
      !state.buildDone &&
      state.warmTimer === null &&
      state.count < MAX_INDEXED_JOBS &&
      readFoundCount(sql) > SYNC_INDEX_LIMIT
    ) {
      ensureTracking(state);
      scheduleWarmup(state);
    }
    return filter;
  }

  syncState(state);

  // Small workspaces finish indexing synchronously (<4ms) with zero timers.
  if (
    !state.buildDone &&
    state.builtThroughId === 0 &&
    readFoundCount(sql) <= SYNC_INDEX_LIMIT
  ) {
    indexNextSlice(state, SYNC_INDEX_LIMIT + 1);
  }

  const { terms, termsLower, key } = parseTerms(filter.text);
  if (terms.length === 0) return filter;

  if (state.last?.key === key && state.last.version === state.indexVersion) {
    return { ...filter, [matchIds]: state.last.payload };
  }
  const recentExact = state.recent.find(
    (entry) => entry.key === key && entry.version === state.indexVersion,
  );
  if (recentExact) {
    const payload: MatchPayload =
      recentExact.ids.length === 0
        ? MATCH_NONE
        : JSON.stringify(recentExact.ids);
    state.last = { key, version: state.indexVersion, payload };
    return { ...filter, [matchIds]: payload };
  }

  const superset = findSmallestSuperset(state, termsLower);
  if (superset && superset.ids.length === 0) {
    state.last = { key, version: state.indexVersion, payload: MATCH_NONE };
    recordRecent(state, key, termsLower, []);
    return { ...filter, [matchIds]: MATCH_NONE };
  }

  const bloomQuery = buildBloomQuery(terms);
  const indexedCandidates: number[] = [];
  const unindexedCandidates: number[] = [];

  if (superset) {
    for (let i = 0; i < superset.ids.length; i++) {
      const id = superset.ids[i]!;
      if (state.buildDone || id <= state.builtThroughId) {
        const slot = state.jobToSlot.get(id);
        if (slot !== undefined && slotMatchesBloom(state, slot, bloomQuery)) {
          indexedCandidates.push(id);
        }
      } else {
        unindexedCandidates.push(id);
      }
    }
  } else {
    for (let slot = 0; slot < state.count; slot++) {
      if (slotMatchesBloom(state, slot, bloomQuery)) {
        indexedCandidates.push(state.slotToJob[slot]!);
      }
    }
  }

  let matchedIds: number[];
  const needsRegexes =
    (indexedCandidates.length > 0 && !bloomQuery.allExact1CharAscii) ||
    unindexedCandidates.length > 0 ||
    (!superset && !state.buildDone);

  if (!needsRegexes) {
    matchedIds = indexedCandidates;
  } else {
    const regexes = terms.map(termToExactRegex);
    matchedIds = runWithRegexes(state, regexes, () => {
      let out: number[] = [];
      if (indexedCandidates.length > 0) {
        if (bloomQuery.allExact1CharAscii) {
          out = indexedCandidates;
        } else {
          const verifyList =
            unindexedCandidates.length > 0
              ? indexedCandidates.concat(unindexedCandidates)
              : indexedCandidates;
          const { ids } = sql(VERIFY_CANDIDATES_SQL).get(
            JSON.stringify(verifyList),
          ) as { ids: string };
          out = JSON.parse(ids) as number[];
        }
      } else if (unindexedCandidates.length > 0) {
        const { ids } = sql(VERIFY_CANDIDATES_SQL).get(
          JSON.stringify(unindexedCandidates),
        ) as { ids: string };
        out = JSON.parse(ids) as number[];
      }
      if (
        indexedCandidates.length > 0 &&
        bloomQuery.allExact1CharAscii &&
        unindexedCandidates.length > 0
      ) {
        const { ids } = sql(VERIFY_CANDIDATES_SQL).get(
          JSON.stringify(unindexedCandidates),
        ) as { ids: string };
        const extra = JSON.parse(ids) as number[];
        for (let i = 0; i < extra.length; i++) out.push(extra[i]!);
      }
      if (!superset && !state.buildDone) {
        const { ids } = sql(SCAN_UNINDEXED_SQL).get(state.builtThroughId) as {
          ids: string;
        };
        const extra = JSON.parse(ids) as number[];
        if (out.length === 0) out = extra;
        else for (let i = 0; i < extra.length; i++) out.push(extra[i]!);
      }
      return out;
    });
  }

  if (
    !state.buildDone &&
    state.warmTimer === null &&
    state.count < MAX_INDEXED_JOBS
  ) {
    scheduleWarmup(state);
  }

  let payload: MatchPayload;
  if (matchedIds.length === 0) {
    payload = MATCH_NONE;
    recordRecent(state, key, termsLower, []);
  } else if (
    state.buildDone &&
    matchedIds.length === state.count &&
    state.count === readFoundCount(sql)
  ) {
    payload = MATCH_ALL_FOUND;
  } else {
    payload = JSON.stringify(matchedIds);
    recordRecent(state, key, termsLower, matchedIds);
  }

  state.last = { key, version: state.indexVersion, payload };
  return { ...filter, [matchIds]: payload };
}

export function reviewConditions(
  filter: JobFilter & { [matchIds]?: MatchPayload },
) {
  const clauses: string[] = [];
  const params: string[] = [];
  if (filter.stage !== "found") clauses.push("0");
  if (filter.review === "changes")
    clauses.push(
      "EXISTS (SELECT 1 FROM job_fit_history h WHERE h.job_id=j.id AND h.changed=1)",
    );
  if (filter.review === "new_good")
    clauses.push(
      `j.fit_score >= ${JOB_FIT_BANDS.good} AND ${PREVIOUS_FIT_SCORE} < ${JOB_FIT_BANDS.good}`,
    );
  // Only the latest saved model assessment belongs in this view. An older
  // unresolved question can still be found in history after it is settled.
  if (filter.review === "unconfirmed")
    clauses.push(
      `EXISTS (SELECT 1 FROM job_details d WHERE d.job_id=j.id
        AND json_extract(d.fit_json, '$.limit.kind')='eligibility_unconfirmed')`,
    );
  if (filter.text.trim()) {
    const ids = filter[matchIds];
    if (ids === MATCH_NONE) {
      clauses.push("0");
    } else if (ids !== MATCH_ALL_FOUND) {
      // A filter-wide move or preview can also use the predicate directly.
      clauses.push(
        `j.id IN (${ids ? "SELECT value FROM json_each(?)" : matches})`,
      );
      params.push(ids ?? patterns(filter.text));
    }
  }
  return { clauses, params };
}
