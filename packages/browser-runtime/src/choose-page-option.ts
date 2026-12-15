import { reportSelfLimitHit } from "@nestor/core";
import type {
  ApplyInspectPickerOptions,
  ApplyPickerOptions,
  ApplySelectOptionOptions,
  ApplyWriteResult,
} from "@nestor/contracts";
import {
  APPLY_CONTROL_SELECTOR,
  APPLY_LISTBOX_TRIGGER_SELECTOR,
  describeBrowserError,
} from "@nestor/contracts";
import type { Frame, JSHandle, Locator, Page } from "playwright";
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
  readCommittedOwnListboxItems,
  shorterPickerSearches,
} from "./picker-selection-helpers";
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
/** Static local pickers with visible choices and zero network traffic settle faster. */
const STATIC_PICKER_STABLE_MS = 250;
/** An empty picker may still be waiting to start its initial lookup. */
const EMPTY_PICKER_GRACE_MS = 1_200;
const POLL_MS = 60;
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
// Anchored to standalone loading notices so genuine choices like "Searching for a job" are kept.
const LOADING_ROW =
  /^\s*(?:loading|searching|fetching|please wait)(?:\s+(?:for|more))?(?:\s+(?:results?|options?|items?|matches|data|entries|pages?))?[\s.…]*$/iu;
// A whole-row empty-state sentinel rendered inside a listbox/menu (not a real option).
const NO_RESULTS_ROW =
  /^\s*(?:no\s+(?:matching\s+)?(?:results?|options?|matches|items?)(?:\s+(?:found|available|to\s+(?:display|show)|returned))?|nothing\s+found|0\s+(?:results?|options?|matches|items?)(?:\s+(?:found|available))?)\s*[.!…]*\s*$/iu;
const NO_RESULTS =
  /\bno\s+(?:matching\s+)?(?:options?|results?|matches|items?)(?:\s+(?:found|available|to\s+(?:display|show)|returned))?\b|\bnothing\s+found\b|\b0\s+(?:results?|options?|matches|items?)\b/iu;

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

const abortError = (reason: unknown): Error =>
  reason instanceof Error
    ? reason
    : new DOMException(
        typeof reason === "string" ? reason : "Aborted",
        "AbortError",
      );

const pause = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError(signal.reason));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError(signal?.reason));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });

type PickerOpenContext = {
  active: Element | null;
  visibleInputs: Element[];
};

async function capturePickerOpenContext(
  scope: Frame | Page,
): Promise<JSHandle<PickerOpenContext> | null> {
  return scope
    .evaluateHandle(() => {
      let active: Element | null = document.activeElement;
      while (active?.shadowRoot?.activeElement) {
        active = active.shadowRoot.activeElement;
      }
      const isDrawn = (node: Element) => {
        if (node.getClientRects().length === 0) return false;
        const style = getComputedStyle(node);
        return (
          !["hidden", "collapse"].includes(style.visibility) &&
          style.opacity !== "0"
        );
      };
      const visibleInputs: Element[] = [];
      const roots: Array<Document | ShadowRoot> = [document];
      for (let i = 0; i < roots.length; i++) {
        for (const node of roots[i]!.querySelectorAll("*")) {
          if (
            node instanceof HTMLInputElement &&
            node.matches(
              "input[type='search'], input[type='text'], input:not([type])",
            ) &&
            isDrawn(node)
          ) {
            visibleInputs.push(node);
          }
          if (node.shadowRoot) roots.push(node.shadowRoot);
        }
      }
      return { active, visibleInputs };
    })
    .catch(() => null);
}

/**
 * Reports the list's response to one requested choice, never chooses an
 * alternative. A searchable list can report the choices a settled search
 * offered even when the picker does not expose its entire inventory.
 */
export async function choosePageOption(
  page: Page,
  locator: Locator,
  label: string,
  options?: ApplySelectOptionOptions,
): Promise<ApplyWriteResult> {
  const signal = options?.signal;
  const onProgress = options?.onProgress;
  signal?.throwIfAborted();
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
    signal?.throwIfAborted();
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
      result = await chooseNativeOption(
        native,
        label,
        requests,
        report,
        signal,
      );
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
        signal,
        onProgress,
      );
    }
    signal?.throwIfAborted();
    let popupMark: string | null = null;
    if (custom) {
      const list = await boundList(custom.scope, locator, custom.before, true);
      popupMark = list
        ? await attribute(list, LIST_MARK).catch(() => null)
        : null;
      if (!result.ok) await closeList(locator, list, signal);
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
      await closeList(locator, list, signal).catch(() => undefined);
    }
    signal?.throwIfAborted();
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
  if (controlState.selectedItems !== undefined) return null;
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

async function readInputValue(target: Locator): Promise<string> {
  return evaluatePresent(
    target,
    (element) =>
      element instanceof HTMLInputElement ||
      element instanceof HTMLTextAreaElement
        ? element.value
        : (element.textContent ?? ""),
    undefined,
  );
}

/**
 * True when typing into `searchInput` during a read-only inspection would
 * overwrite a committed single-select value (as opposed to an empty search
 * box, a floating popup filter, or pre-typed text in a multi-select whose
 * committed selections live in pills/chips).
 */
async function searchInputHoldsCommittedValue(
  locator: Locator,
  searchInput: Locator,
  priorValue: string,
  list?: Locator | null,
): Promise<boolean> {
  if (!priorValue.trim()) return false;
  const trigger = await presentControl(locator).catch(() => null);
  if (!trigger) return false;
  const searchEl =
    searchInput === locator
      ? trigger
      : await presentControl(searchInput).catch(() => null);
  const popupEl = list ? await presentControl(list).catch(() => null) : null;
  try {
    if (!searchEl) return false;
    return await trigger
      .evaluate(
        (element, { inputEl, listEl }) => {
          if (!(element instanceof Element) || !(inputEl instanceof Element))
            return false;
          const isOwnOrInline = element === inputEl || element.contains(inputEl);
          if (!isOwnOrInline) return false;
          if (
            element.getAttribute("aria-multiselectable") === "true" ||
            (listEl instanceof Element &&
              listEl.getAttribute("aria-multiselectable") === "true")
          ) {
            return false;
          }
          const hasMultiSelectContainer = [
            ...element.querySelectorAll(
              "[role='list'], [role='listitem'], [class*='multi-value__label'], [class*='multiValue'] [class*='label' i], [class*='chip' i], [class*='pill' i], [class*='token' i]",
            ),
          ].some(
            (node) =>
              node !== inputEl &&
              !node.contains(inputEl) &&
              (!listEl || !listEl.contains(node)),
          );
          return !hasMultiSelectContainer;
        },
        { inputEl: searchEl, listEl: popupEl },
      )
      .catch(() => searchInput === locator);
  } finally {
    if (searchEl && searchEl !== trigger) await searchEl.dispose();
    await popupEl?.dispose();
    await trigger.dispose();
  }
}

/** Open a picker, read its offered rows, and dismiss it without choosing. */
export async function inspectPagePicker(
  page: Page,
  locator: Locator,
  options?: ApplyInspectPickerOptions,
): Promise<ApplyPickerOptions> {
  const signal = options?.signal;
  const onProgress = options?.onProgress;
  signal?.throwIfAborted();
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
    const filtered = native.filter((text) => !PLACEHOLDER.test(text));
    return { options: filtered, searchable: false, totalCount: filtered.length };
  }
  const requests = watchControlRequests(page, locator);
  const query = options?.query?.trim() ?? "";
  try {
    const scope = (await requests.bound) ?? page;
    signal?.throwIfAborted();
    let before = await openListsBefore(locator);
    const editable = await isEditablePicker(locator);
    const typedSearch: { current: { input: Locator; restore: string } | null } =
      { current: null };
    let openContext: JSHandle<PickerOpenContext> | null = null;
    const dismiss = async () => {
      const list = await boundList(scope, locator, before, true).catch(
        () => null,
      );
      await closeList(locator, list, signal);
      if (signal?.aborted) return;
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
      } else if (
        searched.kind === "unsettled" ||
        searched.kind === "unbound"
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
      if ((await attribute(locator, "aria-expanded")) === "true") {
        await dismiss().catch(() => undefined);
        before = await openListsBefore(locator);
      }
      signal?.throwIfAborted();
      openContext = await capturePickerOpenContext(scope);
      const openedAt = Date.now();
      await openCustomList(scope, locator, before, signal);
      signal?.throwIfAborted();
      const initialList = await boundList(scope, locator, before, true);
      let searchInput = await findPickerSearchInput(
        locator,
        initialList,
        openContext,
      );
      let preservedCommittedValue = false;
      if (query && searchInput) {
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
      );
      const failure = requests.lookupFailure();
      if (failure) throw new Error(`The picker lookup failed: ${failure}`);
      if (shown.kind !== "settled")
        throw new Error("The picker did not show a settled option list.");
      searchInput =
        searchInput ??
        (await findPickerSearchInput(locator, shown.list, openContext));
      if (query && searchInput && !preservedCommittedValue) {
        const queried = await runQuerySearch(searchInput, shown.list);
        if (queried) {
          inspectedResult = queried;
          return inspectedResult;
        }
        preservedCommittedValue = true;
      }
      if (!preservedCommittedValue && searchInput) {
        const currentValue = await readInputValue(searchInput).catch(() => "");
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

async function isListOpen(
  locator: Locator,
  list?: Locator | null,
): Promise<boolean> {
  const expanded = await attribute(locator, "aria-expanded").catch(() => null);
  if (list) {
    const visible = (await readList(list).catch(() => null))?.visible;
    if (visible !== undefined) {
      return expanded === "false" ? false : visible;
    }
  }
  return expanded === "true";
}

async function waitNextFrame(
  locator: Locator,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) return;
  await evaluatePresent(
    locator,
    () =>
      new Promise<void>((resolve) => {
        let settled = false;
        let rafId: number | null = null;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(fallback);
          if (rafId !== null && typeof cancelAnimationFrame === "function") {
            cancelAnimationFrame(rafId);
          }
          resolve();
        };
        const fallback = setTimeout(finish, 32);
        if (typeof requestAnimationFrame === "function") {
          rafId = requestAnimationFrame(() => setTimeout(finish, 0));
        } else {
          setTimeout(finish, 0);
        }
      }),
    undefined,
  ).catch(() => undefined);
}

async function blurPickerControl(
  locator: Locator,
  search: Locator | null,
): Promise<void> {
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
  if (!blurred && search) {
    await search
      .evaluateAll((elements) => {
        for (const element of elements) (element as HTMLElement).blur();
      })
      .catch(() => undefined);
  }
}

/**
 * Leaves the picker the way a person leaves one they gave up on: focus moves
 * away first, which closes most lists without dispatching Escape to an
 * enclosing modal. Escape is only dispatched while the list is still confirmed
 * open, and never a second time once it closes.
 */
async function closeList(
  locator: Locator,
  list?: Locator | null,
  signal?: AbortSignal,
): Promise<void> {
  if (!(await isListOpen(locator, list))) {
    await blurPickerControl(locator, null);
    return;
  }
  const search = await findPickerSearchInput(locator, list).catch(() => null);
  await blurPickerControl(locator, search);
  await waitNextFrame(locator, signal);
  if (!(await isListOpen(locator, list))) return;
  if (signal?.aborted) {
    const primary = search && search !== locator ? search : locator;
    await evaluatePresent(
      primary,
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
    await blurPickerControl(locator, search);
    return;
  }

  const toggleableInDialog = await evaluatePresent(
    locator,
    (element) =>
      element.closest("dialog, [role='dialog'], [role='alertdialog']") !==
        null &&
      !(
        element.matches("input, textarea, [contenteditable='true']") &&
        !element.matches(
          "input[type='button'], :disabled, [readonly], [aria-readonly='true']",
        )
      ),
    undefined,
  ).catch(() => false);
  if (toggleableInDialog) {
    await clickPresent(locator).catch(() => undefined);
    await waitNextFrame(locator, signal);
    if (!(await isListOpen(locator, list))) {
      await blurPickerControl(locator, search);
      return;
    }
  }

  const dispatchEscape = (element: Element) => {
    element.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        code: "Escape",
        bubbles: true,
        cancelable: true,
        composed: true,
      }),
    );
  };
  const primary = search && search !== locator ? search : locator;
  await evaluatePresent(primary, dispatchEscape, undefined).catch(
    () => undefined,
  );
  await waitNextFrame(locator, signal);
  if (!(await isListOpen(locator, list))) {
    await blurPickerControl(locator, search);
    return;
  }

  if (search && search !== locator) {
    const triggerHandle = await presentControl(locator).catch(() => null);
    const searchHandle = await presentControl(search).catch(() => null);
    let triggerContainsSearch = false;
    try {
      if (triggerHandle && searchHandle) {
        triggerContainsSearch = await triggerHandle
          .evaluate(
            (el, target) =>
              el instanceof Element &&
              target instanceof Element &&
              el.contains(target),
            searchHandle,
          )
          .catch(() => false);
      }
    } finally {
      await searchHandle?.dispose();
      await triggerHandle?.dispose();
    }
    if (!triggerContainsSearch && (await isListOpen(locator, list))) {
      await evaluatePresent(locator, dispatchEscape, undefined).catch(
        () => undefined,
      );
      await waitNextFrame(locator, signal);
    }
  }
  if (!signal?.aborted && (await isListOpen(locator, list))) {
    const handle = await presentControl(primary).catch(() => null);
    try {
      await handle?.press("Escape", { timeout: 0 }).catch(() => undefined);
    } finally {
      await handle?.dispose().catch(() => undefined);
    }
    await waitNextFrame(locator, signal);
  }
  await blurPickerControl(locator, search);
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
  signal?: AbortSignal,
): Promise<ApplyWriteResult["optionList"]> {
  const scope = (await requests.bound) ?? page;
  let lastKey: string | null = null;
  let stableSince = Date.now();
  for (;;) {
    signal?.throwIfAborted();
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
    await pause(POLL_MS, signal);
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
  signal?: AbortSignal,
): Promise<ApplyWriteResult> {
  const wanted = normalizeOptionLabel(label);
  let lastKey = "";
  let stableSince = Date.now();
  for (;;) {
    signal?.throwIfAborted();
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
    await pause(POLL_MS, signal);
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

async function readList(
  list: Locator,
  filterHint?: string | null,
): Promise<ListState | null> {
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
    ),
    {
      loadingSource: LOADING_ROW.source,
      rowSelector: OPTION_ROW_SELECTOR,
    },
  ).catch(() => null);
  if (!read) return null;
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

export interface ReadWholeListOptions {
  allowRemotePagination?: boolean | undefined;
  filterHint?: string | null | undefined;
  signal?: AbortSignal | undefined;
  onProgress?: (() => void) | undefined;
}

const READ_LIST_PROGRESS_BINDING = "__nestorReadListProgress";
const progressDispatchers = new WeakMap<
  Page,
  { listeners: Map<string, () => void>; ready: Promise<boolean> }
>();

async function registerReadListProgress(
  page: Page,
  onProgress: () => void,
): Promise<{ token: string; dispose: () => void } | null> {
  let dispatcher = progressDispatchers.get(page);
  if (!dispatcher) {
    const listeners = new Map<string, () => void>();
    const ready = page
      .exposeFunction(READ_LIST_PROGRESS_BINDING, (token: string) => {
        try {
          listeners.get(token)?.();
        } catch {
          // Progress reporting must never interrupt list scanning.
        }
      })
      .then(() => true)
      .catch((error: unknown) => {
        if (
          error instanceof Error &&
          /has been already registered/iu.test(error.message)
        ) {
          return true;
        }
        return false;
      });
    dispatcher = { listeners, ready };
    progressDispatchers.set(page, dispatcher);
  }
  if (!(await dispatcher.ready)) return null;
  const token = Math.random().toString(36).slice(2);
  dispatcher.listeners.set(token, onProgress);
  return {
    token,
    dispose: () => {
      dispatcher.listeners.delete(token);
    },
  };
}

/**
 * Reads a list to its end, scrolling the ones that draw only what is in view,
 * and stops early at the wanted choice.
 */
export async function readWholeList(
  list: Locator,
  wanted: string | null,
  options?: ReadWholeListOptions,
): Promise<{ options: string[]; complete: boolean; found: string | null }> {
  const signal = options?.signal;
  const onProgress = options?.onProgress;
  signal?.throwIfAborted();
  const allowRemotePagination = options?.allowRemotePagination ?? true;
  const element = await presentControl(list);
  const ownerFrame =
    typeof element.ownerFrame === "function"
      ? await element.ownerFrame().catch(() => null)
      : null;
  const targetPage =
    typeof list.page === "function" ? list.page() : null;
  const progressBinding =
    onProgress && targetPage
      ? await registerReadListProgress(targetPage, onProgress)
      : null;
  const cancelKey = signal
    ? `__nestorReadListCancel_${Math.random().toString(36).slice(2)}`
    : null;
  const onAbort = () => {
    if (!cancelKey) return;
    const target = ownerFrame ?? targetPage;
    void target
      ?.evaluate((key: string) => {
        const scope = globalThis as Record<string, unknown>;
        scope[key] = true;
        const wake = scope[`${key}_wake`];
        if (typeof wake === "function") (wake as () => void)();
      }, cancelKey)
      .catch(() => undefined);
  };
  if (signal && cancelKey) {
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
  }
  try {
    const evaluate = element.evaluate.bind(element) as <Arg, Result>(
      read: (element: Element, arg: Arg) => Result | Promise<Result>,
      arg: Arg,
    ) => Promise<Result>;
    const result = await evaluate(
      withOptionReaders(
        async (
          element,
          input: {
            wanted: string | null;
            filterHint: string;
            loadingSource: string;
            placeholderSource: string;
            noResultsRowSource: string;
            rowSelector: string;
            allowRemotePagination: boolean;
            cancelKey: string | null;
            progressToken: string | null;
            progressBinding: string;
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
          const noResultsRow = new RegExp(input.noResultsRowSource, "iu");
          const isCancelled = () =>
            Boolean(
              input.cancelKey &&
                (globalThis as Record<string, unknown>)[input.cancelKey],
            );
          let wakeCancel: (() => void) | null = null;
          let wakeMutation: (() => void) | null = null;
          if (input.cancelKey) {
            (globalThis as Record<string, unknown>)[`${input.cancelKey}_wake`] =
              () => {
                wakeCancel?.();
              };
          }
          const wait = (ms: number) =>
            new Promise<void>((resolve) => {
              if (isCancelled()) {
                resolve();
                return;
              }
              let settled = false;
              const finish = () => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                if (wakeCancel === finish) wakeCancel = null;
                resolve();
              };
              const timer = setTimeout(finish, ms);
              wakeCancel = finish;
            });
          const nextTick = () =>
            new Promise<void>((resolve) => {
              if (isCancelled()) {
                resolve();
                return;
              }
              let settled = false;
              let rafId: number | null = null;
              const finish = () => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                if (
                  rafId !== null &&
                  typeof cancelAnimationFrame === "function"
                ) {
                  cancelAnimationFrame(rafId);
                }
                if (wakeCancel === finish) wakeCancel = null;
                resolve();
              };
              const timer = setTimeout(finish, 16);
              if (typeof requestAnimationFrame === "function") {
                rafId = requestAnimationFrame(finish);
              }
              wakeCancel = finish;
            });
          const drawn = (node: Element) => {
            if (node.getClientRects().length === 0) return false;
            const style = getComputedStyle(node);
            return (
              !["hidden", "collapse"].includes(style.visibility) &&
              style.opacity !== "0"
            );
          };
          const scrollable = (node: Element | null): node is HTMLElement =>
            node instanceof HTMLElement &&
            node.scrollHeight > node.clientHeight + 4 &&
            /auto|scroll/u.test(getComputedStyle(node).overflowY);
          // Observe only the list (plus open shadow roots and referenced
          // aria-labelledby targets) so unrelated document/highlight churn
          // never forces O(N^2) style and label re-scans across scroll steps.
          let structureChanged = true;
          let labelsChanged = false;
          let domMutated = false;
          let revision = 0;
          let descendants: Element[] = [];
          let rows: Element[] = [];
          let rowSet = new Set<Element>();
          const labels = new WeakMap<Element, string>();
          const observers = new Map<Node, MutationObserver>();
          const linkedObservers = new Map<Node, MutationObserver>();
          const linkedToRows = new Map<Element, Set<Element>>();
          const ATTRIBUTE_FILTER = [
            "role",
            "hidden",
            "inert",
            "disabled",
            "aria-disabled",
            "aria-hidden",
            "aria-label",
            "aria-labelledby",
            "aria-setsize",
            "aria-posinset",
            "aria-busy",
            "style",
            "class",
          ];
          const invalidateNodeLabels = (target: Node) => {
            const el = target instanceof Element ? target : target.parentElement;
            if (!el) return;
            const row = el.closest(input.rowSelector);
            if (row) labels.delete(row);
            const labelAncestor = el.closest("label");
            if (labelAncestor) {
              for (const inp of labelAncestor.querySelectorAll(
                "input[type='checkbox'], input[type='radio']",
              )) {
                labels.delete(inp);
              }
            }
            for (
              let cur: Element | null = el;
              cur && cur !== element;
              cur = cur.parentElement
            ) {
              if (cur.shadowRoot) {
                for (const r of rows) {
                  if (cur.shadowRoot.contains(r)) labels.delete(r);
                }
              }
            }
            if (labels.has(el)) labels.delete(el);
          };
          const handleListRecords = (records: MutationRecord[]) => {
            for (const record of records) {
              if (record.type === "childList") {
                structureChanged = true;
                domMutated = true;
                invalidateNodeLabels(record.target);
                continue;
              }
              if (record.type === "characterData") {
                labelsChanged = true;
                domMutated = true;
                invalidateNodeLabels(record.target);
                continue;
              }
              if (record.type === "attributes") {
                const attr = record.attributeName;
                if (attr === "aria-label" || attr === "aria-labelledby") {
                  labelsChanged = true;
                  domMutated = true;
                  invalidateNodeLabels(record.target);
                  if (attr === "aria-labelledby") structureChanged = true;
                  continue;
                }
                if (attr === "style" || attr === "class") {
                  if (
                    record.target instanceof Element &&
                    rowSet.has(record.target)
                  ) {
                    // Highlight/active-row class churn on a still-visible row
                    // does not alter its label or the rest of the list.
                    if (!drawn(record.target)) {
                      structureChanged = true;
                      domMutated = true;
                    }
                    continue;
                  }
                  structureChanged = true;
                  domMutated = true;
                  continue;
                }
                structureChanged = true;
                domMutated = true;
              }
            }
            if (domMutated) wakeMutation?.();
          };
          const watch = (root: Node) => {
            if (observers.has(root)) return;
            const observer = new MutationObserver(handleListRecords);
            observer.observe(root, {
              childList: true,
              subtree: true,
              attributes: true,
              attributeFilter: ATTRIBUTE_FILTER,
              characterData: true,
            });
            observers.set(root, observer);
          };
          const watchLinked = (target: Element) => {
            if (linkedObservers.has(target)) return;
            const observer = new MutationObserver(() => {
              const affected = linkedToRows.get(target);
              if (affected) {
                for (const row of affected) labels.delete(row);
              }
              labelsChanged = true;
              domMutated = true;
              wakeMutation?.();
            });
            observer.observe(target, {
              childList: true,
              subtree: true,
              attributes: true,
              characterData: true,
            });
            linkedObservers.set(target, observer);
          };
          const syncLinkedLabels = (currentRows: Element[]) => {
            for (const row of currentRows) {
              const ids = (row.getAttribute("aria-labelledby") ?? "")
                .trim()
                .split(/\s+/u)
                .filter(Boolean);
              if (!ids.length) continue;
              const root = row.getRootNode();
              for (const id of ids) {
                const target =
                  (root instanceof Document || root instanceof ShadowRoot
                    ? root.getElementById(id)
                    : null) ?? row.ownerDocument.getElementById(id);
                if (!target) continue;
                let mapped = linkedToRows.get(target);
                if (!mapped) {
                  mapped = new Set<Element>();
                  linkedToRows.set(target, mapped);
                }
                mapped.add(row);
                watchLinked(target);
              }
            }
          };
          const drainMutations = () => {
            for (const observer of observers.values()) {
              const records = observer.takeRecords();
              if (records.length) handleListRecords(records);
            }
            for (const [target, observer] of linkedObservers.entries()) {
              if (observer.takeRecords().length) {
                const affected = linkedToRows.get(target as Element);
                if (affected) {
                  for (const row of affected) labels.delete(row);
                }
                labelsChanged = true;
                domMutated = true;
              }
            }
            // Attaching a shadow root itself emits no mutation record.
            if (
              !structureChanged &&
              descendants.some(
                (node) => node.shadowRoot && !observers.has(node.shadowRoot),
              )
            ) {
              structureChanged = true;
              domMutated = true;
            }
          };
          watch(element);
          const refresh = () => {
            drainMutations();
            if (!structureChanged && !labelsChanged) return;
            if (structureChanged) {
              descendants = nodes(element, watch);
              rows = rowElements(descendants, input.rowSelector, drawn);
              rowSet = new Set(rows);
              syncLinkedLabels(rows);
              structureChanged = false;
            }
            labelsChanged = false;
            revision++;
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
            const isLoading = () =>
              element.getAttribute("aria-busy") === "true" ||
              (scroller !== null &&
                scroller !== element &&
                scroller.getAttribute("aria-busy") === "true") ||
              descendants.some(
                (node) =>
                  node.matches("[aria-busy='true'], [role='progressbar']") &&
                  drawn(node),
              ) ||
              rows.some((option) => loadingRow.test(rowLabel(option)));
            const waitForMutation = (ms: number) =>
              new Promise<void>((resolve) => {
                if (isCancelled() || domMutated || isLoading()) {
                  resolve();
                  return;
                }
                let settled = false;
                const finish = () => {
                  if (settled) return;
                  settled = true;
                  clearTimeout(timer);
                  if (wakeCancel === finish) wakeCancel = null;
                  if (wakeMutation === finish) wakeMutation = null;
                  resolve();
                };
                const timer = setTimeout(finish, ms);
                wakeCancel = finish;
                wakeMutation = finish;
              });
            const seen = new Map<string, string>();
            const choices = new Map<string, string>();
            let collectedRevision = -1;
            let lastFound: string | null = null;
            const collect = (): string | null => {
              refresh();
              if (collectedRevision === revision) return lastFound;
              collectedRevision = revision;
              let found: string | null = null;
              const visibleRows: {
                option: Element;
                text: string;
                disabled: boolean;
                notice: boolean;
              }[] = [];
              for (const option of rows) {
                if (option.getClientRects().length === 0) continue;
                const text = rowLabel(option);
                if (!text || loadingRow.test(text)) continue;
                visibleRows.push({
                  option,
                  text,
                  disabled:
                    option.closest("[aria-disabled='true'], [disabled]") !==
                    null,
                  notice:
                    option.matches(
                      "[role='status'], [role='alert'], [class*='empty' i], [class*='no-result' i], [class*='noresult' i], [class*='no-option' i], [class*='nooption' i], [class*='message' i]",
                    ) ||
                    option.closest(
                      "[role='status'], [role='alert'], [class*='empty' i], [class*='no-result' i], [class*='noresult' i], [class*='no-option' i], [class*='nooption' i]",
                    ) !== null,
                });
              }
              const enabledRows = visibleRows.filter(
                (row) => !row.disabled && !placeholder.test(row.text),
              );
              const matchesHint = (row: { text: string; notice: boolean }) =>
                !row.notice &&
                Boolean(input.filterHint) &&
                normalize(row.text).includes(input.filterHint);
              const allEmptySentinels =
                seen.size === 0 &&
                enabledRows.length > 0 &&
                enabledRows.every(
                  (row) => noResultsRow.test(row.text) && !matchesHint(row),
                );
              for (const row of visibleRows) {
                if (
                  noResultsRow.test(row.text) &&
                  (row.disabled ||
                    row.notice ||
                    (allEmptySentinels && !matchesHint(row)))
                )
                  continue;
                const key = normalize(row.text);
                if (!seen.has(key)) seen.set(key, row.text);
                if (placeholder.test(row.text) || row.disabled) continue;
                if (!choices.has(key)) choices.set(key, row.text);
                if (key === input.wanted) found ??= row.text;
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
                  Number(option.getAttribute("aria-setsize") ?? 0) >
                    seen.size ||
                  Number(option.getAttribute("aria-posinset") ?? 0) > seen.size,
              );
            const isVirtualizedScroller = (): boolean => {
              if (!scroller || rows.length === 0) return false;
              if (windowed()) return true;
              const vr = scroller.getBoundingClientRect();
              if (vr.height < scroller.clientHeight - 2) return false;
              let minTop = Infinity;
              let maxBottom = -Infinity;
              let sumHeights = 0;
              let measuredRows = 0;
              for (const row of rows) {
                const rect = row.getBoundingClientRect();
                if (rect.height <= 0) continue;
                measuredRows++;
                sumHeights += rect.height;
                if (rect.top < minTop) minTop = rect.top;
                if (rect.bottom > maxBottom) maxBottom = rect.bottom;
              }
              if (
                measuredRows === 0 ||
                !Number.isFinite(minTop) ||
                !Number.isFinite(maxBottom)
              )
                return false;
              const avgRowHeight = sumHeights / measuredRows;
              const renderedSpan = Math.max(maxBottom - minTop, sumHeights);
              const scrollerStyle = getComputedStyle(scroller);
              const paddingY =
                (parseFloat(scrollerStyle.paddingTop) || 0) +
                (parseFloat(scrollerStyle.paddingBottom) || 0);
              const unrenderedGap =
                scroller.scrollHeight - paddingY - renderedSpan;
              return unrenderedGap > Math.max(avgRowHeight * 0.65, 8);
            };
            const viewportCovered = (): boolean => {
              if (!scroller) return true;
              if (rows.length === 0) return false;
              const vr = scroller.getBoundingClientRect();
              if (vr.height <= 0) return true;
              let minTop = Infinity;
              let maxBottom = -Infinity;
              let count = 0;
              for (const row of rows) {
                const rect = row.getBoundingClientRect();
                if (rect.height <= 0) continue;
                if (rect.bottom > vr.top + 1 && rect.top < vr.bottom - 1) {
                  count++;
                  if (rect.top < minTop) minTop = rect.top;
                  if (rect.bottom > maxBottom) maxBottom = rect.bottom;
                }
              }
              if (count === 0) return false;
              const fitsWithoutScroll =
                scroller.scrollHeight <= scroller.clientHeight + 2;
              if (fitsWithoutScroll) return true;
              const gapLimit = Math.min(vr.height * 0.35, 90);
              if (maxBottom < vr.bottom - gapLimit) return false;
              if (scroller.scrollTop > 40 && minTop > vr.top + gapLimit)
                return false;
              return true;
            };
            let virtualized = false;
            let sawUncoveredGap = false;
            let consecutiveStaticVirtualSteps = 0;
            const done = (complete: boolean, found: string | null) => ({
              options: [...choices.values()],
              complete:
                found === null && complete && !windowed() && !sawUncoveredGap,
              found,
            });
            let lastProgressSeen = 0;
            let scrollSteps = 0;
            let lastProgressStep = 0;
            const emitProgressIfAdvanced = () => {
              if (!input.progressToken || seen.size <= lastProgressSeen) return;
              lastProgressSeen = seen.size;
              lastProgressStep = scrollSteps;
              const reportProgress = (globalThis as Record<string, unknown>)[
                input.progressBinding
              ];
              if (typeof reportProgress === "function") {
                void Promise.resolve(
                  (reportProgress as (token: string) => unknown)(
                    input.progressToken,
                  ),
                ).catch(() => undefined);
              }
            };
            const settleScrollStep = async () => {
              await nextTick();
              if (isCancelled()) return;
              drainMutations();
              refresh();
              virtualized ||= isVirtualizedScroller();
              if (!input.allowRemotePagination && isLoading()) return;
              if (virtualized) {
                const needsCoverageWait = !viewportCovered();
                if (
                  !domMutated &&
                  !isLoading() &&
                  (needsCoverageWait || consecutiveStaticVirtualSteps < 2)
                ) {
                  await waitForMutation(260);
                  if (isCancelled()) return;
                  drainMutations();
                  refresh();
                }
                if (!domMutated && !isLoading() && !viewportCovered()) {
                  await waitForMutation(750);
                  if (isCancelled()) return;
                  drainMutations();
                  refresh();
                }
                if (domMutated && !isLoading()) {
                  consecutiveStaticVirtualSteps = 0;
                  // Allow one frame for layout/ResizeObserver height updates
                  // in dynamic-height virtualized lists.
                  await nextTick();
                  if (isCancelled()) return;
                  drainMutations();
                  refresh();
                } else if (!isLoading()) {
                  consecutiveStaticVirtualSteps++;
                }
                if (!isLoading() && !viewportCovered()) {
                  sawUncoveredGap = true;
                }
              } else if (domMutated || isLoading()) {
                await wait(isLoading() ? 120 : 16);
                if (isCancelled()) return;
                drainMutations();
                refresh();
              }
            };
            let found = collect();
            lastProgressSeen = seen.size;
            if (found !== null || !scroller)
              return done(!isLoading(), found);
            if (isCancelled()) return done(false, null);
            virtualized ||= isVirtualizedScroller();
            if (scroller.scrollTop !== 0 || rows.length === 0) {
              domMutated = false;
              scroller.scrollTop = 0;
              // Background Chromium coalesces native scroll events until a frame.
              // Notify the virtual list at each position before advancing, so its
              // render callback sees every window rather than only the last one.
              scroller.dispatchEvent(new Event("scroll"));
              await settleScrollStep();
            }
            const initialFirstRow = rows[0] ?? null;
            let endSettledAtScrollTop: number | null = null;
            while (true) {
              if (isCancelled()) return done(false, null);
              found = collect();
              if (found !== null) {
                emitProgressIfAdvanced();
                return done(true, found);
              }
              if (scrollSteps - lastProgressStep >= 5) {
                emitProgressIfAdvanced();
              }
              if (!input.allowRemotePagination && isLoading()) {
                return done(false, null);
              }
              const atEnd =
                scroller.scrollTop + scroller.clientHeight >=
                scroller.scrollHeight - 2;
              if (atEnd) {
                const height = scroller.scrollHeight;
                const size = seen.size;
                if (!input.allowRemotePagination) {
                  if (isLoading()) return done(false, null);
                  if (
                    scrollSteps > 0 &&
                    !domMutated &&
                    endSettledAtScrollTop !== scroller.scrollTop &&
                    (virtualized ||
                      isVirtualizedScroller() ||
                      !viewportCovered())
                  ) {
                    endSettledAtScrollTop = scroller.scrollTop;
                    await waitForMutation(260);
                    if (isCancelled()) return done(false, null);
                    drainMutations();
                    refresh();
                    if (isLoading() || scroller.scrollHeight > height + 4) {
                      return done(false, null);
                    }
                    found = collect();
                    if (found !== null) {
                      emitProgressIfAdvanced();
                      return done(true, found);
                    }
                    if (
                      scroller.scrollTop + scroller.clientHeight <
                      scroller.scrollHeight - 2
                    ) {
                      continue;
                    }
                  }
                  return done(true, null);
                }
                // A list that loads more at its end gets a moment to do so.
                for (let waited = 0; waited < 1_000; waited += 200) {
                  await wait(200);
                  if (isCancelled()) return done(false, null);
                  found = collect();
                  if (found !== null) {
                    emitProgressIfAdvanced();
                    return done(true, found);
                  }
                  if (scroller.scrollHeight > height || seen.size > size) break;
                }
                if (scroller.scrollHeight <= height && seen.size <= size) {
                  return done(!isLoading(), null);
                }
                emitProgressIfAdvanced();
              }
              const beforeScroll = scroller.scrollTop;
              const beforeHeight = scroller.scrollHeight;
              const beforeRowCount = rows.length;
              const wasNearEnd =
                beforeScroll + scroller.clientHeight >=
                beforeHeight - Math.max(scroller.clientHeight * 0.5, 40);
              domMutated = false;
              scroller.scrollTop += Math.max(scroller.clientHeight * 0.8, 40);
              scrollSteps++;
              scroller.dispatchEvent(new Event("scroll"));
              await settleScrollStep();
              if (isCancelled()) return done(false, null);
              if (!input.allowRemotePagination) {
                if (isLoading()) return done(false, null);
                const hitEndAfterScroll =
                  scroller.scrollTop + scroller.clientHeight >=
                  beforeHeight - 4;
                if (
                  (wasNearEnd || hitEndAfterScroll) &&
                  initialFirstRow !== null &&
                  initialFirstRow.isConnected &&
                  rows.length > beforeRowCount &&
                  scroller.scrollHeight >
                    beforeHeight + Math.max(scroller.clientHeight * 0.5, 40)
                ) {
                  return done(false, null);
                }
              }
              if (scroller.scrollTop === beforeScroll) {
                // The requested scroll did not move. Return the observed options
                // as incomplete so the model can choose another interaction.
                return done(false, collect());
              }
            }
          } finally {
            for (const observer of observers.values()) observer.disconnect();
            for (const observer of linkedObservers.values())
              observer.disconnect();
            if (input.cancelKey) {
              const scope = globalThis as Record<string, unknown>;
              delete scope[input.cancelKey];
              delete scope[`${input.cancelKey}_wake`];
            }
          }
        },
      ),
      {
        wanted,
        filterHint: options?.filterHint
          ? normalizeOptionLabel(options.filterHint)
          : (wanted ?? ""),
        loadingSource: LOADING_ROW.source,
        placeholderSource: PLACEHOLDER.source,
        noResultsRowSource: NO_RESULTS_ROW.source,
        rowSelector: OPTION_ROW_SELECTOR,
        allowRemotePagination,
        cancelKey,
        progressToken: progressBinding?.token ?? null,
        progressBinding: READ_LIST_PROGRESS_BINDING,
      },
    );
    signal?.throwIfAborted();
    return result;
  } finally {
    progressBinding?.dispose();
    if (signal && cancelKey) {
      signal.removeEventListener("abort", onAbort);
    }
    await element.dispose();
  }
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
    (await attribute(locator, "aria-expanded")) === "true" ||
    (await evaluatePresent(
      locator,
      (element) => {
        const wrapper = element.closest(
          "[role='combobox'], [data-prompt], [data-automation-id*='multiSelect' i], [data-automation-id*='selectWidget' i]",
        );
        if (!wrapper) return false;
        if (wrapper.getAttribute("aria-expanded") === "true") return true;
        return (
          wrapper.querySelector("[aria-expanded='true']") !== null &&
          wrapper.querySelectorAll(
            "input:not([type='hidden']), select, textarea, [role='combobox']",
          ).length <= 1
        );
      },
      undefined,
    ).catch(() => false));
  const facts = await listFacts(locator);
  const adjacentPopups = alreadyExpanded
    ? facts.filter((list) => list.relation === "popup" && list.adjacent)
    : [];
  const omittedMark =
    adjacentPopups.length === 1 ? adjacentPopups[0]!.mark : null;
  return Object.fromEntries(
    facts
      .filter((list) => list.mark !== omittedMark)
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
  allowChanged = false,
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
  const mark = pickLookupList(
    await listFacts(locator),
    before,
    freshOnly,
    allowChanged,
  );
  if (mark) return scope.locator(`[${LIST_MARK}="${mark}"]`);
  return findStructuredPopup(scope, locator);
}

async function openCustomList(
  scope: Frame | Page,
  locator: Locator,
  before: ListsBefore,
  signal?: AbortSignal,
): Promise<void> {
  const isOpen = async () => {
    const expanded = await attribute(locator, "aria-expanded");
    if (expanded === "true" || expanded === "false") return expanded === "true";
    const list = await boundList(scope, locator, before, true);
    return list !== null && (await readList(list))?.visible === true;
  };

  // A click could close an already-open picker. On some comboboxes it only
  // focuses the input, so use the keyboard to open the popup if still closed.
  signal?.throwIfAborted();
  if (await isOpen()) return;
  await clickPresent(locator, signal);
  signal?.throwIfAborted();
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
    signal?.throwIfAborted();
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
  signal?: AbortSignal,
): Promise<void> {
  const MAX_ROUNDS = 3;
  const MAX_CLICKS_PER_ROUND = 12;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    signal?.throwIfAborted();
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
    await pause(200, signal);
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
      const cleanChip = (node: HTMLElement) => {
        const clone = node.cloneNode(true) as HTMLElement;
        for (const noise of clone.querySelectorAll(
          "button, [role='button'], svg, [aria-hidden='true'], [aria-label*='remove' i], [aria-label*='clear' i], [aria-label*='delete' i], [class*='remove' i], [class*='clear' i], [class*='delete' i], [class*='close' i], script, style, noscript, template",
        )) {
          noise.remove();
        }
        const raw = (clone.textContent ?? "").trim() || (node.innerText ?? "");
        return raw
          .replace(/,?\s*press\s+delete\s+to\s+clear\s+value\.?/giu, "")
          .replace(/^\s*[×✕✖✗✘]\s*/u, "")
          .replace(/\s*[×✕✖✗✘]\s*$/u, "")
          .replace(/\s+/gu, " ")
          .trim();
      };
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
  const cleanHeldItem = (value: string) =>
    value
      .replace(/,?\s*press\s+delete\s+to\s+clear\s+value\.?/giu, "")
      .replace(/^\s*[×✕✖✗✘]\s*/u, "")
      .replace(/\s*[×✕✖✗✘]\s*$/u, "")
      .replace(/\s+/gu, " ")
      .trim();
  return {
    labels: [
      ...new Set(
        [
          composite?.selectedOptionLabel ?? "",
          ...(composite?.selectedItems ?? []),
          ...own.labels,
          ...held.map(cleanHeldItem),
        ]
          .map(clean)
          .filter(Boolean),
      ),
    ],
    value: clean(own.value),
    editable: own.editable,
  };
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
  signal?: AbortSignal,
): Promise<ApplyWriteResult> {
  signal?.throwIfAborted();
  const popupMark = await attribute(list, LIST_MARK).catch(() => null);
  const before = await shownChoices(locator, popupMark);
  signal?.throwIfAborted();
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
    signal?.throwIfAborted();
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
    await pause(POLL_MS, signal);
    shown = await shownChoices(locator, popupMark);
  }
  await closeList(locator, list, signal);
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
  signal?: AbortSignal,
  openedAt?: number,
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
    signal?.throwIfAborted();
    requests.checkPage();
    const list = await boundList(scope, locator, before, true, searched);
    signal?.throwIfAborted();
    const state = list ? await readList(list) : null;
    signal?.throwIfAborted();
    const busy =
      (state?.loading ?? false) ||
      (await attribute(locator, "aria-busy")) === "true";
    signal?.throwIfAborted();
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
      const activity = requests.activity();
      const staticListReady =
        wanted === null &&
        !searched &&
        state.options.length > 0 &&
        !activity.pending &&
        (openedAt === undefined || activity.lastAt < openedAt) &&
        stableFor >= STATIC_PICKER_STABLE_MS;
      if (state.visible && !busy && (stableFor >= STABLE_MS || staticListReady)) {
        if (wanted === null && !searched) {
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
    await pause(POLL_MS, signal);
  }
}

async function chooseCustomOption(
  scope: Frame | Page,
  locator: Locator,
  label: string,
  requests: ControlRequests,
  report: ListReport,
  before: ListsBefore,
  signal?: AbortSignal,
  onProgress?: () => void,
): Promise<ApplyWriteResult> {
  signal?.throwIfAborted();
  const customState = (
    await locator.evaluateAll(collectCustomComboboxStates, [0])
  )[0]?.[1];
  const activePopup = await boundList(scope, locator, before, true);
  const activePopupMark = activePopup
    ? await attribute(activePopup, LIST_MARK).catch(() => null)
    : null;
  const committedOwnItems = await readCommittedOwnListboxItems(
    locator,
    LIST_MARK,
    activePopupMark,
  );
  const wanted = normalizeOptionLabel(label);
  const alreadySelected =
    (customState?.selectedOptionLabel &&
      normalizeOptionLabel(customState.selectedOptionLabel) === wanted) ||
    (customState?.selectedItems.length === 1 &&
      normalizeOptionLabel(customState.selectedItems[0]!) === wanted) ||
    (committedOwnItems.length === 1 &&
      normalizeOptionLabel(committedOwnItems[0]!) === wanted);
  if (alreadySelected) {
    await closeList(locator, activePopup, signal);
    const retained = (await shownChoices(locator, activePopupMark)).labels.find(
      (value) => normalizeOptionLabel(value) === wanted,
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
    signal,
    onProgress,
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

async function pressEnterForSearch(
  searchInput: Locator,
  signal?: AbortSignal,
): Promise<boolean> {
  signal?.throwIfAborted();
  const activeDescendant = await attribute(
    searchInput,
    "aria-activedescendant",
  ).catch(() => null);
  if (activeDescendant) return false;
  const element = await presentControl(searchInput).catch(() => null);
  if (!element) return false;
  try {
    signal?.throwIfAborted();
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

const PICKER_SEARCH_MARK = "data-nestor-popup-search";

/**
 * Source-generic search input detection for a picker:
 * (a) editable trigger itself,
 * (b) visible editable search/text input directly inside the trigger control,
 * (c) single editable search/text input inside the nearest floating/popup root
 *     around `list` (stopping before body/html/form and rejecting unrelated
 *     form controls),
 * (d) activeElement when opening moved focus into a visible editable search/text
 *     input inside that floating popup root or inside the trigger's own wrapper.
 */
async function findPickerSearchInput(
  locator: Locator,
  list?: Locator | null,
  openContext?: JSHandle<PickerOpenContext> | null,
): Promise<Locator | null> {
  if (await isEditablePicker(locator).catch(() => false)) return locator;
  const trigger = await presentControl(locator).catch(() => null);
  if (!trigger) return null;
  const popup = list ? await presentControl(list).catch(() => null) : null;
  try {
    const mark = await trigger
      .evaluate(
        (
          element,
          { popupEl, previousContext, hasPreviousContext, controlSelector, markAttr },
        ) => {
          if (!(element instanceof Element)) return null;
          const previousActive = previousContext?.active ?? null;
          const previousVisibleInputs = previousContext?.visibleInputs ?? [];
          const parentOf = (node: Element): Element | null => {
            if (node.parentElement) return node.parentElement;
            const root = node.getRootNode();
            return root instanceof ShadowRoot ? root.host : null;
          };
          const isDrawn = (node: Element) => {
            if (node.getClientRects().length === 0) return false;
            const style = getComputedStyle(node);
            return (
              !["hidden", "collapse"].includes(style.visibility) &&
              style.opacity !== "0"
            );
          };
          const isVisiblySized = (node: Element) => {
            if (!isDrawn(node)) return false;
            const rect = node.getBoundingClientRect();
            return rect.width > 2 || rect.height > 2;
          };
          const isEditableSearchInput = (
            node: Element | null,
          ): node is HTMLInputElement =>
            node instanceof HTMLInputElement &&
            node !== element &&
            node.matches(
              "input[type='search'], input[type='text'], input:not([type])",
            ) &&
            isDrawn(node) &&
            !node.matches(":disabled, [readonly], [aria-readonly='true']");
          const queryDeep = (root: Element, selector: string): Element[] => {
            const out: Element[] = [];
            const scopes: Array<Element | ShadowRoot> = [root];
            if (root.shadowRoot) scopes.push(root.shadowRoot);
            for (let i = 0; i < scopes.length; i++) {
              const scope = scopes[i]!;
              for (const node of scope.querySelectorAll("*")) {
                if (node.matches(selector)) out.push(node);
                if (node.shadowRoot) scopes.push(node.shadowRoot);
              }
            }
            return out;
          };
          const searchInputs = (container: Element) =>
            queryDeep(
              container,
              "input[type='search'], input[type='text'], input:not([type])",
            ).filter(isEditableSearchInput);
          const hasUnrelatedControls = (
            container: Element,
            allowed: Element,
          ) =>
            queryDeep(container, controlSelector).some(
              (node) =>
                node !== allowed &&
                !allowed.contains(node) &&
                node !== element &&
                !element.contains(node) &&
                (!popupEl || (node !== popupEl && !popupEl.contains(node))) &&
                isVisiblySized(node),
            );
          const tokenList = (node: Element | null, attr: string) =>
            (node?.getAttribute(attr) ?? "")
              .trim()
              .split(/\s+/u)
              .filter(Boolean);
          const linksToPicker = (candidate: Element): boolean => {
            const popupId = popupEl instanceof Element ? popupEl.id.trim() : "";
            if (popupId) {
              if (
                tokenList(candidate, "aria-controls").includes(popupId) ||
                tokenList(candidate, "aria-owns").includes(popupId)
              ) {
                return true;
              }
            }
            const candidateId = candidate.id?.trim() ?? "";
            if (candidateId) {
              if (
                tokenList(element, "aria-controls").includes(candidateId) ||
                tokenList(element, "aria-owns").includes(candidateId)
              ) {
                return true;
              }
            }
            const activeDescendant = candidate
              .getAttribute("aria-activedescendant")
              ?.trim();
            if (activeDescendant && popupEl) {
              const root = candidate.getRootNode();
              const target =
                (root instanceof Document || root instanceof ShadowRoot
                  ? root.getElementById(activeDescendant)
                  : null) ??
                candidate.ownerDocument.getElementById(activeDescendant);
              if (target && popupEl.contains(target)) return true;
            }
            return false;
          };
          const wasVisibleBefore = (candidate: Element): boolean =>
            hasPreviousContext && previousVisibleInputs.includes(candidate);
          const isFloatingRoot = (node: Element) => {
            const position = getComputedStyle(node).position;
            if (position === "fixed" || position === "absolute") return true;
            if (node instanceof HTMLDialogElement && node.open) return true;
            try {
              if (node.matches(":popover-open")) return true;
            } catch {
              // Popover pseudo-class unsupported.
            }
            return false;
          };
          const isPopupContainer = (node: Element) =>
            isFloatingRoot(node) ||
            node.matches(
              "dialog, [role='dialog'], [role='menu'], [popover], [class*='popup' i], [class*='menu' i], [class*='popover' i], [class*='dropdown' i]",
            );
          const isPickerOwnedInput = (candidate: Element) =>
            linksToPicker(candidate) || !wasVisibleBefore(candidate);
          const markInput = (input: Element) => {
            const existing =
              input.getAttribute(markAttr) ||
              Math.random().toString(36).slice(2);
            input.setAttribute(markAttr, existing);
            return existing;
          };

          // (b) Inline editable search input directly inside the trigger control.
          const inlineInputs = searchInputs(element).filter(
            (node) => !popupEl || !popupEl.contains(node),
          );
          if (inlineInputs.length === 1) {
            return markInput(inlineInputs[0]!);
          }

          // (c) Nearest floating/popup root around list (stopping before body/html/form).
          let floatingRoot: Element | null = null;
          if (popupEl instanceof Element) {
            const direct = searchInputs(popupEl);
            if (
              direct.length === 1 &&
              !hasUnrelatedControls(popupEl, direct[0]!)
            ) {
              return markInput(direct[0]!);
            }
            for (
              let at: Element | null = parentOf(popupEl);
              at && !at.matches("body, html, form");
              at = parentOf(at)
            ) {
              const containsControl = at.contains(element);
              if (!containsControl) {
                if (isPopupContainer(at)) {
                  const found = searchInputs(at);
                  if (
                    found.length === 1 &&
                    !hasUnrelatedControls(at, found[0]!) &&
                    isPickerOwnedInput(found[0]!)
                  ) {
                    return markInput(found[0]!);
                  }
                  if (!floatingRoot && isFloatingRoot(at)) {
                    floatingRoot = at;
                  }
                }
              } else if (
                !at.matches(
                  "form, dialog, [role='dialog'], [role='alertdialog'], main, section, fieldset, article, nav, aside",
                ) &&
                at.matches(
                  "[role='menu'], [popover], [class*='popup' i], [class*='menu' i], [class*='popover' i], [class*='dropdown' i]",
                )
              ) {
                const found = searchInputs(at);
                if (
                  found.length === 1 &&
                  !hasUnrelatedControls(at, found[0]!) &&
                  isPickerOwnedInput(found[0]!)
                ) {
                  return markInput(found[0]!);
                }
              }
            }
          }

          // (d) Focus moved into a visible editable search input inside the
          // floating popup root or newly revealed / ARIA-linked inside the
          // trigger's own control wrapper (never an already-visible unrelated field).
          let active: Element | null = element.ownerDocument.activeElement;
          while (active?.shadowRoot?.activeElement) {
            active = active.shadowRoot.activeElement;
          }
          const focusMoved = !hasPreviousContext || active !== previousActive;
          if (focusMoved && isEditableSearchInput(active)) {
            if (
              element.contains(active) ||
              (popupEl instanceof Element && popupEl.contains(active))
            ) {
              return markInput(active);
            }
            if (
              floatingRoot &&
              floatingRoot.contains(active) &&
              !hasUnrelatedControls(floatingRoot, active) &&
              isPickerOwnedInput(active)
            ) {
              return markInput(active);
            }
            if (popupEl instanceof Element) {
              for (
                let at: Element | null = parentOf(popupEl);
                at && !at.matches("body, html, form");
                at = parentOf(at)
              ) {
                if (!at.contains(element) && at.contains(active)) {
                  if (
                    isPopupContainer(at) &&
                    !hasUnrelatedControls(at, active) &&
                    isPickerOwnedInput(active)
                  ) {
                    return markInput(active);
                  }
                  break;
                }
              }
            }
            if (hasPreviousContext) {
              for (
                let at: Element | null = parentOf(element);
                at &&
                !at.matches(
                  "body, html, form, dialog, [role='dialog'], [role='alertdialog'], main, section, fieldset, article, nav, aside",
                );
                at = parentOf(at)
              ) {
                if (at.contains(active)) {
                  if (
                    !hasUnrelatedControls(at, active) &&
                    (linksToPicker(active) || !wasVisibleBefore(active))
                  ) {
                    return markInput(active);
                  }
                  break;
                }
              }
            }
          }

          return null;
        },
        {
          popupEl: popup,
          previousContext: openContext ?? null,
          hasPreviousContext: openContext !== undefined && openContext !== null,
          controlSelector: `${APPLY_CONTROL_SELECTOR}, [role='switch']`,
          markAttr: PICKER_SEARCH_MARK,
        },
      )
      .catch(() => null);
    if (!mark) return null;
    const ownerFrame =
      (popup ? await popup.ownerFrame().catch(() => null) : null) ??
      (await trigger.ownerFrame().catch(() => null));
    return (ownerFrame ?? locator.page()).locator(
      `[${PICKER_SEARCH_MARK}="${mark}"]`,
    );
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
  signal?: AbortSignal,
  onProgress?: () => void,
): Promise<ApplyWriteResult> {
  signal?.throwIfAborted();
  const wanted = normalizeOptionLabel(label);
  // Open it, type enough of the answer for the list to narrow to it, then
  // take the choice that says it. Typing first is what makes a list of two
  // hundred countries usable at all.
  const openContext = await capturePickerOpenContext(scope);
  let searchInput: Locator | null = null;
  let initialList: Locator | null = null;
  let priorCommittedValue: { input: Locator; value: string } | null = null;
  let mutatedSearchInput = false;
  let outcome: ApplyWriteResult | null = null;
  try {
    await openCustomList(scope, locator, before, signal);
    signal?.throwIfAborted();
    initialList = await boundList(scope, locator, before, true);
    searchInput = searchable
      ? locator
      : await findPickerSearchInput(locator, initialList, openContext);
    const hasSearch = searchInput !== null;
    let beforeSearchSignature: string | null = null;
    let searchStartedAt = Date.now();
    if (hasSearch && searchInput) {
      const priorValue = await readInputValue(searchInput);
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
          outcome = await selectRow(list, locator, exact, signal);
          return outcome;
        }
        if (committedBefore) {
          const initialScan = await readWholeList(list, wanted, {
            allowRemotePagination: false,
            signal,
            onProgress,
          });
          if (initialScan.found) {
            outcome = await selectRow(list, locator, initialScan.found, signal);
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
      if (shouldPressEnter && (await pressEnterForSearch(searchInput, signal))) {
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
        );
        if (
          needsEnterForSearch(
            searched,
            beforeShortSignature,
            normalizeOptionLabel(query),
            requests.activity().lastAt >= shortStartedAt,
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
      outcome = missing(label, merged);
      return outcome;
    }
    outcome =
      offered.size > 0
        ? missing(label, [...offered.values()])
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
