import { withNavigationLiveness } from "../../page/browser-navigation";
import { trackAccountFlowEntry } from "../../accounts/account-flow-entry";
import type { BrowserContext, Page } from "playwright";
import { ApplicationNavigationError } from "../../page/application-navigation-error";
import { allowPrepareOnlyRunNavigation } from "../../prepare-only/playwright-application-flow";

import {
  areStructurallyEquivalentHttpUrls,
  bringPageToFrontBestEffort,
  isHttpUrlLike,
  selectLiveHttpPage,
} from "./reusable-page";

async function getPrimaryPage(context: BrowserContext): Promise<Page> {
  const pages = context.pages();
  const openPages = pages.filter((page) => !page.isClosed());
  return openPages[openPages.length - 1] ?? context.newPage();
}

export function areExactHttpUrls(
  left: string | null | undefined,
  right: string | null | undefined,
): boolean {
  try {
    const leftUrl = new URL(left ?? "");
    const rightUrl = new URL(right ?? "");
    return (
      (leftUrl.protocol === "http:" || leftUrl.protocol === "https:") &&
      leftUrl.toString() === rightUrl.toString()
    );
  } catch {
    return false;
  }
}

export async function navigatePageToTarget(input: {
  page: Page;
  targetUrl: string;
  timeout?: number;
  signal?: AbortSignal;
  requireExactTarget?: boolean;
}): Promise<boolean> {
  const alreadyAtTarget = input.requireExactTarget
    ? areExactHttpUrls(input.page.url(), input.targetUrl)
    : areStructurallyEquivalentHttpUrls(input.page.url(), input.targetUrl);
  if (alreadyAtTarget) {
    return false;
  }

  allowPrepareOnlyRunNavigation(input.page, input.targetUrl);
  await withNavigationLiveness(
    input.page,
    () =>
      input.page.goto(input.targetUrl, {
        waitUntil: "domcontentloaded",
        ...(input.timeout !== undefined ? { timeout: 0 } : {}),
      }),
    input.signal,
  );

  return true;
}

export async function resolveLivePageForContext(
  context: BrowserContext,
  options?: { bringToFront?: boolean },
): Promise<Page> {
  const bringToFront = options?.bringToFront !== false;
  const currentPages = context.pages();
  const liveHttpPage = selectLiveHttpPage(currentPages);
  const page = liveHttpPage ?? (await getPrimaryPage(context));

  if (bringToFront) {
    await bringPageToFrontBestEffort(page);
  }
  return page;
}

async function resolveAutomationPageForContext(
  context: BrowserContext,
  options: {
    targetUrl?: string | null;
    bringToFront?: boolean;
    closeOtherPages?: boolean;
    reuseExistingPage?: boolean;
    protectedPageUrls?: readonly string[];
    protectedPages?: readonly Page[];
    preferredPage?: Page | null;
    requireExactTarget?: boolean;
    onPageResolved?: (page: Page) => void | Promise<void>;
  } = {},
): Promise<Page> {
  const normalizedTargetUrl =
    typeof options.targetUrl === "string" ? options.targetUrl.trim() : "";
  const currentPages = context.pages();
  const openPages = currentPages.filter((page) => !page.isClosed());
  const preferredTargetPage =
    options.preferredPage &&
    openPages.includes(options.preferredPage) &&
    areExactHttpUrls(options.preferredPage.url(), normalizedTargetUrl)
      ? options.preferredPage
      : null;
  const protectedPages = new Set(
    openPages.filter(
      (page) =>
        page !== preferredTargetPage &&
        ((options.protectedPages ?? []).includes(page) ||
          (options.protectedPageUrls ?? []).some((url) =>
            areStructurallyEquivalentHttpUrls(page.url(), url),
          )),
    ),
  );
  const selectablePages = openPages.filter((page) => !protectedPages.has(page));
  const exactTargetPage = isHttpUrlLike(normalizedTargetUrl)
    ? selectablePages.find((page) =>
        options.requireExactTarget
          ? areExactHttpUrls(page.url(), normalizedTargetUrl)
          : areStructurallyEquivalentHttpUrls(page.url(), normalizedTargetUrl),
      )
    : null;
  const blankPage =
    selectablePages.find((page) => !isHttpUrlLike(page.url())) ?? null;
  const reusableLivePage = selectLiveHttpPage(selectablePages);
  const page =
    options.reuseExistingPage === false
      ? await context.newPage()
      : (preferredTargetPage ??
        exactTargetPage ??
        blankPage ??
        reusableLivePage ??
        (await context.newPage()));
  trackAccountFlowEntry(page);
  await options.onPageResolved?.(page);

  if (options.closeOtherPages && options.reuseExistingPage !== false) {
    await Promise.allSettled(
      openPages
        .filter(
          (candidate) => candidate !== page && !protectedPages.has(candidate),
        )
        .map(async (candidate) => candidate.close()),
    );
  }

  if (options.bringToFront !== false) {
    await bringPageToFrontBestEffort(page);
  }

  return page;
}

export async function prepareAutomationPageForTarget(
  context: BrowserContext,
  options: {
    targetUrl: string;
    setBlockedState: (detail: string) => void;
    bringToFront?: boolean;
    navigationTimeoutMs?: number;
    acceptTargetOriginAfterTimeout?: boolean;
    closeOtherPages?: boolean;
    reuseExistingPage?: boolean;
    protectedPageUrls?: readonly string[];
    protectedPages?: readonly Page[];
    preferredPage?: Page | null;
    requireExactTarget?: boolean;
    signal?: AbortSignal;
    onPageResolved?: (page: Page) => void | Promise<void>;
  },
): Promise<{
  page: Page;
  alreadyAtTarget: boolean;
  navigatedToTarget: boolean;
}> {
  options.signal?.throwIfAborted();
  const page = await resolveAutomationPageForContext(context, {
    targetUrl: options.targetUrl,
    bringToFront: false,
    ...(options.reuseExistingPage !== undefined
      ? { reuseExistingPage: options.reuseExistingPage }
      : {}),
    ...(options.closeOtherPages !== undefined
      ? { closeOtherPages: options.closeOtherPages }
      : {}),
    ...(options.protectedPageUrls
      ? { protectedPageUrls: options.protectedPageUrls }
      : {}),
    ...(options.protectedPages
      ? { protectedPages: options.protectedPages }
      : {}),
    ...(options.preferredPage ? { preferredPage: options.preferredPage } : {}),
    ...(options.requireExactTarget !== undefined
      ? { requireExactTarget: options.requireExactTarget }
      : {}),
    ...(options.onPageResolved
      ? { onPageResolved: options.onPageResolved }
      : {}),
  });
  options.signal?.throwIfAborted();
  const alreadyAtTarget = options.requireExactTarget
    ? areExactHttpUrls(page.url(), options.targetUrl)
    : areStructurallyEquivalentHttpUrls(page.url(), options.targetUrl);
  let navigatedToTarget = false;

  if (!alreadyAtTarget) {
    try {
      navigatedToTarget = await navigatePageToTarget({
        page,
        targetUrl: options.targetUrl,
        ...(options.navigationTimeoutMs !== undefined ? { timeout: 0 } : {}),
        ...(options.signal ? { signal: options.signal } : {}),
        ...(options.requireExactTarget !== undefined
          ? { requireExactTarget: options.requireExactTarget }
          : {}),
      });
      options.signal?.throwIfAborted();
    } catch (error) {
      options.signal?.throwIfAborted();
      const timeoutReached =
        error instanceof Error && error.name === "TimeoutError";
      const targetOriginReached = (() => {
        try {
          return (
            new URL(page.url()).origin === new URL(options.targetUrl).origin
          );
        } catch {
          return false;
        }
      })();

      if (
        timeoutReached &&
        options.acceptTargetOriginAfterTimeout === true &&
        targetOriginReached
      ) {
        navigatedToTarget = true;
      } else {
        const detail =
          error instanceof Error
            ? error.message
            : `The dedicated browser profile could not open ${options.targetUrl}.`;
        options.setBlockedState(detail);
        // Classify once at the goto boundary so consumers can separate
        // "the employer page never opened" from every other failure mode.
        throw new ApplicationNavigationError({
          targetUrl: options.targetUrl,
          diagnosticDetail: detail,
          ...(error instanceof Error ? { cause: error } : {}),
        });
      }
    }
  }

  if (options.bringToFront !== false) {
    await bringPageToFrontBestEffort(page);
  }

  return {
    page,
    alreadyAtTarget,
    navigatedToTarget,
  };
}
