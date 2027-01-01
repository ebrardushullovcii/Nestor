import {
  isMainDocumentRequest,
  withNavigationLiveness,
} from "../../page/browser-navigation";

import type { ControlRequests } from "../../controls/control-requests";
import type { ListsBefore } from "../../controls/listbox-relation";
import { clickPresent } from "../../controls/present-control";
import { controlResultState } from "../../controls/control-result-state";
import type { ApplyWriteResult } from "@nestor/contracts";
import type { Locator, Page, Request } from "playwright";
import { describeWriteFailure } from "./page-write-failure";
import { settleFieldLookup } from "../../controls/choose-option/list-state/settle-field-lookup";
import { evaluatePresent } from "../../controls/present-control/evaluate-present";

/**
 * Sets a toggle button (`aria-pressed`) that answers a question, such as a
 * Yes or No. One already in the wanted state is left alone: pressing it
 * again would clear the answer. A button with no type inside a form would
 * also submit that form; it is made a plain button first, so the press only
 * answers. Anything the page itself sends on the press still meets the fence.
 */
export async function pressToggleButton(
  locator: Locator,
  checked: boolean,
): Promise<ApplyWriteResult> {
  const pressed = () =>
    evaluatePresent(
      locator,
      (element) => element.getAttribute("aria-pressed") === "true",
      undefined,
    );
  try {
    // Only an option button is pressed here, never the form's own buttons:
    // a ref that went stale must not turn Submit into a plain button.
    if (
      !(await evaluatePresent(
        locator,
        (element) => element.hasAttribute("aria-pressed"),
        undefined,
      ))
    )
      return { ok: false, error: "That is not an option button." };
    if ((await pressed()) !== checked) {
      await evaluatePresent(
        locator,
        (element) => {
          if (
            element instanceof HTMLButtonElement &&
            element.form &&
            !element.hasAttribute("type")
          )
            element.type = "button";
        },
        undefined,
      );
      await clickPresent(locator);
    }
    return (await pressed()) === checked
      ? { ok: true, observedValue: checked ? "pressed" : "not pressed" }
      : { ok: false, error: "The option did not take the press." };
  } catch (error) {
    return {
      ok: false,
      error: describeWriteFailure(error, "The option would not change."),
    };
  }
}

/**
 * Presses one thing and lets whatever it started finish.
 *
 * A click that begins a navigation is the click working. Waiting a moment for
 * the new page means the read that follows sees where the click went rather
 * than the document it destroyed on the way.
 */
export async function clickAndSettle(
  page: Page,
  locator: Locator,
  parent?: AbortSignal,
): Promise<void> {
  let navigating = false;
  const started = (request: Request) => {
    if (isMainDocumentRequest(page, request)) navigating = true;
  };
  page.on("request", started);
  try {
    await withNavigationLiveness(
      page,
      async (signal) => {
        signal.throwIfAborted();
        await clickPresent(locator, signal, { checkPressability: true });
        // Playwright waits for a click-initiated navigation to commit. Only
        // that document needs settling; the old page may still be loading.
        if (navigating) {
          signal.throwIfAborted();
          await page.waitForLoadState("domcontentloaded", { timeout: 0 });
        }
      },
      parent,
    );
  } finally {
    page.off("request", started);
  }
}

/**
 * Adds what the field's lookup offered once it answered the typed text or
 * the key: the list the field names, or the one that opened beside it after
 * `before`, never a list of what it or another field already holds.
 */
export async function withFieldLookup(
  page: Page,
  locator: Locator,
  requests: ControlRequests,
  before: ListsBefore,
  typed: ApplyWriteResult,
): Promise<ApplyWriteResult> {
  if (!typed.ok) return typed;
  const optionList = await settleFieldLookup(page, locator, requests, before);
  if (!(await requests.controlIsPresent()))
    return { ...typed, controlState: { present: false } };
  const failure = requests.lookupFailure();
  return {
    ...(failure
      ? {
          ok: false as const,
          error: `The field's lookup failed after the input: ${failure}`,
        }
      : typed),
    controlState: await controlResultState(locator),
    ...(optionList ? { optionList } : {}),
  };
}
