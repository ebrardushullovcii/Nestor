import type { ApplyPickerOptions, ApplyWriteResult } from "@nestor/contracts";

/** Inline picker threshold; larger option lists are filtered/bounded with on-demand access. */
export const LARGE_PICKER_OPTION_LIMIT = 40;
export const PICKER_OPTIONS_CONTEXT_PART_CHARS = 16_000;

export type StoreContextPart = (text: string, pageChars?: number) => string;

export interface ContextPartPointer {
  tool: "read_context_part";
  id: string;
  offset: 0;
}

export interface BoundedOptionListView {
  open: boolean;
  busy: boolean;
  complete: boolean;
  options: string[];
  totalOptionCount?: number | null;
  observedOptionCount?: number;
  truncated?: true;
  query?: string;
  matchCount?: number;
  sampleOptions?: string[];
  fullOptionsContextPart?: ContextPartPointer;
  note?: string;
}

export interface BoundedPickerInspectionView {
  searchable: boolean;
  totalCount: number | null;
  options: string[];
  totalOptionCount?: number | null;
  observedOptionCount?: number;
  truncated?: true;
  query?: string;
  matchCount?: number;
  sampleOptions?: string[];
  fullOptionsContextPart?: ContextPartPointer;
  note?: string;
}

export function normalizePickerOption(value: string): string {
  return value.normalize("NFKC").replace(/\s+/gu, " ").trim().toLowerCase();
}

function bigrams(value: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (let index = 0; index < value.length - 1; index += 1) {
    const gram = value.slice(index, index + 2);
    counts.set(gram, (counts.get(gram) ?? 0) + 1);
  }
  return counts;
}

function diceSimilarity(left: string, right: string): number {
  if (left.length < 2 || right.length < 2) return 0;
  const leftGrams = bigrams(left);
  const rightGrams = bigrams(right);
  let overlap = 0;
  for (const [gram, count] of leftGrams) {
    overlap += Math.min(count, rightGrams.get(gram) ?? 0);
  }
  return (2 * overlap) / (left.length - 1 + (right.length - 1));
}

function bestWordSimilarity(query: string, candidate: string): number {
  let best = diceSimilarity(query, candidate);
  const words = candidate
    .split(/[^a-z0-9]+/u)
    .filter((word) => word.length >= 2);
  for (const word of words) {
    const score = diceSimilarity(query, word);
    if (score > best) best = score;
  }
  return best;
}

function filterLargePickerOptions(
  options: readonly string[],
  rawQuery: string | undefined,
  limit = LARGE_PICKER_OPTION_LIMIT,
): {
  query?: string;
  options: string[];
  matchCount?: number;
  sampleOptions?: string[];
} {
  const trimmedQuery = rawQuery?.trim() ?? "";
  const normalizedQuery = normalizePickerOption(trimmedQuery);
  if (!normalizedQuery) {
    return { options: options.slice(0, limit) };
  }
  const queryTokens = normalizedQuery
    .split(/[^a-z0-9]+/u)
    .filter((token) => token.length >= 2);
  const exactCallingCode = /^\+([1-9]\d{0,2})$/u.exec(normalizedQuery);
  const exactCallingCodePattern = exactCallingCode
    ? new RegExp(
        `(?<![\\p{L}\\p{N}_])\\+${exactCallingCode[1]}(?!\\d)`,
        "u",
      )
    : null;
  const direct: Array<{
    option: string;
    tier: number;
    score: number;
    index: number;
  }> = [];
  const fuzzy: Array<{ option: string; score: number; index: number }> = [];

  for (let index = 0; index < options.length; index += 1) {
    const option = options[index];
    if (!option) continue;
    const norm = normalizePickerOption(option);
    if (!norm) continue;
    if (norm === normalizedQuery) {
      direct.push({ option, tier: 0, score: 1, index });
      continue;
    }
    if (exactCallingCodePattern && exactCallingCodePattern.test(norm)) {
      direct.push({ option, tier: 1, score: 1, index });
      continue;
    }
    if (norm.startsWith(normalizedQuery)) {
      direct.push({
        option,
        tier: exactCallingCodePattern ? 2 : 1,
        score: 1,
        index,
      });
      continue;
    }
    if (norm.includes(normalizedQuery)) {
      direct.push({
        option,
        tier: exactCallingCodePattern ? 3 : 2,
        score: 1,
        index,
      });
      continue;
    }
    if (queryTokens.length > 0) {
      const matchedTokens = queryTokens.filter((token) =>
        norm.includes(token),
      ).length;
      if (matchedTokens > 0) {
        direct.push({
          option,
          tier: exactCallingCodePattern ? 4 : 3,
          score: matchedTokens / queryTokens.length,
          index,
        });
        continue;
      }
    }
    if (normalizedQuery.length >= 3) {
      const similarity = bestWordSimilarity(normalizedQuery, norm);
      if (similarity >= 0.45) {
        fuzzy.push({ option, score: similarity, index });
      }
    }
  }

  direct.sort(
    (left, right) =>
      left.tier - right.tier ||
      right.score - left.score ||
      left.option.length - right.option.length ||
      left.index - right.index,
  );
  const selected = direct.map((entry) => entry.option);
  if (selected.length < 5 && fuzzy.length > 0) {
    fuzzy.sort(
      (left, right) =>
        right.score - left.score ||
        left.option.length - right.option.length ||
        left.index - right.index,
    );
    for (const entry of fuzzy) {
      if (selected.length >= limit) break;
      selected.push(entry.option);
    }
  }
  const totalMatches = direct.length + (direct.length < 5 ? fuzzy.length : 0);
  return {
    query: trimmedQuery,
    options: selected.slice(0, limit),
    matchCount: totalMatches,
    ...(totalMatches === 0 ? { sampleOptions: options.slice(0, 5) } : {}),
  };
}

function storeFullOptionsArchive(
  options: readonly string[],
  metadata: {
    totalOptionCount: number | null;
    complete?: boolean | undefined;
  },
  storeContextPart?: StoreContextPart,
): ContextPartPointer | undefined {
  if (!storeContextPart) return undefined;
  const id = storeContextPart(
    JSON.stringify({
      ...(metadata.complete !== undefined
        ? { complete: metadata.complete }
        : {}),
      totalOptionCount: metadata.totalOptionCount,
      observedOptionCount: options.length,
      options,
    }),
    PICKER_OPTIONS_CONTEXT_PART_CHARS,
  );
  return { tool: "read_context_part", id, offset: 0 };
}

function truncationNote(
  totalOptionCount: number | null,
  observedOptionCount: number,
  shownCount: number,
  hasArchive: boolean,
): string {
  const archiveHint = hasArchive
    ? " or read_context_part with fullOptionsContextPart"
    : "";
  if (totalOptionCount === null) {
    return `Showing ${shownCount} of ${observedOptionCount} observed options (total unknown; list may be incomplete). Pass query to inspect_pickers, type/select a search term${archiveHint} to inspect more options.`;
  }
  return `Showing ${shownCount} of ${totalOptionCount} options. Pass query to inspect_pickers, type/select a search term${archiveHint} to inspect more options.`;
}

export interface BoundedPickerOptionsInput {
  query?: string | undefined;
  storeContextPart?: StoreContextPart | undefined;
}

export function formatBoundedOptionList(
  optionList: NonNullable<ApplyWriteResult["optionList"]>,
  options?: BoundedPickerOptionsInput,
): BoundedOptionListView {
  if (optionList.options.length <= LARGE_PICKER_OPTION_LIMIT) {
    return optionList.complete
      ? optionList
      : {
          ...optionList,
          totalOptionCount: null,
          observedOptionCount: optionList.options.length,
        };
  }
  const totalOptionCount = optionList.complete
    ? optionList.options.length
    : null;
  const filtered = filterLargePickerOptions(optionList.options, options?.query);
  const fullOptionsContextPart = storeFullOptionsArchive(
    optionList.options,
    { totalOptionCount, complete: optionList.complete },
    options?.storeContextPart,
  );
  return {
    open: optionList.open,
    busy: optionList.busy,
    complete: optionList.complete,
    totalOptionCount,
    observedOptionCount: optionList.options.length,
    truncated: true,
    ...(filtered.query ? { query: filtered.query } : {}),
    ...(filtered.matchCount !== undefined
      ? { matchCount: filtered.matchCount }
      : {}),
    options: filtered.options,
    ...(filtered.sampleOptions
      ? { sampleOptions: filtered.sampleOptions }
      : {}),
    ...(fullOptionsContextPart ? { fullOptionsContextPart } : {}),
    note: truncationNote(
      totalOptionCount,
      optionList.options.length,
      filtered.options.length,
      fullOptionsContextPart !== undefined,
    ),
  };
}

export function formatBoundedPickerInspection(
  inspected: ApplyPickerOptions,
  options?: BoundedPickerOptionsInput,
): BoundedPickerInspectionView {
  if (inspected.options.length <= LARGE_PICKER_OPTION_LIMIT) {
    return inspected;
  }
  const knownTotal = inspected.totalCount;
  const filtered = filterLargePickerOptions(inspected.options, options?.query);
  const fullOptionsContextPart = storeFullOptionsArchive(
    inspected.options,
    { totalOptionCount: knownTotal },
    options?.storeContextPart,
  );
  return {
    searchable: inspected.searchable,
    totalCount: knownTotal,
    totalOptionCount: knownTotal,
    observedOptionCount: inspected.options.length,
    truncated: true,
    ...(filtered.query ? { query: filtered.query } : {}),
    ...(filtered.matchCount !== undefined
      ? { matchCount: filtered.matchCount }
      : {}),
    options: filtered.options,
    ...(filtered.sampleOptions
      ? { sampleOptions: filtered.sampleOptions }
      : {}),
    ...(fullOptionsContextPart ? { fullOptionsContextPart } : {}),
    note: truncationNote(
      knownTotal,
      inspected.options.length,
      filtered.options.length,
      fullOptionsContextPart !== undefined,
    ),
  };
}

export function formatBoundedOfferedOptions(
  offeredOptions: readonly string[],
  options?: BoundedPickerOptionsInput,
): string | null {
  if (!offeredOptions.length) return null;
  if (offeredOptions.length <= LARGE_PICKER_OPTION_LIMIT) {
    return JSON.stringify(offeredOptions);
  }
  const filtered = filterLargePickerOptions(offeredOptions, options?.query);
  const fullOptionsContextPart = storeFullOptionsArchive(
    offeredOptions,
    { totalOptionCount: offeredOptions.length },
    options?.storeContextPart,
  );
  return JSON.stringify({
    totalOptionCount: offeredOptions.length,
    observedOptionCount: offeredOptions.length,
    truncated: true,
    ...(filtered.query ? { query: filtered.query } : {}),
    ...(filtered.matchCount !== undefined
      ? { matchCount: filtered.matchCount }
      : {}),
    options: filtered.options,
    ...(filtered.sampleOptions
      ? { sampleOptions: filtered.sampleOptions }
      : {}),
    ...(fullOptionsContextPart ? { fullOptionsContextPart } : {}),
    note: truncationNote(
      offeredOptions.length,
      offeredOptions.length,
      filtered.options.length,
      fullOptionsContextPart !== undefined,
    ),
  });
}
