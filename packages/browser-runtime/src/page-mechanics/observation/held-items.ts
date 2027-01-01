import { APPLY_CONTROL_SELECTOR } from "@nestor/contracts";
import { withListboxesReader } from "../../controls/listbox-relation";
import type { Frame, Page } from "playwright";

export function cleanObservedHeldItem(item: string): string {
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
export async function readHeldItems(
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
