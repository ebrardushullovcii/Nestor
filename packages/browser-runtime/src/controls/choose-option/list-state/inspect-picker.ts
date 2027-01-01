import type {
  ApplyInspectPickerOptions,
  ApplyPickerOptions,
} from "@nestor/contracts";
import type { Frame, JSHandle, Locator, Page } from "playwright";
import {
  watchControlRequests,
  type ControlRequests,
} from "../../control-requests";
import type { ListsBefore } from "../../listbox-relation";
import { clickPresent } from "../../present-control";
import { replaceFieldText } from "../../replace-field-text";
import { closeList, readOpenSnapshot } from "./close-list";
import { normalizeOptionLabel } from "../labels";
import type { SettledPicker } from "../selection/list-choice";
import { boundList, openCustomList, openListsBefore } from "./open-list";
import {
  attribute,
  capturePickerOpenContext,
  readInputValue,
  searchInputHoldsCommittedValue,
  type PickerOpenContext,
} from "./picker-facts";
import { readPickerIntro } from "./picker-intro";
import { probeList, readList, type ListProbe } from "./read-list";
import { readWholeList } from "./read-whole-list";
import {
  needsEnterForSearch,
  pressEnterForSearch,
} from "../selection/search-enter";
import { findPickerSearchInput } from "../selection/search-input";
import { settle } from "./settle-list";
import { IDLE_MS } from "../timing";
import { buildListsBeforeFromFacts } from "../../picker-state/picker-facts";

/** One picker being looked at, without choosing anything in it. */
interface InspectedPicker {
  scope: Frame | Page;
  locator: Locator;
  /** The lists drawn before this picker was opened. */
  before: ListsBefore;
  editable: boolean;
  /** What the control said about its own list before it was touched. */
  ariaExpanded: string | null;
  query: string;
  requests: ControlRequests;
  signal: AbortSignal | undefined;
  onProgress: (() => void) | undefined;
  openContext: JSHandle<PickerOpenContext> | null;
  /** The search box typed into, and the text to put back. */
  typedSearch: { input: Locator; restore: string } | null;
}

export async function readPageOptions(
  page: Page,
  locator: Locator,
): Promise<string[] | null> {
  const { options } = await inspectPagePicker(page, locator);
  return options.length ? options : null;
}

/** Waits for the list without looking for one row in it. */
function settleRows(
  picker: InspectedPicker,
  idleMs: number,
  searched: boolean,
  query: string,
  openedAt?: number,
  firstProbe: ListProbe | null = null,
): Promise<SettledPicker> {
  return settle(
    picker.scope,
    picker.locator,
    picker.before,
    null,
    idleMs,
    searched,
    query,
    picker.requests,
    undefined,
    picker.signal,
    openedAt,
    firstProbe,
  );
}

function throwLookupFailure(picker: InspectedPicker): void {
  const failure = picker.requests.lookupFailure();
  if (failure) throw new Error(`The picker lookup failed: ${failure}`);
}

async function dismissPicker(picker: InspectedPicker): Promise<void> {
  const { locator, signal, editable } = picker;
  // The bound list, the control's aria-expanded and the list's rows in
  // one page evaluation.
  const probe = await probeList(picker.scope, locator, {
    before: picker.before,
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
}

/** Searches the picker; null when its search box holds a committed answer. */
async function searchPicker(
  picker: InspectedPicker,
  searchInput: Locator,
  currentList: Locator | null,
): Promise<ApplyPickerOptions | null> {
  const { locator, query, requests, signal } = picker;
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
  picker.typedSearch = { input: searchInput, restore: priorValue };
  const searchStartedAt = Date.now();
  if (priorValue === query) await replaceFieldText(searchInput, "");
  await replaceFieldText(searchInput, query);
  signal?.throwIfAborted();
  let searched = await settleRows(picker, 1_200, true, normalizedQuery);
  if (
    (needsEnterForSearch(
      searched,
      beforeSignature,
      normalizedQuery,
      requests.activity().lastAt >= searchStartedAt,
    ) &&
      (await pressEnterForSearch(searchInput, signal))) ||
    searched.kind === "unsettled" ||
    searched.kind === "unbound"
  ) {
    searched = await settleRows(picker, IDLE_MS, true, normalizedQuery);
  }
  throwLookupFailure(picker);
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
    onProgress: picker.onProgress,
  });
  return { options: read.options, searchable: true, totalCount: null };
}

/** Opens the picker and waits for its list; a list left open is closed first. */
async function openPicker(picker: InspectedPicker) {
  const { scope, locator, editable, signal } = picker;
  // Dismissing an open menu lets the widget discard its own search text.
  // It avoids typing into controls that also hold a committed value.
  // The intro already read aria-expanded.
  const wasExpanded = picker.ariaExpanded === "true";
  if (wasExpanded) {
    await dismissPicker(picker).catch(() => undefined);
    picker.before = await openListsBefore(locator);
  }
  signal?.throwIfAborted();
  // An editable control is its own search input, so focus and the
  // inputs drawn before opening are never consulted for it.
  picker.openContext = editable ? null : await capturePickerOpenContext(scope);
  const openedAt = Date.now();
  const opened = await openCustomList(
    scope,
    locator,
    picker.before,
    signal,
    // aria-expanded="false" already says it is closed.
    !wasExpanded && picker.ariaExpanded === "false",
  );
  signal?.throwIfAborted();
  const list =
    opened.list ?? (await boundList(scope, locator, picker.before, true));
  return { opened, openedAt, list };
}

async function readPickerRows(
  picker: InspectedPicker,
): Promise<ApplyPickerOptions> {
  const { locator, editable, query, requests, signal } = picker;
  const { opened, openedAt, list } = await openPicker(picker);
  const findSearchInput = (from: Locator | null) =>
    findPickerSearchInput(locator, from, picker.openContext, editable);
  let searchInput = await findSearchInput(list);
  let preservedCommittedValue = false;
  let searchedFirst = false;
  if (query && searchInput) {
    searchedFirst = true;
    const queried = await searchPicker(picker, searchInput, list);
    if (queried) return queried;
    preservedCommittedValue = true;
  }
  const shown = await settleRows(
    picker,
    IDLE_MS,
    false,
    "",
    openedAt,
    // The read that found the list open is settle's first observation,
    // unless a search has run since.
    !searchedFirst && opened.list ? (opened.probe ?? null) : null,
  );
  throwLookupFailure(picker);
  if (shown.kind !== "settled")
    throw new Error("The picker did not show a settled option list.");
  searchInput = searchInput ?? (await findSearchInput(shown.list));
  if (query && searchInput && !preservedCommittedValue) {
    const queried = await searchPicker(picker, searchInput, shown.list);
    if (queried) return queried;
    preservedCommittedValue = true;
  }
  if (!preservedCommittedValue && searchInput) {
    // The settling read already holds the control's own value.
    const currentValue =
      searchInput === locator
        ? shown.inputValue
        : await readInputValue(searchInput).catch(() => "");
    preservedCommittedValue = await searchInputHoldsCommittedValue(
      locator,
      searchInput,
      currentValue,
      shown.list,
    );
  }
  const searchable = editable || searchInput !== null;
  const scanStartedAt = Date.now();
  const read = await readWholeList(shown.list, null, {
    allowRemotePagination: !searchable,
    signal,
    onProgress: picker.onProgress,
  });
  const sawRemoteTraffic =
    searchable &&
    (requests.activity().lastAt >= scanStartedAt ||
      requests.activity().pending);
  return {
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
}

async function restoreSearchText(picker: InspectedPicker): Promise<void> {
  if (!picker.typedSearch) return;
  const { input, restore } = picker.typedSearch;
  const currentValue = await readInputValue(input).catch(() => null);
  if (currentValue !== null && currentValue !== restore) {
    await replaceFieldText(input, restore).catch(() => undefined);
  }
}

/** Open a picker, read its offered rows, and dismiss it without choosing. */
export async function inspectPagePicker(
  page: Page,
  locator: Locator,
  options?: ApplyInspectPickerOptions & { verifyPicker?: boolean },
): Promise<ApplyPickerOptions> {
  const signal = options?.signal;
  signal?.throwIfAborted();
  const intro = await readPickerIntro(locator, options?.verifyPicker === true);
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
  try {
    const scope = (await requests.bound) ?? page;
    signal?.throwIfAborted();
    const picker: InspectedPicker = {
      scope,
      locator,
      before: buildListsBeforeFromFacts(intro.facts, intro.alreadyExpanded),
      editable: intro.editable,
      ariaExpanded: intro.ariaExpanded,
      query: options?.query?.trim() ?? "",
      requests,
      signal,
      onProgress: options?.onProgress,
      openContext: null,
      typedSearch: null,
    };
    let inspected: ApplyPickerOptions | null = null;
    try {
      inspected = await readPickerRows(picker);
      return inspected;
    } finally {
      await picker.openContext?.dispose().catch(() => undefined);
      await restoreSearchText(picker);
      if (signal?.aborted || inspected !== null) {
        await dismissPicker(picker).catch(() => undefined);
      } else {
        await dismissPicker(picker);
      }
    }
  } finally {
    requests.stop();
  }
}
