import type { BrowserContext, Page } from "playwright";

import { getContext } from "../chrome-session/connect-browser";
import {
  reserveEmbeddedApplicationTab,
  takeEmbeddedApplicationTab,
} from "../application-pages/embedded-tabs";
import { usePage } from "../application-pages/page-use";
import { getProtectedApplicationPages } from "../application-pages/prepared-pages";
import { setSessionState } from "../chrome-session/session-state";
import {
  areExactHttpUrls,
  prepareAutomationPageForTarget,
} from "../application-pages/target-page";
import type { ApplicationFlowRun, ApplicationFlowTarget } from "./flow-run";
import { closeTaskAuxiliaryTabs } from "../../task-tabs/task-pages";
import {
  createApplicationRunServiceWorkerSentinel,
  type ApplicationRunServiceWorkerSentinel,
} from "../../prepare-only/service-worker-sentinel";
import type { createPlaywrightApplyPageSession } from "../../apply-page/create-apply-page";

/** The tab one attempt works in, and what must be given back after it. */
export interface WorkingPage {
  page: Page | null;
  ownedByRun: boolean;
  accountSession: ReturnType<typeof createPlaywrightApplyPageSession> | null;
  sentinel: ApplicationRunServiceWorkerSentinel | null;
  releaseReservedTab: (() => void) | null;
  releaseUse: (() => void) | null;
}

export function createWorkingPage(): WorkingPage {
  return {
    page: null,
    ownedByRun: false,
    accountSession: null,
    sentinel: null,
    releaseReservedTab: null,
    releaseUse: null,
  };
}

/** Stop was pressed: close the tab this run opened. */
export function closeWorkingPageOnAbort(working: WorkingPage): void {
  if (working.page && working.ownedByRun) {
    void working.accountSession?.closeAccountWindow();
    void closeTaskAuxiliaryTabs(working.page, { keepSendTab: false }).catch(
      () => undefined,
    );
    void working.page.close().catch(() => undefined);
  }
}

// Take a free tab while holding the site. Only a full browser
// gives the site up, and that wait keeps no tab: the pages
// occupying the tabs may need the site to finish, and a
// preparation queued behind its site must not hold a working
// tab that searches and other sites could use.
async function reserveTab(
  run: ApplicationFlowRun,
  context: BrowserContext,
  working: WorkingPage,
): Promise<void> {
  const { runtime, input, options } = run;
  while (
    !(working.releaseReservedTab = takeEmbeddedApplicationTab(
      context,
      runtime.hostTabCount,
      runtime.hostWorkingTabCount,
      runtime.hostHasCapacity,
    ))
  )
    await run.lease.suspend(async () =>
      (
        await reserveEmbeddedApplicationTab(
          context,
          options?.signal,
          // A blank tab may still be opening for another worker.
          // The native host owns its actual startup placeholder.
          undefined,
          input.onWaitingForBrowserTab
            ? () => {
                void Promise.resolve(input.onWaitingForBrowserTab?.()).catch(
                  () => undefined,
                );
              }
            : undefined,
          runtime.hostTabCount,
          runtime.hostWorkingTabCount,
          runtime.hostHasCapacity,
        )
      )(),
    );
}

function listOtherPreparedPages(run: ApplicationFlowRun): Page[] {
  return [...run.runtime.preparedApplicationPages.entries()]
    .filter(
      ([key, page]) =>
        key !== run.input.applicationPageBindingKey && !page.isClosed(),
    )
    .map(([, page]) => page);
}

/** Opens the application page, or finds the tab this application already has. */
export async function openApplicationPage(
  run: ApplicationFlowRun,
  target: ApplicationFlowTarget,
  working: WorkingPage,
): Promise<Page> {
  const { runtime, input, options } = run;
  const { targetUrl } = target;
  const context = await getContext(runtime, options?.signal);
  const pagesBeforeRun = new Set(context.pages());
  working.sentinel = createApplicationRunServiceWorkerSentinel({
    context,
    targetUrl,
  });
  const boundPage =
    target.retainedPage ??
    (input.applicationPageBindingKey
      ? (runtime.preparedApplicationPages.get(
          input.applicationPageBindingKey,
        ) ?? null)
      : null);
  const otherPreparedPages = listOtherPreparedPages(run);
  const boundPageMatchesTarget =
    boundPage !== null &&
    !boundPage.isClosed() &&
    areExactHttpUrls(boundPage.url(), targetUrl);
  if (runtime.usesEmbeddedBrowserHost && !boundPageMatchesTarget)
    await reserveTab(run, context, working);
  const protectedPreparedPages = [
    ...otherPreparedPages,
    ...(boundPage && !boundPageMatchesTarget ? [boundPage] : []),
    ...(await getProtectedApplicationPages(runtime, context)).filter(
      (page) => page !== boundPage,
    ),
  ];
  const exactTargetOwnedByAnotherPreparation =
    !boundPageMatchesTarget &&
    otherPreparedPages.some((page) => areExactHttpUrls(page.url(), targetUrl));
  const prepared = await prepareAutomationPageForTarget(context, {
    targetUrl,
    requireExactTarget: true,
    bringToFront: !runtime.usesEmbeddedBrowserHost,
    closeOtherPages: false,
    ...(runtime.usesEmbeddedBrowserHost && !boundPageMatchesTarget
      ? { reuseExistingPage: false }
      : {}),
    ...(boundPageMatchesTarget ? { preferredPage: boundPage } : {}),
    ...(protectedPreparedPages.length > 0
      ? { protectedPages: protectedPreparedPages }
      : {}),
    ...(exactTargetOwnedByAnotherPreparation
      ? { reuseExistingPage: false }
      : {}),
    ...(options?.signal ? { signal: options.signal } : {}),
    onPageResolved: async (page) => {
      runtime.applicationSitePacing.observe(page);
      working.releaseReservedTab?.();
      working.releaseReservedTab = null;
      working.page = page;
      working.ownedByRun = !pagesBeforeRun.has(page);
      working.releaseUse?.();
      working.releaseUse = usePage(runtime, page);
      await options?.onAutomationPage?.(page);
      working.sentinel?.attachPage(page);
      if (options?.signal?.aborted) {
        closeWorkingPageOnAbort(working);
      }
    },
    setBlockedState: (detail) => {
      setSessionState(
        runtime,
        run.source,
        "blocked",
        "Application navigation failed",
        detail,
      );
    },
  });
  return prepared.page;
}
