import {
  isOpaqueControlValue,
  type ApplyControlValueReadability,
  type ApplyWriteResult,
} from "@nestor/contracts";
import {
  formatBoundedOfferedOptions,
  formatBoundedOptionList,
  LARGE_PICKER_OPTION_LIMIT,
  type BoundedPickerOptionsInput,
} from "../../page/picker-options";
import type { ApplyProposal } from "../types";
import type {
  ApplyFormControl,
  ApplyFormObservation,
} from "../../page/page-types";
import { observedCommittedCallingCode } from "../../page/phone-codes";

/** Browser facts describe the result; they do not approve or veto the action. */
export function writeFacts(
  result: ApplyWriteResult,
  after?: ApplyFormObservation,
  ref?: string,
  privateField = false,
  options?: BoundedPickerOptionsInput,
): string {
  const control = after?.controls.find((entry) => entry.ref === ref);
  if (
    privateField ||
    control?.credentialRole === "password" ||
    control?.credentialRole === "one_time_code"
  )
    return control
      ? ` Credential field ${control.answered ? "has a value" : "is empty"}.`
      : "";
  const state = control ? shownState(control) : result.controlState;
  const readabilityNote =
    state?.valueReadability === "opaque"
      ? " Value readability: opaque internal value (visible selection label could not be read; distinct from empty)."
      : state?.valueReadability === "unreadable"
        ? " Value readability: unreadable custom control (visible selection could not be read from DOM; distinct from empty)."
        : "";
  const query = options?.query?.trim() || control?.value.trim() || undefined;
  const boundedOptionList = result.optionList
    ? formatBoundedOptionList(result.optionList, {
        query,
        storeContextPart: options?.storeContextPart,
      })
    : null;
  return (
    (state ? ` Control state: ${JSON.stringify(state)}.` : "") +
    readabilityNote +
    (boundedOptionList
      ? ` Option list: ${JSON.stringify(boundedOptionList)}.`
      : "")
  );
}

function formatReadbackItems(items: readonly string[]): string {
  return items.length === 1 ? (items[0] ?? "") : JSON.stringify(items);
}

function readableValue(value: string | undefined): string {
  const trimmed = value?.trim() ?? "";
  return trimmed && !isOpaqueControlValue(trimmed) ? trimmed : "";
}

export function readBackFilledValue(
  proposal: Extract<ApplyProposal, { tool: "type" | "select" }>,
  result: Extract<ApplyWriteResult, { ok: true }>,
  observedControl: ApplyFormControl | undefined,
  readability: ApplyControlValueReadability | undefined,
): string {
  if (readability === "opaque" || readability === "unreadable") return "";
  if (observedControl) {
    const observedItems = observedControl.selectedItems?.filter(
      (item) => item.trim().length > 0,
    );
    if (observedItems)
      return observedItems.length ? formatReadbackItems(observedItems) : "";
    const observedLabel = observedControl.selectedOptionLabel.trim();
    if (proposal.tool === "select") {
      if (!observedControl.answered) return "";
      return observedLabel || readableValue(observedControl.value);
    }
    if (observedControl.kind === "combobox" && observedLabel)
      return observedLabel;
    const observedValue = observedControl.value;
    if (
      (observedControl.kind === "select" ||
        observedControl.kind === "combobox") &&
      isOpaqueControlValue(observedValue)
    )
      return observedLabel;
    return observedValue.trim() ? observedValue : observedLabel;
  }
  const stateItems = result.controlState?.selectedItems?.filter(
    (item) => item.trim().length > 0,
  );
  if (stateItems)
    return stateItems.length ? formatReadbackItems(stateItems) : "";
  const stateOptions = result.controlState?.selectedOptions
    ?.map((option) => option.trim())
    .filter(Boolean);
  if (stateOptions?.length) return formatReadbackItems(stateOptions);
  if (proposal.tool === "select") return readableValue(result.observedValue);
  return result.observedValue;
}

/** A failed write in full: the error, what the field holds and what it offers. */
export function failedWriteText(
  result: Extract<ApplyWriteResult, { ok: false }>,
  after: ApplyFormObservation,
  ref: string,
  options: BoundedPickerOptionsInput,
): string {
  return (
    result.error +
    writeFacts(result, after, ref, false, options) +
    offeredOptionsFact(result, options)
  );
}

function offeredOptionsFact(
  result: Extract<ApplyWriteResult, { ok: false }>,
  options?: BoundedPickerOptionsInput,
): string {
  if (!result.offeredOptions?.length) return "";
  // For large pickers, Option list already carries the bounded/archived options.
  if (
    result.offeredOptions.length > LARGE_PICKER_OPTION_LIMIT &&
    result.optionList?.options.length
  ) {
    return "";
  }
  const formatted = formatBoundedOfferedOptions(result.offeredOptions, options);
  return formatted ? ` Offered options: ${formatted}.` : "";
}

/** The field as the page shows it now, in the browser's own terms. */
function shownState(control: ApplyFormControl) {
  const next: NonNullable<ApplyWriteResult["controlState"]> & {
    committedCallingCode?: string;
  } = {
    present: true,
    value: control.value,
  };
  if (control.kind === "checkbox" || control.kind === "radio") {
    next.checked = control.checked;
  }
  if (control.selectedItems !== undefined) {
    next.selectedItems = [...control.selectedItems];
  }
  if (
    control.kind === "select" &&
    control.selectedItems &&
    control.selectedItems.length > 0
  ) {
    next.selectedOptions = [...control.selectedItems];
  } else if (control.selectedOptionLabel) {
    next.selectedOptions = [control.selectedOptionLabel];
  }
  if (
    control.valueReadability === "opaque" ||
    control.valueReadability === "unreadable"
  ) {
    next.valueReadability = control.valueReadability;
  }
  const committedCallingCode = observedCommittedCallingCode(control);
  if (committedCallingCode) {
    next.committedCallingCode = committedCallingCode;
  }
  return next;
}
