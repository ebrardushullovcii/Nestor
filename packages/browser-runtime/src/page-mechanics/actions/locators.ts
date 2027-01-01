import { APPLY_CONTROL_SELECTOR } from "@nestor/contracts";
import type { Frame, Locator, Page } from "playwright";
import {
  boundControlLocator,
  hasBoundControlRefs,
} from "../../page/page-control-refs";
import { openPrepareOnlyAuthorizedFormActionWindow } from "../../prepare-only/playwright-application-flow";
import {
  APPLY_ACTION_SELECTOR,
  APPLY_LINK_SELECTOR,
  APPLY_CLICKABLE_SELECTOR,
} from "../observation/selectors";

function locatorRootForRef(
  page: Page,
  ref: string,
  kind: "c" | "a" | "l" | "e",
): { root: Page | Frame; index: number } | null {
  const top = new RegExp(`^${kind}(\\d+)$`, "u").exec(ref);
  if (top?.[1]) {
    return { root: page, index: Number.parseInt(top[1], 10) };
  }
  const framed = new RegExp(`^f(\\d+)${kind}(\\d+)$`, "u").exec(ref);
  if (!framed?.[1] || !framed[2]) {
    return null;
  }
  const frame = page
    .frames()
    .filter((candidate) => candidate !== page.mainFrame())[
    Number.parseInt(framed[1], 10)
  ];
  return frame ? { root: frame, index: Number.parseInt(framed[2], 10) } : null;
}

export function controlLocator(page: Page, ref: string): Locator | null {
  if (hasBoundControlRefs(page)) return boundControlLocator(page, ref, "c");
  const target = locatorRootForRef(page, ref, "c");
  return target
    ? target.root.locator(APPLY_CONTROL_SELECTOR).nth(target.index)
    : null;
}

export function actionLocator(page: Page, ref: string): Locator | null {
  if (hasBoundControlRefs(page)) return boundControlLocator(page, ref, "a");
  const target = locatorRootForRef(page, ref, "a");
  return target
    ? target.root.locator(APPLY_ACTION_SELECTOR).nth(target.index)
    : null;
}

/** Arms a human-owned native form action without pressing it. */
export async function armPlaywrightApplicationFormAction(
  page: Page,
  ref: string,
): Promise<void> {
  const locator = actionLocator(page, ref);
  if (
    !locator ||
    (await locator.count()) !== 1 ||
    !(await locator.isVisible()) ||
    !(await locator.isEnabled())
  ) {
    throw new Error("The exact form action is no longer available.");
  }
  await openPrepareOnlyAuthorizedFormActionWindow(page, locator, null);
}

export function linkLocator(page: Page, ref: string): Locator | null {
  if (hasBoundControlRefs(page)) return boundControlLocator(page, ref, "l");
  const target = locatorRootForRef(page, ref, "l");
  return target
    ? target.root.locator(APPLY_LINK_SELECTOR).nth(target.index)
    : null;
}

export function clickableLocator(page: Page, ref: string): Locator | null {
  if (hasBoundControlRefs(page)) return boundControlLocator(page, ref, "e");
  const target = locatorRootForRef(page, ref, "e");
  return target
    ? target.root.locator(APPLY_CLICKABLE_SELECTOR).nth(target.index)
    : null;
}
