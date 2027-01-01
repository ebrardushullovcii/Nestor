import type { ApplyWriteResult } from "@nestor/contracts";
import type { Frame, Locator, Page } from "playwright";
import { collectCustomComboboxStates } from "../../custom-combobox-state";
import type { ListsBefore } from "../../listbox-relation";
import { readCommittedOwnListboxItems } from "../../picker-selection-helpers";
import type { ControlRequests } from "../../control-requests";
import { normalizeOptionLabel } from "../labels";
import { type ListReport, uncertain } from "../option-choice-results";
import { LIST_MARK } from "../list-state/read-list";
import {
  isEditablePicker,
  attribute,
  shownChoices,
} from "../list-state/picker-facts";
import { closeList } from "../list-state/close-list";
import { boundList } from "../list-state/open-list";
import { chooseFromList } from "./choose-from-list";
import type { PreOpenPickerSnapshot } from "../../picker-state/picker-facts";
import { resolveBoundLocatorFromFacts } from "../../picker-state/bound-list";

/**
 * Confirms that a custom combobox's live DOM state still reflects the selected
 * option after the popup interaction settles. Never fabricates selectedOptions
 * when the control reads empty or uncommitted.
 */
export async function verifyCustomCommittedOption(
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

export async function chooseCustomOption(
  scope: Frame | Page,
  locator: Locator,
  label: string,
  requests: ControlRequests,
  report: ListReport,
  before: ListsBefore,
  signal?: AbortSignal,
  onProgress?: () => void,
  preOpen?: PreOpenPickerSnapshot,
): Promise<ApplyWriteResult> {
  signal?.throwIfAborted();
  const customState =
    preOpen !== undefined
      ? preOpen.customState
      : (await locator.evaluateAll(collectCustomComboboxStates, [0]))[0]?.[1];
  let activePopup: Locator | null;
  let activePopupMark: string | null;
  let committedOwnItems: string[];
  if (preOpen) {
    const ids = (preOpen.ariaControls ?? preOpen.ariaOwns ?? "")
      .trim()
      .split(/\s+/u)
      .filter(Boolean);
    const picked = resolveBoundLocatorFromFacts(
      scope,
      {
        id: ids.length === 1 ? ids[0]! : null,
        mark: null,
        structuredMark: preOpen.structuredPopupMark,
        facts: preOpen.facts,
        ariaExpanded: preOpen.ariaExpanded,
        ariaBusy: null,
        inputValue: "",
      },
      LIST_MARK,
      before,
      true,
      false,
    );
    activePopup = picked.locator;
    activePopupMark = picked.mark;
    committedOwnItems = preOpen.committedOwnByMark
      .filter((entry) => !activePopupMark || entry.mark !== activePopupMark)
      .flatMap((entry) => entry.items);
  } else {
    activePopup = await boundList(scope, locator, before, true);
    activePopupMark = activePopup
      ? await attribute(activePopup, LIST_MARK).catch(() => null)
      : null;
    committedOwnItems = await readCommittedOwnListboxItems(
      locator,
      LIST_MARK,
      activePopupMark,
    );
  }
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
  const searchable = preOpen
    ? preOpen.editable
    : await isEditablePicker(locator);
  const knownClosed = preOpen
    ? preOpen.ariaExpanded === "false" && !preOpen.wrapperExpanded
    : false;
  return chooseFromList({
    scope,
    locator,
    label,
    searchable,
    requests,
    report,
    before,
    signal,
    onProgress,
    knownClosed,
  });
}
