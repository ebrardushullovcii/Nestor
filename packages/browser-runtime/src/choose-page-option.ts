import { reportSelfLimitHit } from "@nestor/core";
import type { ApplyPickerOptions, ApplyWriteResult } from "@nestor/contracts";
import {
  APPLY_CONTROL_SELECTOR,
  APPLY_LISTBOX_TRIGGER_SELECTOR,
  describeBrowserError,
} from "@nestor/contracts";
import type { Frame, Locator, Page } from "playwright";
import { pressableLabel } from "./pressable-label";
import { collectCustomComboboxStates } from "./custom-combobox-state";
import {
  heldItems,
  pickLookupList,
  withListboxReader,
  type ListboxFacts,
  type ListsBefore,
} from "./listbox-relation";

import {
  clickPresent,
  presentControl,
  evaluatePresent,
} from "./present-control";
import { controlResultState } from "./control-result-state";
import {
  watchControlRequests,
  LOOKUP_REQUEST_MAX_AGE_MS,
  type ControlRequests,
} from "./control-requests";

import { replaceFieldText } from "./replace-field-text";

import { watchPageSelfLimits } from "./self-limit-page";

/** Silence in the observed list state before reporting that it stopped progressing. */
const IDLE_MS = 5_000;
/** A list unchanged this long, and not loading, has finished drawing. */
const STABLE_MS = 700;
/** An empty picker may still be waiting to start its initial lookup. */
const EMPTY_PICKER_GRACE_MS = 1_200;
const POLL_MS = 150;
/** Names a list found beside its control, so later reads find the same one. */
const LIST_MARK = "data-nestor-option-list";

/** Spelling only: spacing, case and Unicode forms do not make a different choice. */
export function normalizeOptionLabel(value: string): string {
  return value.normalize("NFKC").replace(/\s+/gu, " ").trim().toLowerCase();
}

// "Select…", "-- Choose one --" or a blank row holds the place of a choice.
const PLACEHOLDER =
  /^[-–—\s.…]*(?:(?:please\s+)?(?:select|choose|pick)\b.*)?$/iu;
// A row a list shows while it fetches is not one of its choices.
const LOADING_ROW = /^(?:loading|searching|fetching|please wait)\b/iu;
const NO_RESULTS =
  /\bno (?:options|results|matches|items)(?: found| available)?\b|\b0 results\b/iu;

const missing = (label: string, offeredOptions: string[]): ApplyWriteResult => {
  const wanted = normalizeOptionLabel(label);
  const matching = wanted
    ? offeredOptions
        .filter((option) => normalizeOptionLabel(option).includes(wanted))
        .slice(0, 5)
    : [];
  const preview = (matching.length > 0 ? matching : offeredOptions.slice(0, 3))
    .map((option) => JSON.stringify(option))
    .join(", ");
  const hint = preview
    ? matching.length > 0
      ? ` Matching offered labels: ${preview}.`
      : ` Sample offered labels: ${preview}.`
    : "";
  return {
    ok: false,
    reason: "option_not_offered",
    offeredOptions,
    error: `The list did not offer "${label}".${hint}`,
  };
};

/** The list could not prove what it offers; never evidence that a choice is absent. */
const uncertain = (error: string): ApplyWriteResult => ({ ok: false, error });

const pause = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Reports the list's response to one requested choice, never chooses an
 * alternative. A searchable list can report the choices a settled search
 * offered even when the picker does not expose its entire inventory.
 */
export async function choosePageOption(
  page: Page,
  locator: Locator,
  label: string,
): Promise<ApplyWriteResult> {
  watchPageSelfLimits(page);
  const requests = watchControlRequests(page, locator);
  let latest: ListState = {
    visible: false,
    loading: false,
    noResults: false,
    options: [],
  };
  const seen = new Map<string, string>();
  let complete = false;
  const report: ListReport = (state, finished = false) => {
    latest = state;
    complete = finished;
    if (finished) seen.clear();
    for (const option of state.options)
      seen.set(normalizeOptionLabel(option), option);
  };
  let custom: { scope: Frame | Page; before: ListsBefore } | undefined;
  try {
    const frame = await requests.bound;
    const isNative = await evaluatePresent(
      locator,
      (element) => element.tagName === "SELECT",
      undefined,
    );
    let native: Locator | null = isNative ? locator : null;
    if (!native && typeof locator.locator === "function") {
      const innerSelect = locator.locator("select");
      if ((await innerSelect.count()) === 1) native = innerSelect;
    }
    let result: ApplyWriteResult;
    if (native) {
      result = await chooseNativeOption(native, label, requests, report);
    } else {
      custom = {
        scope: frame ?? page,
        before: await openListsBefore(locator),
      };
      result = await chooseCustomOption(
        custom.scope,
        locator,
        label,
        requests,
        report,
        custom.before,
      );
    }
    let popupMark: string | null = null;
    if (custom) {
      const list = await boundList(custom.scope, locator, custom.before, true);
      popupMark = list
        ? await attribute(list, LIST_MARK).catch(() => null)
        : null;
      if (!result.ok) await closeList(locator, list);
      const state = list ? await readList(list) : null;
      const expanded = await attribute(locator, "aria-expanded");
      latest = {
        ...latest,
        visible:
          expanded === "false"
            ? false
            : (state?.visible ?? expanded === "true"),
        loading:
          (state?.loading ?? false) ||
          (await attribute(locator, "aria-busy")) === "true",
      };
    }
    const controlState = await controlResultState(native ?? locator);
    const lookupFailure = requests.lookupFailure();
    const committedCustomOption =
      custom && result.ok && controlState.present
        ? await verifyCustomCommittedOption(
            locator,
            controlState,
            result.observedValue,
            popupMark,
          )
        : null;
    return {
      ...(lookupFailure && !result.ok
        ? uncertain(`The picker lookup failed: ${lookupFailure}`)
        : custom && result.ok && !controlState.present
          ? uncertain(
              "The picker changed before its selection could be confirmed.",
            )
          : custom && result.ok && !committedCustomOption
            ? uncertain(
                controlState.valueReadability === "opaque"
                  ? "The option was clicked in the list, and the field holds an opaque internal value whose visible label could not be read; verify or select it again before submitting."
                  : controlState.valueReadability === "unreadable"
                    ? "The option was clicked in the list, but the custom control's visible selection could not be read from the DOM; verify it before submitting."
                    : "The option was clicked in the list, but the field still appears empty/uncommitted; verify or select it again before submitting.",
              )
            : result),
      controlState:
        custom && result.ok && controlState.present && committedCustomOption
          ? { ...controlState, selectedOptions: [committedCustomOption] }
          : controlState,
      optionList: {
        open: latest.visible,
        busy: latest.loading,
        options: (result.ok ? undefined : result.offeredOptions) ?? [
          ...seen.values(),
        ],
        complete: complete && !lookupFailure,
      },
    };
  } catch (error) {
    if (custom) {
      const list = await boundList(
        custom.scope,
        locator,
        custom.before,
        true,
      ).catch(() => null);
      await closeList(locator, list);
    }
    return {
      ok: false,
      error: describeBrowserError(
        error,
        "The picker could not select that option.",
      ),
      controlState: await controlResultState(locator),
      optionList: {
        open: latest.visible,
        busy: latest.loading,
        options: [...seen.values()],
        complete,
      },
    };
  } finally {
    requests.stop();
  }
}

/**
 * Confirms that a custom combobox's live DOM state still reflects the selected
 * option after the popup interaction settles. Never fabricates selectedOptions
 * when the control reads empty or uncommitted.
 */
async function verifyCustomCommittedOption(
  locator: Locator,
  controlState: NonNullable<ApplyWriteResult["controlState"]>,
  observedValue: string,
  popupMark: string | null,
): Promise<string | null> {
  const wanted = normalizeOptionLabel(observedValue);
  const existingSelected =
    controlState.selectedOptions?.find(
      (option) => normalizeOptionLabel(option) === wanted,
    ) ??
    controlState.selectedItems?.find(
      (item) => normalizeOptionLabel(item) === wanted,
    );
  if (existingSelected) return existingSelected;
  const domValue = (controlState.value ?? "").trim();
  if (domValue && normalizeOptionLabel(domValue) === wanted) {
    return domValue;
  }
  const shown = await shownChoices(locator, popupMark).catch(() => null);
  if (!shown) return null;
  const matchedLabel = shown.labels.find(
    (item) => normalizeOptionLabel(item) === wanted,
  );
  if (matchedLabel) return matchedLabel;
  const shownValue = shown.value.trim();
  if (shownValue && normalizeOptionLabel(shownValue) === wanted) {
    return shownValue;
  }
  return null;
}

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
): Promise<ApplyPickerOptions> {
  const native = await evaluatePresent(
    locator,
    (element) =>
      element instanceof HTMLSelectElement
        ? Array.from(element.options)
            .filter((option) => !option.disabled && option.value !== "")
            .map((option) =>
              (option.label.trim() || option.text.trim())
                .replace(/\s+/gu, " ")
                .trim(),
            )
        : null,
    undefined,
  );
  if (native) {
    const options = native.filter((text) => !PLACEHOLDER.test(text));
    return { options, searchable: false, totalCount: options.length };
  }
  const requests = watchControlRequests(page, locator);
  try {
    const scope = (await requests.bound) ?? page;
    let before = await openListsBefore(locator);
    const editable = await isEditablePicker(locator);
    const dismiss = async () => {
      const list = await boundList(scope, locator, before, true).catch(
        () => null,
      );
      await closeList(locator, list);
      const stillOpen = async () =>
        (await attribute(locator, "aria-expanded").catch(() => null)) ===
          "true" ||
        (list !== null && (await readList(list))?.visible === true);
      if (!(await stillOpen())) return;
      // Some button-based pickers also close by toggling their trigger.
      if (!editable) await clickPresent(locator);
      if (await stillOpen())
        throw new Error("The picker stayed open after dismissal.");
    };
    try {
      // Dismissing an open menu lets the widget discard its own search text.
      // It avoids typing into controls that also hold a committed value.
      if ((await attribute(locator, "aria-expanded")) === "true") {
        await dismiss();
        before = await openListsBefore(locator);
      }
      await openCustomList(scope, locator, before);
      const shown = await settle(
        scope,
        locator,
        before,
        null,
        IDLE_MS,
        false,
        "",
        requests,
      );
      const failure = requests.lookupFailure();
      if (failure) throw new Error(`The picker lookup failed: ${failure}`);
      if (shown.kind !== "settled")
        throw new Error("The picker did not show a settled option list.");
      const searchable =
        editable || !!(await findPopupSearchInput(locator, shown.list));
      const read = await readWholeList(shown.list, null);
      return {
        options: read.options,
        searchable,
        totalCount:
          read.complete && !shown.state.hasExpandableBranches
            ? read.options.length
            : null,
      };
    } finally {
      await dismiss();
    }
  } finally {
    requests.stop();
  }
}

function isEditablePicker(locator: Locator): Promise<boolean> {
  return evaluatePresent(
    locator,
    (element) =>
      element.matches("input, textarea, [contenteditable='true']") &&
      !element.matches(
        "input[type='button'], :disabled, [readonly], [aria-readonly='true']",
      ),
    undefined,
  );
}

/**
 * Leaves the picker the way a person leaves one they gave up on: focus moves
 * away, which closes its list and drops unfinished search text.
 */
async function closeList(
  locator: Locator,
  list?: Locator | null,
): Promise<void> {
  const open = list
    ? (await readList(list).catch(() => null))?.visible
    : (await attribute(locator, "aria-expanded").catch(() => null)) === "true";
  if (open) {
    await evaluatePresent(
      locator,
      (element) => {
        element.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Escape",
            code: "Escape",
            bubbles: true,
            cancelable: true,
            composed: true,
          }),
        );
      },
      undefined,
    ).catch(() => undefined);
  }
  const blurred = await evaluatePresent(
    locator,
    (element) => {
      const active = (element.getRootNode() as Document | ShadowRoot)
        .activeElement;
      if (!(active instanceof HTMLElement) || !element.contains(active))
        return false;
      active.blur();
      return true;
    },
    undefined,
  ).catch(() => false);
  if (!blurred && list) {
    const search = await findPopupSearchInput(locator, list).catch(() => null);
    await search
      ?.evaluateAll((elements) => {
        for (const element of elements) (element as HTMLElement).blur();
      })
      .catch(() => undefined);
  }
}

function lookupTiming(
  requests: ControlRequests,
  stableSince: number,
  idleMs: number,
  busy: boolean,
) {
  const now = Date.now();
  const { pending, lastAt } = requests.activity();
  const stableFor = now - stableSince;
  const quietFor = pending ? 0 : now - Math.max(stableSince, lastAt);
  // Network activity can postpone early settling. Only a change in the
  // observed control/list can restart its idle window.
  const quiet = quietFor >= STABLE_MS;
  const domIdleMs = busy && !quiet ? LOOKUP_REQUEST_MAX_AGE_MS : IDLE_MS;
  return {
    stableFor,
    quiet,
    idleAfter:
      stableFor >= domIdleMs ? domIdleMs : quietFor >= idleMs ? idleMs : null,
  };
}

/**
 * After input, report what the field's lookup offered once its list settles.
 * A replacement document or a detached field ends observation of that field.
 */
export async function settleFieldLookup(
  page: Page,
  locator: Locator,
  requests: ControlRequests,
  before: ListsBefore,
): Promise<ApplyWriteResult["optionList"]> {
  const scope = (await requests.bound) ?? page;
  let lastKey: string | null = null;
  let stableSince = Date.now();
  for (;;) {
    if (!(await requests.controlIsPresent())) return undefined;
    const list = await boundList(scope, locator, before).catch(() => null);
    const state = list ? await readList(list) : null;
    const expanded = await attribute(locator, "aria-expanded").catch(
      () => null,
    );
    const busy =
      (state?.loading ?? false) ||
      (await attribute(locator, "aria-busy").catch(() => null)) === "true";
    const key = JSON.stringify({ state, busy, expanded });
    if (key !== lastKey) {
      lastKey = key;
      stableSince = Date.now();
    }
    requests.checkPage();
    const { quiet, idleAfter } = lookupTiming(
      requests,
      stableSince,
      IDLE_MS,
      busy,
    );
    if ((!busy && quiet) || idleAfter !== null) {
      if (busy && idleAfter !== null)
        reportSelfLimitHit({
          limit: "field_lookup_idle",
          kind: "idle",
          value: idleAfter,
          where: "browser-runtime/settleFieldLookup",
        });
      const failure = requests.lookupFailure();
      if (!state && !failure) return undefined;
      const open = expanded === "false" ? false : (state?.visible ?? false);
      return {
        open,
        busy,
        options: open ? (state?.options ?? []) : [],
        complete: false,
      };
    }
    await pause(POLL_MS);
  }
}

type ListReport = (state: ListState, complete?: boolean) => void;

interface NativeState {
  disabled: boolean;
  busy: boolean;
  options: Array<{ text: string; value: string; disabled: boolean }>;
}

async function chooseNativeOption(
  locator: Locator,
  label: string,
  requests: ControlRequests,
  report: ListReport,
): Promise<ApplyWriteResult> {
  const wanted = normalizeOptionLabel(label);
  let lastKey = "";
  let stableSince = Date.now();
  for (;;) {
    requests.checkPage();
    const state = await evaluatePresent(
      locator,
      (element): NativeState => {
        const select = element as HTMLSelectElement;
        return {
          disabled: select.disabled,
          busy: select.getAttribute("aria-busy") === "true",
          options: Array.from(select.options).map((option) => ({
            text: (option.label.trim() || option.text.trim())
              .replace(/\s+/gu, " ")
              .trim(),
            value: option.value,
            disabled: option.disabled,
          })),
        };
      },
      undefined,
    );
    report(
      {
        visible: false,
        loading: state.busy,
        noResults: false,
        options: state.options
          .filter(
            (option) =>
              !option.disabled &&
              option.value !== "" &&
              !PLACEHOLDER.test(option.text),
          )
          .map((option) => option.text),
      },
      !state.busy && !state.disabled,
    );
    const index = state.options.findIndex(
      (option) =>
        !option.disabled && normalizeOptionLabel(option.text) === wanted,
    );
    if (index >= 0 && !state.disabled) {
      const select = await presentControl(locator);
      try {
        await select.selectOption({ index }, { force: true });
      } finally {
        await select.dispose();
      }
      const chosen = await evaluatePresent(
        locator,
        (element, targetIndex) => {
          const select = element as HTMLSelectElement;
          const labelOf = (option: HTMLOptionElement) =>
            (option.label.trim() || option.text.trim())
              .replace(/\s+/gu, " ")
              .trim();
          const selected = Array.from(select.selectedOptions);
          const picked = selected.find(
            (option) => option.index === targetIndex,
          );
          return picked
            ? labelOf(picked)
            : selected.map(labelOf).filter(Boolean).join(", ");
        },
        index,
      );
      const held = chosen.replace(/\s+/gu, " ").trim();
      return normalizeOptionLabel(chosen) === wanted
        ? { ok: true, observedValue: held }
        : uncertain(
            held
              ? `After "${label}" was chosen the list holds "${held}", so "${label}" is not what it holds.`
              : `The list did not keep "${label}" selected.`,
          );
    }
    const real = state.options
      .filter(
        (option) =>
          !option.disabled &&
          option.value !== "" &&
          !PLACEHOLDER.test(option.text),
      )
      .map((option) => option.text.replace(/\s+/gu, " ").trim());
    const key = JSON.stringify(state);
    if (key !== lastKey) {
      lastKey = key;
      stableSince = Date.now();
    }
    // A dependent list fills in after another answer; an empty or
    // placeholder-only list has not offered anything yet.
    const busy = state.disabled || state.busy;
    const { quiet, idleAfter } = lookupTiming(
      requests,
      stableSince,
      IDLE_MS,
      busy,
    );
    if (!busy && real.length > 0 && (quiet || idleAfter !== null))
      return missing(label, real);
    if (idleAfter !== null) {
      reportSelfLimitHit({
        limit: "native_option_idle",
        kind: "idle",
        value: idleAfter,
        where: "browser-runtime/chooseNativeOption",
      });
      return uncertain(
        "The list had no choices to read yet, so whether it offers that option is unknown.",
      );
    }
    await pause(POLL_MS);
  }
}

/** Generic ARIA option/tree/menu row selector (zero site-specific hardcoding). */
const OPTION_ROW_SELECTOR =
  "[role='option'], [role='treeitem'], [role='menuitem'], [role='menuitemcheckbox'], [role='menuitemradio']";

interface ListState {
  visible: boolean;
  loading: boolean;
  noResults: boolean;
  options: string[];
  hasExpandableBranches?: boolean;
}

/** Enumerate actual DOM rows, including open shadow roots. */
function optionNodes(
  element: Element,
  visitRoot?: (root: Element | ShadowRoot) => void,
): Element[] {
  const nodes = new Set<Element>([element]);
  const roots: Array<Element | ShadowRoot> = [element];
  if (element.shadowRoot) roots.push(element.shadowRoot);
  for (const root of roots) {
    visitRoot?.(root);
    for (const node of root.querySelectorAll("*")) {
      nodes.add(node);
      if (node.shadowRoot) roots.push(node.shadowRoot);
    }
  }
  return [...nodes];
}

/**
 * Collect selectable option/treeitem/menuitem rows from a popup, falling back
 * to checkbox/radio prompt items when a popup uses bare inputs inside a menu
 * or dialog rather than ARIA option roles. Self-contained for browser eval.
 */
function optionRowElements(
  descendants: Element[],
  rowSelector: string,
  isDrawn: (node: Element) => boolean,
): Element[] {
  const ariaRows = descendants
    .filter((node) => node.matches(rowSelector))
    .filter(isDrawn);
  if (ariaRows.length > 0) return ariaRows;
  return descendants
    .filter((node) =>
      node.matches(
        "input[type='checkbox'], input[type='radio'], [role='checkbox'], [role='radio']",
      ),
    )
    .filter(isDrawn);
}

/**
 * Own label of an option/treeitem/checkbox row without concatenating nested
 * child tree groups. Self-contained for browser eval.
 */
function optionRowLabel(node: Element, labelFn: typeof pressableLabel): string {
  if (node instanceof HTMLInputElement) {
    const aria = node.getAttribute("aria-label")?.trim();
    if (aria) return aria;
    if (node.labels && node.labels.length > 0) {
      const fromLabels = [...node.labels]
        .map((item) => item.innerText?.replace(/\s+/gu, " ").trim() ?? "")
        .filter(Boolean)
        .join(" ");
      if (fromLabels) return fromLabels;
    }
    const parentLabel = node.closest("label");
    if (parentLabel) {
      const text = parentLabel.innerText?.replace(/\s+/gu, " ").trim();
      if (text) return text;
    }
  }
  if (
    node.matches("[role='treeitem']") &&
    node.querySelector("[role='group'], [role='treeitem']")
  ) {
    const aria = node.getAttribute("aria-label")?.trim();
    if (aria) return aria;
    const clone = node.cloneNode(true) as Element;
    for (const nested of clone.querySelectorAll(
      "[role='group'], [role='treeitem']",
    )) {
      nested.remove();
    }
    const ownText = (clone.textContent ?? "").replace(/\s+/gu, " ").trim();
    if (ownText) return ownText;
  }
  return labelFn.call(node);
}

/** Serialize only our fixed DOM readers, never page or model JavaScript. */
function withOptionReaders<Arg, Result>(
  read: (
    element: Element,
    arg: Arg,
    nodes: typeof optionNodes,
    label: typeof pressableLabel,
    rowElements: typeof optionRowElements,
    rowLabel: typeof optionRowLabel,
  ) => Result,
): (element: Element, arg: Arg) => Result {
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const compile = new Function(
    `return (element,arg)=>(${read.toString()})(element,arg,${optionNodes.toString()},${pressableLabel.toString()},${optionRowElements.toString()},${optionRowLabel.toString()})`,
  ) as () => (element: Element, arg: Arg) => Result;
  return compile();
}

async function readList(list: Locator): Promise<ListState | null> {
  const read = await evaluatePresent(
    list,
    withOptionReaders(
      (
        element,
        input: { loadingSource: string; rowSelector: string },
        nodes,
        label,
        rowElements,
        rowLabelFn,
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
        const rows = rowNodes.map((option) => ({
          text: rowLabelFn(option, label),
          disabled:
            option.closest("[aria-disabled='true'], [disabled]") !== null,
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
    ),
    {
      loadingSource: LOADING_ROW.source,
      rowSelector: OPTION_ROW_SELECTOR,
    },
  ).catch(() => null);
  if (!read) return null;
  const options = read.options
    .filter(({ text, disabled }) => !disabled && !PLACEHOLDER.test(text))
    .map(({ text }) => text);
  return {
    visible: read.visible,
    // A menu whose only content is its "Loading..." notice is still fetching.
    loading:
      read.loading ||
      (read.options.length === 0 && LOADING_ROW.test(read.menuText.trim())),
    options,
    noResults: options.length === 0 && NO_RESULTS.test(read.menuText),
    hasExpandableBranches: read.hasExpandableBranches,
  };
}

/**
 * Reads a list to its end, scrolling the ones that draw only what is in view,
 * and stops early at the wanted choice.
 */
export async function readWholeList(
  list: Locator,
  wanted: string | null,
): Promise<{ options: string[]; complete: boolean; found: string | null }> {
  return evaluatePresent(
    list,
    withOptionReaders(
      async (
        element,
        input: {
          wanted: string | null;
          loadingSource: string;
          placeholderSource: string;
          rowSelector: string;
        },
        nodes,
        label,
        rowElements,
        rowLabelFn,
      ) => {
        const normalize = (value: string) =>
          value.normalize("NFKC").replace(/\s+/gu, " ").trim().toLowerCase();
        const loadingRow = new RegExp(input.loadingSource, "iu");
        const placeholder = new RegExp(input.placeholderSource, "iu");
        const wait = (ms: number) =>
          new Promise<void>((resolve) => setTimeout(resolve, ms));
        const drawn = (node: Element) =>
          node.getClientRects().length > 0 &&
          !["hidden", "collapse"].includes(getComputedStyle(node).visibility) &&
          getComputedStyle(node).opacity !== "0";
        const scrollable = (node: Element | null): node is HTMLElement =>
          node instanceof HTMLElement &&
          node.scrollHeight > node.clientHeight + 4 &&
          /auto|scroll/u.test(getComputedStyle(node).overflowY);
        // Scrolling a fully mounted list does not change its names. Reuse its
        // DOM inventory and composed labels until a mutation changes them,
        // rather than resolving every row's styles once per scroll position.
        let changed = true;
        let revision = 0;
        let descendants: Element[] = [];
        let rows: Element[] = [];
        let labels = new WeakMap<Element, string>();
        const observers = new Map<Node, MutationObserver>();
        const watch = (root: Node) => {
          if (observers.has(root)) return;
          const observer = new MutationObserver(() => {
            changed = true;
          });
          observer.observe(root, {
            childList: true,
            subtree: true,
            attributes: true,
            characterData: true,
          });
          observers.set(root, observer);
        };
        // Linked labels, ancestor state and stylesheet text can live outside
        // the list. Shadow roots need their own observer.
        watch(element.ownerDocument);
        watch(element.getRootNode());
        const refresh = () => {
          for (const observer of observers.values())
            if (observer.takeRecords().length) changed = true;
          // Attaching a shadow root itself emits no mutation record.
          if (
            !changed &&
            descendants.some(
              (node) => node.shadowRoot && !observers.has(node.shadowRoot),
            )
          )
            changed = true;
          if (!changed) return;
          descendants = nodes(element, watch);
          rows = rowElements(descendants, input.rowSelector, drawn);
          labels = new WeakMap<Element, string>();
          revision++;
          changed = false;
        };
        const rowLabel = (option: Element) => {
          let text = labels.get(option);
          if (text === undefined) {
            text = rowLabelFn(option, label);
            labels.set(option, text);
          }
          return text;
        };
        try {
          refresh();
          const scroller =
            descendants.find(scrollable) ??
            [
              element.parentElement,
              element.parentElement?.parentElement ?? null,
            ].find(scrollable) ??
            null;
          const seen = new Map<string, string>();
          const choices = new Map<string, string>();
          let collectedRevision = -1;
          let lastFound: string | null = null;
          const collect = (): string | null => {
            refresh();
            if (collectedRevision === revision) return lastFound;
            collectedRevision = revision;
            let found: string | null = null;
            for (const option of rows) {
              if (option.getClientRects().length === 0) continue;
              const text = rowLabel(option);
              if (!text || loadingRow.test(text)) continue;
              const key = normalize(text);
              if (!seen.has(key)) seen.set(key, text);
              if (
                placeholder.test(text) ||
                option.closest("[aria-disabled='true'], [disabled]") !== null
              )
                continue;
              if (!choices.has(key)) choices.set(key, text);
              if (key === input.wanted) found ??= text;
            }
            lastFound = found;
            return found;
          };
          // A list that draws only some of its rows says how many it has
          // (aria-setsize) or where a row sits (aria-posinset).
          const windowed = () =>
            rows.some(
              (option) =>
                option.getAttribute("aria-setsize") === "-1" ||
                Number(option.getAttribute("aria-setsize") ?? 0) > seen.size ||
                Number(option.getAttribute("aria-posinset") ?? 0) > seen.size,
            );
          const done = (complete: boolean, found: string | null) => ({
            options: [...choices.values()],
            complete: found === null && complete && !windowed(),
            found,
          });
          let found = collect();
          if (found !== null || !scroller) return done(true, found);
          scroller.scrollTop = 0;
          // Background Chromium coalesces native scroll events until a frame.
          // Notify the virtual list at each position before advancing, so its
          // render callback sees every window rather than only the last one.
          scroller.dispatchEvent(new Event("scroll"));
          await wait(120);
          while (true) {
            found = collect();
            if (found !== null) return done(true, found);
            const atEnd =
              scroller.scrollTop + scroller.clientHeight >=
              scroller.scrollHeight - 2;
            if (atEnd) {
              // A list that loads more at its end gets a moment to do so.
              const height = scroller.scrollHeight;
              const size = seen.size;
              for (let waited = 0; waited < 1_000; waited += 200) {
                await wait(200);
                found = collect();
                if (found !== null) return done(true, found);
                if (scroller.scrollHeight > height || seen.size > size) break;
              }
              if (scroller.scrollHeight <= height && seen.size <= size) {
                const loading = rows.some((option) =>
                  loadingRow.test(rowLabel(option)),
                );
                return done(!loading, null);
              }
            }
            const beforeScroll = scroller.scrollTop;
            scroller.scrollTop += Math.max(scroller.clientHeight * 0.8, 40);
            scroller.dispatchEvent(new Event("scroll"));
            await wait(120);
            if (scroller.scrollTop === beforeScroll) {
              // The requested scroll did not move. Return the observed options
              // as incomplete so the model can choose another interaction.
              return done(false, collect());
            }
          }
        } finally {
          for (const observer of observers.values()) observer.disconnect();
        }
      },
    ),
    {
      wanted,
      loadingSource: LOADING_ROW.source,
      placeholderSource: PLACEHOLDER.source,
      rowSelector: OPTION_ROW_SELECTOR,
    },
  );
}

/** One attribute of the observed control, never a wait for it to reappear. */
function attribute(locator: Locator, name: string): Promise<string | null> {
  return evaluatePresent(
    locator,
    (element, attribute) => element.getAttribute(attribute),
    name,
  );
}

/** Every list drawn on the page, as it relates to this control. */
async function listFacts(locator: Locator): Promise<ListboxFacts[]> {
  return evaluatePresent(
    locator,
    withListboxReader((element, mark: string, facts) => facts(element, mark)),
    LIST_MARK,
  ).catch(() => []);
}

/**
 * What each open list shows just before an action, so the list the action
 * opened or changed can be told from lists that were already there. Take it
 * before the click or the keys.
 */
export async function openListsBefore(locator: Locator): Promise<ListsBefore> {
  const alreadyExpanded =
    (await attribute(locator, "aria-expanded")) === "true";
  return Object.fromEntries(
    (await listFacts(locator))
      .filter(
        (list) =>
          !(alreadyExpanded && list.relation === "popup" && list.adjacent),
      )
      .map((list) => [list.mark, list.signature]),
  );
}

/**
 * Generic fallback popup discovery for hierarchical tree/menu/dialog pickers
 * that do not expose [role='listbox'] (for example [role='tree'], [role='menu'],
 * or a popover dialog containing treeitems, menuitems, or checkbox/radio rows).
 */
async function findStructuredPopup(
  scope: Frame | Page,
  locator: Locator,
): Promise<Locator | null> {
  const mark = await evaluatePresent(
    locator,
    (element, input: { markAttr: string; rowSelector: string }) => {
      const shown = (node: Element) =>
        node.getClientRects().length > 0 &&
        !["hidden", "collapse"].includes(getComputedStyle(node).visibility) &&
        getComputedStyle(node).opacity !== "0";
      const isFloating = (node: Element) => {
        for (let at: Element | null = node; at; at = at.parentElement) {
          const position = getComputedStyle(at).position;
          if (position === "fixed" || position === "absolute") return true;
          if (at instanceof HTMLDialogElement && at.open) return true;
          try {
            if (at.matches(":popover-open")) return true;
          } catch {
            // Popover pseudo-class unsupported.
          }
        }
        return false;
      };
      const roots: Array<Document | ShadowRoot> = [document];
      const own = element.getRootNode();
      if (own instanceof ShadowRoot) roots.push(own);
      for (let i = 0; i < roots.length; i++) {
        for (const node of roots[i]!.querySelectorAll("*")) {
          if (node.shadowRoot && !roots.includes(node.shadowRoot)) {
            roots.push(node.shadowRoot);
          }
        }
      }
      const candidates = [
        ...new Set(
          roots.flatMap((root) => [
            ...root.querySelectorAll(
              "[role='tree'], [role='menu'], [role='dialog']",
            ),
          ]),
        ),
      ].filter((container) => {
        if (container === element || container.contains(element)) return false;
        if (!shown(container) || !isFloating(container)) return false;
        const hasAriaRows = [
          ...container.querySelectorAll(input.rowSelector),
        ].some(shown);
        if (hasAriaRows) return true;
        return [
          ...container.querySelectorAll(
            "input[type='checkbox'], input[type='radio'], [role='checkbox'], [role='radio']",
          ),
        ].some(shown);
      });
      if (candidates.length === 0) return null;
      const box = element.getBoundingClientRect();
      candidates.sort((left, right) => {
        const dist = (node: Element) => {
          const rect = node.getBoundingClientRect();
          const dy = Math.max(rect.top - box.bottom, box.top - rect.bottom, 0);
          const dx = Math.max(rect.left - box.right, box.left - rect.right, 0);
          return dy * dy + dx * dx;
        };
        return dist(left) - dist(right);
      });
      const chosen = candidates[0]!;
      let existing = chosen.getAttribute(input.markAttr);
      if (!existing) {
        existing = Math.random().toString(36).slice(2);
        chosen.setAttribute(input.markAttr, existing);
      }
      return existing;
    },
    { markAttr: LIST_MARK, rowSelector: OPTION_ROW_SELECTOR },
  ).catch(() => null);
  return mark ? scope.locator(`[${LIST_MARK}="${mark}"]`) : null;
}

/**
 * The list this control names as its own (aria-controls or aria-owns, else
 * the list its active option sits in). For a selection, an unnamed popup
 * must open during this interaction. Text lookups also track changes to
 * the suggestions already visible beside the field.
 */
async function boundList(
  scope: Frame | Page,
  locator: Locator,
  before: ListsBefore | null,
  freshOnly = false,
): Promise<Locator | null> {
  const ids = (
    (await attribute(locator, "aria-controls")) ??
    (await attribute(locator, "aria-owns")) ??
    ""
  )
    .trim()
    .split(/\s+/u)
    .filter(Boolean);
  if (ids.length === 1)
    return scope.locator(`[id="${ids[0]!.replace(/["\\]/gu, "\\$&")}"]`);
  const mark = pickLookupList(await listFacts(locator), before, freshOnly);
  if (mark) return scope.locator(`[${LIST_MARK}="${mark}"]`);
  return findStructuredPopup(scope, locator);
}

async function openCustomList(
  scope: Frame | Page,
  locator: Locator,
  before: ListsBefore,
): Promise<void> {
  const isOpen = async () => {
    const expanded = await attribute(locator, "aria-expanded");
    if (expanded === "true" || expanded === "false") return expanded === "true";
    const list = await boundList(scope, locator, before, true);
    return list !== null && (await readList(list))?.visible === true;
  };

  // A click could close an already-open picker. On some comboboxes it only
  // focuses the input, so use the keyboard to open the popup if still closed.
  if (await isOpen()) return;
  await clickPresent(locator);
  if (await isOpen()) return;
  const element = await presentControl(locator);
  try {
    const key = await element.evaluate((node) => {
      if (!(node instanceof Element)) return null;
      if (node.matches("[role='combobox']")) return "ArrowDown";
      if (
        node.matches(
          "button[type='button'][aria-haspopup='listbox' i], input[type='button'][aria-haspopup='listbox' i]",
        )
      )
        return "Space";
      return null;
    });
    if (key) await element.press(key, { timeout: 0 });
  } finally {
    await element.dispose();
  }
}

/** Matches an accessible name as the label spells it, give or take spacing and case. */
function exactName(text: string): RegExp {
  const escaped = text
    .trim()
    .replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")
    // Quotes inside a role-name regexp must not open a selector string.
    .replace(/'/gu, "\\x27")
    .replace(/"/gu, "\\x22")
    .replace(/\s+/gu, "\\s+");
  return new RegExp(`^\\s*${escaped}\\s*$`, "iu");
}

/**
 * Presses the row by what it says, not where it sits: a list that redraws as
 * it scrolls puts a different choice at the same position. Supports flat
 * [role='option'] rows as well as hierarchical treeitem/menuitem rows and
 * nested checkbox/radio prompt items.
 */
async function pressRow(list: Locator, text: string): Promise<void> {
  const clicked = await evaluatePresent(
    list,
    withOptionReaders(
      (
        element,
        input: { wanted: string; rowSelector: string },
        nodes,
        label,
        rowElements,
        rowLabelFn,
      ) => {
        const normalize = (value: string) =>
          value.normalize("NFKC").replace(/\s+/gu, " ").trim().toLowerCase();
        const drawn = (node: Element) =>
          node.getClientRects().length > 0 &&
          !["hidden", "collapse"].includes(getComputedStyle(node).visibility) &&
          getComputedStyle(node).opacity !== "0";
        const descendants = nodes(element);
        const rows = rowElements(descendants, input.rowSelector, drawn);
        const matched = rows.find(
          (row) =>
            row.closest("[aria-disabled='true'], [disabled]") === null &&
            normalize(rowLabelFn(row, label)) === input.wanted,
        );
        if (!matched) return false;
        const row = matched as HTMLElement;
        row.scrollIntoView({ block: "nearest", inline: "nearest" });
        // For prompt rows containing a native checkbox or radio input (not
        // inside a nested child group), click the input so native toggle state
        // updates and bubbles to row listeners.
        const innerToggle =
          row instanceof HTMLInputElement
            ? row
            : ([
                ...row.querySelectorAll(
                  "input[type='checkbox'], input[type='radio']",
                ),
              ].find(
                (toggle) =>
                  drawn(toggle) &&
                  toggle.closest("[role='group']") ===
                    row.closest("[role='group']") &&
                  toggle.closest("[role='treeitem']") ===
                    row.closest("[role='treeitem']"),
              ) ?? null);
        const pressTarget = (innerToggle ?? row) as HTMLElement;
        const box = pressTarget.getBoundingClientRect();
        const x = box.left + box.width / 2;
        const y = box.top + box.height / 2;
        // What a person's pointer would touch inside the row, such as its link or checkbox.
        const hit = (
          pressTarget.getRootNode() as Document | ShadowRoot
        ).elementFromPoint(x, y);
        const target =
          innerToggle ?? (hit && pressTarget.contains(hit) ? hit : pressTarget);
        const mouse = {
          bubbles: true,
          cancelable: true,
          composed: true,
          view: window,
          clientX: x,
          clientY: y,
          button: 0,
        };
        const pointer = {
          ...mouse,
          pointerId: 1,
          pointerType: "mouse",
          isPrimary: true,
        };
        target.dispatchEvent(new PointerEvent("pointerover", pointer));
        target.dispatchEvent(new MouseEvent("mouseover", mouse));
        target.dispatchEvent(new PointerEvent("pointermove", pointer));
        target.dispatchEvent(new MouseEvent("mousemove", mouse));
        target.dispatchEvent(
          new PointerEvent("pointerdown", { ...pointer, buttons: 1 }),
        );
        target.dispatchEvent(
          new MouseEvent("mousedown", { ...mouse, buttons: 1 }),
        );
        target.dispatchEvent(new PointerEvent("pointerup", pointer));
        target.dispatchEvent(new MouseEvent("mouseup", mouse));
        target.dispatchEvent(new MouseEvent("click", { ...mouse, detail: 1 }));
        return true;
      },
    ),
    {
      wanted: normalizeOptionLabel(text),
      rowSelector: OPTION_ROW_SELECTOR,
    },
  );
  if (clicked) return;
  await evaluatePresent(
    list.getByRole("option", { name: exactName(text) }).first(),
    (node) => {
      (node as HTMLElement).click();
    },
    undefined,
  );
}

/**
 * Expands collapsed hierarchical branches (aria-expanded="false") inside an
 * open popup tree/menu so nested leaves can be inspected and chosen.
 */
async function expandCollapsedBranches(
  list: Locator,
  wanted: string,
): Promise<void> {
  const MAX_ROUNDS = 3;
  const MAX_CLICKS_PER_ROUND = 12;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const step = await evaluatePresent(
      list,
      withOptionReaders(
        (
          element,
          input: { wanted: string; rowSelector: string; maxClicks: number },
          nodes,
          label,
          rowElements,
          rowLabelFn,
        ) => {
          const normalize = (value: string) =>
            value.normalize("NFKC").replace(/\s+/gu, " ").trim().toLowerCase();
          const drawn = (node: Element) =>
            node.getClientRects().length > 0 &&
            !["hidden", "collapse"].includes(
              getComputedStyle(node).visibility,
            ) &&
            getComputedStyle(node).opacity !== "0";
          const descendants = nodes(element);
          const rows = rowElements(descendants, input.rowSelector, drawn);
          if (
            rows.some(
              (row) =>
                row.closest("[aria-disabled='true'], [disabled]") === null &&
                normalize(rowLabelFn(row, label)) === input.wanted,
            )
          ) {
            return { found: true, expanded: 0 };
          }
          const collapsed = rows.filter(
            (row) =>
              row.closest("[aria-disabled='true'], [disabled]") === null &&
              (row.getAttribute("aria-expanded") === "false" ||
                row.querySelector("[aria-expanded='false']") !== null),
          );
          let expanded = 0;
          for (const branch of collapsed.slice(0, input.maxClicks)) {
            const toggle =
              branch.querySelector<HTMLElement>("[aria-expanded='false']") ??
              (branch as HTMLElement);
            toggle.click();
            expanded++;
          }
          return { found: false, expanded };
        },
      ),
      {
        wanted,
        rowSelector: OPTION_ROW_SELECTOR,
        maxClicks: MAX_CLICKS_PER_ROUND,
      },
    ).catch(() => ({ found: false, expanded: 0 }));
    if (step.found || step.expanded === 0) return;
    await pause(200);
  }
}

/** What the target renders independently of its popup's option rows. */
async function shownChoices(locator: Locator, popupMark?: string | null) {
  const composite = (
    await locator.evaluateAll(collectCustomComboboxStates, [0])
  )[0]?.[1];
  const own = await evaluatePresent(
    locator,
    (
      element,
      input: {
        triggerSelector: string;
        markAttr: string;
        popupMark: string | null;
      },
    ) => {
      const inPopup = (node: Element) =>
        Boolean(
          input.popupMark &&
          node.closest(`[${input.markAttr}="${input.popupMark}"]`),
        );
      const visible = (node: Element) =>
        node.getClientRects().length > 0 &&
        !node.closest('[hidden], [inert], [aria-hidden="true"]') &&
        getComputedStyle(node).visibility !== "hidden";
      const root = element.closest(
        "[class*='__control'], [class*='-control'], .select-shell, [class*='select-shell'], [data-prompt], [data-automation-id*='multiSelect' i]",
      );
      const isChipActionButton = (node: HTMLElement) =>
        node.matches(
          "button, [role='button'], [aria-label*='remove' i], [aria-label*='clear' i], [aria-label*='delete' i], [class*='remove' i], [class*='clear' i], [class*='delete' i], [class*='close' i]",
        );
      const cleanChip = (node: HTMLElement) =>
        (node.innerText ?? "")
          .replace(/\s*[×✕]\s*$/u, "")
          .replace(/\s+/gu, " ")
          .trim();
      const rawChipNodes = root
        ? [
            ...root.querySelectorAll<HTMLElement>(
              "[class*='multi-value__label'], [class*='multiValue'] [class*='label' i], [role='listitem'], [role='list'] li, [class*='chip' i], [class*='pill' i], [class*='token' i]",
            ),
          ].filter(
            (chip) =>
              chip !== element &&
              !chip.contains(element) &&
              !inPopup(chip) &&
              !isChipActionButton(chip) &&
              visible(chip) &&
              cleanChip(chip).length > 0,
          )
        : [];
      const chipNodes = rawChipNodes.filter(
        (chip) =>
          chip.getAttribute("role") !== "list" &&
          chip.tagName !== "UL" &&
          chip.tagName !== "OL" &&
          !rawChipNodes.some((other) => other !== chip && chip.contains(other)),
      );
      const chips = chipNodes.map(cleanChip).filter(Boolean);
      const editable =
        !element.matches(":disabled, [readonly], [aria-readonly='true']") &&
        (element instanceof HTMLInputElement ||
          element instanceof HTMLTextAreaElement ||
          (element as HTMLElement).isContentEditable);
      const value =
        element instanceof HTMLInputElement ||
        element instanceof HTMLTextAreaElement
          ? element.value
          : ((element as HTMLElement).innerText ?? element.textContent ?? "");
      return {
        labels: [...chips, element.getAttribute("aria-valuetext") ?? ""],
        value,
        editable,
        listboxTrigger:
          element.matches(input.triggerSelector) ||
          element.matches(
            "[role='combobox']:not(input, textarea, [contenteditable='true'])",
          ),
      };
    },
    {
      triggerSelector: APPLY_LISTBOX_TRIGGER_SELECTOR,
      markAttr: LIST_MARK,
      popupMark: popupMark ?? null,
    },
  );
  const held = own.listboxTrigger
    ? []
    : (heldItems(
        (await listFacts(locator)).filter((list) => list.mark !== popupMark),
      ) ?? []);
  const clean = (value: string) => value.replace(/\s+/gu, " ").trim();
  return {
    labels: [
      ...new Set(
        [
          composite?.selectedOptionLabel ?? "",
          ...(composite?.selectedItems ?? []),
          ...own.labels,
          ...held,
        ]
          .map(clean)
          .filter(Boolean),
      ),
    ],
    value: clean(own.value),
    editable: own.editable,
  };
}

/** Search queries only, never guesses at alternative answers. */
function shorterSearches(label: string): string[] {
  const words = label.trim().split(/\s+/u);
  const first = words[0] ?? "";
  return [
    ...new Set([
      words.slice(0, 2).join(" "),
      first,
      Array.from(first).slice(0, 3).join(""),
    ]),
  ].filter((query) => query && query.length < label.trim().length);
}

/**
 * Presses the row and reports what the control then holds. The result is a
 * success only when that is the row the model asked for; anything else is
 * returned as what the picker shows, so the model sees the actual answer.
 */
async function selectRow(
  list: Locator,
  locator: Locator,
  text: string,
): Promise<ApplyWriteResult> {
  const popupMark = await attribute(list, LIST_MARK).catch(() => null);
  const before = await shownChoices(locator, popupMark);
  await pressRow(list, text);
  const wanted = normalizeOptionLabel(text);
  const matches = (value: string) => normalizeOptionLabel(value) === wanted;
  let lookupCommitted = false;
  const matchingChoice = (shown: Awaited<ReturnType<typeof shownChoices>>) =>
    shown.labels.find(matches) ??
    (shown.labels.length === 0 &&
    matches(shown.value) &&
    (!shown.editable || shown.value !== before.value || lookupCommitted)
      ? shown.value
      : undefined);
  // A picker may commit a moment after the press. Search text alone does
  // not prove that anything was selected.
  const pressedAt = Date.now();
  let shown = await shownChoices(locator, popupMark);
  let lastKey = "";
  let stableSince = pressedAt;
  for (;;) {
    const popup = await readList(list);
    lookupCommitted ||=
      popup?.visible === false ||
      (popup === null && (await list.count()) === 0);
    if (matchingChoice(shown)) break;
    const key = JSON.stringify(shown);
    if (key !== lastKey) {
      lastKey = key;
      stableSince = Date.now();
    }
    if (
      Date.now() - stableSince >= STABLE_MS ||
      Date.now() - pressedAt >= IDLE_MS
    )
      break;
    await pause(POLL_MS);
    shown = await shownChoices(locator, popupMark);
  }
  await closeList(locator, list);
  const retained = await shownChoices(locator, popupMark);
  const match = matchingChoice(retained);
  if (match) return { ok: true, observedValue: match };
  const values =
    retained.labels.length > 0
      ? retained.labels
      : retained.value
        ? [retained.value]
        : [];

  return {
    ok: false,
    error: values.length
      ? `After "${text}" was pressed the picker shows ${values.map((value) => `"${value}"`).join(", ")}, so "${text}" is not what it holds.`
      : `"${text}" was pressed, but the picker shows no choice.`,
  };
}

/**
 * Waits for the list to show the choice or finish drawing without it. After a
 * search, rows that do not answer it may be the previous results still on
 * screen, so give a pending lookup time to replace them. A search that
 * leaves the list open and empty is "empty".
 */
async function settle(
  scope: Frame | Page,
  locator: Locator,
  before: ListsBefore,
  wanted: string | null,
  idleMs: number,
  searched: boolean,
  query: string,
  requests: ControlRequests,
  report: ListReport = () => undefined,
): Promise<
  | { kind: "found"; list: Locator; text: string }
  | { kind: "settled"; list: Locator; state: ListState }
  | { kind: "empty" }
  | { kind: "unbound" }
  | { kind: "unsettled" }
> {
  let lastKey = "";
  let stableSince = Date.now();
  let bound = false;
  for (;;) {
    requests.checkPage();
    const list = await boundList(scope, locator, before, true);
    const state = list ? await readList(list) : null;
    const busy =
      (state?.loading ?? false) ||
      (await attribute(locator, "aria-busy")) === "true";
    const key = JSON.stringify({ state, busy });
    if (key !== lastKey) {
      lastKey = key;
      stableSince = Date.now();
    }
    const { stableFor, quiet, idleAfter } = lookupTiming(
      requests,
      stableSince,
      idleMs,
      busy,
    );
    if (list && state) {
      bound = true;
      report({ ...state, loading: busy });
      const text = state.options.find(
        (option) => normalizeOptionLabel(option) === wanted,
      );
      if (text && state.visible) return { kind: "found", list, text };
      if (state.visible && !busy && stableFor >= STABLE_MS) {
        if (wanted === null) {
          // Visible choices can settle while unrelated requests in the same
          // frame are still active. Give empty lists time to populate.
          if (
            state.options.length > 0 ||
            (stableFor >= EMPTY_PICKER_GRACE_MS && quiet) ||
            idleAfter !== null
          ) {
            return { kind: "settled", list, state };
          }
        } else {
          const answersSearch =
            !searched ||
            state.noResults ||
            state.options.some((text) => {
              const option = normalizeOptionLabel(text);
              return option.includes(query) || query.includes(option);
            });
          if (
            (state.options.length > 0 || state.noResults) &&
            ((answersSearch && quiet) || idleAfter !== null)
          ) {
            return { kind: "settled", list, state };
          }
        }
      }
      if (
        searched &&
        state.visible &&
        !busy &&
        state.options.length === 0 &&
        stableFor >= STABLE_MS &&
        idleAfter !== null
      )
        return { kind: "empty" };
    }
    if (idleAfter !== null) {
      reportSelfLimitHit({
        limit: "custom_option_idle",
        kind: "idle",
        value: idleAfter,
        where: "browser-runtime/settle",
      });
      return bound ? { kind: "unsettled" } : { kind: "unbound" };
    }
    await pause(POLL_MS);
  }
}

async function chooseCustomOption(
  scope: Frame | Page,
  locator: Locator,
  label: string,
  requests: ControlRequests,
  report: ListReport,
  before: ListsBefore,
): Promise<ApplyWriteResult> {
  const selected = (
    await locator.evaluateAll(collectCustomComboboxStates, [0])
  )[0]?.[1]?.selectedOptionLabel;
  if (
    selected &&
    normalizeOptionLabel(selected) === normalizeOptionLabel(label)
  ) {
    await closeList(locator, await boundList(scope, locator, before, true));
    const retained = (await shownChoices(locator)).labels.find(
      (value) => normalizeOptionLabel(value) === normalizeOptionLabel(label),
    );
    return retained
      ? { ok: true, observedValue: retained }
      : uncertain(`The picker did not keep "${label}" selected.`);
  }
  const searchable = await isEditablePicker(locator);
  return chooseFromList(
    scope,
    locator,
    label,
    searchable,
    requests,
    report,
    before,
  );
}

function guardPickerEnter(input: Element): AbortController {
  const controller = new AbortController();
  if (!(input instanceof HTMLInputElement) || !input.form) return controller;
  const form = input.form;
  const preventImplicitSubmit = (event: Event) => {
    const target = event.target;
    if (event.type === "submit") {
      if (target === form) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      return;
    }
    if (
      !(
        target instanceof HTMLInputElement ||
        target instanceof HTMLButtonElement
      ) ||
      target.form !== form
    )
      return;
    // Chromium implicitly submits a text field after its Enter line break.
    if (event instanceof InputEvent && event.inputType === "insertLineBreak") {
      event.preventDefault();
    }
    // A keydown handler can also move focus directly to a submit button.
    if (
      event instanceof MouseEvent &&
      event.isTrusted &&
      event.detail === 0 &&
      (target.type === "submit" || target.type === "image")
    ) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  };
  // A picker may replace its input or use a form-associated field outside the form.
  const tree = form.getRootNode();
  // Capture before existing document listeners, or inside the form's shadow root.
  const root = tree instanceof Document ? window : tree;
  const options = { capture: true, signal: controller.signal };
  root.addEventListener("beforeinput", preventImplicitSubmit, options);
  root.addEventListener("click", preventImplicitSubmit, options);
  root.addEventListener("submit", preventImplicitSubmit, options);
  return controller;
}

async function pressEnterForSearch(searchInput: Locator): Promise<boolean> {
  const activeDescendant = await attribute(
    searchInput,
    "aria-activedescendant",
  ).catch(() => null);
  if (activeDescendant) return false;
  const element = await presentControl(searchInput).catch(() => null);
  if (!element) return false;
  try {
    const guard = await element.evaluateHandle(guardPickerEnter);
    try {
      await element.press("Enter", { timeout: 0 });
    } finally {
      await guard
        .evaluate((controller) => controller.abort())
        .catch(() => undefined)
        .finally(() => guard.dispose().catch(() => undefined));
    }
    return true;
  } finally {
    await element.dispose().catch(() => undefined);
  }
}

async function findPopupSearchInput(
  locator: Locator,
  list: Locator,
): Promise<Locator | null> {
  const trigger = await presentControl(locator).catch(() => null);
  if (!trigger) return null;
  const popup = await presentControl(list).catch(() => null);
  try {
    if (!popup) return null;
    const mark = await popup
      .evaluate(
        (element, { control, controlSelector }) => {
          if (!(element instanceof Element)) return null;
          const ancestor = element.closest(
            "dialog, [role='dialog'], [role='menu'], [popover], [class*='popup' i], [class*='menu' i], [class*='popover' i]",
          );
          const searchInputs = (container: Element) =>
            [
              ...container.querySelectorAll(
                "input[type='search'], input[type='text'], input:not([type])",
              ),
            ].filter(
              (node) =>
                node !== control &&
                node.getClientRects().length > 0 &&
                !node.matches(":disabled, [readonly], [aria-readonly='true']"),
            );
          let [input] = searchInputs(element);
          if (ancestor && !ancestor.contains(control)) {
            [input] = searchInputs(ancestor);
          } else if (
            !input &&
            ancestor &&
            !ancestor.matches("form, dialog, [role='dialog']")
          ) {
            // An inline popup may wrap the trigger and its search field. An
            // ancestor containing other form fields is too broad to search.
            const [search, ...others] = searchInputs(ancestor);
            if (
              search &&
              others.length === 0 &&
              ![...ancestor.querySelectorAll(controlSelector)].some(
                (node) =>
                  node !== search &&
                  node !== control &&
                  !control.contains(node) &&
                  !element.contains(node) &&
                  node.getClientRects().length > 0,
              )
            ) {
              input = search;
            }
          }
          if (!input) return null;
          const mark =
            input.getAttribute("data-nestor-popup-search") ||
            Math.random().toString(36).slice(2);
          input.setAttribute("data-nestor-popup-search", mark);
          return mark;
        },
        {
          control: trigger,
          controlSelector: `${APPLY_CONTROL_SELECTOR}, [role='switch']`,
        },
      )
      .catch(() => null);
    return mark
      ? ((await popup.ownerFrame()) ?? list.page()).locator(
          `[data-nestor-popup-search="${mark}"]`,
        )
      : null;
  } finally {
    await trigger.dispose();
    await popup?.dispose();
  }
}

function needsEnterForSearch(
  result: Awaited<ReturnType<typeof settle>>,
  beforeSignature: string | null,
  normalizedQuery: string,
  hadNetworkProgress: boolean,
): boolean {
  if (result.kind === "found") return false;
  if (result.kind === "unbound" || result.kind === "empty") return true;
  if (result.kind !== "settled") return false;
  if (
    beforeSignature !== null &&
    JSON.stringify(result.state.options) === beforeSignature
  ) {
    return true;
  }
  if (result.state.noResults) {
    return (
      !hadNetworkProgress &&
      (beforeSignature === null || beforeSignature === "[]")
    );
  }
  if (beforeSignature === null && !hadNetworkProgress) {
    const matchesQuery = result.state.options.some((text) => {
      const option = normalizeOptionLabel(text);
      return (
        option.includes(normalizedQuery) || normalizedQuery.includes(option)
      );
    });
    if (!matchesQuery) return true;
  }
  return false;
}

async function chooseFromList(
  scope: Frame | Page,
  locator: Locator,
  label: string,
  searchable: boolean,
  requests: ControlRequests,
  report: ListReport,
  before: ListsBefore,
): Promise<ApplyWriteResult> {
  const wanted = normalizeOptionLabel(label);
  // Open it, type enough of the answer for the list to narrow to it, then
  // take the choice that says it. Typing first is what makes a list of two
  // hundred countries usable at all.
  await openCustomList(scope, locator, before);
  const initialList = await boundList(scope, locator, before, true);
  let searchInput: Locator | null = searchable ? locator : null;
  if (!searchInput && initialList) {
    searchInput = await findPopupSearchInput(locator, initialList);
  }
  const hasSearch = searchInput !== null;
  let beforeSearchSignature: string | null = null;
  let searchStartedAt = Date.now();
  if (hasSearch && searchInput) {
    // Use an exact row the picker already offers before typing a query that
    // might look identical to the committed value.
    const list = initialList ?? (await boundList(scope, locator, before, true));
    const shown = list ? await readList(list) : null;
    if (list && shown?.visible && !shown.loading) {
      report(shown);
      const exact = shown.options.find(
        (option) => normalizeOptionLabel(option) === wanted,
      );
      if (exact) return selectRow(list, locator, exact);
      beforeSearchSignature = JSON.stringify(shown.options);
    }
    // Replacing identical search text otherwise produces no React change.
    // Clear this element first, without dismissing its list or parent modal.
    const typed = await evaluatePresent(
      searchInput,
      (element) =>
        element instanceof HTMLInputElement ||
        element instanceof HTMLTextAreaElement
          ? element.value
          : (element.textContent ?? ""),
      undefined,
    );
    searchStartedAt = Date.now();
    if (typed === label) await replaceFieldText(searchInput, "");
    await replaceFieldText(searchInput, label);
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
  );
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
    );
    if (shouldPressEnter && (await pressEnterForSearch(searchInput))) {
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
      );
    } else if (first.kind === "unsettled" || first.kind === "unbound") {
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
      );
    }
  }
  if (first.kind === "found") return selectRow(first.list, locator, first.text);
  if (first.kind === "unbound")
    return uncertain(
      "The picker did not identify its option list, so its choices could not be confirmed.",
    );
  const offered = new Map<string, string>();
  const collect = (options: readonly string[]) => {
    for (const option of options)
      if (!offered.has(normalizeOptionLabel(option)))
        offered.set(normalizeOptionLabel(option), option);
  };
  if (first.kind === "settled") {
    if (first.state.hasExpandableBranches) {
      await expandCollapsedBranches(first.list, wanted);
    }
    const read = await readWholeList(first.list, wanted);
    report(
      {
        visible: true,
        loading: false,
        noResults: false,
        options: read.options,
      },
      !hasSearch && read.complete,
    );
    if (read.found) return selectRow(first.list, locator, read.found);
    collect(read.options);
    if (!read.complete && !hasSearch) {
      return uncertain(
        "The option list was too long to read to its end, so its choices could not be confirmed.",
      );
    }
    if (!hasSearch) {
      return read.options.length > 0
        ? missing(label, read.options)
        : uncertain("The list had no selectable choices to confirm.");
    }
  } else if (first.kind === "unsettled" || !hasSearch) {
    return uncertain(
      "The option list did not finish loading, so its choices could not be confirmed.",
    );
  }
  // Preserve the existing full-list order when clearing exposes all choices.
  // Some pickers close when their search is cleared. Reopen to read the
  // unfiltered choices before reporting what the site offered.
  await replaceFieldText(searchInput!, "").catch(() => undefined);
  await openCustomList(scope, locator, before);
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
  );
  if (listed.kind === "found")
    return selectRow(listed.list, locator, listed.text);
  if (listed.kind === "settled" && listed.state.hasExpandableBranches) {
    await expandCollapsedBranches(listed.list, wanted);
  }
  const whole =
    listed.kind === "settled" ? await readWholeList(listed.list, wanted) : null;
  if (whole?.found && listed.kind === "settled")
    return selectRow(listed.list, locator, whole.found);
  if (whole?.complete && whole.options.length > 0) {
    return missing(label, whole.options);
  }
  // A spelling variant can be visible after the full query. When that query
  // offers nothing, broaden it with a few literal prefixes of the answer.
  // Only the model may decide whether a returned row means the same thing.
  if (!searchable && searchInput && (await searchInput.count()) === 0) {
    const list = await boundList(scope, locator, before, true);
    searchInput = list ? await findPopupSearchInput(locator, list) : null;
  }
  if (offered.size === 0 && searchInput) {
    for (const query of shorterSearches(label)) {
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
      );
      if (
        needsEnterForSearch(
          searched,
          beforeShortSignature,
          normalizeOptionLabel(query),
          requests.activity().lastAt >= shortStartedAt,
        ) &&
        (await pressEnterForSearch(searchInput))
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
        );
      }
      if (searched.kind === "found")
        return selectRow(searched.list, locator, searched.text);
      if (searched.kind === "settled") {
        if (searched.state.hasExpandableBranches) {
          await expandCollapsedBranches(searched.list, wanted);
        }
        const read = await readWholeList(searched.list, wanted);
        if (read.found) return selectRow(searched.list, locator, read.found);
        collect(read.options);
      }
    }
  }
  return offered.size > 0
    ? missing(label, [...offered.values()])
    : uncertain(
        "The list offered no selectable choices after searching, so its choices could not be confirmed.",
      );
}
