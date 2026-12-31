import type { Locator } from "playwright";

import { evaluatePresent } from "./present-control/evaluate-present";

/** Search queries only, never guesses at alternative answers. */
export function shorterPickerSearches(label: string): string[] {
  const trimmed = label.trim();
  const words = trimmed.split(/\s+/u);
  const first = words[0] ?? "";
  const firstPrefix = /^[\p{L}]/u.test(first)
    ? Array.from(first).slice(0, 3).join("")
    : "";
  const codeMatch = /(?<![\p{L}\p{N}_])\+([1-9]\d{0,2})(?!\d)/u.exec(trimmed);
  const codeWithPlus = codeMatch?.[1] ? `+${codeMatch[1]}` : "";
  const codeDigits = codeMatch?.[1] ?? "";
  const nonCodeWords = words
    .filter((word) => !/^\(?\+?[1-9]\d{0,2}\)?$/u.test(word))
    .join(" ");
  const candidates = [
    words.slice(0, 2).join(" "),
    first,
    nonCodeWords,
    codeWithPlus,
    codeDigits,
    firstPrefix,
  ];
  return [
    ...new Set(
      candidates.filter(
        (query) => query.length >= 2 && query.length < trimmed.length,
      ),
    ),
  ];
}

/**
 * Read committed chip labels from a picker wrapper's own non-popup listbox
 * only when positive committed-chip evidence is present (selected/chip/pill
 * container metadata, aria-selected="true", or a remove/clear affordance).
 * Never mistakes an unmarked inline options listbox for a committed selection.
 */
export async function readCommittedOwnListboxItems(
  locator: Locator,
  listMarkAttr: string,
  popupMark: string | null,
): Promise<string[]> {
  return evaluatePresent(
    locator,
    (element, input: { markAttr: string; popupMark: string | null }) => {
      const box = element.closest(
        "[data-prompt], [data-automation-id*='multiSelect' i], [data-automation-id*='selectWidget' i]",
      );
      if (!box) return [];
      const lists = [...box.querySelectorAll("[role='listbox']")].filter(
        (list) =>
          !list.contains(element) &&
          list.getClientRects().length > 0 &&
          getComputedStyle(list).visibility !== "hidden" &&
          (!input.popupMark ||
            list.getAttribute(input.markAttr) !== input.popupMark),
      );
      const items: string[] = [];
      for (const list of lists) {
        const listMeta = `${list.getAttribute("aria-label") ?? ""} ${list.getAttribute("data-automation-id") ?? ""} ${typeof list.className === "string" ? list.className : ""}`;
        const listMarkedSelected =
          /\b(?:selected|pill|pills|chip|chips)\b/iu.test(listMeta);
        for (const row of list.querySelectorAll("[role='option']")) {
          if (
            row.getClientRects().length === 0 ||
            getComputedStyle(row).visibility === "hidden"
          )
            continue;
          const hasRemoveAffordance =
            Boolean(
              row.querySelector(
                "button, [role='button'], [aria-label*='remove' i], [aria-label*='clear' i], [aria-label*='delete' i], [class*='remove' i], [class*='clear' i], [class*='delete' i], [class*='close' i]",
              ),
            ) ||
            /(?:[×✕✖✗✘]|press\s+delete\s+to\s+clear)/iu.test(
              row.textContent ?? "",
            );
          if (
            !listMarkedSelected &&
            row.getAttribute("aria-selected") !== "true" &&
            !hasRemoveAffordance
          )
            continue;
          const clone = row.cloneNode(true) as Element;
          for (const noise of clone.querySelectorAll(
            "button, [role='button'], svg, [aria-hidden='true'], [aria-label*='remove' i], [aria-label*='clear' i], [aria-label*='delete' i], [class*='remove' i], [class*='clear' i], [class*='delete' i], [class*='close' i], script, style, noscript, template",
          )) {
            noise.remove();
          }
          const text = (clone.textContent ?? "")
            .replace(/,?\s*press\s+delete\s+to\s+clear\s+value\.?/giu, "")
            .replace(/^\s*[×✕✖✗✘]\s*/u, "")
            .replace(/\s*[×✕✖✗✘]\s*$/u, "")
            .replace(/\s+/gu, " ")
            .trim();
          if (text) items.push(text);
        }
      }
      return items;
    },
    { markAttr: listMarkAttr, popupMark },
  ).catch(() => []);
}
