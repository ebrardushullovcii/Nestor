import { withNavigationLiveness } from "../../page/browser-navigation";
import type {
  ApplyNavigationResult,
  ApplyRawPageHands,
} from "@nestor/contracts";
import type { Page } from "playwright";
import { allowPrepareOnlyRunNavigation } from "../../prepare-only/playwright-application-flow";
import { describeWriteFailure } from "./page-write-failure";
import { linkLocator } from "./locators";
import { evaluatePresent } from "../../controls/present-control/evaluate-present";

/** Moving to another page. */
export function createNavigationHands(
  page: Page,
): Pick<ApplyRawPageHands, "followLink" | "navigate" | "goBack"> {
  return {
    followLink: async (ref): Promise<ApplyNavigationResult> => {
      const locator = linkLocator(page, ref);
      if (!locator) {
        return { ok: false, error: `No link named ${ref} on this page.` };
      }
      let href = "";
      try {
        href = await evaluatePresent(
          locator,
          (element) =>
            (element as HTMLAnchorElement).href ||
            element.getAttribute("href") ||
            "",
          undefined,
        );
      } catch (error) {
        return {
          ok: false,
          error: describeWriteFailure(error, "That link is no longer here."),
        };
      }
      let target: URL;
      try {
        target = new URL(href, page.url());
      } catch {
        return { ok: false, error: "That link does not point at a page." };
      }
      if (target.protocol !== "https:" && target.protocol !== "http:") {
        return {
          ok: false,
          error: "That link does not open a web page.",
        };
      }
      try {
        // Asking for the address the link already publishes, rather than
        // clicking it, keeps the hop a plain read: no popup, no script, and
        // nothing the page can turn into a write.
        allowPrepareOnlyRunNavigation(page, target.toString());
        await withNavigationLiveness(page, () =>
          page.goto(target.toString(), {
            waitUntil: "domcontentloaded",
            timeout: 0,
          }),
        );
        return { ok: true, url: page.url() };
      } catch (error) {
        return {
          ok: false,
          error: describeWriteFailure(error, "That page would not open."),
        };
      }
    },
    navigate: async (url, options): Promise<ApplyNavigationResult> => {
      let target: URL;
      try {
        target = new URL(url, page.url());
      } catch {
        return { ok: false, error: `${url} is not an address.` };
      }
      if (target.protocol !== "https:" && target.protocol !== "http:") {
        return { ok: false, error: "That address is not a web page." };
      }
      if (page.isClosed()) {
        return {
          ok: false,
          error:
            "The prepared application page was closed. Prepare it again before continuing.",
        };
      }
      // A recovery prompt can tell the model to return to the exact retained
      // apply URL even though it is already there. Reloading that same page
      // erases the person's CAPTCHA, declaration, and other in-page work.
      // Only an explicit fresh read should reopen this address. Use goto,
      // never reload, since the current document may be a POST response.
      if (
        !options?.fresh &&
        new URL(page.url()).toString() === target.toString()
      ) {
        return { ok: true, url: page.url() };
      }
      try {
        allowPrepareOnlyRunNavigation(page, target.toString());
        await withNavigationLiveness(page, () =>
          page.goto(target.toString(), {
            waitUntil: "domcontentloaded",
            timeout: 0,
          }),
        );
        return { ok: true, url: page.url() };
      } catch (error) {
        return {
          ok: false,
          error: describeWriteFailure(error, "That page would not open."),
        };
      }
    },
    goBack: async (): Promise<ApplyNavigationResult> => {
      try {
        await withNavigationLiveness(page, () =>
          page.goBack({ waitUntil: "domcontentloaded", timeout: 0 }),
        );
        return { ok: true, url: page.url() };
      } catch (error) {
        return {
          ok: false,
          error: describeWriteFailure(error, "There is nothing to go back to."),
        };
      }
    },
  };
}
