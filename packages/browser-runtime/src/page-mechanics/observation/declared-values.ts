import type { Page } from "playwright";
import {
  markPrepareOnlyPickerChoice,
  registerPrepareOnlyPreparedValue,
} from "../../prepare-only/playwright-application-flow";
import { controlLocator } from "../actions/locators";

export async function prepareOptionSelection(
  page: Page,
  ref: string,
  optionLabel: string,
): Promise<void> {
  // A native select sends its option's value ("PT"), not the label the
  // run declared ("Portugal"): the guard has to know both.
  const control = controlLocator(page, ref);
  const value = control
    ? await control
        .evaluate((element, label) => {
          if (!(element instanceof HTMLSelectElement)) return null;
          const wanted = label.trim();
          return (
            [...element.options].find(
              (option) =>
                option.label.trim() === wanted || option.text.trim() === wanted,
            )?.value ?? null
          );
        }, optionLabel)
        .catch(() => null)
    : null;
  if (value?.trim())
    await registerPrepareOnlyPreparedValue(page, value).catch(() => undefined);
  // The page may load the list that depends on this choice.
  await markPrepareOnlyPickerChoice(page, [optionLabel, value ?? ""]);
}

export async function registerToggleValues(
  page: Page,
  ref: string,
  checked: boolean,
): Promise<void> {
  // A radio or checkbox sends its value ("PT") and its page shows a label
  // ("Portugal"): the guard has to know both before it is activated.
  const control = controlLocator(page, ref);
  const declared = control
    ? await control
        .evaluate((element) => {
          const input =
            element instanceof HTMLInputElement
              ? element
              : element.querySelector("input");
          if (!input || !["radio", "checkbox"].includes(input.type)) return [];
          const label =
            input.labels?.[0]?.textContent ??
            input.getAttribute("aria-label") ??
            "";
          // What the control submits: its value, or the browser's "on"
          // when it has no value attribute.
          return [input.value, label];
        })
        .catch(() => [] as string[])
    : [];
  if (checked)
    for (const value of declared)
      if (value.trim())
        await registerPrepareOnlyPreparedValue(page, value).catch(
          () => undefined,
        );
}
