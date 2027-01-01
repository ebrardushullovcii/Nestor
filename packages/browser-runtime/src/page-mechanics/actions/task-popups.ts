import { withBrowserReadLiveness } from "../../page/browser-read-liveness";
import { withNavigationLiveness } from "../../page/browser-navigation";
import { redactAccountUrl } from "../../accounts/account-flow-entry";
import type {
  RawApplyOpenedTab,
  ApplyNavigationResult,
} from "@nestor/contracts";
import type { Page } from "playwright";
import {
  allowPrepareOnlyRunNavigation,
  hasPrepareOnlyPreparedValues,
} from "../../prepare-only/playwright-application-flow";
import { describeWriteFailure } from "./page-write-failure";
import { isClaimedAccountWindow } from "../../prepare-only/service-worker-sentinel";

/**
 * Tabs the page opened for itself.
 *
 * A site that opens its application in a new tab has not blocked anything; it
 * has just moved the work. Reporting the tab lets the model go there.
 */
export async function readOpenedTabs(page: Page): Promise<RawApplyOpenedTab[]> {
  try {
    const others = await listTaskOwnedPopups(page);
    return await Promise.all(
      others.map(async (candidate, index) => ({
        index,
        url: candidate.url(),
        title: await candidate.title().catch(() => ""),
      })),
    );
  } catch {
    return [];
  }
}

/**
 * Only tabs opened by this task's page belong to this task.
 *
 * Browser contexts may be shared by several bounded jobs. Enumerating every
 * page in the context lets one job adopt or close another job's live form.
 * Following the opener chain keeps direct popups and their descendants while
 * leaving unrelated task tabs untouched.
 */
async function listTaskOwnedPopups(root: Page): Promise<Page[]> {
  const candidates = root
    .context()
    .pages()
    .filter((candidate) => candidate !== root && !candidate.isClosed());
  if (candidates.length === 0) return [];

  const matched = await Promise.all(
    candidates.map(async (candidate) => {
      let current: Page | null = candidate;
      const seen = new Set<Page>();
      for (let depth = 0; current && depth < 8; depth += 1) {
        if (seen.has(current)) break;
        seen.add(current);
        const opener: Page | null = await current.opener().catch(() => null);
        if (opener === root) return candidate;
        current = opener;
      }
      return null;
    }),
  );

  return matched.filter((candidate): candidate is Page => candidate !== null);
}

export async function adoptApplyPopup(
  page: Page,
  index: number,
  keepPopup?: (popup: Page) => void,
): Promise<ApplyNavigationResult> {
  if (hasPrepareOnlyPreparedValues(page))
    return {
      ok: false,
      error:
        "This tab holds prepared application values; its form stays in this tab.",
    };
  const others = await listTaskOwnedPopups(page);
  const opened = others[index];
  if (!opened) {
    return { ok: false, error: "That tab is no longer open." };
  }
  if (isClaimedAccountWindow(opened))
    return {
      ok: false,
      error:
        "An account window belongs to its original application and cannot be adopted.",
    };
  await withNavigationLiveness(opened, () =>
    opened.waitForLoadState("domcontentloaded", { timeout: 0 }),
  ).catch(() => undefined);
  if (opened.isClosed())
    return { ok: false, error: "That tab is no longer open." };
  if (keepPopup) {
    // A live opener is part of popup-based sign-in. Reopening its URL in
    // the form tab destroys the callback channel and the form's state.
    const hasOpener = await withBrowserReadLiveness(opened, () =>
      opened.evaluate(() => window.opener !== null),
    ).catch(() => true);
    if (opened.isClosed())
      return { ok: false, error: "That tab is no longer open." };
    if (hasOpener) {
      keepPopup(opened);
      return { ok: true, url: redactAccountUrl(opened.url()) ?? "" };
    }
  }
  const url = opened.url();
  if (!/^https?:/iu.test(url)) {
    await opened.close().catch(() => undefined);
    return { ok: false, error: "That tab never loaded a web page." };
  }
  await opened.close().catch(() => undefined);
  try {
    allowPrepareOnlyRunNavigation(page, url);
    await withNavigationLiveness(page, () =>
      page.goto(url, {
        waitUntil: "domcontentloaded",
        timeout: 0,
      }),
    );
    return { ok: true, url: page.url() };
  } catch (error) {
    return {
      ok: false,
      error: describeWriteFailure(error, "That page would not open here."),
    };
  }
}
