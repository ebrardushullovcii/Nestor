import {
  browserAgentPermissionsOf,
  DEFAULT_EXTERNAL_BROWSER_PREFERENCE,
  intendedAccountEmail,
  jobSiteTarget,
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
import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import { startResumeService, stopResumeService } from "../../resumes";
import { startApplicationService } from "../../applications";
import { startReplyCheckSchedule } from "../../reply-check-schedule";
import { startReplyCheckService } from "../../replies";
import { getEmbeddedBrowser } from "../../browser/embedded-browser";
import { loadEmbeddedBrowser } from "../../browser/load-embedded-browser";
import { withCompanionBrowser } from "../../browser/companion/dual-host-runtime";
import {
  isJobSearchShuttingDown,
  setJobSearchServiceFactory,
} from "../../job-commands";
import { ensureSamePostingsMerged, getJobStore } from "../../job-store";
import { getSourceHandoffs } from "../applications/application-store";
import { getSendGuards } from "../../send-guards";
import { createLocalJobFinderDocumentManager } from "../../../adapters/job-finder-document-manager";
import { createResumeDraftProcessor } from "../../../adapters/resume-draft-processor";
import { createPreparedApplicationFormStore } from "../applications/prepared-application-forms";
import { installDiscoveryFeedWorkers } from "../discovery/discovery-cpu";
import {
  ensureJobFinderUserDataDirectory,
  getJobFinderUserDataDirectory,
  getGeneratedResumeDocumentsDirectory,
} from "../paths";
import {
  getResumePreviewTestMode,
  getTestReplyMailboxUrl,
  isBrowserAgentEnabled,
  isDesktopTestApiEnabled,
} from "../test-api";
import {
  getJobFinderStartupResetRecoveryFact,
  recoverPendingJobFinderWorkspaceReset,
} from "../reset/reset-workspace";
import { getCandidateAssetLibrary } from "../documents/candidate-asset-library-instance";
import { currentSpeedLimits } from "./speed-level";
import {
  createDesktopJobFinderAiClient,
  createDesktopResumeVisionProvider,
} from "./runtime-providers";
import { createDesktopBrowserRuntime } from "./browser-runtime";
import { DEFAULT_PDF_RENDER_CONCURRENCY } from "../../../adapters/resume-document/pdf-rendering";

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

export async function createJobFinderRuntime(
  state: JobFinderRuntimeState,
  noteExplicitUserStart: () => void,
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
  if (state.closing || isJobSearchShuttingDown()) {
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
          (owner) =>
            activeApplicationService?.continueBindings([owner], "companion"),
        )
      : builtIn;
  if (state.closing || isJobSearchShuttingDown()) {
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

  if (state.closing) throw new Error("Job Finder is closing.");

  installDiscoveryFeedWorkers();
  let markRuntimeReady!: () => void;
  const runtimeReady = new Promise<void>((resolve) => {
    markRuntimeReady = resolve;
  });
  const waitForBrowserReady = usesEmbeddedBrowser
    ? async () => {
        await runtimeReady;
        if (state.closing) throw new Error("Job Finder is closing.");
        const embedded = await loadEmbeddedBrowser();
        if (state.closing) throw new Error("Job Finder is closing.");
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
  state.stopWatchingApplyActivity?.();
  state.stopWatchingApplyActivity = applicationService.onActivityChange(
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
    if (state.closing) throw new Error("Job Finder is closing.");
    if (usesEmbeddedBrowser) {
      const browser = getEmbeddedBrowser();
      const savedControl = await repository.getActivityControl();
      if (state.closing) throw new Error("Job Finder is closing.");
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
    state.stopWatchingApplyActivity?.();
    state.stopWatchingApplyActivity = null;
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
  state.activeSiteProfiles = siteProfiles;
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
  if (state.closing) throw new Error("Job Finder is closing.");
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
  state.activeBoardSchedule = boardSchedule;
  state.activeReplySchedule = replySchedule;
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

export interface JobFinderRuntimeState {
  runtimePromise: Promise<JobFinderRuntime> | undefined;
  activeSiteProfiles: SiteProfileService | undefined;
  activeBoardSchedule: JobFinderRuntime["boardSchedule"] | undefined;
  activeReplySchedule: JobFinderRuntime["replySchedule"] | undefined;
  overrideEnv: Partial<NodeJS.ProcessEnv> | null;
  closing: boolean;
  stopWatchingApplyActivity: (() => void) | null;
}

export function usesEmbeddedBrowserHost(env: NodeJS.ProcessEnv): boolean {
  return (
    env.NESTOR_BROWSER_HOST !== "external" &&
    (!isDesktopTestApiEnabled(env) || env.NESTOR_BROWSER_HOST === "embedded")
  );
}
