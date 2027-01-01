import {
  APPLY_CONTROL_SELECTOR,
  isOpaqueControlValue,
  type RawApplyControl,
} from "@nestor/contracts";
import {
  collectCustomComboboxStates,
  type CustomComboboxState,
} from "../../controls/custom-combobox-state";
import type { Frame, Page } from "playwright";

import { withListboxesReader } from "../../controls/listbox-relation";

export async function enrichObservedControls(
  root: Page | Frame,
  controls: readonly RawApplyControl[],
): Promise<RawApplyControl[]> {
  // A list or custom picker the page draws itself does not report its own
  // selection through native input.value, so read visible labels, held pills,
  // and readability in one pass per frame.
  const customIndexes = controls
    .filter(
      (control) =>
        control.tagName !== "select" &&
        !["checkbox", "radio", "file", "password"].includes(
          control.inputType,
        ) &&
        !["checkbox", "radio"].includes(control.role),
    )
    .map((control) => control.index);
  const heldIndexes = controls
    .filter(
      (control) =>
        control.tagName !== "select" &&
        (control.role === "combobox" ||
          (["input", "textarea"].includes(control.tagName) &&
            ["text", "search", "", "textarea"].includes(control.inputType))),
    )
    .map((control) => control.index);
  const [customStates, held] = await Promise.all([
    customIndexes.length > 0
      ? readCustomComboboxStates(root, customIndexes)
      : Promise.resolve(new Map<number, CustomComboboxState>()),
    readHeldItems(root, heldIndexes),
  ]);
  return applyObservedControlEnrichment(controls, customStates, held);
}

export function applyObservedControlEnrichment(
  controls: readonly RawApplyControl[],
  customStates: ReadonlyMap<number, CustomComboboxState>,
  held: ReadonlyMap<number, string[]>,
): RawApplyControl[] {
  return controls.map((rawControl) => {
    const custom = customStates.get(rawControl.index);
    const listboxHeld = held.get(rawControl.index);
    const hasSeparateSelection =
      listboxHeld !== undefined || Boolean(custom?.hasSeparateSelection);
    const mergedItems = hasSeparateSelection
      ? [
          ...new Set(
            [...(listboxHeld ?? []), ...(custom?.selectedItems ?? [])]
              .map(cleanObservedHeldItem)
              .filter((item) => item.length > 0),
          ),
        ]
      : undefined;

    const rawLabel = rawControl.selectedOptionLabel.trim();
    const selectedOptionLabel =
      rawControl.tagName === "select"
        ? rawLabel
        : custom?.selectedOptionLabel || rawLabel;

    const effectiveItems = mergedItems ?? rawControl.selectedItems;
    const hasReadableLabel = selectedOptionLabel.trim().length > 0;
    const hasReadableItems = (effectiveItems?.length ?? 0) > 0;
    const isChoiceLike =
      rawControl.tagName === "select" ||
      rawControl.role === "combobox" ||
      rawControl.inputType === "combobox" ||
      rawControl.inputType === "select" ||
      Boolean(custom?.compositeVisible);

    let valueReadability = rawControl.valueReadability;
    if (!hasReadableLabel && !hasReadableItems) {
      if (
        isChoiceLike &&
        (isOpaqueControlValue(rawControl.value) ||
          Boolean(custom?.opaqueBackingValue))
      ) {
        valueReadability = "opaque";
      } else if (custom?.unreadable) {
        valueReadability = "unreadable";
      }
    }

    return {
      ...rawControl,
      selectedOptionLabel,
      ...(mergedItems !== undefined ? { selectedItems: mergedItems } : {}),
      ...(valueReadability ? { valueReadability } : {}),
      visible:
        rawControl.visible ||
        Boolean(
          custom?.compositeVisible &&
          ((rawControl.role === "combobox" && !rawControl.disabled) ||
            hasReadableLabel ||
            hasReadableItems ||
            custom.unreadable ||
            Boolean(custom.opaqueBackingValue)),
        ),
    };
  });
}

/**
 * What a list the page draws itself is currently showing.
 *
 * A native `select` reports its own selection; a widget built out of divs does
 * not, and reading `value` off it returns nothing useful. This reads the
 * rendered selection instead, including the country a flag stands for, so a
 * pre-filled phone-country or similar picker is not mistaken for empty. It is
 * a widget-shape reading, not a rule about any particular site.
 */
async function readCustomComboboxStates(
  root: Page | Frame,
  indexes: readonly number[],
): Promise<Map<number, CustomComboboxState>> {
  const wanted = new Set(indexes);
  const states = await root
    .locator(APPLY_CONTROL_SELECTOR)
    .evaluateAll(collectCustomComboboxStates, [...wanted])
    .catch(
      () => [] as ReadonlyArray<readonly [number, CustomComboboxState | null]>,
    );

  const byIndex = new Map<number, CustomComboboxState>();
  for (const [index, state] of states) {
    if (state) {
      byIndex.set(index, state);
    }
  }
  return byIndex;
}

function cleanObservedHeldItem(item: string): string {
  return item
    .replace(/,?\s*press\s+delete\s+to\s+clear\s+value\.?/giu, "")
    .replace(/^\s*[×✕✖✗✘]\s*/u, "")
    .replace(/\s*[×✕✖✗✘]\s*$/u, "")
    .replace(/\s+/gu, " ")
    .trim();
}

export const collectHeldItems = withListboxesReader(
  (elements, wanted: number[], facts) =>
    wanted.map((index) => {
      const element = elements[index];
      const own = element
        ? facts(element, "data-nestor-option-list").filter(
            (list) => list.relation === "own",
          )
        : [];
      return [
        index,
        own.length ? own.flatMap((list) => list.items) : null,
      ] as const;
    }),
);

/** What each field holds in a list inside its own box, for fields that have one. */
async function readHeldItems(
  root: Page | Frame,
  indexes: readonly number[],
): Promise<Map<number, string[]>> {
  if (indexes.length === 0) return new Map();
  const read = await root
    .locator(APPLY_CONTROL_SELECTOR)
    .evaluateAll(collectHeldItems, [...indexes])
    .catch(() => [] as ReadonlyArray<readonly [number, string[] | null]>);
  return new Map(
    read.flatMap(([index, items]) =>
      items ? [[index, items] as [number, string[]]] : [],
    ),
  );
}
