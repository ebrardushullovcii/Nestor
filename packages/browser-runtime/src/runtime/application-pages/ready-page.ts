import type { Page } from "playwright";
import {
  BrowserSessionStateSchema,
  type BrowserSessionState,
  type BrowserVisualSnapshotRequest,
  type JobSource,
} from "@nestor/contracts";
import type { AgentDiscoveryOptions } from "../../shared/runtime-types";

import type { RuntimeState } from "../playwright-runtime-state";
import { classifyBrowserNavigationFailure } from "./navigation-failure";
import { captureVisualSnapshotForPage } from "./visual-snapshots";
import {
  resolveLivePageForContext,
  prepareAutomationPageForTarget,
} from "./target-page";
import { setSessionState } from "../chrome-session/session-state";
import { getContext } from "../chrome-session/connect-browser";
import {
  selectPreparedApplicationPage,
  rebindPreparedApplicationPage,
  getProtectedApplicationPages,
} from "./prepared-pages";
import { isHttpUrlLike } from "./reusable-page";

export async function getReadyPage(
  runtime: RuntimeState,
  source: JobSource,
): Promise<Page> {
  const context = await getContext(runtime);
  const page = await resolveLivePageForContext(context, {
    bringToFront: runtime.currentSessionState.status !== "ready",
  });
  setSessionState(
    runtime,
    source,
    "ready",
    "Browser profile ready",
    "The dedicated browser profile is open and ready for target-specific discovery.",
  );
  return page;
}

export async function getPreparedApplicationPage(
  runtime: RuntimeState,
  source: JobSource,
  pageBindingKey?: string,
): Promise<Page> {
  if (pageBindingKey) {
    await rebindPreparedApplicationPage(runtime, pageBindingKey);
    return selectPreparedApplicationPage(
      runtime.preparedApplicationPages,
      pageBindingKey,
    );
  }
  return getReadyPage(runtime, source);
}

export async function getAgentRunPage(
  runtime: RuntimeState,
  source: JobSource,
  agentOptions: AgentDiscoveryOptions,
  onPageResolved?: (page: Page) => void | Promise<void>,
): Promise<Page> {
  if ((agentOptions.sourceCatalog?.length ?? 0) > 0) {
    // Catalog review needs an isolated page only if the agent later chooses
    // to browse. Do not depend on the source landing page being reachable.
    const page = await (
      await getContext(runtime, agentOptions.signal)
    ).newPage();
    await onPageResolved?.(page);
    setSessionState(
      runtime,
      source,
      "ready",
      "Browser profile ready",
      "The browser is available for additional source research.",
    );
    return page;
  }
  const navigationTarget =
    agentOptions.startingUrls.find((url) => isHttpUrlLike(url)) ?? null;

  if (!navigationTarget) {
    const page = await (
      await getContext(runtime, agentOptions.signal)
    ).newPage();
    await onPageResolved?.(page);
    return page;
  }

  const context = await getContext(runtime, agentOptions.signal);
  const retainedApplicationPages = await getProtectedApplicationPages(
    runtime,
    context,
  );
  const prepared = await prepareAutomationPageForTarget(context, {
    targetUrl: navigationTarget,
    navigationTimeoutMs: 0,
    acceptTargetOriginAfterTimeout: true,
    bringToFront:
      !agentOptions.inventoryOnly &&
      runtime.currentSessionState.status !== "ready",
    closeOtherPages: !agentOptions.dedicatedPage,
    ...(agentOptions.dedicatedPage ? { reuseExistingPage: false } : {}),
    ...(agentOptions.protectedPages
      ? {
          protectedPageUrls: agentOptions.protectedPages.map(
            (protectedPage) => protectedPage.url,
          ),
        }
      : {}),
    ...(retainedApplicationPages.length > 0
      ? {
          protectedPages: retainedApplicationPages,
        }
      : {}),
    ...(agentOptions.signal ? { signal: agentOptions.signal } : {}),
    ...(onPageResolved ? { onPageResolved } : {}),
    setBlockedState: (detail) => {
      const failure = classifyBrowserNavigationFailure(detail);
      setSessionState(
        runtime,
        source,
        failure.status,
        failure.label,
        failure.detail,
      );
    },
  });
  setSessionState(
    runtime,
    source,
    "ready",
    "Browser profile ready",
    "The dedicated browser profile is open and ready for target-specific discovery.",
  );
  return prepared.page;
}

export async function openSessionAtTarget(
  runtime: RuntimeState,
  input: {
    source: JobSource;
    reuseExistingPage?: boolean;
    targetUrl?: string | null;
  },
): Promise<BrowserSessionState> {
  const normalizedTargetUrl =
    typeof input.targetUrl === "string" ? input.targetUrl.trim() : "";
  if (isHttpUrlLike(normalizedTargetUrl)) {
    const context = await getContext(runtime);
    const retainedApplicationPages = await getProtectedApplicationPages(
      runtime,
      context,
    );
    await prepareAutomationPageForTarget(context, {
      targetUrl: normalizedTargetUrl,
      ...(input.reuseExistingPage !== undefined
        ? { reuseExistingPage: input.reuseExistingPage }
        : {}),
      bringToFront: true,
      closeOtherPages: true,
      ...(retainedApplicationPages.length > 0
        ? {
            protectedPages: retainedApplicationPages,
          }
        : {}),
      navigationTimeoutMs: 8_000,
      acceptTargetOriginAfterTimeout: true,
      setBlockedState: (detail) => {
        const failure = classifyBrowserNavigationFailure(detail);
        setSessionState(
          runtime,
          input.source,
          failure.status,
          failure.label,
          failure.detail,
        );
      },
    });
  } else {
    await getReadyPage(runtime, input.source);
  }

  setSessionState(
    runtime,
    input.source,
    "ready",
    "Browser profile ready",
    "The dedicated browser profile is open and ready for target-specific discovery.",
  );

  return BrowserSessionStateSchema.parse({
    ...runtime.currentSessionState,
    source: input.source,
  });
}

export async function captureVisualSnapshotForSource(
  runtime: RuntimeState,
  source: JobSource,
  request: BrowserVisualSnapshotRequest,
) {
  return captureVisualSnapshotForPage(
    runtime,
    await getReadyPage(runtime, source),
    request,
  );
}
