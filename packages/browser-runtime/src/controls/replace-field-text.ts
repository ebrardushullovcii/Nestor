/* eslint-disable @typescript-eslint/no-implied-eval --
   The page readers here are fixed text from this package, compiled once. */
import type { Locator } from "playwright";
import type { ApplyWriteResult } from "@nestor/contracts";

import {
  COMBINED_CONTROL_RESULT_STATE_ARG,
  controlResultState,
  finalizeControlResultState,
  readBaseControlResultState,
  type CombinedControlResultBundle,
} from "./control-result-state";
import { evaluatePresent } from "./present-control/evaluate-present";

export interface TextControlMetadata {
  autocomplete: string;
  name: string;
  id: string;
  label: string;
  placeholder: string;
  lookup: boolean;
}

function applyTextReplacement(element: Element, text: string): void {
  const field = element as HTMLElement;
  field.focus({ preventScroll: true });
  if (
    element instanceof HTMLInputElement ||
    element instanceof HTMLTextAreaElement
  ) {
    // Use the native setter so controlled inputs receive a real value change,
    // rather than updating React's cached value before the input event.
    if (
      element.type !== "date" &&
      element.type !== "month" &&
      element.type !== "number"
    )
      element.select();
    const prototype =
      element instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(
      element,
      text,
    );
  } else if (field.isContentEditable) {
    // Replace what the editor holds the way typing does: each step first
    // goes to the editor as a cancelable beforeinput, and when the editor
    // leaves it to the browser, the browser's own editing command applies
    // it. Line breaks become the editor's paragraphs. (Setting textContent
    // showed an email's greeting, paragraphs and signature as one block.)
    const document = field.ownerDocument;
    const selection = document.getSelection();
    const range = document.createRange();
    range.selectNodeContents(field);
    selection?.removeAllRanges();
    selection?.addRange(range);
    const edit = (
      inputType: "insertText" | "insertParagraph" | "deleteContent",
      data: string | null = null,
    ) => {
      const current = selection?.rangeCount ? selection.getRangeAt(0) : null;
      const proceed = field.dispatchEvent(
        new InputEvent("beforeinput", {
          bubbles: true,
          cancelable: true,
          composed: true,
          inputType,
          data,
          targetRanges: current ? [new StaticRange(current)] : [],
        }),
      );
      if (proceed)
        document.execCommand(
          inputType === "deleteContent" ? "delete" : inputType,
          false,
          data ?? undefined,
        );
    };
    if (text.length === 0) edit("deleteContent");
    text.split(/\r\n?|\n/u).forEach((line, index) => {
      if (index > 0) edit("insertParagraph");
      if (line.length > 0) edit("insertText", line);
    });
    return;
  } else {
    throw new Error("That control is not a text input; observe again.");
  }
  field.dispatchEvent(
    new InputEvent("input", {
      bubbles: true,
      inputType: "insertReplacementText",
      data: text,
    }),
  );
  field.dispatchEvent(new Event("change", { bubbles: true }));
}

type InspectAndReplaceOutcome =
  | { lookup: true; metadata: TextControlMetadata }
  | {
      lookup: false;
      metadata: TextControlMetadata;
      bundle: CombinedControlResultBundle | null;
      needsExtendedState: boolean;
      rawValue: string | null;
    };

function hasOwnListboxNearby(element: Element): boolean {
  if (
    element.closest(
      "[data-prompt], [data-automation-id*='multiSelect' i], [data-automation-id*='selectWidget' i], [class*='__control'], [class*='-control'], .select-shell, [class*='select-shell']",
    ) !== null
  ) {
    return true;
  }
  const siblingFieldSelector =
    "input:not([type='hidden']):not([type='button']):not([type='submit']):not([type='reset']):not([type='image']):not([type='checkbox']):not([type='radio']):not([type='file']), select, textarea, [role='combobox'], [contenteditable='true']";
  const parentOf = (node: Element): Element | null => {
    if (node.parentElement) return node.parentElement;
    const root = node.getRootNode();
    return root instanceof ShadowRoot ? root.host : null;
  };
  let ancestor: Element | null = parentOf(element);
  while (ancestor && !ancestor.matches("html")) {
    let hasOtherInteractiveField = false;
    for (const field of ancestor.querySelectorAll(siblingFieldSelector)) {
      if (field === element || element.contains(field)) continue;
      if (
        field.matches("[hidden], [aria-hidden='true'], [tabindex='-1']") ||
        field.closest("[hidden], [aria-hidden='true'], [role='listbox']") !==
          null
      ) {
        continue;
      }
      if (
        field.getClientRects().length === 0 ||
        getComputedStyle(field).visibility === "hidden" ||
        getComputedStyle(field).display === "none"
      ) {
        continue;
      }
      hasOtherInteractiveField = true;
      break;
    }
    if (hasOtherInteractiveField) return false;
    if (ancestor.querySelector("[role='listbox'], [role='option']") !== null) {
      return true;
    }
    if (ancestor.matches("form, body")) return false;
    ancestor = parentOf(ancestor);
  }
  return false;
}

// Fixed in-package browser script combining metadata inspection, plain text
// write, microtask flush, and base control state capture into ONE lightweight
// (~6KB) CDP eval. Only falls back to full combobox/listbox inspection when a
// picker wrapper or own single-field listbox actually exists around this field.
const inspectAndReplaceEvaluator = (
  new Function(
    `return async (element, arg) => {
    const input = element instanceof HTMLInputElement ? element : null;
    const metadata = {
      autocomplete: input?.autocomplete ?? "",
      name: input?.name ?? "",
      id: element.id,
      label:
        input?.labels?.[0]?.textContent ??
        element.getAttribute("aria-label") ??
        "",
      placeholder: input?.placeholder ?? "",
      lookup:
        element.getAttribute("role") === "combobox" ||
        ["list", "both", "inline"].includes(
          element.getAttribute("aria-autocomplete") ?? "",
        ) ||
        ["listbox", "true"].includes(
          element.getAttribute("aria-haspopup") ?? "",
        ) ||
        element.hasAttribute("aria-controls") ||
        element.hasAttribute("aria-owns"),
    };
    if (metadata.lookup) return { lookup: true, metadata };
    (${applyTextReplacement.toString()})(element, arg.text);
    await Promise.resolve();
    const base = (${readBaseControlResultState.toString()})(element, arg.stateArg.listboxTriggerSelector);
    const needsExtendedState = Boolean(
      base &&
        base.present &&
        !base.secret &&
        !base.isSelect &&
        !base.isToggle &&
        (${hasOwnListboxNearby.toString()})(element),
    );
    const rawValue =
      element instanceof HTMLInputElement ||
      element instanceof HTMLTextAreaElement
        ? element.value
        : null;
    return {
      lookup: false,
      metadata,
      bundle: base ? { base, custom: null, ownListboxItems: null } : null,
      needsExtendedState,
      rawValue,
    };
  }`,
  ) as () => (
    element: Element,
    arg: {
      text: string;
      stateArg: typeof COMBINED_CONTROL_RESULT_STATE_ARG;
    },
  ) => Promise<InspectAndReplaceOutcome>
)();

// Fixed in-package browser script combining text write, microtask flush, and
// base control state capture into ONE lightweight CDP eval.
const replaceAndReadEvaluator = (
  new Function(
    `return async (element, arg) => {
    (${applyTextReplacement.toString()})(element, arg.text);
    await Promise.resolve();
    const base = (${readBaseControlResultState.toString()})(element, arg.stateArg.listboxTriggerSelector);
    const needsExtendedState = Boolean(
      base &&
        base.present &&
        !base.secret &&
        !base.isSelect &&
        !base.isToggle &&
        (base.isChoiceLike || (${hasOwnListboxNearby.toString()})(element)),
    );
    const rawValue =
      element instanceof HTMLInputElement ||
      element instanceof HTMLTextAreaElement
        ? element.value
        : null;
    return {
      bundle: base ? { base, custom: null, ownListboxItems: null } : null,
      needsExtendedState,
      rawValue,
    };
  }`,
  ) as () => (
    element: Element,
    arg: {
      text: string;
      stateArg: typeof COMBINED_CONTROL_RESULT_STATE_ARG;
    },
  ) => Promise<{
    bundle: CombinedControlResultBundle | null;
    needsExtendedState: boolean;
    rawValue: string | null;
  }>
)();

/**
 * Inspect metadata and, when the control is not a lookup combobox, replace its
 * text and capture post-write state in a single DOM evaluation.
 */
export async function inspectAndReplacePlainFieldText(
  locator: Locator,
  value: string,
): Promise<
  | { lookup: true; metadata: TextControlMetadata }
  | {
      lookup: false;
      metadata: TextControlMetadata;
      write: () => Promise<ApplyWriteResult>;
    }
> {
  const outcome = await evaluatePresent(locator, inspectAndReplaceEvaluator, {
    text: value,
    stateArg: COMBINED_CONTROL_RESULT_STATE_ARG,
  });
  if (outcome.lookup) return outcome;
  return {
    lookup: false,
    metadata: outcome.metadata,
    write: async () => {
      const controlState = outcome.needsExtendedState
        ? await controlResultState(locator)
        : finalizeControlResultState(outcome.bundle);
      const observedValue =
        controlState.value !== undefined
          ? controlState.value
          : outcome.rawValue;
      return {
        ok: true,
        observedValue: observedValue ?? controlState.value ?? "",
        controlState,
      };
    },
  };
}

/** Bind replacement to the element, including when browser focus stays elsewhere. */
export async function replaceFieldText(
  locator: Locator,
  value: string,
): Promise<ApplyWriteResult> {
  const { bundle, needsExtendedState, rawValue } = await evaluatePresent(
    locator,
    replaceAndReadEvaluator,
    {
      text: value,
      stateArg: COMBINED_CONTROL_RESULT_STATE_ARG,
    },
  );
  const controlState = needsExtendedState
    ? await controlResultState(locator)
    : finalizeControlResultState(bundle);
  const observedValue =
    controlState.value !== undefined ? controlState.value : rawValue;
  return {
    ok: true,
    // An editor reads back as the lines it now holds, breaks kept.
    observedValue: observedValue ?? controlState.value ?? "",
    controlState,
  };
}
