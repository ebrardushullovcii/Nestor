import type { Page } from "playwright";
import { APPLY_STEP_LABEL_SELECTOR } from "./selectors";

export function readApplyStepLabelFromElements(
  elements: Element[],
): string | null {
  const current = elements.find((element) =>
    element.matches("[aria-current='step']"),
  );
  const container = current?.closest("[role='list'], ol, ul");
  if (current && container) {
    const steps = Array.from(container.children).filter(
      (candidate) =>
        candidate.matches("li, [role='listitem']") &&
        (candidate.textContent ?? "").trim().length > 0,
    );
    const index = steps.findIndex(
      (candidate) => candidate === current || candidate.contains(current),
    );
    if (index >= 0 && steps.length >= 2) {
      const label = (
        (current as HTMLElement).innerText ??
        current.textContent ??
        ""
      ).trim();
      return `Step ${index + 1} of ${steps.length}${label ? `: ${label}` : ""}`;
    }
  }
  const progress = elements.find((element) =>
    element.matches("[role='progressbar'], [aria-label*='step' i]"),
  );
  return progress
    ? ((progress as HTMLElement).innerText ?? progress.textContent ?? "").trim()
    : null;
}

/** Reads present progress markers without waiting for an optional element. */
export async function readApplyStepLabel(
  page: Pick<Page, "locator">,
): Promise<string | null> {
  return page
    .locator(APPLY_STEP_LABEL_SELECTOR)
    .evaluateAll(readApplyStepLabelFromElements)
    .catch(() => null);
}
