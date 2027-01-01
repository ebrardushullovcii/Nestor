import { screenshotPage } from "./page-image-input";
import { readPressability } from "../../page/element-state";
import { waitForPageSettle } from "../../page/wait-for-page-settle";
import {
  trackAccountFlowEntry,
  readAccountFlowEntry,
} from "../../accounts/account-flow-entry";
import type { ApplyRawPageHands, ApplyWriteResult } from "@nestor/contracts";
import type { Page } from "playwright";
import { readPageLinkedText } from "../../page/page-linked-text";
import { readVisibleText } from "../../page/visible-page-text";
import { describeWriteFailure } from "../actions/page-write-failure";
import { adoptApplyPopup } from "../actions/task-popups";
import { readRawApplyPage } from "./read-page";
import {
  controlLocator,
  actionLocator,
  linkLocator,
  clickableLocator,
} from "../actions/locators";
import { evaluatePresent } from "../../controls/present-control/evaluate-present";
import { inspectPresentClickTarget } from "../../controls/present-control/click-target";

/** Looking at the page, without changing it. */
export function createReadingHands(
  page: Page,
): Pick<
  ApplyRawPageHands,
  | "screenshot"
  | "readPage"
  | "readAccountFlowEntry"
  | "readLinkedText"
  | "readText"
  | "checkAction"
  | "adoptOpenedTab"
  | "scroll"
  | "wait"
> {
  return {
    screenshot: (frame) => screenshotPage(page, frame),
    readPage: () => {
      trackAccountFlowEntry(page);
      return readRawApplyPage(page);
    },
    readAccountFlowEntry: (origins) =>
      Promise.resolve(readAccountFlowEntry(page, origins)),
    readLinkedText: () => readPageLinkedText(page),
    readText: async (ref) => {
      if (!ref) {
        return (await readRawApplyPage(page)).bodyText;
      }
      const locator =
        controlLocator(page, ref) ??
        actionLocator(page, ref) ??
        linkLocator(page, ref) ??
        clickableLocator(page, ref);
      if (!locator) {
        return "";
      }
      return readVisibleText(locator);
    },
    checkAction: async (ref): Promise<ApplyWriteResult> => {
      const locator = actionLocator(page, ref);
      if (!locator)
        return { ok: false, error: `No action named ${ref} on this page.` };
      try {
        const interaction = await evaluatePresent(
          locator,
          readPressability,
          undefined,
        );
        if (interaction.disabled || interaction.inert)
          return {
            ok: false,
            error: "The intended button is disabled or unavailable.",
          };
        const inspected = await inspectPresentClickTarget(locator);
        if (inspected.reachable)
          return {
            ok: true,
            observedValue: "The intended button is reachable.",
          };
        return {
          ok: false,
          error: `The intended button is covered or outside the visible page.${inspected.blocker ? ` In front of it: ${inspected.blocker}` : ""}`,
        };
      } catch (error) {
        return {
          ok: false,
          error: describeWriteFailure(
            error,
            "The intended button could not be checked.",
          ),
        };
      }
    },
    adoptOpenedTab: (index) => adoptApplyPopup(page, index),
    scroll: async (direction): Promise<ApplyWriteResult> => {
      try {
        await page.evaluate((where) => {
          const step = window.innerHeight * 0.85;
          if (where === "top") window.scrollTo({ top: 0 });
          else if (where === "bottom")
            window.scrollTo({ top: document.body.scrollHeight });
          else window.scrollBy({ top: where === "down" ? step : -step });
        }, direction);
        return { ok: true, observedValue: direction };
      } catch (error) {
        return {
          ok: false,
          error: describeWriteFailure(error, "The page would not scroll."),
        };
      }
    },
    wait: (milliseconds) => waitForPageSettle(page, milliseconds),
  };
}
