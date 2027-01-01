import type { ApplyWriteResult } from "@nestor/contracts";
import type { Locator } from "playwright";
import { shorterPickerSearches } from "../picker-selection-helpers";
import { replaceFieldText } from "../replace-field-text";
import { normalizeOptionLabel } from "./labels";
import {
  collectOffered,
  noteLiveFiltering,
  settleChoice,
  takeRow,
  type ListChoice,
  type SettledPicker,
} from "./selection/list-choice";
import { boundList, openCustomList } from "./list-state/open-list";
import { expandCollapsedBranches } from "./selection/press-row";
import { readList } from "./list-state/read-list";
import { readWholeList } from "./list-state/read-whole-list";
import { missing, uncertain } from "./option-choice-results";
import {
  needsEnterForSearch,
  pressEnterForSearch,
} from "./selection/search-enter";
import { findPickerSearchInput } from "./selection/search-input";
import { IDLE_MS } from "./timing";

const reportRows = (
  choice: ListChoice,
  options: string[],
  complete: boolean,
): void =>
  choice.report(
    { visible: true, loading: false, noResults: false, options },
    complete,
  );

/** Reads the settled list to its end; null when a search may still find more. */
export async function readSettledList(
  choice: ListChoice,
  first: Exclude<SettledPicker, { kind: "found" | "unbound" }>,
): Promise<ApplyWriteResult | null> {
  const { label, wanted, signal, onProgress } = choice;
  const hasSearch = choice.searchInput !== null;
  if (first.kind !== "settled")
    return first.kind === "unsettled" || !hasSearch
      ? uncertain(
          "The option list did not finish loading, so its choices could not be confirmed.",
        )
      : null;
  if (first.state.hasExpandableBranches) {
    await expandCollapsedBranches(first.list, wanted, signal);
  }
  const read = await readWholeList(first.list, wanted, { signal, onProgress });
  reportRows(choice, read.options, !hasSearch && read.complete);
  if (read.found) return takeRow(choice, first.list, read.found);
  collectOffered(choice, read.options);
  if (hasSearch) return null;
  if (!read.complete)
    return uncertain(
      "The option list was too long to read to its end, so its choices could not be confirmed.",
    );
  return read.options.length > 0
    ? missing(label, read.options)
    : uncertain("The list had no selectable choices to confirm.");
}

// Preserve the existing full-list order when clearing exposes all choices.
// Some pickers close when their search is cleared. Reopen to read the
// unfiltered choices before reporting what the site offered.
export async function readClearedList(
  choice: ListChoice,
  searchInput: Locator,
): Promise<{
  outcome: ApplyWriteResult | null;
  /** The rows, only when the whole list was read. */
  completeRows: string[] | null;
}> {
  const { requests, wanted, signal } = choice;
  signal?.throwIfAborted();
  const clearStartedAt = Date.now();
  await replaceFieldText(searchInput, "").catch(() => undefined);
  await openCustomList(choice.scope, choice.locator, choice.before, signal);
  const listed = await settleChoice(
    choice,
    3_000,
    false,
    wanted,
    clearStartedAt,
  );
  if (listed.kind === "found")
    return {
      outcome: await takeRow(choice, listed.list, listed.text),
      completeRows: null,
    };
  if (listed.kind !== "settled") return { outcome: null, completeRows: null };
  if (listed.state.hasExpandableBranches) {
    await expandCollapsedBranches(listed.list, wanted, signal);
  }
  const scanStartedAt = Date.now();
  const whole = await readWholeList(listed.list, wanted, {
    allowRemotePagination: false,
    signal,
    onProgress: choice.onProgress,
  });
  if (whole.found)
    return {
      outcome: await takeRow(choice, listed.list, whole.found),
      completeRows: null,
    };
  const sawRemoteTraffic =
    requests.activity().lastAt >= scanStartedAt || requests.activity().pending;
  // A searchable picker's post-clear scan with remote pagination disabled
  // never proves catalog completeness; keep optionList.complete honest.
  reportRows(choice, whole.options, false);
  return {
    outcome: null,
    completeRows: whole.complete && !sawRemoteTraffic ? whole.options : null,
  };
}

async function readShownSignature(choice: ListChoice): Promise<string | null> {
  const list = await boundList(
    choice.scope,
    choice.locator,
    choice.before,
    true,
  );
  const state = list ? await readList(list) : null;
  return state?.visible && !state.loading
    ? JSON.stringify(state.options)
    : null;
}

async function tryShorterSearch(
  choice: ListChoice,
  searchInput: Locator,
  query: string,
): Promise<ApplyWriteResult | null> {
  const { requests, wanted, signal } = choice;
  const normalizedQuery = normalizeOptionLabel(query);
  signal?.throwIfAborted();
  const signatureBefore = await readShownSignature(choice);
  const startedAt = Date.now();
  await replaceFieldText(searchInput, query);
  let searched = await settleChoice(
    choice,
    1_200,
    true,
    normalizedQuery,
    startedAt,
  );
  noteLiveFiltering(choice, searched, signatureBefore);
  if (
    needsEnterForSearch(
      searched,
      signatureBefore,
      normalizedQuery,
      requests.activity().lastAt >= startedAt,
      choice.pickerFiltersLive,
    ) &&
    (await pressEnterForSearch(searchInput, signal))
  ) {
    searched = await settleChoice(choice, IDLE_MS, true, normalizedQuery);
  }
  if (searched.kind === "found")
    return takeRow(choice, searched.list, searched.text);
  if (searched.kind !== "settled") return null;
  if (searched.state.hasExpandableBranches) {
    await expandCollapsedBranches(searched.list, wanted, signal);
  }
  const read = await readWholeList(searched.list, wanted, {
    signal,
    onProgress: choice.onProgress,
  });
  if (read.found) return takeRow(choice, searched.list, read.found);
  collectOffered(choice, read.options);
  return null;
}

// A spelling variant or dialing-code token can match after the full query
// offers nothing, even when clearing shows a short default list. Try a few
// literal shorter queries before reporting the offered choices.
export async function tryShorterSearches(
  choice: ListChoice,
): Promise<ApplyWriteResult | null> {
  if (
    !choice.searchable &&
    choice.searchInput &&
    (await choice.searchInput.count()) === 0
  ) {
    const list = await boundList(
      choice.scope,
      choice.locator,
      choice.before,
      true,
    );
    choice.searchInput = await findPickerSearchInput(
      choice.locator,
      list,
      choice.openContext,
    );
  }
  const { searchInput } = choice;
  if (choice.offered.size > 0 || !searchInput) return null;
  const queries = shorterPickerSearches(choice.label);
  for (const query of queries) {
    const outcome = await tryShorterSearch(choice, searchInput, query);
    if (outcome) return outcome;
  }
  if (queries.length > 0)
    await replaceFieldText(searchInput, "").catch(() => undefined);
  return null;
}
