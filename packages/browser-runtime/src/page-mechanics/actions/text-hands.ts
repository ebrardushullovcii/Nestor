import {
  isVerificationCodeControl,
  type ApplyRawPageHands,
  type ApplyWriteResult,
} from "@nestor/contracts";
import {
  rememberVerificationSecret,
  wasObservedInPrivateMailbox,
} from "@nestor/core/run-trace";
import { withPageConnectionLiveness } from "../../page/browser-navigation";

import { watchControlRequests } from "../../controls/control-requests";
import { controlResultState } from "../../controls/control-result-state";
import {
  inspectAndReplacePlainFieldText,
  replaceFieldText,
} from "../../controls/replace-field-text";
import { typeFieldKeys } from "../../controls/type-field-keys";
import type { Page } from "playwright";
import { describeWriteFailure } from "./page-write-failure";
import { controlLocator } from "./locators";
import { withFieldLookup } from "./page-writes";
import { openListsBefore } from "../../controls/choose-option/list-state/open-list";
import { evaluatePresent } from "../../controls/present-control/evaluate-present";
import { setVerificationTracePage } from "../../page/page-trace/trace-privacy";

/** Typing into fields. */
export function createTextHands(
  page: Page,
): Pick<ApplyRawPageHands, "typeKeys" | "fillText"> {
  return {
    typeKeys: async (ref, text, options): Promise<ApplyWriteResult> => {
      const locator = controlLocator(page, ref);
      if (!locator)
        return {
          ok: false,
          error: `No control named ${ref} on this page.`,
          controlState: { present: false },
        };
      try {
        const metadata = await evaluatePresent(
          locator,
          (element) => {
            const input = element instanceof HTMLInputElement ? element : null;
            return {
              autocomplete: input?.autocomplete ?? "",
              name: input?.name ?? "",
              id: element.id,
              label:
                input?.labels?.[0]?.textContent ??
                element.getAttribute("aria-label") ??
                "",
              placeholder: input?.placeholder ?? "",
            };
          },
          undefined,
        );
        if (
          isVerificationCodeControl(metadata) ||
          wasObservedInPrivateMailbox(text)
        ) {
          rememberVerificationSecret(text, ref);
          setVerificationTracePage(page, true);
        }
        // Keys are how a search box is driven: return once its lookup answers.
        const before = await openListsBefore(locator);
        const requests = watchControlRequests(page, locator);
        try {
          await requests.bound;
          return await withFieldLookup(
            page,
            locator,
            requests,
            before,
            await withPageConnectionLiveness(page, () =>
              typeFieldKeys(locator, text, options),
            ),
          );
        } finally {
          requests.stop();
        }
      } catch (error) {
        return {
          ok: false,
          error: describeWriteFailure(
            error,
            "The field would not accept keyboard input.",
          ),
          controlState: await controlResultState(locator),
        };
      }
    },
    fillText: async (ref, value): Promise<ApplyWriteResult> => {
      const locator = controlLocator(page, ref);
      if (!locator) {
        return {
          ok: false,
          error: `No control named ${ref} on this page.`,
          controlState: { present: false },
        };
      }
      try {
        const prepared = await inspectAndReplacePlainFieldText(locator, value);
        if (
          isVerificationCodeControl(prepared.metadata) ||
          wasObservedInPrivateMailbox(value)
        ) {
          rememberVerificationSecret(value, ref);
          setVerificationTracePage(page, true);
        }
        if (!prepared.lookup) return await prepared.write();
        // A field that presents a list answers what was typed with choices.
        const before = await openListsBefore(locator);
        const requests = watchControlRequests(page, locator);
        try {
          await requests.bound;
          return await withFieldLookup(
            page,
            locator,
            requests,
            before,
            await replaceFieldText(locator, value),
          );
        } finally {
          requests.stop();
        }
      } catch (error) {
        return {
          ok: false,
          error: describeWriteFailure(
            error,
            "The field would not accept the answer.",
          ),
          controlState: await controlResultState(locator),
        };
      }
    },
  };
}
