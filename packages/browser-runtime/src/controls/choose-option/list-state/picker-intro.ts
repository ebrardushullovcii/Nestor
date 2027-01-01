import type { Locator } from "playwright";
import { withListboxReader, type ListboxFacts } from "../../listbox-relation";
import { evaluatePresent } from "../../present-control/evaluate-present";
import { LIST_MARK } from "./read-list";

// One read: whether it is a picker, a native select's options, or for a
// custom picker whether it is editable, already expanded, and which lists
// are already drawn (the same facts openListsBefore reads).
export function readPickerIntro(locator: Locator, verifyPicker: boolean) {
  return evaluatePresent(
    locator,
    withListboxReader(
      (element, input: { checkPicker: boolean; mark: string }, readFacts) => {
        const checkPicker = input.checkPicker;
        // A prompt's own box: a search box inside it (Workday's source and
        // phone-code prompts name no list on the input) is its picker.
        const pickerBox =
          "[role='combobox'], [data-prompt], [data-automation-id*='multiSelect' i], [data-automation-id*='selectWidget' i]";
        if (checkPicker) {
          const isPicker =
            !element.matches(
              "input[type='checkbox'], input[type='radio'], input[type='file'], [role='checkbox'], [role='radio'], [role='switch']",
            ) &&
            (element.matches(
              "select, [role='combobox'], [aria-haspopup='listbox' i], [aria-autocomplete='list' i], [aria-autocomplete='both' i], [aria-controls], [aria-owns]",
            ) ||
              (element.matches(
                "input:not([type]), input[type='text' i], input[type='search' i]",
              ) &&
                element.parentElement?.closest(pickerBox) != null));
          if (!isPicker) return { kind: "not_picker" as const };
        }
        if (element instanceof HTMLSelectElement) {
          return {
            kind: "native" as const,
            options: Array.from(element.options)
              .filter(
                (option) =>
                  !option.disabled &&
                  !(
                    option.parentElement instanceof HTMLOptGroupElement &&
                    option.parentElement.disabled
                  ) &&
                  option.value !== "",
              )
              .map((option) =>
                (option.label.trim() || option.text.trim())
                  .replace(/\s+/gu, " ")
                  .trim(),
              )
              .filter(Boolean),
          };
        }
        const ariaExpanded = element.getAttribute("aria-expanded");
        const wrapper = element.closest(pickerBox);
        const alreadyExpanded =
          ariaExpanded === "true" ||
          Boolean(
            wrapper &&
            (wrapper.getAttribute("aria-expanded") === "true" ||
              (wrapper.querySelector("[aria-expanded='true']") !== null &&
                wrapper.querySelectorAll(
                  "input:not([type='hidden']), select, textarea, [role='combobox']",
                ).length <= 1)),
          );
        let facts: ListboxFacts[] = [];
        try {
          facts = readFacts(element, input.mark);
        } catch {
          facts = [];
        }
        return {
          kind: "custom" as const,
          editable:
            element.matches("input, textarea, [contenteditable='true']") &&
            !element.matches(
              "input[type='button'], :disabled, [readonly], [aria-readonly='true']",
            ),
          ariaExpanded,
          alreadyExpanded,
          facts,
        };
      },
    ),
    { checkPicker: verifyPicker, mark: LIST_MARK },
  );
}
