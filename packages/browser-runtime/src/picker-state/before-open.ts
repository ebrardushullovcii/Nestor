import type { Locator } from "playwright";
import { collectCustomComboboxStates } from "../custom-combobox-state";
import { withListboxReader } from "../listbox-relation";
import { evaluatePresent } from "../present-control/evaluate-present";
import type { PreOpenPickerSnapshot } from "./picker-facts";
import { findStructuredPopupMarkInPage } from "./bound-list";

// Fixed in-package compiled evaluator avoiding dynamic Function per call inside page.
/* eslint-disable @typescript-eslint/no-implied-eval -- fixed in-package DOM readers, never page or model code */
const compiledPreOpenPickerReader = (
  new Function(
    `return (element, arg) => {
    const isNative = element.tagName === "SELECT";
    if (isNative) {
      return {
        isNative: true,
        hasSingleInnerSelect: false,
        ariaExpanded: null,
        ariaControls: null,
        ariaOwns: null,
        wrapperExpanded: false,
        editable: false,
        facts: [],
        customState: null,
        structuredPopupMark: null,
        committedOwnByMark: [],
      };
    }
    const hasSingleInnerSelect = element.querySelectorAll("select").length === 1;
    if (hasSingleInnerSelect) {
      return {
        isNative: false,
        hasSingleInnerSelect: true,
        ariaExpanded: null,
        ariaControls: null,
        ariaOwns: null,
        wrapperExpanded: false,
        editable: false,
        facts: [],
        customState: null,
        structuredPopupMark: null,
        committedOwnByMark: [],
      };
    }
    const ariaExpanded = element.getAttribute("aria-expanded");
    const ariaControls = element.getAttribute("aria-controls");
    const ariaOwns = element.getAttribute("aria-owns");
    const wrapper = element.closest(
      "[role='combobox'], [data-prompt], [data-automation-id*='multiSelect' i], [data-automation-id*='selectWidget' i]",
    );
    const wrapperExpanded = Boolean(
      wrapper &&
        (wrapper.getAttribute("aria-expanded") === "true" ||
          (wrapper.querySelector("[aria-expanded='true']") !== null &&
            wrapper.querySelectorAll(
              "input:not([type='hidden']), select, textarea, [role='combobox']",
            ).length <= 1)),
    );
    const editable =
      element.matches("input, textarea, [contenteditable='true']") &&
      !element.matches(
        "input[type='button'], :disabled, [readonly], [aria-readonly='true']",
      );
    let facts = [];
    try {
      facts = (${withListboxReader((el, mark: string, f) => f(el, mark)).toString()})(element, arg.markAttr);
    } catch {}
    let customState = null;
    try {
      customState = (${collectCustomComboboxStates.toString()})([element], [0])[0]?.[1] ?? null;
    } catch {}
    let structuredPopupMark = null;
    if (!ariaControls && !ariaOwns && facts.length === 0) {
      try {
        structuredPopupMark = (${findStructuredPopupMarkInPage.toString()})(element, arg.markAttr, arg.rowSelector);
      } catch {}
    }
    const committedOwnByMark = [];
    const promptBox = element.closest(
      "[data-prompt], [data-automation-id*='multiSelect' i], [data-automation-id*='selectWidget' i]",
    );
    if (promptBox) {
      const lists = [...promptBox.querySelectorAll("[role='listbox']")].filter(
        (list) =>
          !list.contains(element) &&
          list.getClientRects().length > 0 &&
          getComputedStyle(list).visibility !== "hidden",
      );
      for (const list of lists) {
        const listMeta = (list.getAttribute("aria-label") ?? "") + " " + (list.getAttribute("data-automation-id") ?? "") + " " + (typeof list.className === "string" ? list.className : "");
        const listMarkedSelected = /\\b(?:selected|pill|pills|chip|chips)\\b/iu.test(listMeta);
        const items = [];
        for (const row of list.querySelectorAll("[role='option']")) {
          if (
            row.getClientRects().length === 0 ||
            getComputedStyle(row).visibility === "hidden"
          )
            continue;
          const hasRemoveAffordance =
            Boolean(
              row.querySelector(
                "button, [role='button'], [aria-label*='remove' i], [aria-label*='clear' i], [aria-label*='delete' i], [class*='remove' i], [class*='clear' i], [class*='delete' i], [class*='close' i]",
              ),
            ) ||
            /(?:[×✕✖✗✘]|press\\s+delete\\s+to\\s+clear)/iu.test(
              row.textContent ?? "",
            );
          if (
            !listMarkedSelected &&
            row.getAttribute("aria-selected") !== "true" &&
            !hasRemoveAffordance
          )
            continue;
          const clone = row.cloneNode(true);
          for (const noise of clone.querySelectorAll(
            "button, [role='button'], svg, [aria-hidden='true'], [aria-label*='remove' i], [aria-label*='clear' i], [aria-label*='delete' i], [class*='remove' i], [class*='clear' i], [class*='delete' i], [class*='close' i], script, style, noscript, template",
          )) {
            noise.remove();
          }
          const text = (clone.textContent ?? "")
            .replace(/,?\\s*press\\s+delete\\s+to\\s+clear\\s+value\\.?/giu, "")
            .replace(/^\\s*[×✕✖✗✘]\\s*/u, "")
            .replace(/\\s*[×✕✖✗✘]\\s*$/u, "")
            .replace(/\\s+/gu, " ")
            .trim();
          if (text) items.push(text);
        }
        if (items.length > 0) {
          committedOwnByMark.push({ mark: list.getAttribute(arg.markAttr), items });
        }
      }
    }
    return {
      isNative: false,
      hasSingleInnerSelect: false,
      ariaExpanded,
      ariaControls,
      ariaOwns,
      wrapperExpanded,
      editable,
      facts,
      customState,
      structuredPopupMark,
      committedOwnByMark,
    };
  }`,
  ) as () => (
    element: Element,
    arg: { markAttr: string; rowSelector: string },
  ) => PreOpenPickerSnapshot
)();

export async function inspectPickerBeforeAction(
  locator: Locator,
  markAttr: string,
  rowSelector: string,
): Promise<PreOpenPickerSnapshot> {
  const result = await evaluatePresent(locator, compiledPreOpenPickerReader, {
    markAttr,
    rowSelector,
  });
  // Support minimal mock locators in unit tests that return boolean `true` for
  // the initial native-select check.
  if (typeof result === "boolean") {
    return {
      isNative: result,
      hasSingleInnerSelect: false,
      ariaExpanded: null,
      ariaControls: null,
      ariaOwns: null,
      wrapperExpanded: false,
      editable: false,
      facts: [],
      customState: null,
      structuredPopupMark: null,
      committedOwnByMark: [],
    };
  }
  return result;
}
