import type { Frame, JSHandle, Locator, Page } from "playwright";
import { withListboxReader, type ListboxFacts } from "../../listbox-relation";
import { LIST_MARK } from "./read-list";
import {
  presentControl,
  evaluatePresent,
} from "../../present-control/evaluate-present";
import { readShownChoicesCombined } from "../../picker-state/shown-choices";

export type PickerOpenContext = {
  active: Element | null;
  visibleInputs: Element[];
};

export async function capturePickerOpenContext(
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

export async function readInputValue(target: Locator): Promise<string> {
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
export async function searchInputHoldsCommittedValue(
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
          const isOwnOrInline =
            element === inputEl || element.contains(inputEl);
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

export function isEditablePicker(locator: Locator): Promise<boolean> {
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

export async function waitNextFrame(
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
        if (!document.hidden && typeof requestAnimationFrame === "function") {
          rafId = requestAnimationFrame(() => setTimeout(finish, 0));
        } else {
          setTimeout(finish, 0);
        }
      }),
    undefined,
  ).catch(() => undefined);
}

/** One attribute of the observed control, never a wait for it to reappear. */
export function attribute(
  locator: Locator,
  name: string,
): Promise<string | null> {
  return evaluatePresent(
    locator,
    (element, attribute) => element.getAttribute(attribute),
    name,
  );
}

/** Every list drawn on the page, as it relates to this control. */
export async function listFacts(locator: Locator): Promise<ListboxFacts[]> {
  return evaluatePresent(
    locator,
    withListboxReader((element, mark: string, facts) => facts(element, mark)),
    LIST_MARK,
  ).catch(() => []);
}

/** What the target renders independently of its popup's option rows. */
export async function shownChoices(
  locator: Locator,
  popupMark?: string | null,
) {
  return readShownChoicesCombined(locator, LIST_MARK, popupMark);
}
