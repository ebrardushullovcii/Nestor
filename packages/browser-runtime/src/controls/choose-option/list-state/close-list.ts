import type { Locator } from "playwright";
import { clickPresent } from "../../present-control";
import { LOADING_ROW } from "../labels";
import { OPTION_ROW_SELECTOR } from "./option-readers";
import { LIST_MARK, readList, compiledListProbe } from "./read-list";
import { attribute, waitNextFrame } from "./picker-facts";
import { findPickerSearchInput } from "../selection/search-input";
import {
  presentControl,
  evaluatePresent,
} from "../../present-control/evaluate-present";
import { boundListSelector } from "../../picker-state/bound-list";

/** What one look at the control and its list showed. */
interface OpenSnapshot {
  expanded: string | null;
  /** Undefined when there was no list or it could not be read. */
  visible: boolean | undefined;
}

function snapshotIsOpen({ expanded, visible }: OpenSnapshot): boolean {
  if (visible !== undefined) return expanded === "false" ? false : visible;
  return expanded === "true";
}

/**
 * The control's aria-expanded and its list's visibility. A list whose
 * selector is known is read in the same page evaluation as the control.
 */
export async function readOpenSnapshot(
  locator: Locator,
  list?: Locator | null,
  actions: { blur?: boolean; frame?: boolean } = {},
): Promise<(OpenSnapshot & { blurred: boolean }) | null> {
  const selector = list ? boundListSelector(list) : null;
  if (list && !selector) return null;
  const probe = await evaluatePresent(locator, compiledListProbe, {
    markAttr: LIST_MARK,
    rowSelector: OPTION_ROW_SELECTOR,
    loadingSource: LOADING_ROW.source,
    resolve: false,
    listSelector: selector,
    before: null,
    freshOnly: false,
    allowChanged: false,
    readState: Boolean(selector),
    blur: actions.blur ?? false,
    frame: actions.frame ?? false,
    waitMs: 0,
    minWakeMs: 0,
  }).catch(() => null);
  if (!probe) {
    // The control itself is gone: aria-expanded reads as unknown, the list
    // is read on its own as before.
    if (actions.blur || actions.frame) return null;
    const visible = list
      ? (await readList(list).catch(() => null))?.visible
      : undefined;
    return { expanded: null, visible, blurred: false };
  }
  return {
    expanded: probe.ariaExpanded,
    visible: probe.raw ? probe.raw.visible : undefined,
    blurred: probe.blurred,
  };
}

async function isListOpen(
  locator: Locator,
  list?: Locator | null,
): Promise<boolean> {
  const snapshot = await readOpenSnapshot(locator, list);
  if (snapshot) return snapshotIsOpen(snapshot);
  const expanded = await attribute(locator, "aria-expanded").catch(() => null);
  if (list) {
    const visible = (await readList(list).catch(() => null))?.visible;
    if (visible !== undefined) {
      return expanded === "false" ? false : visible;
    }
  }
  return expanded === "true";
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
export async function closeList(
  locator: Locator,
  list?: Locator | null,
  signal?: AbortSignal,
  known: { editable?: boolean; open?: OpenSnapshot } = {},
): Promise<OpenSnapshot | null> {
  if (
    !(known.open ? snapshotIsOpen(known.open) : await isListOpen(locator, list))
  ) {
    await blurPickerControl(locator, null);
    return null;
  }
  const search = await findPickerSearchInput(
    locator,
    list,
    undefined,
    known.editable,
  ).catch(() => null);
  // Blur, one frame, and the open check in one page evaluation when focus
  // can only be inside the control itself.
  const blurredSnapshot =
    (search === null || search === locator) && !signal?.aborted
      ? await readOpenSnapshot(locator, list, { blur: true, frame: true })
      : null;
  if (blurredSnapshot) {
    if (!snapshotIsOpen(blurredSnapshot)) return blurredSnapshot;
  } else {
    await blurPickerControl(locator, search);
    await waitNextFrame(locator, signal);
    if (!(await isListOpen(locator, list))) return null;
  }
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
    return null;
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
      return null;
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
    return null;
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
  return null;
}
