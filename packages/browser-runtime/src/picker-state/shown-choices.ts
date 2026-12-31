import { APPLY_LISTBOX_TRIGGER_SELECTOR } from "@nestor/contracts";
import type { Locator } from "playwright";
import {
  COMBINED_CONTROL_RESULT_STATE_ARG,
  finalizeControlResultState,
  readBaseControlResultState,
  type CombinedControlResultBundle,
} from "../control-result-state";
import {
  collectCustomComboboxStates,
  type CustomComboboxState,
} from "../custom-combobox-state";
import {
  heldItems,
  withListboxReader,
  type ListboxFacts,
} from "../listbox-relation";
import { evaluatePresent } from "../present-control/evaluate-present";
import type { ShownChoicesBundle } from "./picker-facts";

 

/* eslint-disable @typescript-eslint/no-implied-eval -- fixed in-package DOM readers, never page or model code */
const compiledShownChoicesReader = (
  new Function(
    `return async (element, arg) => {
    if (arg.blurFirst) {
      const root = element.getRootNode();
      const active = root && "activeElement" in root ? root.activeElement : null;
      if (active instanceof HTMLElement && element.contains(active)) {
        active.blur();
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    }
    let composite = null;
    try {
      composite = (${collectCustomComboboxStates.toString()})([element], [0])[0]?.[1] ?? null;
    } catch {}
    const inPopup = (node) =>
      Boolean(
        arg.popupMark &&
        node.closest("[" + arg.markAttr + '="' + arg.popupMark + '"]'),
      );
    const visible = (node) =>
      node.getClientRects().length > 0 &&
      !node.closest('[hidden], [inert], [aria-hidden="true"]') &&
      getComputedStyle(node).visibility !== "hidden";
    const rootEl = element.closest(
      "[class*='__control'], [class*='-control'], .select-shell, [class*='select-shell'], [data-prompt], [data-automation-id*='multiSelect' i]",
    );
    const isChipActionButton = (node) =>
      node.matches(
        "button, [role='button'], [aria-label*='remove' i], [aria-label*='clear' i], [aria-label*='delete' i], [class*='remove' i], [class*='clear' i], [class*='delete' i], [class*='close' i]",
      );
    const cleanChip = (node) => {
      const clone = node.cloneNode(true);
      for (const noise of clone.querySelectorAll(
        "button, [role='button'], svg, [aria-hidden='true'], [aria-label*='remove' i], [aria-label*='clear' i], [aria-label*='delete' i], [class*='remove' i], [class*='clear' i], [class*='delete' i], [class*='close' i], script, style, noscript, template",
      )) {
        noise.remove();
      }
      const raw = (clone.textContent ?? "").trim() || (node.innerText ?? "");
      return raw
        .replace(/,?\\s*press\\s+delete\\s+to\\s+clear\\s+value\\.?/giu, "")
        .replace(/^\\s*[×✕✖✗✘]\\s*/u, "")
        .replace(/\\s*[×✕✖✗✘]\\s*$/u, "")
        .replace(/\\s+/gu, " ")
        .trim();
    };
    const rawChipNodes = rootEl
      ? [
          ...rootEl.querySelectorAll(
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
        element.isContentEditable);
    const value =
      element instanceof HTMLInputElement ||
      element instanceof HTMLTextAreaElement
        ? element.value
        : (element.innerText ?? element.textContent ?? "");
    const listboxTrigger =
      element.matches(arg.triggerSelector) ||
      element.matches(
        "[role='combobox']:not(input, textarea, [contenteditable='true'])",
      );
    let facts = [];
    if (!listboxTrigger) {
      try {
        facts = (${withListboxReader((el, mark: string, f) => f(el, mark)).toString()})(element, arg.markAttr);
      } catch {}
    }
    let popupVisible = null;
    if (arg.popupMark) {
      const ownRoot = element.getRootNode();
      const selector = "[" + arg.markAttr + '="' + arg.popupMark + '"]';
      const popupEl =
        (ownRoot && "querySelector" in ownRoot ? ownRoot.querySelector(selector) : null) ||
        document.querySelector(selector);
      if (!popupEl) {
        popupVisible = false;
      } else {
        const style = getComputedStyle(popupEl);
        popupVisible =
          popupEl.getClientRects().length > 0 &&
          !["hidden", "collapse"].includes(style.visibility) &&
          style.opacity !== "0";
      }
    }
    const activeRoot = element.getRootNode();
    const activeEl =
      activeRoot && "activeElement" in activeRoot ? activeRoot.activeElement : null;
    const activeInsideLocator = Boolean(
      activeEl instanceof HTMLElement && element.contains(activeEl),
    );
    let stateBundle = null;
    if (arg.includeControlState) {
      try {
        const base = (${readBaseControlResultState.toString()})(element, arg.stateArg.listboxTriggerSelector);
        if (base) {
          const ownList = !base.isListboxTrigger && !base.isNonInputCombobox
            ? facts.filter((l) => l.relation === "own")
            : [];
          stateBundle = {
            base,
            custom: !base.present || base.secret || base.isSelect || base.isToggle ? null : composite,
            ownListboxItems:
              !base.present || base.secret || base.isSelect || base.isToggle || base.isListboxTrigger || base.isNonInputCombobox
                ? null
                : ownList.length
                  ? ownList.flatMap((l) => l.items)
                  : null,
          };
        }
      } catch {}
    }
    return {
      composite,
      ownLabels: [...chips, element.getAttribute("aria-valuetext") ?? ""],
      value,
      editable,
      listboxTrigger,
      facts,
      popupVisible,
      ariaExpanded: element.getAttribute("aria-expanded"),
      ariaBusy: element.getAttribute("aria-busy"),
      activeInsideLocator,
      stateBundle,
    };
  }`,
  ) as () => (
    element: Element,
    arg: {
      triggerSelector: string;
      markAttr: string;
      popupMark: string | null;
      blurFirst: boolean;
      includeControlState: boolean;
      stateArg: typeof COMBINED_CONTROL_RESULT_STATE_ARG;
    },
  ) => Promise<{
    composite: CustomComboboxState | null;
    ownLabels: string[];
    value: string;
    editable: boolean;
    listboxTrigger: boolean;
    facts: ListboxFacts[];
    popupVisible: boolean | null;
    ariaExpanded: string | null;
    ariaBusy: string | null;
    activeInsideLocator: boolean;
    stateBundle: CombinedControlResultBundle | null;
  }>
)();

export async function readShownChoicesCombined(
  locator: Locator,
  markAttr: string,
  popupMark?: string | null,
  blurFirst = false,
  includeControlState = false,
): Promise<ShownChoicesBundle> {
  const raw = await evaluatePresent(locator, compiledShownChoicesReader, {
    triggerSelector: APPLY_LISTBOX_TRIGGER_SELECTOR,
    markAttr,
    popupMark: popupMark ?? null,
    blurFirst,
    includeControlState,
    stateArg: COMBINED_CONTROL_RESULT_STATE_ARG,
  });
  const held = raw.listboxTrigger
    ? []
    : (heldItems(raw.facts.filter((list) => list.mark !== popupMark)) ?? []);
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
          raw.composite?.selectedOptionLabel ?? "",
          ...(raw.composite?.selectedItems ?? []),
          ...raw.ownLabels,
          ...held.map(cleanHeldItem),
        ]
          .map(clean)
          .filter(Boolean),
      ),
    ],
    value: clean(raw.value),
    editable: raw.editable,
    popupVisible: raw.popupVisible,
    ariaExpanded: raw.ariaExpanded,
    ariaBusy: raw.ariaBusy,
    activeInsideLocator: raw.activeInsideLocator,
    ...(includeControlState && raw.stateBundle
      ? { controlState: finalizeControlResultState(raw.stateBundle) }
      : {}),
  };
}
