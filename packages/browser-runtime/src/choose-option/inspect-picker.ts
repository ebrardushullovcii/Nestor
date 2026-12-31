import type {
  ApplyInspectPickerOptions,
  ApplyPickerOptions,
} from "@nestor/contracts";
import type { JSHandle, Locator, Page } from "playwright";
import { withListboxReader, type ListboxFacts } from "../listbox-relation";
import { buildListsBeforeFromFacts } from "../picker-state-bundle";
import { clickPresent } from "../present-control";
import { watchControlRequests } from "../control-requests";
import { replaceFieldText } from "../replace-field-text";
import { IDLE_MS } from "./timing";
import { normalizeOptionLabel } from "./labels";
import { LIST_MARK, readList, probeList } from "./read-list";
import { readWholeList } from "./read-whole-list";
import {
  type PickerOpenContext,
  capturePickerOpenContext,
  readInputValue,
  searchInputHoldsCommittedValue,
  attribute,
} from "./picker-facts";
import { findPickerSearchInput } from "./search-input";
import { pressEnterForSearch, needsEnterForSearch } from "./search-enter";
import { readOpenSnapshot, closeList } from "./close-list";
import { openListsBefore, boundList, openCustomList } from "./open-list";
import { settle } from "./settle-list";
import { evaluatePresent } from "../present-control/evaluate-present";

export async function readPageOptions(
  page: Page,
  locator: Locator,
): Promise<string[] | null> {
  const { options } = await inspectPagePicker(page, locator);
  return options.length ? options : null;
}

/** Open a picker, read its offered rows, and dismiss it without choosing. */
export async function inspectPagePicker(
  page: Page,
  locator: Locator,
  options?: ApplyInspectPickerOptions & { verifyPicker?: boolean },
): Promise<ApplyPickerOptions> {
  const signal = options?.signal;
  const onProgress = options?.onProgress;
  const verifyPicker = options?.verifyPicker === true;
  signal?.throwIfAborted();
  // One read: whether it is a picker, a native select's options, or for a
  // custom picker whether it is editable, already expanded, and which lists
  // are already drawn (the same facts openListsBefore reads).
  const intro = await evaluatePresent(
    locator,
    withListboxReader(
      (element, input: { checkPicker: boolean; mark: string }, readFacts) => {
        const checkPicker = input.checkPicker;
        // A prompt's own box: a search box inside it (Workday's source and
        // phone-code prompts name no list on the input) is its picker.
        const pickerBox =
          "[role='combobox'], [data-prompt], [data-automation-id*='multiSelect' i], [data-automation-id*='selectWidget' i]";
        if (checkPicker) {
          const isPicker =
            !element.matches(
              "input[type='checkbox'], input[type='radio'], input[type='file'], [role='checkbox'], [role='radio'], [role='switch']",
            ) &&
            (element.matches(
              "select, [role='combobox'], [aria-haspopup='listbox' i], [aria-autocomplete='list' i], [aria-autocomplete='both' i], [aria-controls], [aria-owns]",
            ) ||
              (element.matches(
                "input:not([type]), input[type='text' i], input[type='search' i]",
              ) &&
                element.parentElement?.closest(pickerBox) != null));
          if (!isPicker) return { kind: "not_picker" as const };
        }
        if (element instanceof HTMLSelectElement) {
          return {
            kind: "native" as const,
            options: Array.from(element.options)
              .filter(
                (option) =>
                  !option.disabled &&
                  !(
                    option.parentElement instanceof HTMLOptGroupElement &&
                    option.parentElement.disabled
                  ) &&
                  option.value !== "",
              )
              .map((option) =>
                (option.label.trim() || option.text.trim())
                  .replace(/\s+/gu, " ")
                  .trim(),
              )
              .filter(Boolean),
          };
        }
        const ariaExpanded = element.getAttribute("aria-expanded");
        const wrapper = element.closest(pickerBox);
        const alreadyExpanded =
          ariaExpanded === "true" ||
          Boolean(
            wrapper &&
            (wrapper.getAttribute("aria-expanded") === "true" ||
              (wrapper.querySelector("[aria-expanded='true']") !== null &&
                wrapper.querySelectorAll(
                  "input:not([type='hidden']), select, textarea, [role='combobox']",
                ).length <= 1)),
          );
        let facts: ListboxFacts[] = [];
        try {
          facts = readFacts(element, input.mark);
        } catch {
          facts = [];
        }
        return {
          kind: "custom" as const,
          editable:
            element.matches("input, textarea, [contenteditable='true']") &&
            !element.matches(
              "input[type='button'], :disabled, [readonly], [aria-readonly='true']",
            ),
          ariaExpanded,
          alreadyExpanded,
          facts,
        };
      },
    ),
    { checkPicker: verifyPicker, mark: LIST_MARK },
  );
  if (intro.kind === "not_picker") {
    throw new Error("This control does not identify a picker.");
  }
  if (intro.kind === "native") {
    return {
      options: intro.options,
      searchable: false,
      totalCount: intro.options.length,
    };
  }
  const requests = watchControlRequests(page, locator);
  const query = options?.query?.trim() ?? "";
  try {
    const scope = (await requests.bound) ?? page;
    signal?.throwIfAborted();
    let before = buildListsBeforeFromFacts(intro.facts, intro.alreadyExpanded);
    const editable = intro.editable;
    const typedSearch: { current: { input: Locator; restore: string } | null } =
      { current: null };
    let openContext: JSHandle<PickerOpenContext> | null = null;
    const dismiss = async () => {
      // The bound list, the control's aria-expanded and the list's rows in
      // one page evaluation.
      const probe = await probeList(scope, locator, {
        before,
        freshOnly: true,
        readState: true,
      });
      const list = probe?.list ?? null;
      const closed = await closeList(locator, list, signal, {
        editable,
        ...(probe
          ? {
              open: {
                expanded: probe.ariaExpanded,
                visible: list ? probe.state?.visible : undefined,
              },
            }
          : {}),
      });
      if (signal?.aborted) return;
      // closeList's last look, when nothing acted after it, answers the first
      // check; every later check looks again.
      let lastLook = closed;
      const stillOpen = async () => {
        const snapshot = lastLook ?? (await readOpenSnapshot(locator, list));
        lastLook = null;
        if (snapshot) {
          return snapshot.expanded === "true" || snapshot.visible === true;
        }
        return (
          (await attribute(locator, "aria-expanded").catch(() => null)) ===
            "true" ||
          (list !== null && (await readList(list))?.visible === true)
        );
      };
      if (!(await stillOpen())) return;
      // Some button-based pickers also close by toggling their trigger.
      if (!editable) await clickPresent(locator);
      if (await stillOpen())
        throw new Error("The picker stayed open after dismissal.");
    };
    const runQuerySearch = async (
      searchInput: Locator,
      currentList: Locator | null,
    ): Promise<ApplyPickerOptions | null> => {
      const normalizedQuery = normalizeOptionLabel(query);
      const beforeState = currentList ? await readList(currentList) : null;
      const beforeSignature =
        beforeState?.visible && !beforeState.loading
          ? JSON.stringify(beforeState.options)
          : null;
      const priorValue = await readInputValue(searchInput);
      if (
        await searchInputHoldsCommittedValue(
          locator,
          searchInput,
          priorValue,
          currentList,
        )
      ) {
        return null;
      }
      typedSearch.current = {
        input: searchInput,
        restore: priorValue,
      };
      const searchStartedAt = Date.now();
      if (priorValue === query) await replaceFieldText(searchInput, "");
      await replaceFieldText(searchInput, query);
      signal?.throwIfAborted();
      let searched = await settle(
        scope,
        locator,
        before,
        null,
        1_200,
        true,
        normalizedQuery,
        requests,
        undefined,
        signal,
      );
      if (
        needsEnterForSearch(
          searched,
          beforeSignature,
          normalizedQuery,
          requests.activity().lastAt >= searchStartedAt,
        ) &&
        (await pressEnterForSearch(searchInput, signal))
      ) {
        searched = await settle(
          scope,
          locator,
          before,
          null,
          IDLE_MS,
          true,
          normalizedQuery,
          requests,
          undefined,
          signal,
        );
      } else if (searched.kind === "unsettled" || searched.kind === "unbound") {
        searched = await settle(
          scope,
          locator,
          before,
          null,
          IDLE_MS,
          true,
          normalizedQuery,
          requests,
          undefined,
          signal,
        );
      }
      const failure = requests.lookupFailure();
      if (failure) throw new Error(`The picker lookup failed: ${failure}`);
      if (searched.kind === "empty") {
        return { options: [], searchable: true, totalCount: null };
      }
      if (searched.kind !== "settled") {
        throw new Error("The picker did not show a settled option list.");
      }
      const read = await readWholeList(searched.list, null, {
        allowRemotePagination: false,
        filterHint: query,
        signal,
        onProgress,
      });
      return { options: read.options, searchable: true, totalCount: null };
    };
    let inspectedResult: ApplyPickerOptions | null = null;
    try {
      // Dismissing an open menu lets the widget discard its own search text.
      // It avoids typing into controls that also hold a committed value.
      // The intro already read aria-expanded.
      const wasExpanded = intro.ariaExpanded === "true";
      if (wasExpanded) {
        await dismiss().catch(() => undefined);
        before = await openListsBefore(locator);
      }
      signal?.throwIfAborted();
      // An editable control is its own search input, so focus and the
      // inputs drawn before opening are never consulted for it.
      openContext = editable ? null : await capturePickerOpenContext(scope);
      const openedAt = Date.now();
      const opened = await openCustomList(
        scope,
        locator,
        before,
        signal,
        // aria-expanded="false" already says it is closed.
        !wasExpanded && intro.ariaExpanded === "false",
      );
      signal?.throwIfAborted();
      const initialList =
        opened.list ?? (await boundList(scope, locator, before, true));
      let searchInput = await findPickerSearchInput(
        locator,
        initialList,
        openContext,
        editable,
      );
      let preservedCommittedValue = false;
      let searchedFirst = false;
      if (query && searchInput) {
        searchedFirst = true;
        const queried = await runQuerySearch(searchInput, initialList);
        if (queried) {
          inspectedResult = queried;
          return inspectedResult;
        }
        preservedCommittedValue = true;
      }
      const shown = await settle(
        scope,
        locator,
        before,
        null,
        IDLE_MS,
        false,
        "",
        requests,
        undefined,
        signal,
        openedAt,
        // The read that found the list open is settle's first observation,
        // unless a search has run since.
        !searchedFirst && opened.list ? (opened.probe ?? null) : null,
      );
      const failure = requests.lookupFailure();
      if (failure) throw new Error(`The picker lookup failed: ${failure}`);
      if (shown.kind !== "settled")
        throw new Error("The picker did not show a settled option list.");
      searchInput =
        searchInput ??
        (await findPickerSearchInput(
          locator,
          shown.list,
          openContext,
          editable,
        ));
      if (query && searchInput && !preservedCommittedValue) {
        const queried = await runQuerySearch(searchInput, shown.list);
        if (queried) {
          inspectedResult = queried;
          return inspectedResult;
        }
        preservedCommittedValue = true;
      }
      if (!preservedCommittedValue && searchInput) {
        // The settling read already holds the control's own value.
        const currentValue =
          searchInput === locator
            ? shown.inputValue
            : await readInputValue(searchInput).catch(() => "");
        if (
          await searchInputHoldsCommittedValue(
            locator,
            searchInput,
            currentValue,
            shown.list,
          )
        ) {
          preservedCommittedValue = true;
        }
      }
      const searchable = editable || searchInput !== null;
      const scanStartedAt = Date.now();
      const read = await readWholeList(shown.list, null, {
        allowRemotePagination: !searchable,
        signal,
        onProgress,
      });
      const sawRemoteTraffic =
        searchable &&
        (requests.activity().lastAt >= scanStartedAt ||
          requests.activity().pending);
      inspectedResult = {
        options: read.options,
        searchable,
        totalCount:
          read.complete &&
          !sawRemoteTraffic &&
          !shown.state.hasExpandableBranches &&
          !preservedCommittedValue
            ? read.options.length
            : null,
      };
      return inspectedResult;
    } finally {
      await openContext?.dispose().catch(() => undefined);
      if (typedSearch.current) {
        const currentValue = await readInputValue(
          typedSearch.current.input,
        ).catch(() => null);
        if (
          currentValue !== null &&
          currentValue !== typedSearch.current.restore
        ) {
          await replaceFieldText(
            typedSearch.current.input,
            typedSearch.current.restore,
          ).catch(() => undefined);
        }
      }
      if (signal?.aborted || inspectedResult !== null) {
        await dismiss().catch(() => undefined);
      } else {
        await dismiss();
      }
    }
  } finally {
    requests.stop();
  }
}
