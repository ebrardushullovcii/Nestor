import {
  browserAgentPermissionsOf,
  DEFAULT_EXTERNAL_BROWSER_PREFERENCE,
  intendedAccountEmail,
} from "@nestor/contracts";
import {
  createJobFinderRepository,
  createJobSitesStore,
  createPreferencesStore,
  createResumeStore,
  createSourceAccessStore,
} from "@nestor/db/job-store";
import {
  readSavedApplicationAnswers,
  readSavedCountryOptionFallbacks,
  readSavedFitAnswers,
} from "@nestor/db/applications";
import { jobSiteTarget } from "@nestor/contracts";
import type { BrowserSessionState } from "@nestor/contracts";
import type { JobFinderRepository } from "@nestor/db";
import {
  hasActiveApplyWork,
  type ApplicationService,
} from "@nestor/job-finder/applications";
import {
  createProfileService,
  createSiteProfileService,
  type SiteProfileService,
  type ProfileService,
} from "@nestor/job-finder/profile-service";
import {
  checkApplicationBoards,
  type ReplyCheckService,
} from "@nestor/job-finder/replies";
import type { createJobSearchRunner } from "./search-engine";
import {
  type BrowserVisualAnalysisInput,
  type BrowserVisualObservationSet,
  createDeterministicJobFinderAiClient,
  createBrowserVisualAnalysisProviderFromEnvironment,
  createDynamicResumeVisionProvider,
  createDynamicStageRoutedJobFinderAiClient,
  createDeterministicResumeVisionProvider,
} from "@nestor/ai-providers";
import {
  createBrowserAgentRuntime,
  createCatalogBrowserSessionRuntime,
} from "@nestor/browser-runtime";
import type {
  BrowserSessionRuntime,
  PreparedApplicationFormStore,
  OpenBrowserSessionOptions,
} from "@nestor/browser-runtime";
import type { Page } from "playwright";
import { startResumeService, stopResumeService } from "../resumes";
import {
  startApplicationService,
  stopApplicationService,
} from "../applications";
import { startReplyCheckSchedule } from "../reply-check-schedule";
import { startReplyCheckService, stopReplyCheckService } from "../replies";
import { getEmbeddedBrowser } from "../browser/embedded-browser";
import {
  closeEmbeddedBrowserIfLoaded,
  loadEmbeddedBrowser,
} from "../browser/load-embedded-browser";
import { withCompanionBrowser } from "../browser/companion/dual-host-runtime";
import { withEmbeddedBrowserActivity } from "../browser/embedded-browser-runtime";
import {
  beginJobSearchShutdown,
  isJobSearchShuttingDown,
  rearmJobSearchForStartup,
  setJobSearchServiceFactory,
  suspendJobSearch,
} from "../job-commands";
import { rearmDailyRunForStartup, stopDailyRunScheduler } from "../daily-run";
import { ensureSamePostingsMerged, getJobStore } from "../job-store";
import { getSourceHandoffs } from "./application-store";
import { resolveDesktopAiRouting } from "../ai-provider-control";
import { getSendGuards } from "../send-guards";
import {
  createLocalJobFinderDocumentManager,
  DEFAULT_PDF_RENDER_CONCURRENCY,
} from "../../adapters/job-finder-document-manager";
import { createResumeDraftProcessor } from "../../adapters/resume-draft-processor";
import { createPreparedApplicationFormStore } from "./prepared-application-forms";
import {
  installDiscoveryFeedWorkers,
  shutdownDiscoveryFeedWorkers,
} from "./discovery-cpu";
import {
  ensureJobFinderUserDataDirectory,
  getBrowserAgentProfileDirectory,
  getJobFinderUserDataDirectory,
  getGeneratedResumeDocumentsDirectory,
} from "./paths";
import {
  getResumePreviewTestMode,
  getTestBrowserSessionDetail,
  getTestBrowserSessionLabel,
  getTestBrowserSessionStatus,
  getTestReplyMailboxUrl,
  isBrowserAgentEnabled,
  isBrowserHeadlessEnabled,
  isDesktopTestApiEnabled,
  isEnabled,
} from "./test-api";
import {
  getJobFinderStartupResetRecoveryFact,
  recoverPendingJobFinderWorkspaceReset,
} from "./reset-workspace";
import { getCandidateAssetLibrary } from "./candidate-asset-library-instance";
import { currentSpeedLimits } from "./speed-level";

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

async function analyzeBrowserVisualSnapshotWithProvider(
  input: BrowserVisualAnalysisInput,
  provider: ReturnType<
    typeof createBrowserVisualAnalysisProviderFromEnvironment
  >,
): Promise<BrowserVisualObservationSet> {
  return provider.analyzeBrowserVisualSnapshot(input);
}

export function createDesktopJobFinderAiClient(
  env: NodeJS.ProcessEnv = process.env,
) {
  const desktopTestApiEnabled = isDesktopTestApiEnabled(env);
  const forceLiveAiDuringTestApi = isEnabled(env.NESTOR_TEST_API_USE_LIVE_AI);

  if (desktopTestApiEnabled && !forceLiveAiDuringTestApi) {
    return createDeterministicJobFinderAiClient(
      "Desktop test API forces deterministic AI runtime so scripted UI flows stay stable even when local model credentials exist.",
      { generationReason: "forced_deterministic" },
    );
  }

  const aiClient = createDynamicStageRoutedJobFinderAiClient(() =>
    resolveDesktopAiRouting(env),
  );

  if (aiClient.analyzeBrowserVisualSnapshot) {
    return aiClient;
  }

  const browserVisualProvider =
    createBrowserVisualAnalysisProviderFromEnvironment(env);

  return {
    ...aiClient,
    analyzeBrowserVisualSnapshot: (input: BrowserVisualAnalysisInput) =>
      analyzeBrowserVisualSnapshotWithProvider(input, browserVisualProvider),
  };
}

export function createDesktopResumeVisionProvider(
  env: NodeJS.ProcessEnv = process.env,
) {
  const desktopTestApiEnabled = isDesktopTestApiEnabled(env);
  const forceLiveAiDuringTestApi = isEnabled(env.NESTOR_TEST_API_USE_LIVE_AI);

  if (desktopTestApiEnabled && !forceLiveAiDuringTestApi) {
    return createDeterministicResumeVisionProvider(
      "Desktop test API forces deterministic resume vision runtime so scripted UI flows stay stable even when local vision credentials exist.",
    );
  }

  return createDynamicResumeVisionProvider(() => resolveDesktopAiRouting(env));
}

let stopFollowingSpeed: (() => void) | null = null;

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

/**
 * Everything Job Finder runs on: the profile repository, AI, browser and
 * documents, with the resume writer, Apply and profile work started on
 * them. App start runs this after the first screen, so queued resumes and an
 * interrupted send carry on without any screen asking.
 */
export interface JobFinderRuntime {
  repository: JobFinderRepository;
  aiClient: ReturnType<typeof createDesktopJobFinderAiClient>;
  visionProvider: ReturnType<typeof createDesktopResumeVisionProvider>;
  browserRuntime: BrowserSessionRuntime & { close?: () => Promise<void> };
  documentManager: ReturnType<typeof createLocalJobFinderDocumentManager>;
  applicationService: ApplicationService;
  profileService: ProfileService;
  siteProfiles: SiteProfileService;
  replyChecks: ReplyCheckService;
  replySchedule: ReturnType<typeof startReplyCheckSchedule>;
  boardSchedule: ReturnType<typeof startReplyCheckSchedule>;
}

async function createJobFinderRuntime(
  envOverrides?: Partial<NodeJS.ProcessEnv>,
): Promise<JobFinderRuntime> {
  const env = {
    ...process.env,
    ...(envOverrides ?? {}),
  };
  const desktopTestApiEnabled = isDesktopTestApiEnabled(env);
  const usesEmbeddedBrowser = usesEmbeddedBrowserHost(env);
  await ensureJobFinderUserDataDirectory();
  const store = getJobStore();
  await ensureSamePostingsMerged();
  const repository = createJobFinderRepository(store);
  // Reconcile any crash-interrupted send before Apply starts. The transition
  // is durable and idempotent: armed attempts become permanently uncertain,
  // active grants are revoked, and no browser action or submission
  // capability is opened here.
  await getSendGuards().recoverArmedSubmissionAttempts({
    now: new Date().toISOString(),
  });
  await recoverPendingJobFinderWorkspaceReset();
  if (closing || isJobSearchShuttingDown()) {
    throw new Error("Job Finder is closing.");
  }
  const aiClient = createDesktopJobFinderAiClient(env);
  const visionProvider = createDesktopResumeVisionProvider(env);
  const builtIn = createDesktopBrowserRuntime({
    preparedFormStore: createPreparedApplicationFormStore(
      store,
      repository,
      getCandidateAssetLibrary(),
    ),
    env,
    aiClient,
    desktopTestApiEnabled,
  });
  const jobSites = createJobSitesStore(store);
  const searchPreferencesStore = createPreferencesStore(store);
  let searchRunner: ReturnType<typeof createJobSearchRunner> | null = null;
  let activeApplicationService: ApplicationService | null = null;
  const browserRuntime =
    usesEmbeddedBrowser && isBrowserAgentEnabled(env)
      ? await withCompanionBrowser(
          builtIn,
          getJobFinderUserDataDirectory(),
          () =>
            searchPreferencesStore.settings.read().externalBrowser ??
            DEFAULT_EXTERNAL_BROWSER_PREFERENCE,
          (owner) => activeApplicationService?.continueBindings([owner], "companion"),
        )
      : builtIn;
  if (closing || isJobSearchShuttingDown()) {
    throw new Error("Job Finder is closing.");
  }
  const applyActivityListeners = new Set<(active: boolean) => void>();
  const dispatchApplyActivity = (busy: boolean) => {
    for (const listener of [...applyActivityListeners]) listener(busy);
  };
  const isApplyActiveNow = () =>
    activeApplicationService?.isActive() ?? hasActiveApplyWork(store);
  setJobSearchServiceFactory(async () => {
    const { createJobSearchRunner, createListingSearchEngine } =
      await import("./search-engine");
    const handoffs = usesEmbeddedBrowser
      ? getSourceHandoffs(getEmbeddedBrowser())
      : null;
    searchRunner = createJobSearchRunner({
      store,
      readRemoteCountsAsAnyLocation: () =>
        searchPreferencesStore.settings.read().aiBehavior?.jobSearch
          .remoteCountsAsAnyLocation ?? true,
      browserPages: () => currentSpeedLimits().searchPages,
      fitRequests: () => currentSpeedLimits().fitRequests,
      isApplyActive: isApplyActiveNow,
      onApplyActivityChange: (listener) => {
        applyActivityListeners.add(listener);
        return () => {
          applyActivityListeners.delete(listener);
        };
      },
      onExplicitStart: noteExplicitUserStart,
      ...(handoffs
        ? {
            onSourceAccessRequested: handoffs.onSourceAccessRequested,
            onSourceCheck: handoffs.onSourceCheck,
          }
        : {}),
      engine: createListingSearchEngine({
        browserRuntime:
          handoffs?.forSearch(browserRuntime, async (sourceId) => {
            await searchRunner?.retrySource(sourceId);
          }) ?? browserRuntime,
        aiClient,
        browserPages: () => currentSpeedLimits().searchPages,
      }),
      readContext: async () => {
        const [
          profile,
          searchPreferences,
          sourceInstructionArtifacts,
          settings,
        ] = await Promise.all([
          repository.getProfile(),
          repository.getSearchPreferences(),
          repository.listSourceInstructionArtifacts(),
          repository.getSettings(),
        ]);
        return {
          profile,
          searchPreferences,
          sources: jobSites.enabled().map(jobSiteTarget),
          sourceInstructionArtifacts,
          countryOptionFallbacks: readSavedCountryOptionFallbacks(
            store,
            profile.currentCountry,
          ),
          savedAnswers: readSavedFitAnswers(store),
          eligibilityConflictBehavior:
            settings.aiBehavior?.applying.eligibilityConflictBehavior ??
            "ask_once",
          browserPermissions: browserAgentPermissionsOf(settings),
          readIntendedAccountEmail: async () =>
            intendedAccountEmail(await repository.getProfile()),
          readBrowserPermissions: () =>
            browserAgentPermissionsOf(searchPreferencesStore.settings.read()),
          remoteCountsAsAnyLocation:
            settings.aiBehavior?.jobSearch.remoteCountsAsAnyLocation ?? true,
        };
      },
    });
    return searchRunner;
  });
  const resumeDraftProcessor = createResumeDraftProcessor();
  const resumes = createResumeStore(store);
  const documentManager = createLocalJobFinderDocumentManager({
    renderResumeHtml: (input) => resumeDraftProcessor.render(input),
    inspectPdf: (filePath) => resumeDraftProcessor.inspectPdf(filePath),
    outputDirectory: getGeneratedResumeDocumentsDirectory(),
    maxConcurrentPdfRenders: () =>
      Math.max(
        DEFAULT_PDF_RENDER_CONCURRENCY,
        currentSpeedLimits().applyAtOnce,
      ),
    // An ambiguous reset preserves its files for recovery. Do not classify
    // unreferenced exports as obsolete while the reset could not be reconciled.
    ...(getJobFinderStartupResetRecoveryFact().status === "degraded"
      ? {}
      : {
          retainedResumePaths: () => Promise.resolve(resumes.pdfPathsInUse()),
        }),
    previewTestMode: desktopTestApiEnabled
      ? getResumePreviewTestMode(env)
      : "ok",
  });
  void documentManager.pruneGeneratedResumeFiles?.();

  if (closing) throw new Error("Job Finder is closing.");

  installDiscoveryFeedWorkers();
  let markRuntimeReady!: () => void;
  const runtimeReady = new Promise<void>((resolve) => {
    markRuntimeReady = resolve;
  });
  const waitForBrowserReady = usesEmbeddedBrowser
    ? async () => {
        await runtimeReady;
        if (closing) throw new Error("Job Finder is closing.");
        const embedded = await loadEmbeddedBrowser();
        if (closing) throw new Error("Job Finder is closing.");
        await embedded.waitUntilReady();
      }
    : undefined;
  // A posting is verified live by the model in this browser, with its
  // sign-ins, the way search reads the listings it keeps.
  startResumeService({
    aiClient,
    documentManager,
    browserRuntime,
    repository,
    isSearchActive: () => searchRunner?.isActive() ?? false,
    isApplyActive: isApplyActiveNow,
    onApplyActivityChange: (listener) => {
      applyActivityListeners.add(listener);
      return () => {
        applyActivityListeners.delete(listener);
      };
    },
    ...(waitForBrowserReady ? { waitForBrowserReady } : {}),
  });
  const applicationService = await startApplicationService({
    ...(usesEmbeddedBrowser ? { embeddedBrowser: getEmbeddedBrowser() } : {}),
    repository,
    concurrency: () => currentSpeedLimits().applyAtOnce,
    browser: browserRuntime,
    aiClient,
    documentManager,
    isHoldingCurrent: async () => {
      const control = await repository.getActivityControl();
      return control.paused && control.pauseBehavior !== "finish_current";
    },
    ...(waitForBrowserReady ? { waitForBrowserReady } : {}),
  });
  activeApplicationService = applicationService;
  stopWatchingApplyActivity?.();
  stopWatchingApplyActivity = applicationService.onActivityChange(
    dispatchApplyActivity,
  );
  let profileService: ProfileService;
  try {
    profileService = createProfileService({
      repository,
      aiClient,
      visionProvider,
      browserRuntime,
      documentManager,
      jobSites,
      sourceAccess: createSourceAccessStore(store),
      readSavedAnswers: () => readSavedApplicationAnswers(store),
      hasRunJobSearch: () => {
        const latest = store.searches.latest();
        return latest !== null && latest.state !== "running";
      },
      approvedResumeJobIds: () => resumes.approvedJobIds().map(String),
      onExplicitUserStart: noteExplicitUserStart,
      onActivityControlChanged: (control) => {
        applicationService.wake();
        // Home pauses new work at the queue boundary. Keep the browser
        // available to the job already being filled; browser takeover
        // still uses the immediate abort path.
        if (usesEmbeddedBrowser)
          getEmbeddedBrowser().syncActivityPaused(
            control.paused && control.pauseBehavior !== "finish_current",
          );
      },
    });
    // An import the app closed on is marked interrupted, so it can be tried
    // again, before any screen reads it.
    await profileService.refreshProfileSetup().catch((error: unknown) => {
      console.warn(
        "[Desktop] Could not bring profile setup up to date.",
        error,
      );
    });
    if (closing) throw new Error("Job Finder is closing.");
    if (usesEmbeddedBrowser) {
      const browser = getEmbeddedBrowser();
      const savedControl = await repository.getActivityControl();
      if (closing) throw new Error("Job Finder is closing.");
      browser.syncActivityPaused(
        savedControl.paused && savedControl.pauseBehavior !== "finish_current",
      );
      browser.setActivityHooks({
        pause: async (reason) => {
          await profileService.setActivityControl({ paused: true, reason });
        },
        resume: async () => {
          await profileService.setActivityControl({ paused: false });
        },
        // Handing back a tab the person stepped into carries on the
        // applications that stepping in stopped, with no Try again to find.
        handback: (owners) => {
          applicationService.continueBindings(owners);
          return Promise.resolve();
        },
      });
    }
    markRuntimeReady();
  } catch (error) {
    stopWatchingApplyActivity?.();
    stopWatchingApplyActivity = null;
    activeApplicationService = null;
    applyActivityListeners.clear();
    applicationService.stop();
    stopResumeService();
    markRuntimeReady();
    throw error;
  }
  const siteProfiles = createSiteProfileService({
    store,
    repository,
    aiClient,
    browser: browserRuntime,
    onExplicitUserStart: noteExplicitUserStart,
    ...(waitForBrowserReady ? { waitForBrowserReady } : {}),
  });
  activeSiteProfiles = siteProfiles;
  const replyChecks = startReplyCheckService({
    repository,
    browser: browserRuntime,
    aiClient,
    ...(usesEmbeddedBrowser ? { embeddedBrowser: getEmbeddedBrowser() } : {}),
    testMailboxUrl: getTestReplyMailboxUrl(env),
    onExplicitUserStart: noteExplicitUserStart,
    ...(waitForBrowserReady ? { waitForBrowserReady } : {}),
  });
  const replySchedule = startReplyCheckSchedule(
    store,
    async (signal) => {
      const check = await replyChecks.checkReplies({
        trigger: "scheduled",
        signal,
      });
      return check.status === "completed";
    },
    usesEmbeddedBrowser ? getEmbeddedBrowser() : undefined,
  );
  if (closing) throw new Error("Job Finder is closing.");
  const boardSchedule = startReplyCheckSchedule(
    store,
    (signal) =>
      checkApplicationBoards(
        {
          store,
          repository,
          browser: browserRuntime,
          aiClient,
          ...(usesEmbeddedBrowser
            ? {
                isBrowserClosedByPerson: () =>
                  getEmbeddedBrowser().isClosedByPerson(),
              }
            : {}),
          ...(waitForBrowserReady ? { waitForBrowserReady } : {}),
        },
        signal,
        { trigger: "scheduled" },
      ),
    usesEmbeddedBrowser ? getEmbeddedBrowser() : undefined,
    "board",
  );
  activeBoardSchedule = boardSchedule;
  activeReplySchedule = replySchedule;
  return {
    repository,
    aiClient,
    visionProvider,
    browserRuntime,
    documentManager,
    applicationService,
    profileService,
    siteProfiles,
    replyChecks,
    replySchedule,
    boardSchedule,
  };
}

let runtimePromise: Promise<JobFinderRuntime> | undefined;
let activeSiteProfiles: SiteProfileService | undefined;
let activeBoardSchedule: JobFinderRuntime["boardSchedule"] | undefined;
let activeReplySchedule: JobFinderRuntime["replySchedule"] | undefined;
let overrideEnv: Partial<NodeJS.ProcessEnv> | null = null;
let closing = false;
let stopWatchingApplyActivity: (() => void) | null = null;

function usesEmbeddedBrowserHost(env: NodeJS.ProcessEnv): boolean {
  return (
    env.NESTOR_BROWSER_HOST !== "external" &&
    (!isDesktopTestApiEnabled(env) || env.NESTOR_BROWSER_HOST === "embedded")
  );
}

/**
 * The person started work: a search, a retry, an application, a send, a
 * chat message. Closing the browser stops what it was running and keeps
 * background work from reopening it; a deliberate start may open it again.
 */
export function noteExplicitUserStart(): void {
  if (usesEmbeddedBrowserHost({ ...process.env, ...(overrideEnv ?? {}) }))
    getEmbeddedBrowser().clearPersonPause();
}

/** Starts Job Finder's runtime once; every caller shares it. */
export function startJobFinderRuntime(): Promise<JobFinderRuntime> {
  if (runtimePromise) return runtimePromise;
  if (closing) return Promise.reject(new Error("Job Finder is closing."));
  const starting = createJobFinderRuntime(overrideEnv ?? undefined);
  runtimePromise = starting;
  void starting.catch(() => {
    if (runtimePromise === starting) runtimePromise = undefined;
  });
  return starting;
}

export async function getProfileService(): Promise<ProfileService> {
  return (await startJobFinderRuntime()).profileService;
}

export function beginJobFinderShutdown(): void {
  closing = true;
  stopWatchingApplyActivity?.();
  stopWatchingApplyActivity = null;
  // Stop dispatching new fit_batch, application, or resume attempts
  // synchronously before any async teardown or browser target disposal runs.
  stopDailyRunScheduler();
  beginJobSearchShutdown();
  activeSiteProfiles?.shutdown();
  activeSiteProfiles = undefined;
  activeBoardSchedule?.shutdown();
  activeBoardSchedule = undefined;
  activeReplySchedule?.shutdown();
  activeReplySchedule = undefined;
  stopReplyCheckService();
  stopApplicationService();
  stopResumeService();
}

export async function setJobFinderRuntimeTestEnv(
  env: Partial<NodeJS.ProcessEnv> | null,
) {
  await shutdownJobFinderRuntime();
  overrideEnv = env;
  closing = false;
  rearmJobSearchForStartup();
  rearmDailyRunForStartup();
}

/** Stops a running site check, the resume writer and Apply. */
export async function shutdownJobFinderRuntime() {
  beginJobFinderShutdown();
  await suspendJobSearch();
  const starting = runtimePromise;
  runtimePromise = undefined;
  let browserRuntime: JobFinderRuntime["browserRuntime"] | undefined;
  if (starting) {
    const runtime = await starting.catch((error: unknown) => {
      console.warn(
        "[Desktop] Job Finder did not start before shutdown.",
        error,
      );
      return undefined;
    });
    runtime?.applicationService.stop();
    await runtime?.profileService.stop();
    stopResumeService();
    browserRuntime = runtime?.browserRuntime;
  }
  const results = await Promise.allSettled([
    browserRuntime?.close?.(),
    shutdownDiscoveryFeedWorkers(),
    closeEmbeddedBrowserIfLoaded(),
  ]);
  const firstRejection = results.find(
    (result): result is PromiseRejectedResult => result.status === "rejected",
  );
  if (firstRejection) throw firstRejection.reason;
}
