import type { BrowserSessionState } from "@nestor/contracts";
import {
  createBrowserAgentRuntime,
  createCatalogBrowserSessionRuntime,
  type BrowserSessionRuntime,
  type PreparedApplicationFormStore,
  type OpenBrowserSessionOptions,
} from "@nestor/browser-runtime";
import type { Page } from "playwright";
import { getEmbeddedBrowser } from "../../browser/embedded-browser";
import { withEmbeddedBrowserActivity } from "../../browser/embedded-browser-runtime";
import { getJobStore } from "../../job-store";
import { getBrowserAgentProfileDirectory } from "../paths";
import {
  getTestBrowserSessionDetail,
  getTestBrowserSessionLabel,
  getTestBrowserSessionStatus,
  isBrowserAgentEnabled,
  isBrowserHeadlessEnabled,
  isDesktopTestApiEnabled,
  isEnabled,
} from "../test-api";
import { currentSpeedLimits } from "../speed-level";
import { createDesktopJobFinderAiClient } from "./runtime-providers";

let stopFollowingSpeed: (() => void) | null = null;

const deterministicTestTimestamp = "2026-03-20T10:00:00.000Z";

function buildCatalogSessionLabel(
  status: BrowserSessionState["status"],
): string {
  switch (status) {
    case "ready":
      return "Browser session ready";
    case "login_required":
      return "Browser session needs sign-in";
    case "blocked":
      return "Browser session blocked";
    case "unknown":
      return "Browser session not started";
  }

  const exhaustiveStatus: never = status;
  throw new Error(
    `Unhandled browser session status: ${String(exhaustiveStatus)}`,
  );
}

function buildCatalogSessionDetail(
  status: BrowserSessionState["status"],
  desktopTestApiEnabled: boolean,
): string {
  switch (status) {
    case "ready":
      return desktopTestApiEnabled
        ? "Deterministic desktop test runtime is ready."
        : "Deterministic catalog runtime is ready.";
    case "login_required":
      return "A saved source needs sign-in before the next search can continue.";
    case "blocked":
      return "The shared browser session is blocked until you resolve the current browser issue.";
    case "unknown":
      return "Open the browser from the Browser button when you want to sign in or prepare a site before the next run.";
  }

  const exhaustiveStatus: never = status;
  throw new Error(
    `Unhandled browser session status: ${String(exhaustiveStatus)}`,
  );
}

function buildCatalogSessionSeed(
  env: NodeJS.ProcessEnv,
  desktopTestApiEnabled: boolean,
): BrowserSessionState {
  const status = desktopTestApiEnabled
    ? (getTestBrowserSessionStatus(env) ?? "ready")
    : "ready";
  const label = desktopTestApiEnabled
    ? (getTestBrowserSessionLabel(env) ?? buildCatalogSessionLabel(status))
    : buildCatalogSessionLabel(status);
  const detail = desktopTestApiEnabled
    ? (getTestBrowserSessionDetail(env) ??
      buildCatalogSessionDetail(status, desktopTestApiEnabled))
    : buildCatalogSessionDetail(status, desktopTestApiEnabled);

  return {
    source: "target_site",
    status,
    driver: "catalog_seed",
    label,
    detail,
    lastCheckedAt: desktopTestApiEnabled
      ? deterministicTestTimestamp
      : new Date().toISOString(),
  };
}

/** Keeps browser waiting pages and application scheduler in sync with Speed changes. */
function followSpeedLevel(
  embedded: ReturnType<typeof getEmbeddedBrowser>,
  onSpeedChange?: () => void,
) {
  const apply = () => {
    embedded.setLiveWaitingPageLimit(currentSpeedLimits().waitingPages);
    onSpeedChange?.();
  };
  apply();
  stopFollowingSpeed?.();
  stopFollowingSpeed = getJobStore().onChange((change) => {
    if (change.cause === "settings") apply();
  });
}

export function createDesktopBrowserRuntime(
  input: {
    env?: NodeJS.ProcessEnv;
    aiClient?: ReturnType<typeof createDesktopJobFinderAiClient>;
    desktopTestApiEnabled?: boolean;
    preparedFormStore?: PreparedApplicationFormStore;
  } = {},
): BrowserSessionRuntime {
  const env = input.env ?? process.env;
  const desktopTestApiEnabled =
    input.desktopTestApiEnabled ?? isDesktopTestApiEnabled(env);
  const rawPort = env.NESTOR_CHROME_DEBUG_PORT
    ? Number.parseInt(env.NESTOR_CHROME_DEBUG_PORT, 10)
    : null;
  const chromeDebugPort =
    rawPort !== null &&
    Number.isInteger(rawPort) &&
    rawPort > 0 &&
    rawPort <= 65535
      ? rawPort
      : null;

  if (isBrowserAgentEnabled(env)) {
    const aiClient = input.aiClient ?? createDesktopJobFinderAiClient(env);
    const embedded =
      env.NESTOR_BROWSER_HOST === "external" ||
      (desktopTestApiEnabled && env.NESTOR_BROWSER_HOST !== "embedded")
        ? null
        : getEmbeddedBrowser();
    const baseRuntime = createBrowserAgentRuntime({
      applicationConcurrency: () => currentSpeedLimits().applyAtOnce,
      ...(input.preparedFormStore
        ? { preparedFormStore: input.preparedFormStore }
        : {}),
      userDataDir: getBrowserAgentProfileDirectory(),
      headless: isBrowserHeadlessEnabled(env),
      ...(env.NESTOR_CHROME_PATH
        ? { chromeExecutablePath: env.NESTOR_CHROME_PATH }
        : {}),
      ...(chromeDebugPort !== null ? { debugPort: chromeDebugPort } : {}),
      jobExtractor: (runtimeInput) =>
        aiClient.extractJobsFromPage(runtimeInput),
      aiClient,
      ...(embedded
        ? {
            onApplicationPageRestored: async (
              key: string,
              page: Page,
              label?: string,
            ) => {
              await embedded.runAutomation(
                "Restoring application",
                undefined,
                async (_signal, _update, claim, tabs) => {
                  claim(page);
                  const claimed = await tabs();
                  if (label)
                    for (const id of claimed)
                      embedded.setApplicationTabLabel(
                        id,
                        "",
                        "",
                        "",
                        key.slice(-6),
                        label,
                      );
                },
                { owner: key },
              );
              embedded.markPreparedForm(key);
            },
            browserHost: {
              capturePageForTrace: (page, input) =>
                embedded.capturePageForTrace(page, input),
              connect: () => embedded.connect(),
              getOpenBrowser: () => embedded.getOpenBrowser(),
              ownedApplicationPage: (key: string) =>
                embedded.ownedApplicationPage(key),
              close: () => embedded.releaseAutomationSession(),
              assertAutomationSafe: () => embedded.assertAutomationSafe(),
              openTabCount: () => embedded.openTabCount(),
              workingTabCount: () => embedded.workingTabCount(),
              hasAutomationTabCapacity: (reservedTabs?: number) =>
                embedded.hasAutomationTabCapacity(reservedTabs),
              applicationPageWithPerson: (key: string) =>
                embedded.applicationPageWithPerson(key),
              focusRetainedApplicationPage: (key: string) =>
                embedded.focusRetainedApplicationPage(key),
            },
          }
        : {}),
    });
    if (embedded) {
      followSpeedLevel(embedded, () =>
        baseRuntime.wakeApplicationScheduler?.(),
      );
    }
    const runtime = embedded
      ? withEmbeddedBrowserActivity(baseRuntime, embedded)
      : baseRuntime;

    if (
      desktopTestApiEnabled &&
      isEnabled(env.NESTOR_TEST_AUTHORIZE_INTERMEDIATE_ATS_WRITES)
    ) {
      return {
        ...runtime,
        executeApplicationFlow: (source, executionInput, executionOptions) => {
          let syntheticOrigin: string | null = null;
          try {
            const candidate = new URL(
              executionInput.job.applicationUrl ??
                executionInput.job.canonicalUrl,
            );
            if (
              candidate.hostname === "localhost" ||
              candidate.hostname === "127.0.0.1" ||
              candidate.hostname === "[::1]"
            ) {
              syntheticOrigin = candidate.origin;
            }
          } catch {
            syntheticOrigin = null;
          }
          return runtime.executeApplicationFlow(
            source,
            syntheticOrigin === null
              ? executionInput
              : {
                  ...executionInput,
                  intermediateMutationsAuthorized: true,
                  intermediateMutationAllowedOrigins: [syntheticOrigin],
                  recheckIntermediateMutationAuthority: (observedOrigin) =>
                    Promise.resolve(observedOrigin === syntheticOrigin),
                  accountCreationAuthorized: false,
                  submitAuthorized: false,
                },
            executionOptions,
          );
        },
      };
    }

    return runtime;
  }

  const runtime = createCatalogBrowserSessionRuntime({
    sessions: [buildCatalogSessionSeed(env, desktopTestApiEnabled)],
    catalog: [],
  });

  return {
    ...runtime,
    async openSession(source, options?: OpenBrowserSessionOptions) {
      const hasTargetId = Boolean(options?.targetId);

      if (options?.targetUrl || hasTargetId) {
        throw new Error(
          "Targeted sign-in requires the browser agent runtime, but it is disabled in this desktop build.",
        );
      }

      return runtime.openSession(source, options);
    },
  };
}
