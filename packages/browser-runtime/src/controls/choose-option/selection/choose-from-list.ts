import type { ApplyWriteResult } from "@nestor/contracts";
import { normalizeOptionLabel } from "../labels";
import {
  takeRow,
  type ListChoice,
  type ListChoiceRequest,
} from "./list-choice";
import {
  readClearedList,
  readSettledList,
  tryShorterSearches,
} from "../offered-choices";
import { boundList, openCustomList } from "../list-state/open-list";
import { capturePickerOpenContext } from "../list-state/picker-facts";
import { restoreCommittedValue } from "./restore-choice";
import { missing, uncertain } from "../option-choice-results";
import { findPickerSearchInput } from "./search-input";
import { searchList, settleFirstList, takeShownRow } from "./search-list";

function describeMissingChoice(
  choice: ListChoice,
  completeRows: string[] | null,
  note: string,
): ApplyWriteResult {
  const offered = [...choice.offered.values()];
  if (completeRows && completeRows.length > 0)
    return missing(
      choice.label,
      offered.length > 0
        ? [...new Set([...completeRows, ...offered])]
        : completeRows,
      note,
    );
  return offered.length > 0
    ? missing(choice.label, offered, note)
    : uncertain(
        "The list offered no selectable choices after searching, so its choices could not be confirmed.",
      );
}

async function runListChoice(choice: ListChoice): Promise<ApplyWriteResult> {
  const { scope, locator, before, signal } = choice;
  const opened = await openCustomList(
    scope,
    locator,
    before,
    signal,
    choice.knownClosed,
  );
  signal?.throwIfAborted();
  choice.initialList =
    opened.list ?? (await boundList(scope, locator, before, true));
  choice.initialListMark = opened.listMark;
  const searchInput = choice.searchable
    ? locator
    : await findPickerSearchInput(
        locator,
        choice.initialList,
        choice.openContext,
      );
  choice.searchInput = searchInput;
  let early: ApplyWriteResult | null = null;
  if (searchInput) {
    early = await searchList(choice, searchInput, opened.inputValue);
  } else if (choice.initialList) {
    // For non-searchable listboxes (e.g. button[aria-haspopup="listbox"]),
    // check the just-opened list immediately before waiting for it to settle.
    const shown = await takeShownRow(
      choice,
      choice.initialList,
      opened.inputValue,
    );
    early = shown.outcome;
  }
  if (early) return early;

  const first = await settleFirstList(choice);
  if (first.kind === "found") return takeRow(choice, first.list, first.text);
  if (first.kind === "unbound")
    return uncertain(
      "The picker did not identify its option list, so its choices could not be confirmed.",
    );
  const settled = await readSettledList(choice, first);
  if (settled || !searchInput)
    return (
      settled ?? uncertain("The list had no selectable choices to confirm.")
    );

  // Only a picker with a search box gets here: its other choices may still show.
  const cleared = await readClearedList(choice, searchInput);
  if (cleared.outcome) return cleared.outcome;
  const shorter = await tryShorterSearches(choice);
  if (shorter) return shorter;
  // The list's own search answered the whole label with its empty-state
  // row: that covers nested rows the top level does not show.
  return describeMissingChoice(
    choice,
    cleared.completeRows,
    first.kind === "settled" && first.state.noResults
      ? ` The list's own search for "${choice.label}" showed no matches.`
      : "",
  );
}

/**
 * Open it, type enough of the answer for the list to narrow to it, then
 * take the choice that says it. Typing first is what makes a list of two
 * hundred countries usable at all.
 */
export async function chooseFromList(
  request: ListChoiceRequest,
): Promise<ApplyWriteResult> {
  request.signal?.throwIfAborted();
  const choice: ListChoice = {
    ...request,
    wanted: normalizeOptionLabel(request.label),
    openContext: request.searchable
      ? null
      : await capturePickerOpenContext(request.scope),
    searchInput: null,
    initialList: null,
    initialListMark: null,
    priorCommittedValue: null,
    mutatedSearchInput: false,
    beforeSearchSignature: null,
    searchStartedAt: Date.now(),
    pickerFiltersLive: false,
    offered: new Map(),
  };
  let outcome: ApplyWriteResult | null = null;
  try {
    outcome = await runListChoice(choice);
    return outcome;
  } finally {
    try {
      if (!outcome?.ok) await restoreCommittedValue(choice);
    } finally {
      await choice.openContext?.dispose().catch(() => undefined);
    }
  }
}
