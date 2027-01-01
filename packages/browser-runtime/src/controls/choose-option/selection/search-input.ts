import { APPLY_CONTROL_SELECTOR } from "@nestor/contracts";
import type { JSHandle, Locator } from "playwright";

import {
  type PickerOpenContext,
  isEditablePicker,
} from "../list-state/picker-facts";
import { presentControl } from "../../present-control/evaluate-present";

const PICKER_SEARCH_MARK = "data-nestor-popup-search";

/**
 * Source-generic search input detection for a picker:
 * (a) editable trigger itself,
 * (b) visible editable search/text input directly inside the trigger control,
 * (c) single editable search/text input inside the nearest floating/popup root
 *     around `list` (stopping before body/html/form and rejecting unrelated
 *     form controls),
 * (d) activeElement when opening moved focus into a visible editable search/text
 *     input inside that floating popup root or inside the trigger's own wrapper.
 */
export async function findPickerSearchInput(
  locator: Locator,
  list?: Locator | null,
  openContext?: JSHandle<PickerOpenContext> | null,
  /** Whether the control itself is editable, when the caller already read it. */
  knownEditable?: boolean,
): Promise<Locator | null> {
  if (knownEditable ?? (await isEditablePicker(locator).catch(() => false)))
    return locator;
  const trigger = await presentControl(locator).catch(() => null);
  if (!trigger) return null;
  const popup = list ? await presentControl(list).catch(() => null) : null;
  try {
    const mark = await trigger
      .evaluate(
        (
          element,
          {
            popupEl,
            previousContext,
            hasPreviousContext,
            controlSelector,
            markAttr,
          },
        ) => {
          if (!(element instanceof Element)) return null;
          const previousActive = previousContext?.active ?? null;
          const previousVisibleInputs = previousContext?.visibleInputs ?? [];
          const parentOf = (node: Element): Element | null => {
            if (node.parentElement) return node.parentElement;
            const root = node.getRootNode();
            return root instanceof ShadowRoot ? root.host : null;
          };
          const isDrawn = (node: Element) => {
            if (node.getClientRects().length === 0) return false;
            const style = getComputedStyle(node);
            return (
              !["hidden", "collapse"].includes(style.visibility) &&
              style.opacity !== "0"
            );
          };
          const isVisiblySized = (node: Element) => {
            if (!isDrawn(node)) return false;
            const rect = node.getBoundingClientRect();
            return rect.width > 2 || rect.height > 2;
          };
          const isEditableSearchInput = (
            node: Element | null,
          ): node is HTMLInputElement =>
            node instanceof HTMLInputElement &&
            node !== element &&
            node.matches(
              "input[type='search'], input[type='text'], input:not([type])",
            ) &&
            isDrawn(node) &&
            !node.matches(":disabled, [readonly], [aria-readonly='true']");
          const queryDeep = (root: Element, selector: string): Element[] => {
            const out: Element[] = [];
            const scopes: Array<Element | ShadowRoot> = [root];
            if (root.shadowRoot) scopes.push(root.shadowRoot);
            for (let i = 0; i < scopes.length; i++) {
              const scope = scopes[i]!;
              for (const node of scope.querySelectorAll("*")) {
                if (node.matches(selector)) out.push(node);
                if (node.shadowRoot) scopes.push(node.shadowRoot);
              }
            }
            return out;
          };
          const searchInputs = (container: Element) =>
            queryDeep(
              container,
              "input[type='search'], input[type='text'], input:not([type])",
            ).filter(isEditableSearchInput);
          const hasUnrelatedControls = (container: Element, allowed: Element) =>
            queryDeep(container, controlSelector).some(
              (node) =>
                node !== allowed &&
                !allowed.contains(node) &&
                node !== element &&
                !element.contains(node) &&
                (!popupEl || (node !== popupEl && !popupEl.contains(node))) &&
                isVisiblySized(node),
            );
          const tokenList = (node: Element | null, attr: string) =>
            (node?.getAttribute(attr) ?? "")
              .trim()
              .split(/\s+/u)
              .filter(Boolean);
          const linksToPicker = (candidate: Element): boolean => {
            const popupId = popupEl instanceof Element ? popupEl.id.trim() : "";
            if (popupId) {
              if (
                tokenList(candidate, "aria-controls").includes(popupId) ||
                tokenList(candidate, "aria-owns").includes(popupId)
              ) {
                return true;
              }
            }
            const candidateId = candidate.id?.trim() ?? "";
            if (candidateId) {
              if (
                tokenList(element, "aria-controls").includes(candidateId) ||
                tokenList(element, "aria-owns").includes(candidateId)
              ) {
                return true;
              }
            }
            const activeDescendant = candidate
              .getAttribute("aria-activedescendant")
              ?.trim();
            if (activeDescendant && popupEl) {
              const root = candidate.getRootNode();
              const target =
                (root instanceof Document || root instanceof ShadowRoot
                  ? root.getElementById(activeDescendant)
                  : null) ??
                candidate.ownerDocument.getElementById(activeDescendant);
              if (target && popupEl.contains(target)) return true;
            }
            return false;
          };
          const wasVisibleBefore = (candidate: Element): boolean =>
            hasPreviousContext && previousVisibleInputs.includes(candidate);
          const isFloatingRoot = (node: Element) => {
            const position = getComputedStyle(node).position;
            if (position === "fixed" || position === "absolute") return true;
            if (node instanceof HTMLDialogElement && node.open) return true;
            try {
              if (node.matches(":popover-open")) return true;
            } catch {
              // Popover pseudo-class unsupported.
            }
            return false;
          };
          const isPopupContainer = (node: Element) =>
            isFloatingRoot(node) ||
            node.matches(
              "dialog, [role='dialog'], [role='menu'], [popover], [class*='popup' i], [class*='menu' i], [class*='popover' i], [class*='dropdown' i]",
            );
          const isPickerOwnedInput = (candidate: Element) =>
            linksToPicker(candidate) || !wasVisibleBefore(candidate);
          const markInput = (input: Element) => {
            const existing =
              input.getAttribute(markAttr) ||
              Math.random().toString(36).slice(2);
            input.setAttribute(markAttr, existing);
            return existing;
          };

          // (b) Inline editable search input directly inside the trigger control.
          const inlineInputs = searchInputs(element).filter(
            (node) => !popupEl || !popupEl.contains(node),
          );
          if (inlineInputs.length === 1) {
            return markInput(inlineInputs[0]!);
          }

          // (c) Nearest floating/popup root around list (stopping before body/html/form).
          let floatingRoot: Element | null = null;
          if (popupEl instanceof Element) {
            const direct = searchInputs(popupEl);
            if (
              direct.length === 1 &&
              !hasUnrelatedControls(popupEl, direct[0]!)
            ) {
              return markInput(direct[0]!);
            }
            for (
              let at: Element | null = parentOf(popupEl);
              at && !at.matches("body, html, form");
              at = parentOf(at)
            ) {
              const containsControl = at.contains(element);
              if (!containsControl) {
                if (isPopupContainer(at)) {
                  const found = searchInputs(at);
                  if (
                    found.length === 1 &&
                    !hasUnrelatedControls(at, found[0]!) &&
                    isPickerOwnedInput(found[0]!)
                  ) {
                    return markInput(found[0]!);
                  }
                  if (!floatingRoot && isFloatingRoot(at)) {
                    floatingRoot = at;
                  }
                }
              } else if (
                !at.matches(
                  "form, dialog, [role='dialog'], [role='alertdialog'], main, section, fieldset, article, nav, aside",
                ) &&
                at.matches(
                  "[role='menu'], [popover], [class*='popup' i], [class*='menu' i], [class*='popover' i], [class*='dropdown' i]",
                )
              ) {
                const found = searchInputs(at);
                if (
                  found.length === 1 &&
                  !hasUnrelatedControls(at, found[0]!) &&
                  isPickerOwnedInput(found[0]!)
                ) {
                  return markInput(found[0]!);
                }
              }
            }
          }

          // (d) Focus moved into a visible editable search input inside the
          // floating popup root or newly revealed / ARIA-linked inside the
          // trigger's own control wrapper (never an already-visible unrelated field).
          let active: Element | null = element.ownerDocument.activeElement;
          while (active?.shadowRoot?.activeElement) {
            active = active.shadowRoot.activeElement;
          }
          const focusMoved = !hasPreviousContext || active !== previousActive;
          if (focusMoved && isEditableSearchInput(active)) {
            if (
              element.contains(active) ||
              (popupEl instanceof Element && popupEl.contains(active))
            ) {
              return markInput(active);
            }
            if (
              floatingRoot &&
              floatingRoot.contains(active) &&
              !hasUnrelatedControls(floatingRoot, active) &&
              isPickerOwnedInput(active)
            ) {
              return markInput(active);
            }
            if (popupEl instanceof Element) {
              for (
                let at: Element | null = parentOf(popupEl);
                at && !at.matches("body, html, form");
                at = parentOf(at)
              ) {
                if (!at.contains(element) && at.contains(active)) {
                  if (
                    isPopupContainer(at) &&
                    !hasUnrelatedControls(at, active) &&
                    isPickerOwnedInput(active)
                  ) {
                    return markInput(active);
                  }
                  break;
                }
              }
            }
            if (hasPreviousContext) {
              for (
                let at: Element | null = parentOf(element);
                at &&
                !at.matches(
                  "body, html, form, dialog, [role='dialog'], [role='alertdialog'], main, section, fieldset, article, nav, aside",
                );
                at = parentOf(at)
              ) {
                if (at.contains(active)) {
                  if (
                    !hasUnrelatedControls(at, active) &&
                    (linksToPicker(active) || !wasVisibleBefore(active))
                  ) {
                    return markInput(active);
                  }
                  break;
                }
              }
            }
          }

          return null;
        },
        {
          popupEl: popup,
          previousContext: openContext ?? null,
          hasPreviousContext: openContext !== undefined && openContext !== null,
          controlSelector: `${APPLY_CONTROL_SELECTOR}, [role='switch']`,
          markAttr: PICKER_SEARCH_MARK,
        },
      )
      .catch(() => null);
    if (!mark) return null;
    const ownerFrame =
      (popup ? await popup.ownerFrame().catch(() => null) : null) ??
      (await trigger.ownerFrame().catch(() => null));
    return (ownerFrame ?? locator.page()).locator(
      `[${PICKER_SEARCH_MARK}="${mark}"]`,
    );
  } finally {
    await trigger.dispose();
    await popup?.dispose();
  }
}
