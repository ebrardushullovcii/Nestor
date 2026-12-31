import type { ApplyWriteResult } from "@nestor/contracts";
import type { CustomComboboxState } from "../custom-combobox-state";
import type { ListboxFacts, ListsBefore } from "../listbox-relation";

export interface PreOpenPickerSnapshot {
  isNative: boolean;
  hasSingleInnerSelect: boolean;
  ariaExpanded: string | null;
  ariaControls: string | null;
  ariaOwns: string | null;
  wrapperExpanded: boolean;
  editable: boolean;
  facts: ListboxFacts[];
  customState: CustomComboboxState | null;
  structuredPopupMark: string | null;
  committedOwnByMark: Array<{ mark: string | null; items: string[] }>;
}

export interface ShownChoicesBundle {
  labels: string[];
  value: string;
  editable: boolean;
  popupVisible: boolean | null;
  ariaExpanded: string | null;
  ariaBusy: string | null;
  activeInsideLocator: boolean;
  controlState?: NonNullable<ApplyWriteResult["controlState"]>;
}

export interface PostChooseOptionSnapshot {
  ariaExpanded: string | null;
  ariaBusy: string | null;
  controlState: NonNullable<ApplyWriteResult["controlState"]>;
  boundTarget: BoundListResolution;
}

export interface BoundListResolution {
  id: string | null;
  mark: string | null;
  structuredMark: string | null;
  facts: ListboxFacts[];
  ariaExpanded: string | null;
  ariaBusy: string | null;
  inputValue: string;
}

export function buildListsBeforeFromFacts(
  facts: readonly ListboxFacts[],
  alreadyExpanded: boolean,
): ListsBefore {
  const adjacentPopups = alreadyExpanded
    ? facts.filter((list) => list.relation === "popup" && list.adjacent)
    : [];
  const omittedMark =
    adjacentPopups.length === 1 ? adjacentPopups[0]!.mark : null;
  return Object.fromEntries(
    facts
      .filter((list) => list.mark !== omittedMark)
      .map((list) => [list.mark, list.signature]),
  );
}
