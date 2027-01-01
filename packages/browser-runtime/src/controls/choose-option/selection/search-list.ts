import type { ApplyWriteResult } from "@nestor/contracts";
import type { Locator } from "playwright";
import { replaceFieldText } from "../../replace-field-text";
import { normalizeOptionLabel } from "../labels";
import {
  noteLiveFiltering,
  settleChoice,
  type ListChoice,
  type SettledPicker,
} from "./list-choice";
import { boundList } from "../list-state/open-list";
import {
  readInputValue,
  searchInputHoldsCommittedValue,
} from "../list-state/picker-facts";
import { selectRow } from "./press-row";
import { readList } from "../list-state/read-list";
import { readWholeList } from "../list-state/read-whole-list";
import { needsEnterForSearch, pressEnterForSearch } from "./search-enter";
import { IDLE_MS } from "../timing";

/** Takes the exact row when the open list already shows it. */
export async function takeShownRow(
  choice: ListChoice,
  list: Locator,
  knownValue: string | undefined,
): Promise<{ outcome: ApplyWriteResult | null; rows: string[] | null }> {
  const shown = await readList(list, choice.wanted);
  if (!shown?.visible || shown.loading) return { outcome: null, rows: null };
  choice.report(shown);
  const exact = shown.options.find(
    (option) => normalizeOptionLabel(option) === choice.wanted,
  );
  return {
    rows: shown.options,
    outcome: exact
      ? await selectRow(
          list,
          choice.locator,
          exact,
          choice.signal,
          choice.initialListMark,
          knownValue,
        )
      : null,
  };
}

/** Types the answer into the picker's search box, unless a shown row already is it. */
export async function searchList(
  choice: ListChoice,
  searchInput: Locator,
  openedValue: string | undefined,
): Promise<ApplyWriteResult | null> {
  const { locator, label, wanted, signal } = choice;
  const priorValue =
    searchInput === locator && openedValue !== undefined
      ? openedValue
      : await readInputValue(searchInput);
  const committedBefore = await searchInputHoldsCommittedValue(
    locator,
    searchInput,
    priorValue,
    choice.initialList,
  );
  if (committedBefore && priorValue) {
    choice.priorCommittedValue = { input: searchInput, value: priorValue };
  }
  // Use an exact row the picker already offers before typing a query that
  // might disturb or clear a committed value.
  const list =
    choice.initialList ??
    (await boundList(choice.scope, locator, choice.before, true));
  if (list) {
    const knownValue = searchInput === locator ? priorValue : undefined;
    const shown = await takeShownRow(choice, list, knownValue);
    if (shown.outcome) return shown.outcome;
    if (shown.rows && committedBefore) {
      const scan = await readWholeList(list, wanted, {
        allowRemotePagination: false,
        signal,
        onProgress: choice.onProgress,
      });
      if (scan.found)
        return selectRow(
          list,
          locator,
          scan.found,
          signal,
          choice.initialListMark,
          knownValue,
        );
    }
    if (shown.rows) choice.beforeSearchSignature = JSON.stringify(shown.rows);
  }
  // Replacing identical search text otherwise produces no React change.
  // Clear this element first, without dismissing its list or parent modal.
  choice.searchStartedAt = Date.now();
  choice.mutatedSearchInput = true;
  if (priorValue === label) await replaceFieldText(searchInput, "");
  await replaceFieldText(searchInput, label);
  signal?.throwIfAborted();
  return null;
}

/** Waits for the list to answer the first search, or to finish drawing without one. */
export async function settleFirstList(
  choice: ListChoice,
): Promise<SettledPicker> {
  const { requests, searchInput, searchStartedAt } = choice;
  const first = await settleChoice(
    choice,
    searchInput ? 1_200 : IDLE_MS,
    searchInput !== null,
  );
  noteLiveFiltering(choice, first, choice.beforeSearchSignature);
  // Some searchable prompts (e.g. Enter-to-search hierarchical prompts) do not
  // filter or search until Enter is pressed, leaving the popup unopened, empty,
  // showing "No Items.", or holding unchanged options. Press Enter once when
  // typing alone did not filter and no active option is highlighted.
  if (!searchInput || first.kind === "found") return first;
  if (
    (needsEnterForSearch(
      first,
      choice.beforeSearchSignature,
      choice.wanted,
      requests.activity().lastAt >= searchStartedAt,
      choice.pickerFiltersLive,
    ) &&
      (await pressEnterForSearch(searchInput, choice.signal))) ||
    first.kind === "unsettled" ||
    (first.kind === "unbound" &&
      (requests.activity().pending ||
        requests.activity().lastAt >= searchStartedAt))
  )
    return settleChoice(choice, IDLE_MS, true);
  return first;
}
