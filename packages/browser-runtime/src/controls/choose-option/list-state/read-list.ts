import type { Frame, Locator, Page } from "playwright";
import type { ListsBefore } from "../../listbox-relation";
import { abortError } from "../timing";
import {
  normalizeOptionLabel,
  PLACEHOLDER,
  LOADING_ROW,
  NO_RESULTS_ROW,
  NO_RESULTS,
} from "../labels";
import { OPTION_ROW_SELECTOR, withOptionReaders } from "./option-readers";
import { evaluatePresent } from "../../present-control/evaluate-present";
import { boundListLocator } from "../../picker-state/bound-list";
import { compileListProbe } from "../../picker-state/list-probe";

/** Names a list found beside its control, so later reads find the same one. */
export const LIST_MARK = "data-nestor-option-list";

export interface ListState {
  visible: boolean;
  loading: boolean;
  noResults: boolean;
  options: string[];
  hasExpandableBranches?: boolean;
}

interface RawListRead {
  visible: boolean;
  loading: boolean;
  options: Array<{
    text: string;
    disabled: boolean;
    notice: boolean;
    expandable: boolean;
  }>;
  hasExpandableBranches: boolean;
  menuText: string;
}

/** Fixed in-package DOM reader for one list's drawn rows; serialized into the page. */
const rawListReader: (
  element: Element,
  input: { loadingSource: string; rowSelector: string },
) => RawListRead = withOptionReaders(
  (
    element,
    input: { loadingSource: string; rowSelector: string },
    nodes,
    label,
    rowElements,
    rowLabelFn,
    optionLabels,
  ) => {
    const loadingRow = new RegExp(input.loadingSource, "iu");
    const html = element as HTMLElement;
    // A search hides the rows it filters out; only drawn rows are offered.
    const drawn = (node: Element) =>
      node.getClientRects().length > 0 &&
      !["hidden", "collapse"].includes(getComputedStyle(node).visibility) &&
      getComputedStyle(node).opacity !== "0";
    const descendants = nodes(element);
    const rowNodes = rowElements(descendants, input.rowSelector, drawn);
    const names = optionLabels(rowNodes, label, rowLabelFn);
    const rows = rowNodes.map((option) => ({
      text: names.get(option)!,
      disabled: option.closest("[aria-disabled='true'], [disabled]") !== null,
      notice:
        option.matches(
          "[role='status'], [role='alert'], [class*='empty' i], [class*='no-result' i], [class*='noresult' i], [class*='no-option' i], [class*='nooption' i], [class*='message' i]",
        ) ||
        option.closest(
          "[role='status'], [role='alert'], [class*='empty' i], [class*='no-result' i], [class*='noresult' i], [class*='no-option' i], [class*='nooption' i]",
        ) !== null,
      expandable:
        option.getAttribute("aria-expanded") === "false" ||
        option.querySelector("[aria-expanded='false']") !== null,
    }));
    return {
      visible: drawn(html) || rows.length > 0,
      // Skeleton rows, a spinner or a "Loading…" row: still fetching.
      loading:
        element.getAttribute("aria-busy") === "true" ||
        descendants.some(
          (node) =>
            node.matches("[aria-busy='true'], [role='progressbar']") &&
            drawn(node),
        ) ||
        rows.some(({ text }) => loadingRow.test(text)),
      options: rows,
      hasExpandableBranches: rows.some(
        ({ expandable, disabled }) => expandable && !disabled,
      ),
      // An empty list says so in its menu, which may wrap the listbox.
      menuText: (html.closest<HTMLElement>("[class*='menu' i]") ?? html)
        .innerText,
    };
  },
);

const RAW_LIST_READER_ARG = {
  loadingSource: LOADING_ROW.source,
  rowSelector: OPTION_ROW_SELECTOR,
};

export async function readList(
  list: Locator,
  filterHint?: string | null,
): Promise<ListState | null> {
  const read = await evaluatePresent(
    list,
    rawListReader,
    RAW_LIST_READER_ARG,
  ).catch(() => null);
  if (!read) return null;
  return finishListState(read, filterHint);
}

/** Node-side classification of the rows one page read returned. */
function finishListState(
  read: RawListRead,
  filterHint?: string | null,
): ListState {
  const enabledCandidates = read.options.filter(
    ({ text, disabled }) =>
      !disabled && !PLACEHOLDER.test(text) && !LOADING_ROW.test(text),
  );
  const normalizedHint = filterHint ? normalizeOptionLabel(filterHint) : "";
  const matchesFilterHint = (text: string, notice: boolean) =>
    !notice &&
    Boolean(normalizedHint) &&
    normalizeOptionLabel(text).includes(normalizedHint);
  // Only suppress an enabled row matching NO_RESULTS_ROW when it is marked as a
  // notice/empty state OR every enabled row in the list is an empty-results
  // sentinel that does not match the active search query/requested option
  // (so a selectable choice like "No match" / "No matches" stays intact even
  // when filtering leaves it as the sole enabled row).
  const allEmptySentinels =
    enabledCandidates.length > 0 &&
    enabledCandidates.every(
      ({ text, notice }) =>
        NO_RESULTS_ROW.test(text) && !matchesFilterHint(text, notice),
    );
  const options = enabledCandidates
    .filter(
      ({ text, notice }) =>
        !(
          NO_RESULTS_ROW.test(text) &&
          (notice || (allEmptySentinels && !matchesFilterHint(text, notice)))
        ),
    )
    .map(({ text }) => text);
  const hasNoResultsRow = read.options.some(
    ({ text, disabled, notice }) =>
      NO_RESULTS_ROW.test(text) &&
      (disabled ||
        notice ||
        (allEmptySentinels && !matchesFilterHint(text, notice))),
  );
  return {
    visible: read.visible,
    // A menu whose only content is its "Loading..." notice is still fetching.
    loading:
      read.loading ||
      (read.options.length === 0 && LOADING_ROW.test(read.menuText.trim())),
    options,
    noResults:
      options.length === 0 &&
      (hasNoResultsRow || NO_RESULTS.test(read.menuText)),
    hasExpandableBranches: read.hasExpandableBranches,
  };
}

export interface ListProbeOptions {
  /** Read this already-resolved list instead of resolving the bound list again. */
  listSelector?: string | null;
  before?: ListsBefore | null;
  freshOnly?: boolean;
  allowChanged?: boolean;
  readState?: boolean;
  /** Blur focus held inside the control first, as blurPickerControl does. */
  blur?: boolean;
  /** Then let the page draw one frame, as waitNextFrame does. */
  frame?: boolean;
  /**
   * Then wait in the page for up to this long, waking early (never sooner
   * than minWakeMs) on any DOM mutation, before the read.
   */
  waitMs?: number;
  minWakeMs?: number;
}

export interface ListProbe {
  list: Locator | null;
  mark: string | null;
  ariaExpanded: string | null;
  ariaBusy: string | null;
  inputValue: string;
  /** Null when no list was read, the list was not one present element, or reading failed. */
  state: ListState | null;
  blurred: boolean;
}

export const EMPTY_PROBE: ListProbe = {
  list: null,
  mark: null,
  ariaExpanded: null,
  ariaBusy: null,
  inputValue: "",
  state: null,
  blurred: false,
};

export const compiledListProbe = compileListProbe(rawListReader);

export async function probeList(
  scope: Frame | Page,
  locator: Locator,
  options: ListProbeOptions = {},
): Promise<ListProbe | null> {
  const listSelector = options.listSelector ?? null;
  const raw = await evaluatePresent(locator, compiledListProbe, {
    markAttr: LIST_MARK,
    rowSelector: OPTION_ROW_SELECTOR,
    loadingSource: LOADING_ROW.source,
    resolve: listSelector === null,
    listSelector,
    before: options.before ?? null,
    freshOnly: options.freshOnly ?? false,
    allowChanged: options.allowChanged ?? false,
    readState: options.readState ?? false,
    blur: options.blur ?? false,
    frame: options.frame ?? false,
    waitMs: Math.max(0, Math.round(options.waitMs ?? 0)),
    minWakeMs: Math.max(0, Math.round(options.minWakeMs ?? 0)),
  }).catch(() => null);
  if (!raw) return null;
  return {
    list: raw.selector ? boundListLocator(scope, raw.selector) : null,
    mark: raw.mark,
    ariaExpanded: raw.ariaExpanded,
    ariaBusy: raw.ariaBusy,
    inputValue: raw.inputValue,
    state: raw.raw ? finishListState(raw.raw) : null,
    blurred: raw.blurred,
  };
}

/** Waits in the page while honoring the caller's abort, which ends the wait at once here. */
export async function probeListUnlessAborted(
  scope: Frame | Page,
  locator: Locator,
  options: ListProbeOptions,
  signal?: AbortSignal,
): Promise<ListProbe | null> {
  if (!signal) return probeList(scope, locator, options);
  signal.throwIfAborted();
  let onAbort: (() => void) | null = null;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(abortError(signal.reason));
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([probeList(scope, locator, options), aborted]);
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
}
