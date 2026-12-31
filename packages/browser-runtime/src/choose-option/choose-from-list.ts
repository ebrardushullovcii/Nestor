import type { ApplyWriteResult } from "@nestor/contracts";
import type { Frame, Locator, Page } from "playwright";
import type { ListsBefore } from "../listbox-relation";
import { shorterPickerSearches } from "../picker-selection-helpers";
import type { ControlRequests } from "../control-requests";
import { replaceFieldText } from "../replace-field-text";
import { IDLE_MS } from "./timing";
import { normalizeOptionLabel } from "./labels";
import { type ListReport, missing, uncertain } from "./results";
import { readList } from "./read-list";
import { readWholeList } from "./read-whole-list";
import {
  capturePickerOpenContext,
  readInputValue,
  searchInputHoldsCommittedValue,
  waitNextFrame,
} from "./picker-facts";
import { findPickerSearchInput } from "./search-input";
import { pressEnterForSearch, needsEnterForSearch } from "./search-enter";
import { boundList, openCustomList } from "./open-list";
import { settle } from "./settle-list";
import { pressRow, expandCollapsedBranches, selectRow } from "./press-row";

export async function chooseFromList(
  scope: Frame | Page,
  locator: Locator,
  label: string,
  searchable: boolean,
  requests: ControlRequests,
  report: ListReport,
  before: ListsBefore,
  signal?: AbortSignal,
  onProgress?: () => void,
  knownClosed = false,
): Promise<ApplyWriteResult> {
  signal?.throwIfAborted();
  const wanted = normalizeOptionLabel(label);
  // Open it, type enough of the answer for the list to narrow to it, then
  // take the choice that says it. Typing first is what makes a list of two
  // hundred countries usable at all.
  const openContext = searchable ? null : await capturePickerOpenContext(scope);
  let searchInput: Locator | null = null;
  let initialList: Locator | null = null;
  let initialListMark: string | null = null;
  let priorCommittedValue: { input: Locator; value: string } | null = null;
  let mutatedSearchInput = false;
  let outcome: ApplyWriteResult | null = null;
  try {
    const opened = await openCustomList(
      scope,
      locator,
      before,
      signal,
      knownClosed,
    );
    signal?.throwIfAborted();
    initialList =
      opened.list ?? (await boundList(scope, locator, before, true));
    initialListMark = opened.listMark;
    searchInput = searchable
      ? locator
      : await findPickerSearchInput(locator, initialList, openContext);
    const hasSearch = searchInput !== null;
    let beforeSearchSignature: string | null = null;
    let searchStartedAt = Date.now();
    if (hasSearch && searchInput) {
      const priorValue =
        searchInput === locator && opened.inputValue !== undefined
          ? opened.inputValue
          : await readInputValue(searchInput);
      const committedBefore = await searchInputHoldsCommittedValue(
        locator,
        searchInput,
        priorValue,
        initialList,
      );
      if (committedBefore && priorValue) {
        priorCommittedValue = { input: searchInput, value: priorValue };
      }
      // Use an exact row the picker already offers before typing a query that
      // might disturb or clear a committed value.
      const list =
        initialList ?? (await boundList(scope, locator, before, true));
      const shown = list ? await readList(list, wanted) : null;
      if (list && shown?.visible && !shown.loading) {
        report(shown);
        const exact = shown.options.find(
          (option) => normalizeOptionLabel(option) === wanted,
        );
        if (exact) {
          outcome = await selectRow(
            list,
            locator,
            exact,
            signal,
            initialListMark,
            searchInput === locator ? priorValue : undefined,
          );
          return outcome;
        }
        if (committedBefore) {
          const initialScan = await readWholeList(list, wanted, {
            allowRemotePagination: false,
            signal,
            onProgress,
          });
          if (initialScan.found) {
            outcome = await selectRow(
              list,
              locator,
              initialScan.found,
              signal,
              initialListMark,
              searchInput === locator ? priorValue : undefined,
            );
            return outcome;
          }
        }
        beforeSearchSignature = JSON.stringify(shown.options);
      }
      // Replacing identical search text otherwise produces no React change.
      // Clear this element first, without dismissing its list or parent modal.
      searchStartedAt = Date.now();
      mutatedSearchInput = true;
      if (priorValue === label) await replaceFieldText(searchInput, "");
      await replaceFieldText(searchInput, label);
      signal?.throwIfAborted();
    } else if (initialList) {
      // For non-searchable listboxes (e.g. button[aria-haspopup="listbox"]),
      // check the just-opened list immediately before entering settle().
      const shown = await readList(initialList, wanted);
      if (shown?.visible && !shown.loading) {
        report(shown);
        const exact = shown.options.find(
          (option) => normalizeOptionLabel(option) === wanted,
        );
        if (exact) {
          outcome = await selectRow(
            initialList,
            locator,
            exact,
            signal,
            initialListMark,
            opened.inputValue,
          );
          return outcome;
        }
      }
    }
    let first = await settle(
      scope,
      locator,
      before,
      wanted,
      hasSearch ? 1_200 : IDLE_MS,
      hasSearch,
      wanted,
      requests,
      report,
      signal,
    );
    let pickerFiltersLive = false;
    if (
      hasSearch &&
      beforeSearchSignature !== null &&
      beforeSearchSignature !== "[]" &&
      first.kind === "settled" &&
      JSON.stringify(first.state.options) !== beforeSearchSignature
    ) {
      pickerFiltersLive = true;
    }
    // Some searchable prompts (e.g. Enter-to-search hierarchical prompts) do not
    // filter or search until Enter is pressed, leaving the popup unopened, empty,
    // showing "No Items.", or holding unchanged options. Press Enter once when
    // typing alone did not filter and no active option is highlighted.
    if (hasSearch && searchInput && first.kind !== "found") {
      const shouldPressEnter = needsEnterForSearch(
        first,
        beforeSearchSignature,
        wanted,
        requests.activity().lastAt >= searchStartedAt,
        pickerFiltersLive,
      );
      if (
        shouldPressEnter &&
        (await pressEnterForSearch(searchInput, signal))
      ) {
        first = await settle(
          scope,
          locator,
          before,
          wanted,
          IDLE_MS,
          true,
          wanted,
          requests,
          report,
          signal,
        );
      } else if (
        first.kind === "unsettled" ||
        (first.kind === "unbound" &&
          (requests.activity().pending ||
            requests.activity().lastAt >= searchStartedAt))
      ) {
        first = await settle(
          scope,
          locator,
          before,
          wanted,
          IDLE_MS,
          true,
          wanted,
          requests,
          report,
          signal,
        );
      }
    }
    if (first.kind === "found") {
      outcome = await selectRow(first.list, locator, first.text, signal);
      return outcome;
    }
    if (first.kind === "unbound") {
      outcome = uncertain(
        "The picker did not identify its option list, so its choices could not be confirmed.",
      );
      return outcome;
    }
    const offered = new Map<string, string>();
    const collect = (options: readonly string[]) => {
      for (const option of options)
        if (!offered.has(normalizeOptionLabel(option)))
          offered.set(normalizeOptionLabel(option), option);
    };
    // The list's own search answered the whole label with its empty-state
    // row: that covers nested rows the top level does not show.
    const searchedNone =
      hasSearch && first.kind === "settled" && first.state.noResults
        ? ` The list's own search for "${label}" showed no matches.`
        : "";
    if (first.kind === "settled") {
      if (first.state.hasExpandableBranches) {
        await expandCollapsedBranches(first.list, wanted, signal);
      }
      const read = await readWholeList(first.list, wanted, {
        signal,
        onProgress,
      });
      report(
        {
          visible: true,
          loading: false,
          noResults: false,
          options: read.options,
        },
        !hasSearch && read.complete,
      );
      if (read.found) {
        outcome = await selectRow(first.list, locator, read.found, signal);
        return outcome;
      }
      collect(read.options);
      if (!read.complete && !hasSearch) {
        outcome = uncertain(
          "The option list was too long to read to its end, so its choices could not be confirmed.",
        );
        return outcome;
      }
      if (!hasSearch) {
        outcome =
          read.options.length > 0
            ? missing(label, read.options)
            : uncertain("The list had no selectable choices to confirm.");
        return outcome;
      }
    } else if (first.kind === "unsettled" || !hasSearch) {
      outcome = uncertain(
        "The option list did not finish loading, so its choices could not be confirmed.",
      );
      return outcome;
    }
    // Preserve the existing full-list order when clearing exposes all choices.
    // Some pickers close when their search is cleared. Reopen to read the
    // unfiltered choices before reporting what the site offered.
    signal?.throwIfAborted();
    const clearStartedAt = Date.now();
    await replaceFieldText(searchInput!, "").catch(() => undefined);
    await openCustomList(scope, locator, before, signal);
    const listed = await settle(
      scope,
      locator,
      before,
      wanted,
      3_000,
      false,
      wanted,
      requests,
      report,
      signal,
      clearStartedAt,
    );
    if (listed.kind === "found") {
      outcome = await selectRow(listed.list, locator, listed.text, signal);
      return outcome;
    }
    if (listed.kind === "settled" && listed.state.hasExpandableBranches) {
      await expandCollapsedBranches(listed.list, wanted, signal);
    }
    const postClearScanStartedAt = Date.now();
    const whole =
      listed.kind === "settled"
        ? await readWholeList(listed.list, wanted, {
            allowRemotePagination: !hasSearch,
            signal,
            onProgress,
          })
        : null;
    if (whole?.found && listed.kind === "settled") {
      outcome = await selectRow(listed.list, locator, whole.found, signal);
      return outcome;
    }
    const postClearSawRemoteTraffic =
      hasSearch &&
      (requests.activity().lastAt >= postClearScanStartedAt ||
        requests.activity().pending);
    const wholeComplete = Boolean(
      whole?.complete && !postClearSawRemoteTraffic,
    );
    if (whole) {
      // A searchable picker's post-clear scan with remote pagination disabled
      // never proves catalog completeness; keep optionList.complete honest.
      report(
        {
          visible: true,
          loading: false,
          noResults: false,
          options: whole.options,
        },
        !hasSearch && wholeComplete,
      );
    }
    // A spelling variant or dialing-code token can match after the full query
    // offers nothing, even when clearing shows a short default list. Try a few
    // literal shorter queries before reporting the offered choices.
    if (!searchable && searchInput && (await searchInput.count()) === 0) {
      const list = await boundList(scope, locator, before, true);
      searchInput = await findPickerSearchInput(locator, list, openContext);
    }
    const shorter =
      offered.size === 0 && searchInput ? shorterPickerSearches(label) : [];
    if (shorter.length > 0 && searchInput) {
      for (const query of shorter) {
        signal?.throwIfAborted();
        const beforeShortList = await boundList(scope, locator, before, true);
        const beforeShortState = beforeShortList
          ? await readList(beforeShortList)
          : null;
        const beforeShortSignature =
          beforeShortState?.visible && !beforeShortState.loading
            ? JSON.stringify(beforeShortState.options)
            : null;
        const shortStartedAt = Date.now();
        await replaceFieldText(searchInput, query);
        let searched = await settle(
          scope,
          locator,
          before,
          wanted,
          1_200,
          true,
          normalizeOptionLabel(query),
          requests,
          report,
          signal,
          shortStartedAt,
        );
        if (
          !pickerFiltersLive &&
          beforeShortSignature !== null &&
          beforeShortSignature !== "[]" &&
          searched.kind === "settled" &&
          JSON.stringify(searched.state.options) !== beforeShortSignature
        ) {
          pickerFiltersLive = true;
        }
        if (
          needsEnterForSearch(
            searched,
            beforeShortSignature,
            normalizeOptionLabel(query),
            requests.activity().lastAt >= shortStartedAt,
            pickerFiltersLive,
          ) &&
          (await pressEnterForSearch(searchInput, signal))
        ) {
          searched = await settle(
            scope,
            locator,
            before,
            wanted,
            IDLE_MS,
            true,
            normalizeOptionLabel(query),
            requests,
            report,
            signal,
          );
        }
        if (searched.kind === "found") {
          outcome = await selectRow(
            searched.list,
            locator,
            searched.text,
            signal,
          );
          return outcome;
        }
        if (searched.kind === "settled") {
          if (searched.state.hasExpandableBranches) {
            await expandCollapsedBranches(searched.list, wanted, signal);
          }
          const read = await readWholeList(searched.list, wanted, {
            signal,
            onProgress,
          });
          if (read.found) {
            outcome = await selectRow(
              searched.list,
              locator,
              read.found,
              signal,
            );
            return outcome;
          }
          collect(read.options);
        }
      }
      await replaceFieldText(searchInput, "").catch(() => undefined);
    }
    if (wholeComplete && whole && whole.options.length > 0) {
      const merged =
        offered.size > 0
          ? [...new Set([...whole.options, ...offered.values()])]
          : whole.options;
      outcome = missing(label, merged, searchedNone);
      return outcome;
    }
    outcome =
      offered.size > 0
        ? missing(label, [...offered.values()], searchedNone)
        : uncertain(
            "The list offered no selectable choices after searching, so its choices could not be confirmed.",
          );
    return outcome;
  } finally {
    try {
      if (mutatedSearchInput && priorCommittedValue && !outcome?.ok) {
        const { input, value } = priorCommittedValue;
        const current = await readInputValue(input).catch(() => null);
        if (current !== value) {
          await replaceFieldText(input, value).catch(() => undefined);
        }
        // Always run a short non-aborted cleanup settle even when `signal` is
        // already aborted so restoring visible text also re-commits the option
        // in widgets that clear their internal selection on input change.
        const cleanupController = new AbortController();
        const cleanupTimer = setTimeout(() => cleanupController.abort(), 1_500);
        try {
          const normalizedPrior = normalizeOptionLabel(value);
          await waitNextFrame(locator, cleanupController.signal);
          const restored = await settle(
            scope,
            locator,
            before,
            normalizedPrior,
            1_200,
            true,
            normalizedPrior,
            requests,
            undefined,
            cleanupController.signal,
          ).catch(() => null);
          if (restored?.kind === "found") {
            await pressRow(restored.list, restored.text).catch(() => undefined);
          } else if (restored?.kind === "settled") {
            const exactPrior = restored.state.options.find(
              (option) => normalizeOptionLabel(option) === normalizedPrior,
            );
            if (exactPrior) {
              await pressRow(restored.list, exactPrior).catch(() => undefined);
            }
          }
        } finally {
          clearTimeout(cleanupTimer);
        }
      }
    } finally {
      await openContext?.dispose().catch(() => undefined);
    }
  }
}
