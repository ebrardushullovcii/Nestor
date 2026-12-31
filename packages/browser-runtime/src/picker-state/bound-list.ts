import type { Frame, Locator, Page } from "playwright";
import {
  pickLookupList,
  withListboxReader,
  type ListsBefore,
} from "../listbox-relation";
import { evaluatePresent } from "../present-control/evaluate-present";
import type { BoundListResolution } from "./picker-facts";

export function findStructuredPopupMarkInPage(
  element: Element,
  markAttr: string,
  rowSelector: string,
): string | null {
  const shown = (node: Element) => {
    if (node.getClientRects().length === 0) return false;
    const style = getComputedStyle(node);
    return (
      !["hidden", "collapse"].includes(style.visibility) &&
      style.opacity !== "0"
    );
  };
  const isFloating = (node: Element) => {
    for (let at: Element | null = node; at; at = at.parentElement) {
      const position = getComputedStyle(at).position;
      if (position === "fixed" || position === "absolute") return true;
      if (at instanceof HTMLDialogElement && at.open) return true;
      try {
        if (at.matches(":popover-open")) return true;
      } catch {
        // Popover pseudo-class unsupported.
      }
    }
    return false;
  };
  const roots: Array<Document | ShadowRoot> = [document];
  const own = element.getRootNode();
  if (own instanceof ShadowRoot) roots.push(own);
  for (let i = 0; i < roots.length; i++) {
    for (const node of roots[i]!.querySelectorAll("*")) {
      if (node.shadowRoot && !roots.includes(node.shadowRoot)) {
        roots.push(node.shadowRoot);
      }
    }
  }
  const candidates = [
    ...new Set(
      roots.flatMap((root) => {
        if (
          !root.querySelector("[role='tree'], [role='menu'], [role='dialog']")
        )
          return [];
        return [
          ...root.querySelectorAll(
            "[role='tree'], [role='menu'], [role='dialog']",
          ),
        ];
      }),
    ),
  ].filter((container) => {
    if (container === element || container.contains(element)) return false;
    if (!shown(container) || !isFloating(container)) return false;
    const hasAriaRows = [...container.querySelectorAll(rowSelector)].some(
      shown,
    );
    if (hasAriaRows) return true;
    return [
      ...container.querySelectorAll(
        "input[type='checkbox'], input[type='radio'], [role='checkbox'], [role='radio']",
      ),
    ].some(shown);
  });
  if (candidates.length === 0) return null;
  const box = element.getBoundingClientRect();
  candidates.sort((left, right) => {
    const dist = (node: Element) => {
      const rect = node.getBoundingClientRect();
      const dy = Math.max(rect.top - box.bottom, box.top - rect.bottom, 0);
      const dx = Math.max(rect.left - box.right, box.left - rect.right, 0);
      return dy * dy + dx * dx;
    };
    return dist(left) - dist(right);
  });
  const chosen = candidates[0]!;
  let existing = chosen.getAttribute(markAttr);
  if (!existing) {
    existing = Math.random().toString(36).slice(2);
    chosen.setAttribute(markAttr, existing);
  }
  return existing;
}

 

/* eslint-disable @typescript-eslint/no-implied-eval -- fixed in-package DOM readers, never page or model code */
export const compiledResolveBoundList = (
  new Function(
    `return (element, arg) => {
    const ariaExpanded = element.getAttribute("aria-expanded");
    const ariaBusy = element.getAttribute("aria-busy");
    const inputValue =
      element instanceof HTMLInputElement ||
      element instanceof HTMLTextAreaElement
        ? element.value
        : (element.textContent ?? "");
    const ids = (
      element.getAttribute("aria-controls") ??
      element.getAttribute("aria-owns") ??
      ""
    ).trim().split(/\\s+/u).filter(Boolean);
    if (ids.length === 1) {
      const ownRoot = element.getRootNode();
      const targetEl =
        (ownRoot && "getElementById" in ownRoot ? ownRoot.getElementById(ids[0]) : null) ||
        document.getElementById(ids[0]);
      let mark = null;
      if (targetEl) {
        mark = targetEl.getAttribute(arg.markAttr);
        if (!mark) {
          mark = Math.random().toString(36).slice(2);
          targetEl.setAttribute(arg.markAttr, mark);
        }
      }
      return {
        id: ids[0],
        mark,
        structuredMark: null,
        facts: [],
        ariaExpanded,
        ariaBusy,
        inputValue,
      };
    }
    let facts = [];
    try {
      facts = (${withListboxReader((el, mark: string, f) => f(el, mark)).toString()})(element, arg.markAttr);
    } catch {}
    let structuredMark = null;
    if (facts.length === 0 || arg.includeStructuredFallback) {
      try {
        structuredMark = (${findStructuredPopupMarkInPage.toString()})(element, arg.markAttr, arg.rowSelector);
      } catch {}
    }
    return {
      id: null,
      mark: null,
      structuredMark,
      facts,
      ariaExpanded,
      ariaBusy,
      inputValue,
    };
  }`,
  ) as () => (
    element: Element,
    arg: {
      markAttr: string;
      rowSelector: string;
      includeStructuredFallback: boolean;
    },
  ) => BoundListResolution
)();

/** Selector each bound-list locator was built from, so later reads can find the same list in one page evaluation. */
const boundListSelectors = new WeakMap<Locator, string>();

export function boundListLocator(
  scope: Frame | Page,
  selector: string,
): Locator {
  const locator = scope.locator(selector);
  boundListSelectors.set(locator, selector);
  return locator;
}

export function boundListSelector(list: Locator): string | null {
  return boundListSelectors.get(list) ?? null;
}

export function boundListIdSelector(id: string): string {
  return `[id="${id.replace(/["\\]/gu, "\\$&")}"]`;
}

export function resolveBoundLocatorFromFacts(
  scope: Frame | Page,
  resolution: BoundListResolution,
  markAttr: string,
  before: ListsBefore | null,
  freshOnly: boolean,
  allowChanged: boolean,
): { locator: Locator | null; mark: string | null } {
  if (resolution.id) {
    return {
      locator: boundListLocator(scope, boundListIdSelector(resolution.id)),
      mark: resolution.mark,
    };
  }
  const mark = pickLookupList(
    resolution.facts,
    before,
    freshOnly,
    allowChanged,
  );
  if (mark) {
    return {
      locator: boundListLocator(scope, `[${markAttr}="${mark}"]`),
      mark,
    };
  }
  if (resolution.structuredMark) {
    return {
      locator: boundListLocator(
        scope,
        `[${markAttr}="${resolution.structuredMark}"]`,
      ),
      mark: resolution.structuredMark,
    };
  }
  return { locator: null, mark: null };
}

export async function resolveBoundListCombined(
  scope: Frame | Page,
  locator: Locator,
  markAttr: string,
  rowSelector: string,
  before: ListsBefore | null,
  freshOnly = false,
  allowChanged = false,
): Promise<{
  locator: Locator | null;
  mark: string | null;
  ariaExpanded: string | null;
  ariaBusy: string | null;
  inputValue: string;
}> {
  const resolution = await evaluatePresent(locator, compiledResolveBoundList, {
    markAttr,
    rowSelector,
    includeStructuredFallback: true,
  }).catch(() => null);
  if (!resolution) {
    return {
      locator: null,
      mark: null,
      ariaExpanded: null,
      ariaBusy: null,
      inputValue: "",
    };
  }
  const picked = resolveBoundLocatorFromFacts(
    scope,
    resolution,
    markAttr,
    before,
    freshOnly,
    allowChanged,
  );
  return {
    ...picked,
    ariaExpanded: resolution.ariaExpanded,
    ariaBusy: resolution.ariaBusy,
    inputValue: resolution.inputValue,
  };
}
