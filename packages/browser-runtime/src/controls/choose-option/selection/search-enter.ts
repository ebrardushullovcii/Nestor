import type { Locator } from "playwright";

import { normalizeOptionLabel } from "../labels";
import { attribute } from "../list-state/picker-facts";

import type { settle } from "../list-state/settle-list";
import { presentControl } from "../../present-control/evaluate-present";

function guardPickerEnter(input: Element): AbortController {
  const controller = new AbortController();
  if (!(input instanceof HTMLInputElement) || !input.form) return controller;
  const form = input.form;
  const preventImplicitSubmit = (event: Event) => {
    const target = event.target;
    if (event.type === "submit") {
      if (target === form) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      return;
    }
    if (
      !(
        target instanceof HTMLInputElement ||
        target instanceof HTMLButtonElement
      ) ||
      target.form !== form
    )
      return;
    // Chromium implicitly submits a text field after its Enter line break.
    if (event instanceof InputEvent && event.inputType === "insertLineBreak") {
      event.preventDefault();
    }
    // A keydown handler can also move focus directly to a submit button.
    if (
      event instanceof MouseEvent &&
      event.isTrusted &&
      event.detail === 0 &&
      (target.type === "submit" || target.type === "image")
    ) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  };
  // A picker may replace its input or use a form-associated field outside the form.
  const tree = form.getRootNode();
  // Capture before existing document listeners, or inside the form's shadow root.
  const root = tree instanceof Document ? window : tree;
  const options = { capture: true, signal: controller.signal };
  root.addEventListener("beforeinput", preventImplicitSubmit, options);
  root.addEventListener("click", preventImplicitSubmit, options);
  root.addEventListener("submit", preventImplicitSubmit, options);
  return controller;
}

export async function pressEnterForSearch(
  searchInput: Locator,
  signal?: AbortSignal,
): Promise<boolean> {
  signal?.throwIfAborted();
  const activeDescendant = await attribute(
    searchInput,
    "aria-activedescendant",
  ).catch(() => null);
  if (activeDescendant) return false;
  const element = await presentControl(searchInput).catch(() => null);
  if (!element) return false;
  try {
    signal?.throwIfAborted();
    const guard = await element.evaluateHandle(guardPickerEnter);
    try {
      await element.press("Enter", { timeout: 0 });
    } finally {
      await guard
        .evaluate((controller) => controller.abort())
        .catch(() => undefined)
        .finally(() => guard.dispose().catch(() => undefined));
    }
    return true;
  } finally {
    await element.dispose().catch(() => undefined);
  }
}

export function needsEnterForSearch(
  result: Awaited<ReturnType<typeof settle>>,
  beforeSignature: string | null,
  normalizedQuery: string,
  hadNetworkProgress: boolean,
  pickerFiltersLive = false,
): boolean {
  if (result.kind === "found") return false;
  if (result.kind === "unbound" || result.kind === "empty") return true;
  if (pickerFiltersLive) return false;
  if (result.kind !== "settled") return false;
  if (
    beforeSignature !== null &&
    JSON.stringify(result.state.options) === beforeSignature
  ) {
    return true;
  }
  if (result.state.noResults) {
    return (
      !hadNetworkProgress &&
      (beforeSignature === null || beforeSignature === "[]")
    );
  }
  if (beforeSignature === null && !hadNetworkProgress) {
    const matchesQuery = result.state.options.some((text) => {
      const option = normalizeOptionLabel(text);
      return (
        option.includes(normalizedQuery) || normalizedQuery.includes(option)
      );
    });
    if (!matchesQuery) return true;
  }
  return false;
}
