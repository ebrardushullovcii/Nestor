import type {
  ApplyControlValueReadability,
  ApplyWriteResult,
} from "@nestor/contracts";
import {
  APPLY_LISTBOX_TRIGGER_SELECTOR,
  isOpaqueControlValue,
  isVerificationCodeControl,
} from "@nestor/contracts";
import type { Locator } from "playwright";
import { collectCustomComboboxStates } from "./custom-combobox-state";
import { withListboxReader } from "./listbox-relation";

import { evaluatePresent } from "./present-control/evaluate-present";

const LISTBOX_PLACEHOLDER =
  /^(?:(?:please\s+)?(?:select|choose|pick)(?:\s+(?:one|an? (?:option|answer|value|item)))?)?[\s.…]*$/iu;

const readOwnListboxItems = withListboxReader(
  (element, mark: string, facts) => {
    const own = facts(element, mark).filter((list) => list.relation === "own");
    return own.length ? own.flatMap((list) => list.items) : null;
  },
);

function cleanHeldItem(value: string): string {
  return value
    .replace(/,?\s*press\s+delete\s+to\s+clear\s+value\.?/giu, "")
    .replace(/^\s*[×✕✖✗✘]\s*/u, "")
    .replace(/\s*[×✕✖✗✘]\s*$/u, "")
    .replace(/\s+/gu, " ")
    .trim();
}

export function readBaseControlResultState(
  target: Element,
  listboxTriggerSelector: string,
) {
  // What a rich-text editor holds, one line per paragraph or line break,
  // so the model reads the paragraphs it wrote.
  const editorText = (root: Element): string => {
    let text = "";
    const walk = (node: Node): void => {
      for (const child of Array.from(node.childNodes)) {
        if (child.nodeType === 3) {
          const data = (child as Text).data;
          // Source indentation between blocks is not text.
          if (!/^\s*\n\s*$/u.test(data))
            text += data.replace(/[\t\n\r]+/gu, " ");
        } else if (child.nodeName === "BR") {
          text += "\n";
        } else if (child.nodeType === 1) {
          const display = getComputedStyle(child as Element).display;
          if (display === "none") continue;
          const block = !display.startsWith("inline");
          if (block && text && !text.endsWith("\n")) text += "\n";
          walk(child);
          if (block && text && !text.endsWith("\n")) text += "\n";
        }
      }
    };
    walk(root);
    return text
      .replace(/\u00a0/gu, " ")
      .replace(/[ \t]+$/gmu, "")
      .trim();
  };
  const shownText = (node: Element): string => {
    const clone = node.cloneNode(true) as Element;
    for (const hidden of clone.querySelectorAll(
      "svg, [aria-hidden='true'], script, style, noscript, template",
    )) {
      hidden.remove();
    }
    return (clone.textContent ?? "").replace(/\s+/gu, " ").trim();
  };
  const element =
    target instanceof HTMLLabelElement ? (target.control ?? target) : target;
  const input = element instanceof HTMLInputElement ? element : null;
  const select = element instanceof HTMLSelectElement ? element : null;
  const isListboxTrigger = element.matches(listboxTriggerSelector);
  const isCombobox = element.getAttribute("role")?.toLowerCase() === "combobox";
  const isNonInputCombobox =
    isCombobox &&
    !(
      input ||
      select ||
      element instanceof HTMLTextAreaElement ||
      (element as HTMLElement).isContentEditable
    );
  const isChoiceLike =
    Boolean(select) ||
    isListboxTrigger ||
    isCombobox ||
    element.hasAttribute("aria-haspopup") ||
    element.hasAttribute("aria-controls") ||
    element.hasAttribute("aria-owns") ||
    ["list", "both", "inline"].includes(
      (element.getAttribute("aria-autocomplete") ?? "").toLowerCase(),
    );
  const checked =
    input && ["checkbox", "radio"].includes(input.type)
      ? input.checked
      : element.hasAttribute("aria-checked")
        ? element.getAttribute("aria-checked") === "true"
        : element.hasAttribute("aria-pressed")
          ? element.getAttribute("aria-pressed") === "true"
          : undefined;
  const secret =
    input?.type === "password" || input?.autocomplete === "one-time-code";
  const ariaValueText = (element.getAttribute("aria-valuetext") ?? "").trim();
  const triggerShownText =
    isListboxTrigger || isNonInputCombobox ? shownText(element) : "";
  return {
    present: element.isConnected,
    secret,
    isSelect: Boolean(select),
    isListboxTrigger,
    isNonInputCombobox,
    isChoiceLike,
    isToggle:
      checked !== undefined ||
      (input !== null && ["checkbox", "radio", "file"].includes(input.type)),
    ariaValueText,
    triggerShownText,
    metadata: {
      autocomplete: input?.autocomplete ?? "",
      name: input?.name ?? "",
      id: element.id,
      label:
        input?.labels?.[0]?.textContent ??
        element.getAttribute("aria-label") ??
        "",
      placeholder: input?.placeholder ?? "",
    },
    ...(!secret &&
    (input ||
      select ||
      element instanceof HTMLTextAreaElement ||
      (element as HTMLElement).isContentEditable ||
      isListboxTrigger ||
      isCombobox)
      ? {
          value:
            input || select || element instanceof HTMLTextAreaElement
              ? (element as HTMLInputElement).value
              : (element as HTMLElement).isContentEditable
                ? editorText(element)
                : ariaValueText ||
                  (
                    (element as HTMLElement).innerText ??
                    element.textContent ??
                    ""
                  ).trim(),
        }
      : {}),
    ...(checked === undefined ? {} : { checked }),
    ...(element.hasAttribute("aria-selected")
      ? { selected: element.getAttribute("aria-selected") === "true" }
      : {}),
    ...(select
      ? {
          selectedOptions: Array.from(select.selectedOptions)
            .map((option) =>
              (option.label.trim() || option.text.trim())
                .replace(/\s+/gu, " ")
                .trim(),
            )
            .filter(Boolean),
        }
      : {}),
  };
}

type BaseControlResultState = ReturnType<typeof readBaseControlResultState>;
export type CombinedControlResultBundle = {
  base: BaseControlResultState;
  custom: ReturnType<typeof collectCustomComboboxStates>[number][1] | null;
  ownListboxItems: string[] | null;
};

export const COMBINED_CONTROL_RESULT_STATE_ARG = {
  listboxTriggerSelector: APPLY_LISTBOX_TRIGGER_SELECTOR,
  listboxMark: "data-nestor-option-list",
} as const;

// Fixed in-package browser reader combining base state, custom combobox state,
// and own listbox items into one CDP evaluation.
// eslint-disable-next-line @typescript-eslint/no-implied-eval
const compileCombinedControlResultState = new Function(
  `return (target, arg) => {
    const base = (${readBaseControlResultState.toString()})(target, arg.listboxTriggerSelector);
    if (!base || !base.present || base.secret || base.isSelect || base.isToggle) {
      return { base, custom: null, ownListboxItems: null };
    }
    let custom = null;
    try {
      const entries = (${collectCustomComboboxStates.toString()})([target], [0]);
      custom = entries[0]?.[1] ?? null;
    } catch {}
    let ownListboxItems = null;
    if (!base.isListboxTrigger && !base.isNonInputCombobox) {
      try {
        ownListboxItems = (${readOwnListboxItems.toString()})(target, arg.listboxMark);
      } catch {}
    }
    return { base, custom, ownListboxItems };
  }`,
) as () => (
  target: Element,
  arg: { listboxTriggerSelector: string; listboxMark: string },
) => CombinedControlResultBundle;
export const readCombinedControlResultState =
  compileCombinedControlResultState();

export function finalizeControlResultState(
  bundle: CombinedControlResultBundle | null | undefined,
): NonNullable<ApplyWriteResult["controlState"]> {
  if (!bundle?.base || !bundle.base.present) return { present: false };

  const {
    metadata,
    secret,
    isSelect,
    isListboxTrigger,
    isNonInputCombobox,
    isChoiceLike,
    isToggle,
    ariaValueText,
    triggerShownText,
    ...state
  } = bundle.base;

  if (secret || isVerificationCodeControl(metadata)) {
    delete state.value;
    return state;
  }

  const result: NonNullable<ApplyWriteResult["controlState"]> = { ...state };

  if (isSelect) {
    const readableSelected = (result.selectedOptions ?? [])
      .map((option) => option.replace(/\s+/gu, " ").trim())
      .filter((option) => option.length > 0);
    if (readableSelected.length > 0) {
      result.selectedOptions = readableSelected;
    } else if (isOpaqueControlValue(result.value ?? "")) {
      delete result.selectedOptions;
      result.valueReadability = "opaque";
    }
    return result;
  }

  if (isToggle) return result;

  const { custom, ownListboxItems } = bundle;

  const mergedItems = [
    ...new Set(
      [...(ownListboxItems ?? []), ...(custom?.selectedItems ?? [])]
        .map(cleanHeldItem)
        .filter((item) => item.length > 0),
    ),
  ];
  if (ownListboxItems !== null || custom?.hasSeparateSelection) {
    result.selectedItems = mergedItems;
  }

  const labelCandidates = [
    custom?.selectedOptionLabel ?? "",
    ariaValueText,
    isListboxTrigger || isNonInputCombobox ? triggerShownText : "",
  ]
    .map((candidate) => candidate.replace(/\s+/gu, " ").trim())
    .filter(
      (candidate) =>
        candidate.length > 0 && !LISTBOX_PLACEHOLDER.test(candidate),
    );
  const selectedLabel = labelCandidates[0];
  if (selectedLabel && !result.selectedOptions?.length) {
    result.selectedOptions = [selectedLabel];
  }

  const hasReadableSelection =
    Boolean(result.selectedOptions?.length) ||
    Boolean(result.selectedItems?.length);
  if (!hasReadableSelection) {
    let readability: ApplyControlValueReadability | undefined;
    const rawValue = (result.value ?? "").trim();
    if (
      (isChoiceLike || custom?.compositeVisible) &&
      (isOpaqueControlValue(rawValue) || Boolean(custom?.opaqueBackingValue))
    ) {
      readability = "opaque";
    } else if (custom?.unreadable) {
      readability = "unreadable";
    }
    if (readability) result.valueReadability = readability;
  }

  return result;
}

export async function controlResultState(
  locator: Locator,
): Promise<NonNullable<ApplyWriteResult["controlState"]>> {
  const bundle = await evaluatePresent(
    locator,
    readCombinedControlResultState,
    COMBINED_CONTROL_RESULT_STATE_ARG,
  ).catch(() => null);
  return finalizeControlResultState(bundle);
}
