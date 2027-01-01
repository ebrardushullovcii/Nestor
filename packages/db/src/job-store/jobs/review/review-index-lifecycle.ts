import type { SQLOutputValue } from "node:sqlite";
import type { Statements } from "../../shared/statements";
import {
  MAX_INDEXED_JOBS,
  WARM_SLICE_ROWS,
  WARM_YIELD_MS,
  REBUILD_DIRTY_THRESHOLD,
  type ReviewState,
  TEMP_TRACKING_DDL,
  SLICE_FOUND_SQL,
  HISTORY_RANGE_SQL,
  READ_DIRTY_JOBS_SQL,
  READ_DIRTY_HISTORY_SQL,
  VERSIONS_SQL,
  FOUND_STAGE_COUNT_SQL,
  type IndexRow,
  type HistoryRow,
} from "./review-index-state";
import {
  extractFitTexts,
  ensureCapacity,
  indexJobRow,
  removeJobSlot,
} from "./review-index-bits";

function cancelWarmup(state: ReviewState): void {
  if (state.warmTimer !== null) {
    clearTimeout(state.warmTimer);
    state.warmTimer = null;
  }
}

export function resetIndex(state: ReviewState, releaseBuffers = false): void {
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

export function readFoundCount(sql: Statements): number {
  const row = sql(FOUND_STAGE_COUNT_SQL).get() as { n: number } | undefined;
  return row ? row.n : 0;
}

export function ensureTracking(state: ReviewState): void {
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

export function ensureFunctions(state: ReviewState): void {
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
          const { write2 } = removeMatchedFitTexts(remaining, regs, texts);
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

export function syncState(state: ReviewState): void {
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

  refreshDirtyIndexEntries(relevantIds, state);
}

export function indexNextSlice(state: ReviewState, limit: number): boolean {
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

export function scheduleWarmup(state: ReviewState): void {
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

function refreshDirtyIndexEntries(relevantIds: number[], state: ReviewState) {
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

function removeMatchedFitTexts(
  remaining: number[],
  regs: RegExp[],
  texts: string[],
) {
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

  return { write2 };
}
