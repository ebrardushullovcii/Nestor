import type { Locator } from "playwright";
import type { ApplyWriteResult } from "@nestor/contracts";

import { controlResultState } from "./control-result-state";
import { presentControl } from "./present-control/evaluate-present";

/** Browser input emits keydown, keypress, input and keyup, in character order. */
export async function typeFieldKeys(
  locator: Locator,
  text: string,
  options?: { replace?: boolean },
): Promise<ApplyWriteResult> {
  const replace = options?.replace ?? true;
  const element = await presentControl(locator);
  try {
    if (replace) {
      const hasExisting = await element.evaluate((node) => {
        if (
          node instanceof HTMLInputElement ||
          node instanceof HTMLTextAreaElement
        ) {
          return node.value.length > 0;
        }
        return (
          node instanceof HTMLElement &&
          node.isContentEditable &&
          (node.textContent ?? "").length > 0
        );
      });
      if (hasExisting) {
        await element.focus();
        await element.evaluate((node) => {
          if (
            node instanceof HTMLInputElement ||
            node instanceof HTMLTextAreaElement
          ) {
            if (
              node.type !== "date" &&
              node.type !== "month" &&
              node.type !== "number"
            ) {
              node.select();
            }
          } else if (node instanceof HTMLElement && node.isContentEditable) {
            const range = node.ownerDocument.createRange();
            range.selectNodeContents(node);
            const selection = node.ownerDocument.getSelection();
            selection?.removeAllRanges();
            selection?.addRange(range);
          }
        });
        await element.press("ControlOrMeta+a", { timeout: 0 });
        await element.press("Backspace", { timeout: 0 });
      }
    } else {
      const movedCaret = await element.evaluate((node) => {
        if (
          (node instanceof HTMLInputElement ||
            node instanceof HTMLTextAreaElement) &&
          node.ownerDocument.activeElement !== node &&
          node.type !== "date" &&
          node.type !== "month" &&
          node.type !== "number"
        ) {
          node.focus({ preventScroll: true });
          const end = node.value.length;
          try {
            node.setSelectionRange(end, end);
            return true;
          } catch {
            // Some input types (such as email) disallow setSelectionRange.
            return false;
          }
        }
        return true;
      });
      if (!movedCaret) {
        await element.press("End", { timeout: 0 });
      }
    }
    if (text.length > 0) {
      await element.type(text, { timeout: 0 });
    }
  } finally {
    await element.dispose();
  }
  const controlState = await controlResultState(locator);
  return { ok: true, observedValue: controlState.value ?? "", controlState };
}
