import { withNavigationLiveness } from "../../page/browser-navigation";

import { traceEvent } from "@nestor/core/run-trace";
import type { Page } from "playwright";
import {
  DiscoveryRunResultSchema,
  type DiscoveryRunResult,
  type JobSource,
} from "@nestor/contracts";
import {
  createApplyPageHands,
  readCachedSearchResult,
  runJobSearchAgent,
  type AgentResult,
} from "../browser-agent";
import type {
  AgentDiscoveryOptions,
  BrowserSessionRuntime,
} from "../../shared/runtime-types";
import { allowPrepareOnlyRunNavigation } from "../../prepare-only/playwright-application-flow";

import type { RuntimeState } from "../playwright-runtime-state";
import {
  createJobPageExtractorBridge,
  createAgentChatWithToolsBridge,
  resolveAgentDiscoveryChatWithTools,
  createSitePageMechanics,
} from "./discovery-bridges";
import {
  buildAgentDiscoveryConfig,
  buildMissingJobExtractorDiscoveryResult,
  buildAgentDiscoveryResult,
  isAgentDiscoveryAbortError,
  buildAgentDiscoveryFailureResult,
} from "./discovery-results";
import {
  reserveEmbeddedApplicationTab,
  createDiscoveryPageAbortBinding,
} from "../application-pages/embedded-tabs";
import { usePage } from "../application-pages/page-use";
import { setSessionState } from "../chrome-session/session-state";
import { getContext } from "../chrome-session/connect-browser";
import { getAgentRunPage } from "../application-pages/ready-page";
import {
  closeTaskAuxiliaryTabs,
  configureTaskPageOwner,
} from "../../task-tabs/task-pages";
import {
  isHttpUrlLike,
  isWarmPageReusable,
} from "../application-pages/reusable-page";
import { buildQuerySummary } from "./discovery-text";
import { createPlaywrightApplyPageMechanics } from "../../apply-page/create-apply-page";

/** Searching a job site. */
export function createDiscoveryMethods(
  runtime: RuntimeState,
): Pick<BrowserSessionRuntime, "runDiscovery" | "runAgentDiscovery"> {
  return {
    runDiscovery(source, searchPreferences) {
      const timestamp = new Date().toISOString();

      return Promise.resolve(
        DiscoveryRunResultSchema.parse({
          source,
          startedAt: timestamp,
          completedAt: timestamp,
          querySummary: buildQuerySummary(
            searchPreferences.targetRoles,
            searchPreferences.locations,
          ),
          warning:
            "Direct live discovery is not available for generic target flows. Use the agent discovery path instead.",
          inventoryCompleteness: "unknown",
          jobs: [],
        }),
      );
    },
    async runAgentDiscovery(
      source: JobSource,
      agentOptions: AgentDiscoveryOptions,
    ): Promise<DiscoveryRunResult> {
      const startedAt = new Date().toISOString();
      const aiClient = agentOptions.aiClient ?? runtime.runtimeAiClient;

      if (!runtime.jobExtractor) {
        return buildMissingJobExtractorDiscoveryResult(
          source,
          startedAt,
          agentOptions,
        );
      }

      // ADR 0013: compact-first observation can finish without any model.
      // Missing or tool-less AI must therefore reach the page scan. Escalation
      // alone uses the rejecting stub below and preserves the honest warning
      // when deterministic observation cannot finish the requested inventory.
      const chatWithTools = resolveAgentDiscoveryChatWithTools(
        aiClient?.chatWithTools,
      );

      const agentConfig = buildAgentDiscoveryConfig(source, agentOptions);
      const toDiscoveryResult = (result: AgentResult): DiscoveryRunResult =>
        buildAgentDiscoveryResult({
          source,
          startedAt,
          agentOptions,
          result,
        });
      agentOptions.signal?.throwIfAborted();
      const reused = await readCachedSearchResult(
        runtime.searchResultCache,
        agentConfig,
      );
      if (reused) {
        const reason =
          "This source has not changed; reused the previous search results.";
        agentOptions.onProgress?.({
          currentUrl: agentConfig.startingUrls[0] ?? "about:blank",
          jobsFound: reused.jobs.length,
          stepCount: 0,
          currentAction: "finish",
          message: reason,
          targetId: null,
          adapterKind: source,
        });
        return toDiscoveryResult({
          ...reused,
          steps: 0,
          phaseCompletionReason: reason,
        });
      }
      let page: Page | null = null;
      // Set when the agent stopped on a page only the person can continue
      // (a sign-in, a check). That page is the parked tab: it stays open.
      let pageParkedForPerson = false;
      let releaseDiscoveryPageUse: (() => void) | null = null;
      const pageAbortBinding = createDiscoveryPageAbortBinding(
        agentOptions.signal,
      );

      let releaseReservedTab: (() => void) | null = null;
      try {
        if (runtime.usesEmbeddedBrowserHost) {
          const context = await getContext(runtime, agentOptions.signal);
          releaseReservedTab = await reserveEmbeddedApplicationTab(
            context,
            agentOptions.signal,
            undefined,
            () => agentOptions.onWaitingForBrowserTab?.(),
            runtime.hostTabCount,
            runtime.hostWorkingTabCount,
            runtime.hostHasCapacity,
            // Five application preparations and a popup must still fit while
            // a ten-source search runs. Hosts without native capacity keep
            // their existing conservative admission limit.
            6,
          );
        }
        page = await getAgentRunPage(
          runtime,
          source,
          agentOptions,
          async (resolvedPage) => {
            releaseReservedTab?.();
            releaseReservedTab = null;
            page = resolvedPage;
            releaseDiscoveryPageUse?.();
            releaseDiscoveryPageUse = usePage(runtime, resolvedPage);
            pageAbortBinding.onPageResolved(resolvedPage);
            await agentOptions.onAutomationPage?.(resolvedPage);
          },
        );

        const navigationTarget =
          agentOptions.startingUrls.find((url) => isHttpUrlLike(url)) ??
          agentOptions.startingUrls[0] ??
          null;
        const warmPageReusable = isWarmPageReusable({
          pageUrl: page.url(),
          options: agentOptions,
        });
        // A usable public catalog is already the starting evidence. The agent
        // can navigate later if it needs more; an unavailable landing page
        // must not prevent it from reviewing the feed.
        const hasSourceCatalog = (agentOptions.sourceCatalog?.length ?? 0) > 0;
        // A starting page that answers 404 or 410 is evidence for the model:
        // it reads that page and can find where the board moved.
        if (!hasSourceCatalog && !warmPageReusable) {
          if (navigationTarget) {
            allowPrepareOnlyRunNavigation(page, navigationTarget);
            const discoveryPage = page;
            await withNavigationLiveness(
              discoveryPage,
              () =>
                discoveryPage.goto(navigationTarget, {
                  waitUntil: "domcontentloaded",
                  timeout: 0,
                }),
              agentOptions.signal,
            ).catch((error: unknown) => {
              agentOptions.signal?.throwIfAborted();
              traceEvent("search_page_open_failed", { error });
            });
          }
        }

        configureTaskPageOwner(page, agentOptions.onAutomationPage);
        const result = await runJobSearchAgent({
          modelContextWindowTokens:
            aiClient?.getStatus().modelContextWindowTokens ?? undefined,
          resultCache: runtime.searchResultCache,
          hands: createApplyPageHands(
            createSitePageMechanics(
              createPlaywrightApplyPageMechanics(page, agentOptions.signal),
              agentOptions,
            ),
          ),
          page,
          config: agentConfig,
          llmClient: createAgentChatWithToolsBridge(chatWithTools),
          jobExtractor: createJobPageExtractorBridge(runtime.jobExtractor),
          ...(agentOptions.onProgress
            ? { onProgress: agentOptions.onProgress }
            : {}),
          ...(agentOptions.signal ? { signal: agentOptions.signal } : {}),
        });
        pageParkedForPerson = Boolean(result.parkedPageUrl);

        return toDiscoveryResult(result);
      } catch (error) {
        if (isAgentDiscoveryAbortError(error, agentOptions.signal)) {
          throw error;
        }

        return buildAgentDiscoveryFailureResult({
          source,
          startedAt,
          agentOptions,
          error,
        });
      } finally {
        releaseReservedTab?.();
        (releaseDiscoveryPageUse as (() => void) | null)?.();
        pageAbortBinding.dispose();
        if (page && !page.isClosed() && !agentOptions.signal?.aborted) {
          setSessionState(
            runtime,
            source,
            "ready",
            "Browser profile ready",
            "The dedicated browser profile is open and ready for target-specific discovery.",
          );
        }
        // The run's page is closed with it. A page the agent parked for the
        // person (sign-in, a challenge) stays open: the host binds it to the
        // request, and closing the request closes it.
        if (!pageParkedForPerson && page && !page.isClosed()) {
          await closeTaskAuxiliaryTabs(page, { keepSendTab: false }).catch(
            () => undefined,
          );
          await page.close().catch(() => undefined);
        }
      }
    },
  };
}
