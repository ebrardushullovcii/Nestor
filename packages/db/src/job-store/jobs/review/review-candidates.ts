import type { Statements } from "../../shared/statements";
import {
  type RecentEntry,
  type ReviewState,
  VERIFY_CANDIDATES_SQL,
  SCAN_UNINDEXED_SQL,
} from "./review-index-state";
import {
  type BloomQuery,
  buildBloomQuery,
  slotMatchesBloom,
} from "./review-index-bits";
import { ensureFunctions } from "./review-index-lifecycle";
import { termToExactRegex } from "./review-terms";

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

export function verifyReviewCandidates(input: {
  indexedCandidates: number[];
  bloomQuery: BloomQuery;
  unindexedCandidates: number[];
  superset: RecentEntry | null;
  state: ReviewState;
  terms: string[];
  sql: Statements;
}) {
  const {
    indexedCandidates,
    bloomQuery,
    unindexedCandidates,
    superset,
    state,
    terms,
    sql,
  } = input;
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

  return { matchedIds };
}

export function selectReviewCandidates(
  terms: string[],
  superset: RecentEntry | null,
  state: ReviewState,
) {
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

  return { indexedCandidates, unindexedCandidates, bloomQuery };
}
