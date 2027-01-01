import { pointerPage } from "../observation/page-image-input";
import { watchPagePress } from "../../requests/page-press-facts";
import { withPageConnectionLiveness } from "../../page/browser-navigation";
import {
  watchControlRequests,
  type ControlRequests,
} from "../../controls/control-requests";
import { controlResultState } from "../../controls/control-result-state";
import type { ApplyRawPageHands, ApplyWriteResult } from "@nestor/contracts";
import type { Page } from "playwright";

import {
  closePrepareOnlyAuthorizedFormActionWindow,
  openPrepareOnlyAuthorizedFormActionWindow,
  waitForPrepareOnlyAuthorizedFormAction,
} from "../../prepare-only/playwright-application-flow";
import { describeWriteFailure } from "./page-write-failure";
import {
  controlLocator,
  actionLocator,
  linkLocator,
  clickableLocator,
} from "./locators";
import { clickAndSettle, withFieldLookup } from "./page-writes";
import { openListsBefore } from "../../controls/choose-option/list-state/open-list";
import {
  evaluatePresent,
  presentControl,
} from "../../controls/present-control/evaluate-present";
import { clickClosedShadowControl } from "../../controls/closed-shadow/press-controls";

/** Pressing buttons, links and keys. */
export function createPressHands(
  page: Page,
): Pick<
  ApplyRawPageHands,
  | "pointer"
  | "clickAuthorizedFormAction"
  | "clickAction"
  | "pressKey"
  | "clickElement"
> {
  return {
    pointer: (input) => pointerPage(page, input),
    clickAuthorizedFormAction: async (ref) => {
      const locator = actionLocator(page, ref);
      if (!locator)
        return {
          ok: false,
          error:
            "The account or verification button is no longer on this page.",
        };
      try {
        await openPrepareOnlyAuthorizedFormActionWindow(page, locator);
        await clickAndSettle(page, locator);
        await waitForPrepareOnlyAuthorizedFormAction(page);
        return {
          ok: true,
          observedValue: "clicked",
          controlState: await controlResultState(locator),
        };
      } catch {
        // A prefilled password must never escape through a locator call log.
        return {
          ok: false,
          error: "The account or verification action could not be completed.",
        };
      } finally {
        await closePrepareOnlyAuthorizedFormActionWindow(page);
      }
    },
    clickAction: async (ref): Promise<ApplyWriteResult> => {
      const locator = actionLocator(page, ref);
      if (!locator) {
        return { ok: false, error: `No button named ${ref} on this page.` };
      }
      try {
        await clickAndSettle(page, locator);
        return {
          ok: true,
          observedValue: "clicked",
          controlState: await controlResultState(locator),
        };
      } catch (error) {
        return {
          ok: false,
          error: describeWriteFailure(error, "The button would not respond."),
        };
      }
    },
    pressKey: async (ref, key): Promise<ApplyWriteResult> => {
      const field = ref ? controlLocator(page, ref) : null;
      const locator = ref
        ? (field ??
          actionLocator(page, ref) ??
          linkLocator(page, ref) ??
          clickableLocator(page, ref))
        : null;
      let requests: ControlRequests | null = null;
      try {
        if (ref && !locator) {
          return { ok: false, error: `No element named ${ref} on this page.` };
        }
        // A key in a search box can run its search (Workday's prompts
        // search on Enter): report the list it then shows, as typing does.
        const before = field ? await openListsBefore(field) : null;
        requests = field ? watchControlRequests(page, field) : null;
        await requests?.bound;
        await withPageConnectionLiveness(page, async (signal) => {
          if (locator) {
            const element = await presentControl(locator);
            try {
              await element.focus();
            } finally {
              await element.dispose();
            }
          }
          signal.throwIfAborted();
          await page.keyboard.press(key);
        });
        // Lookup observation ends at the original element. A key can
        // replace its document, whose load state is for the next read.
        const pressed: ApplyWriteResult = { ok: true, observedValue: key };
        return field && requests && before
          ? await withFieldLookup(page, field, requests, before, pressed)
          : pressed;
      } catch (error) {
        return {
          ok: false,
          error: describeWriteFailure(
            error,
            `The ${key} key would not respond.`,
          ),
        };
      } finally {
        requests?.stop();
      }
    },
    clickElement: async (
      ref,
      options?: { applicationSend: boolean; signal?: AbortSignal },
    ): Promise<ApplyWriteResult> => {
      options?.signal?.throwIfAborted();
      const closedShadow = /^s\d+$/u.test(ref);
      const target = closedShadow
        ? null
        : (actionLocator(page, ref) ??
          linkLocator(page, ref) ??
          clickableLocator(page, ref) ??
          controlLocator(page, ref));
      const origin =
        options?.applicationSend && target
          ? await withPageConnectionLiveness(
              page,
              () =>
                evaluatePresent(
                  target,
                  (element) => element.ownerDocument.location?.origin,
                  undefined,
                ),
              options.signal,
            ).catch(() => undefined)
          : undefined;
      const press = watchPagePress(
        page,
        options && origin && origin !== "null"
          ? { ...options, applicationOrigin: origin }
          : options,
      );
      let result: ApplyWriteResult;
      try {
        if (closedShadow) {
          result = await clickClosedShadowControl(page, ref);
        } else {
          if (!target)
            result = {
              ok: false,
              error: `There is nothing called ${ref} here.`,
            };
          else {
            await clickAndSettle(page, target, options?.signal);
            result = { ok: true, observedValue: "clicked" };
          }
        }
      } catch (error) {
        result = {
          ok: false,
          error: describeWriteFailure(error, "That would not respond."),
        };
      }
      const controlState = target
        ? await withPageConnectionLiveness(
            page,
            () => controlResultState(target),
            options?.signal,
          ).catch(() => undefined)
        : (result.controlState ?? { present: false });
      const clickFacts = await press.finish(options?.signal);
      return {
        ...result,
        ...(controlState ? { controlState } : {}),
        clickFacts,
      };
    },
  };
}
