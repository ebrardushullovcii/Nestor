import { setTimeout as waitForConnection } from "node:timers/promises";
import { withNavigationLiveness } from "./browser-navigation";
import {
  activeTaskPage,
  closeTaskAuxiliaryTabs,
  configureTaskPageOwner,
  taskSendPage,
} from "./task-page-tabs";
import {
  isVerificationMailboxUrl,
  traceEvent,
  withTraceScope,
} from "@nestor/core/run-trace";
import { withBrowserReadLiveness } from "./browser-read-liveness";
import {
  bindTracePage,
  traceFinalPage,
  configureTraceCapture,
  markPrivateTracePage,
  tracePage,
  pageTraceIsPrivate,
  verificationInputMasks,
  type TracePageCapture,
} from "./trace-page";
import { reportSelfLimitHit } from "@nestor/core";

import {
  trackAccountFlowEntry,
  readAccountFlowEntry,
} from "./account-flow-entry";
import { createHash } from "node:crypto";
import { readRenderedPageHtml } from "./rendered-page-reader";
import { spawn, type ChildProcess } from "node:child_process";
import {
  mkdir,
  readFile,
  rename,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import type { Browser, BrowserContext, CDPSession, Page } from "playwright";
import {
  ApplyExecutionResultSchema,
  BrowserVisualSnapshotRefSchema,
  BrowserVisualSnapshotRequestSchema,
  BrowserSessionStateSchema,
  DiscoveryRunResultSchema,
  ParkedBrowserTabReferenceSchema,
  toJobSearchGoals,
  type ApplicationPageState,
  type ApplicationPageReopenProgress,
  type PreparedApplicationForm,
  type PreparedFormAttachment,
  type ApplyExecutionResult,
  type ApplyExecutionStage,
  type ApplyExecutionTiming,
  type BrowserSessionState,
  type BrowserVisualSnapshotRequest,
  type DiscoveryRunResult,
  type JobPosting,
  type JobSource,
} from "@nestor/contracts";
import type { ApplyRawPageHands } from "@nestor/contracts";
import {
  getAiProviderAccessFailure,
  type JobFinderAiClient,
} from "@nestor/ai-providers";
import {
  BOT_CHECK_CHALLENGE_SELECTOR,
  createApplyPageHands,
  createSearchResultCache,
  readCachedSearchResult,
  runJobSearchAgent,
  type AgentConfig,
  type AgentExtractorPageType,
  type AgentResult,
  type LLMClient,
  type PageApiReadResult,
} from "@nestor/browser-agent";
import type {
  AgentDiscoveryOptions,
  BrowserPageHost,
  BrowserSessionRuntime,
  NativePreparedFormSyncInput,
  PreparedApplicationFormStore,
  ExecuteApplicationFlowInput,
  ExecuteEasyApplyInput,
} from "./runtime-types";
import { ApplicationNavigationError } from "./application-navigation-error";
import {
  capturePreparedForm,
  describePreparedFormAttachments,
  matchRecoveryFile,
  restorePreparedForm,
  type PreparedFormSnapshot,
  type RecoveryFile,
} from "./prepared-form-recovery";
import {
  applicationSiteKey,
  applicationPreparationConcurrency,
  createApplicationPreparationScheduler,
  type ApplicationPreparationLease,
} from "./application-preparation-scheduler";
import { guardApplicationPreparationSession } from "./application-preparation-session";
import { createApplicationSitePacing } from "./application-site-pacing";
import {
  ACCOUNT_WINDOW_OPEN_MESSAGE,
  hasActiveAccountWindow,
  buildPreparationResult,
  createApplicationRunServiceWorkerSentinel,
  ensurePrepareOnlyMutationGuard,
  closePrepareOnlyAuthorizedFormActionWindow,
  closePrepareOnlyFinalActionWindow,
  allowPrepareOnlyRunNavigation,
  openPrepareOnlyFinalActionWindow,
  loadVerifiedResumeBytes,
} from "./playwright-application-flow";
import {
  armPlaywrightApplicationFormAction,
  createPlaywrightApplyPageMechanics,
  createPlaywrightApplyPageSession,
  readRawApplyPage,
} from "./apply-page-mechanics";
import {
  executeExactlyOneFinalAction as executeExactlyOneFinalActionOnPage,
  observeApplicationForm as observeApplicationFormOnPage,
} from "./application-submission-browser-hands";
import type {
  ExecuteExactlyOneFinalActionInput,
  ObserveApplicationFormOptions,
} from "./application-submission-browser-hands";
import {
  createInconclusiveSourceAccessProbeResult,
  inspectSourceAccessPage,
  selectUniqueSourceAccessPage,
} from "./source-access-probe";
import {
  areStructurallyEquivalentHttpUrls,
  bringPageToFrontBestEffort,
  buildChromeExecutableCandidates,
  buildQuerySummary,
  findRunningChromeDebugPortForUserDataDir,
  formatDiscoveryWarning,
  isHttpUrlLike,
  isWarmPageReusable,
  isTcpPortReachable,
  pathExists,
  readDevToolsActivePort,
  selectLiveHttpPage,
  validateJobPostings,
} from "./playwright-browser-runtime-utils";
import { buildApplyVisualDiagnostics } from "./apply-visual-diagnostics";

export const DISCOVERY_BOT_CHECK_CHALLENGE_SELECTOR =
  BOT_CHECK_CHALLENGE_SELECTOR;

export type DiscoveryPageApiReadResult = PageApiReadResult;

export interface JobPageExtractionInput {
  pageText: string;
  pageUrl: string;
  pageType: "search_results" | "job_detail";
  maxJobs: number;
  excludedCanonicalUrls?: readonly string[];
  /**
   * The person's goals for this page read, so the reader can say which
   * listings do not fit (opaque to the runtime; built by the search agent).
   */
  selectionContext?: string;
  signal?: AbortSignal;
  onStreamEvent?: NonNullable<
    Parameters<JobFinderAiClient["extractJobsFromPage"]>[0]["onStreamEvent"]
  >;
}

export type JobPageExtractor = (
  input: JobPageExtractionInput,
) => Promise<JobPosting[]>;

export function createJobPageExtractorBridge(jobExtractor: JobPageExtractor) {
  return {
    extractJobsFromPage: async (input: {
      pageText: string;
      pageUrl: string;
      pageType: AgentExtractorPageType;
      maxJobs: number;
      excludedCanonicalUrls?: readonly string[];
      selectionContext?: string;
      signal?: AbortSignal;
      onStreamEvent?: JobPageExtractionInput["onStreamEvent"];
    }) => {
      const extractionInput: JobPageExtractionInput = {
        pageText: input.pageText,
        pageUrl: input.pageUrl,
        pageType: input.pageType,
        maxJobs: input.maxJobs,
        ...(input.excludedCanonicalUrls
          ? { excludedCanonicalUrls: input.excludedCanonicalUrls }
          : {}),
        ...(input.selectionContext
          ? { selectionContext: input.selectionContext }
          : {}),
        ...(input.signal ? { signal: input.signal } : {}),
        ...(input.onStreamEvent ? { onStreamEvent: input.onStreamEvent } : {}),
      };

      const jobs = validateJobPostings(
        await jobExtractor(extractionInput),
        input.pageUrl,
      );

      return jobs.map((job) => ({
        needsRenderedPage: job.needsRenderedPage,
        sourceJobId: job.sourceJobId,
        canonicalUrl: job.canonicalUrl,
        applicationUrl: job.applicationUrl,
        title: job.title,
        company: job.company,
        location: job.location,
        description: job.description,
        summary: job.summary,
        postedAt: job.postedAt,
        postedAtText: job.postedAtText,
        providerUpdatedAt: job.providerUpdatedAt,
        salaryText: job.salaryText,
        workMode: job.workMode,
        applyPath: job.applyPath,
        easyApplyEligible: job.easyApplyEligible,
        keySkills: job.keySkills,
        responsibilities: job.responsibilities,
        minimumQualifications: job.minimumQualifications,
        preferredQualifications: job.preferredQualifications,
        seniority: job.seniority,
        employmentType: job.employmentType,
        department: job.department,
        team: job.team,
        employerWebsiteUrl: job.employerWebsiteUrl,
        employerDomain: job.employerDomain,
        benefits: job.benefits,
        ...(job.searchRejection
          ? { searchRejection: job.searchRejection }
          : {}),
      }));
    },
  };
}

export function createAgentChatWithToolsBridge(
  chatWithTools: NonNullable<JobFinderAiClient["chatWithTools"]>,
): LLMClient {
  return {
    chatWithTools,
  };
}

/**
 * ADR 0013 compact-first discovery can finish without model tools. When the
 * configured client lacks `chatWithTools`, keep a rejecting stub so escalation
 * fails with the same honest warning instead of skipping the page scan.
 */
export function resolveAgentDiscoveryChatWithTools(
  chatWithTools: JobFinderAiClient["chatWithTools"] | undefined,
): NonNullable<JobFinderAiClient["chatWithTools"]> {
  return (
    chatWithTools ??
    (() =>
      Promise.reject(
        new Error(
          "AI client does not support tool calling. Cannot run agent discovery.",
        ),
      ))
  );
}

/** Resolve control references on the current page. Only the host handles secrets. */
export function createSitePageMechanics(
  mechanics: ApplyRawPageHands,
  host: BrowserPageHost,
): ApplyRawPageHands {
  const targetFor = (
    raw: Awaited<ReturnType<ApplyRawPageHands["readPage"]>>,
    ref: string,
  ) => {
    const control = raw.controls.find(
      (entry) => (entry.ref ?? `c${entry.index}`) === ref,
    );
    return control
      ? {
          controlIndex: control.index,
          id: control.id,
          name: control.name,
          ...(control.frame ? { frame: control.frame } : {}),
        }
      : null;
  };
  const fillCredential =
    (fill: BrowserPageHost["fillSavedCredential"]) =>
    async (ref: string, credentialId: string) => {
      const raw = await mechanics.readPage();
      const target = targetFor(raw, ref);
      return target && fill
        ? fill({ url: raw.url ?? "", credentialId, target })
        : false;
    };
  const listCredentials =
    (list: BrowserPageHost["listSavedCredentials"]) => async () =>
      list?.((await mechanics.readPage()).url ?? "") ?? {
        available: false,
        credentials: [],
        message: "The vault is unavailable.",
      };
  return {
    ...mechanics,
    listSavedCredentials: listCredentials(host.listSavedCredentials),
    fillSavedCredential: fillCredential(host.fillSavedCredential),
    listAccountDrafts: listCredentials(host.listAccountDrafts),
    fillAccountDraft: fillCredential(host.fillAccountDraft),
    generateAccountCredential: async ({ username, passwordRefs }) => {
      const raw = await mechanics.readPage();
      const targets = passwordRefs.flatMap((ref) => targetFor(raw, ref) ?? []);
      if (
        !host.generateAccountCredential ||
        targets.length !== passwordRefs.length
      )
        return {
          ok: false,
          credentialId: null,
          origin: null,
          username,
          message:
            "The vault or named password fields are unavailable; observe again or report the app error.",
        };
      return host.generateAccountCredential({
        url: raw.url ?? "",
        username,
        targets,
      });
    },
    ...(host.resolveAccountCredential
      ? { resolveAccountCredential: host.resolveAccountCredential }
      : {}),
  };
}

export function buildAgentDiscoveryConfig(
  source: JobSource,
  agentOptions: AgentDiscoveryOptions,
): AgentConfig {
  return {
    source,
    ...(agentOptions.companion ? { companion: agentOptions.companion } : {}),
    ...(agentOptions.requestedListing
      ? { requestedListing: agentOptions.requestedListing }
      : {}),
    ...(agentOptions.savedAnswers
      ? { savedAnswers: agentOptions.savedAnswers }
      : {}),
    ...(agentOptions.countryOptionFallbacks
      ? { countryOptionFallbacks: agentOptions.countryOptionFallbacks }
      : {}),
    ...(agentOptions.browserPermissions
      ? { browserPermissions: agentOptions.browserPermissions }
      : {}),
    ...(agentOptions.prepareBrowserCredentials
      ? {
          prepareBrowserCredentials: agentOptions.prepareBrowserCredentials,
        }
      : {}),
    ...(agentOptions.readIntendedAccountEmail
      ? { readIntendedAccountEmail: agentOptions.readIntendedAccountEmail }
      : {}),
    ...(agentOptions.readBrowserPermissions
      ? { readBrowserPermissions: agentOptions.readBrowserPermissions }
      : {}),
    ...(agentOptions.inventoryOnly ? { inventoryOnly: true } : {}),
    ...(agentOptions.lookupKnownUrls
      ? { lookupKnownUrls: agentOptions.lookupKnownUrls }
      : {}),
    ...(agentOptions.sourceCatalog
      ? {
          sourceCatalog: agentOptions.sourceCatalog,
          sourceCatalogComplete: agentOptions.sourceCatalogComplete === true,
        }
      : {}),
    ...(agentOptions.retainAllFound ? { retainAllFound: true } : {}),
    maxSteps: agentOptions.maxSteps,
    ...(agentOptions.runControl ? { runControl: agentOptions.runControl } : {}),
    ...(agentOptions.resumeCheckpoint
      ? { resumeCheckpoint: agentOptions.resumeCheckpoint }
      : {}),
    ...(agentOptions.onCheckpoint
      ? { onCheckpoint: agentOptions.onCheckpoint }
      : {}),
    targetJobCount: agentOptions.targetJobCount,
    userProfile: agentOptions.userProfile,
    searchPreferences: toJobSearchGoals(agentOptions.searchPreferences),
    startingUrls: agentOptions.startingUrls,
    navigationPolicy: {
      allowedHostnames: agentOptions.navigationHostnames,
      allowSubdomains: true,
    },
    promptContext: {
      siteLabel: agentOptions.siteLabel,
      ...(agentOptions.searchMode
        ? { searchMode: agentOptions.searchMode }
        : {}),
      ...(agentOptions.searchRequest
        ? { searchRequest: agentOptions.searchRequest }
        : {}),
      ...(agentOptions.searchGuidance
        ? { searchGuidance: agentOptions.searchGuidance }
        : {}),
      ...(agentOptions.siteInstructions
        ? { siteInstructions: agentOptions.siteInstructions }
        : {}),
      ...(agentOptions.toolUsageNotes
        ? { toolUsageNotes: agentOptions.toolUsageNotes }
        : {}),
      ...(agentOptions.taskPacket
        ? { taskPacket: agentOptions.taskPacket }
        : {}),
    },
  };
}

export function buildMissingJobExtractorDiscoveryResult(
  source: JobSource,
  startedAt: string,
  agentOptions: AgentDiscoveryOptions,
): DiscoveryRunResult {
  return DiscoveryRunResultSchema.parse({
    source,
    startedAt,
    completedAt: new Date().toISOString(),
    querySummary: buildQuerySummary(
      agentOptions.searchPreferences.targetRoles,
      agentOptions.searchPreferences.locations,
      agentOptions.siteLabel,
    ),
    warning: "No job extractor configured. Cannot run agent discovery.",
    inventoryCompleteness: "unknown",
    jobs: [],
  });
}

export function buildAgentDiscoveryResult(input: {
  source: JobSource;
  startedAt: string;
  agentOptions: AgentDiscoveryOptions;
  result: AgentResult;
  parkedTabTitle?: string | null;
}): DiscoveryRunResult {
  const { source, startedAt, agentOptions, result } = input;
  const trimmedTitle = input.parkedTabTitle?.trim() || null;
  const parkedTabCandidate = result.parkedPageUrl
    ? ParkedBrowserTabReferenceSchema.safeParse({
        tabId: null,
        url: result.parkedPageUrl,
        title: trimmedTitle ? trimmedTitle.slice(0, 240) : null,
      })
    : null;
  return DiscoveryRunResultSchema.parse({
    source,
    startedAt,
    completedAt: new Date().toISOString(),
    querySummary: buildQuerySummary(
      agentOptions.searchPreferences.targetRoles,
      agentOptions.searchPreferences.locations,
      agentOptions.siteLabel,
    ),
    // Never states a SAVED count for board searches; single-job listing
    // verification uses single-posting copy rather than search-stage text.
    warning: formatDiscoveryWarning({
      requestedListing: Boolean(agentOptions.requestedListing),
      incomplete: Boolean(result.incomplete),
      jobsReadCount: result.jobs.length,
      accessBlockerReason: result.accessBlockerReason ?? null,
      warning: result.warning ?? null,
      error: result.error ?? null,
    }),
    inventoryCompleteness: "partial",
    jobs: result.jobs,
    agentMetadata: {
      steps: result.steps,
      incomplete: result.incomplete ?? false,
      transcriptMessageCount: result.transcriptMessageCount,
      reviewTranscript: result.reviewTranscript ?? [],
      compactionState: result.compactionState ?? null,
      compactionUsedFallbackTrigger:
        result.compactionUsedFallbackTrigger ?? false,
      phaseCompletionMode: result.phaseCompletionMode ?? null,
      phaseCompletionReason: result.phaseCompletionReason ?? null,
      listingIndexUrl: result.listingIndexUrl,
      coveredPageUrls: result.coveredPageUrls,
      deferredListingPageUrls: result.deferredListingPageUrls,
      duplicateListingPageUrls: result.duplicateListingPageUrls,
      duplicateListings: result.duplicateListings,
      unreadableListings: result.unreadableListings,
      ...(result.pagesCovered !== undefined
        ? { pagesCovered: result.pagesCovered }
        : {}),
      ...(result.outsideWindowCount !== undefined
        ? { outsideWindowCount: result.outsideWindowCount }
        : {}),
      ...(result.stoppedAtBoundary ? { stoppedAtBoundary: true } : {}),
      phaseEvidence: result.phaseEvidence ?? null,
      debugFindings: result.debugFindings ?? null,
      accessBlockerReason: result.accessBlockerReason ?? null,
      parkedTab: parkedTabCandidate?.success ? parkedTabCandidate.data : null,
    },
  });
}

export function isAgentDiscoveryAbortError(
  error: unknown,
  signal?: AbortSignal,
): boolean {
  return (
    (error instanceof DOMException && error.name === "AbortError") ||
    Boolean(signal?.aborted)
  );
}

export function buildAgentDiscoveryFailureResult(input: {
  source: JobSource;
  startedAt: string;
  agentOptions: AgentDiscoveryOptions;
  error: unknown;
}): DiscoveryRunResult {
  const { source, startedAt, agentOptions, error } = input;
  const detail =
    error instanceof Error
      ? error.message
      : "Unknown error during agent discovery";
  // The AI account refusing the request is a step only the person can
  // take (Needs you carries the service's own words and link).
  const accessFailure = getAiProviderAccessFailure(error);

  return DiscoveryRunResultSchema.parse({
    source,
    startedAt,
    completedAt: new Date().toISOString(),
    querySummary: buildQuerySummary(
      agentOptions.searchPreferences.targetRoles,
      agentOptions.searchPreferences.locations,
      agentOptions.siteLabel,
    ),
    warning: accessFailure
      ? accessFailure.message
      : /Close a browser tab before opening another/i.test(detail)
        ? "The browser tab limit is reached. Close finished tabs, then run this search again."
        : `Agent discovery failed: ${detail}`,
    inventoryCompleteness: "unknown",
    jobs: [],
    agentMetadata: null,
  });
}

/**
 * Shared agent-discovery invocation over host-supplied raw page hands.
 * Used by non-Playwright hosts (such as Companion) without adding a second
 * browser-runtime -> browser-agent import edge.
 */
export async function runAgentDiscoveryOnHands(input: {
  source: JobSource;
  options: AgentDiscoveryOptions;
  mechanics: ApplyRawPageHands;
  readRenderedDocument?: () => Promise<{ url: string; html: string }>;
  readPageApi?: (
    url: string,
    signal?: AbortSignal,
  ) => Promise<DiscoveryPageApiReadResult>;
  hasChallengeElement?: () => Promise<boolean>;
  readParkedTabTitle?: () => string | null;
}): Promise<DiscoveryRunResult> {
  const { source, options, mechanics } = input;
  const startedAt = new Date().toISOString();
  const aiClient = options.aiClient;
  const jobExtractor: JobPageExtractor | null =
    aiClient && typeof aiClient.extractJobsFromPage === "function"
      ? (extractionInput) => aiClient.extractJobsFromPage(extractionInput)
      : null;

  if (!jobExtractor) {
    return buildMissingJobExtractorDiscoveryResult(source, startedAt, options);
  }

  options.signal?.throwIfAborted();

  const chatWithTools = resolveAgentDiscoveryChatWithTools(
    aiClient?.chatWithTools
      ? (messages, tools, chatOptions) =>
          aiClient.chatWithTools!(messages, tools, chatOptions)
      : undefined,
  );
  const agentConfig = buildAgentDiscoveryConfig(source, options);
  const modelContextWindowTokens =
    typeof aiClient?.getStatus === "function"
      ? (aiClient.getStatus().modelContextWindowTokens ?? undefined)
      : undefined;

  try {
    const result = await runJobSearchAgent({
      modelContextWindowTokens,
      hands: createApplyPageHands(createSitePageMechanics(mechanics, options)),
      ...(input.readRenderedDocument
        ? { readRenderedDocument: input.readRenderedDocument }
        : {}),
      ...(input.readPageApi ? { readPageApi: input.readPageApi } : {}),
      ...(input.hasChallengeElement
        ? { hasChallengeElement: input.hasChallengeElement }
        : {}),
      config: agentConfig,
      llmClient: createAgentChatWithToolsBridge(chatWithTools),
      jobExtractor: createJobPageExtractorBridge(jobExtractor),
      ...(options.onProgress ? { onProgress: options.onProgress } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
    });

    return buildAgentDiscoveryResult({
      source,
      startedAt,
      agentOptions: options,
      result,
      parkedTabTitle: input.readParkedTabTitle?.() ?? null,
    });
  } catch (error) {
    if (isAgentDiscoveryAbortError(error, options.signal)) {
      throw error;
    }

    return buildAgentDiscoveryFailureResult({
      source,
      startedAt,
      agentOptions: options,
      error,
    });
  }
}

export function selectPreparedApplicationPage<
  TPage extends Pick<Page, "isClosed">,
>(preparedPages: ReadonlyMap<string, TPage>, pageBindingKey: string): TPage {
  const preparedPage = preparedPages.get(pageBindingKey) ?? null;
  if (!preparedPage) {
    throw new Error("The exact prepared application page is no longer open.");
  }
  if (preparedPage.isClosed()) {
    throw new Error("The prepared application page was closed.");
  }
  return preparedPage;
}

export async function focusPreparedApplicationPage<
  TPage extends Pick<Page, "isClosed" | "bringToFront">,
>(
  preparedPages: ReadonlyMap<string, TPage>,
  pageBindingKey: string,
): Promise<boolean> {
  let page: TPage;
  try {
    page = selectPreparedApplicationPage(preparedPages, pageBindingKey);
  } catch {
    return false;
  }
  await bringPageToFrontBestEffort(page);
  return true;
}

const NAVIGATION_CONNECTION_FAILURE_RE =
  /ERR_(?:CONNECTION_REFUSED|CONNECTION_RESET|CONNECTION_TIMED_OUT|NAME_NOT_RESOLVED|INTERNET_DISCONNECTED)|\b(?:ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT)\b/iu;

/** Keep a healthy browser usable when only the requested site is unreachable. */
export function classifyBrowserNavigationFailure(
  detail: string,
): Pick<BrowserSessionState, "status" | "label" | "detail"> {
  if (NAVIGATION_CONNECTION_FAILURE_RE.test(detail)) {
    return {
      status: "ready",
      label: "Browser open",
      detail:
        "The browser is open, but the requested site could not be reached. Check the connection or site, then try again.",
    };
  }
  return {
    status: "blocked",
    label: "Browser navigation failed",
    detail,
  };
}

function isJsonRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function markManagedChromeProfileExitedCleanly(
  userDataDir: string,
): Promise<void> {
  const preferencesPath = join(userDataDir, "Default", "Preferences");
  let preferencesText: string;

  try {
    preferencesText = await readFile(preferencesPath, "utf8");
  } catch {
    return;
  }

  try {
    const preferences: unknown = JSON.parse(preferencesText);
    if (!isJsonRecord(preferences)) {
      return;
    }

    const existingProfile = isJsonRecord(preferences.profile)
      ? preferences.profile
      : {};
    if (
      existingProfile.exit_type === "Normal" &&
      existingProfile.exited_cleanly === true
    ) {
      return;
    }

    const temporaryPath = `${preferencesPath}.nestor-clean-exit-${process.pid}`;
    await writeFile(
      temporaryPath,
      JSON.stringify({
        ...preferences,
        profile: {
          ...existingProfile,
          exit_type: "Normal",
          exited_cleanly: true,
        },
      }),
      "utf8",
    );
    try {
      await rename(temporaryPath, preferencesPath);
    } finally {
      await rm(temporaryPath, { force: true }).catch(() => undefined);
    }
  } catch {
    // A malformed or temporarily locked Preferences file must not block the browser.
  }
}

function buildUnsupportedApplyResult(input: {
  job: ExecuteEasyApplyInput["job"];
  startedAt: string;
  mode: "easy_apply" | ExecuteApplicationFlowInput["mode"];
  targetUrl?: string | null;
  visualEvidence?: ApplyExecutionResult["visualEvidence"];
  visualObservationSets?: ApplyExecutionResult["visualObservationSets"];
  visualCheckpoints?: ApplyExecutionResult["visualCheckpoints"];
}): ApplyExecutionResult {
  const targetUrl =
    input.targetUrl ?? input.job.applicationUrl ?? input.job.canonicalUrl;
  const prepareOnly = input.mode === "prepare_only";

  return ApplyExecutionResultSchema.parse({
    state: "unsupported",
    summary: "Apply automation is not available for generic target flows",
    detail: prepareOnly
      ? `The current runtime does not yet support review-safe apply preparation for '${input.job.title}'. Use the learned target guidance to continue manually.`
      : `The current runtime does not submit applications automatically for '${input.job.title}'. Use the learned target guidance to continue manually.`,
    submittedAt: null,
    outcome: null,
    questions: [],
    blocker: {
      code: "unsupported_apply_path",
      summary: prepareOnly
        ? "The generic runtime does not support review-safe apply preparation."
        : "The generic runtime does not support automated application submission.",
      detail:
        "Use the learned target guidance to continue this application manually.",
      questionIds: [],
      sourceDebugEvidenceRefIds: [],
      url: targetUrl,
    },
    consentDecisions: [],
    replay: {
      sourceInstructionArtifactId: null,
      sourceDebugEvidenceRefIds: [],
      lastUrl: targetUrl,
      checkpointUrls: targetUrl ? [targetUrl] : [],
    },
    visualEvidence: input.visualEvidence ?? [],
    visualObservationSets: input.visualObservationSets ?? [],
    visualCheckpoints: input.visualCheckpoints ?? [],
    nextActionLabel: "Open the listing manually",
    checkpoints: [
      {
        id: `checkpoint_${input.job.id}_generic_apply_unsupported`,
        at: input.startedAt,
        label: "Apply automation unavailable",
        detail: prepareOnly
          ? "This target uses the generic debugger flow, so application preparation and submission stay manual until a target-agnostic runtime exists."
          : "This target uses the generic debugger flow, so submission stays manual until a target-agnostic apply runtime exists.",
        state: "unsupported",
        visualEvidence: input.visualEvidence ?? [],
      },
    ],
  });
}

export interface BrowserAgentRuntimeOptions {
  userDataDir: string;
  /** Rebind native tab ownership after a verified, model-free refill. */
  onApplicationPageRestored?(
    key: string,
    page: Page,
    label?: string,
  ): Promise<void>;
  preparedFormStore?: PreparedApplicationFormStore;
  /** Host-owned pages, for example a desktop application's embedded browser. */
  browserHost?: {
    capturePageForTrace?: TracePageCapture;
    connect(): Promise<Browser>;
    getOpenBrowser(): Promise<Browser | null>;
    /** Native ownership is authoritative even when CDP has no Page yet. */
    ownedApplicationPage?(key: string): Promise<{ page: Page | null } | null>;
    close(): Promise<void>;
    assertAutomationSafe(): void | Promise<void>;
    /**
     * Every tab the host has open, including the person's own tabs that
     * automation never sees. The host's tab limit counts those too.
     */
    openTabCount?(): number;
    /** Waiting forms are excluded from the host's working slots. */
    workingTabCount?(): number;
    hasAutomationTabCapacity?(reservedTabs?: number): boolean;
    /** Native trusted input means the prior automated action no longer owns observations. */
    applicationPageWithPerson?(pageBindingKey: string): boolean;
    focusRetainedApplicationPage?(pageBindingKey: string): boolean;
  };
  /** Forms prepared at once, read at each start: the Speed setting. */
  applicationConcurrency?: () => number;
  /** Short settle wait before retrying a transient pre-navigation target close. */
  preNavigationTargetRetryDelayMs?: number;
  headless?: boolean;
  maxJobsPerRun?: number;
  chromeExecutablePath?: string;
  debugPort?: number;
  jobExtractor?: JobPageExtractor;
  aiClient?: JobFinderAiClient;
}

interface ManagedBrowserWindowBounds {
  height: number;
  width: number;
  x?: number;
  y?: number;
  windowState?: "normal" | "minimized" | "maximized" | "fullscreen";
}

async function resolveChromeExecutable(explicitPath?: string): Promise<string> {
  for (const candidate of buildChromeExecutableCandidates(explicitPath)) {
    if (await pathExists(candidate)) {
      return candidate;
    }
  }

  throw new Error(
    "A Chrome executable was not found for the dedicated browser agent. Set NESTOR_CHROME_PATH to a local Chrome installation.",
  );
}

async function getDebuggerWebSocketUrl(
  debugPort: number,
): Promise<string | null> {
  try {
    const response = await fetch(`http://127.0.0.1:${debugPort}/json/version`, {
      signal: AbortSignal.timeout(1_000),
    });

    if (!response.ok) {
      return null;
    }

    const payload = (await response.json()) as Record<string, unknown>;
    const webSocketDebuggerUrl = payload.webSocketDebuggerUrl;
    return typeof webSocketDebuggerUrl === "string" &&
      /^wss?:\/\//iu.test(webSocketDebuggerUrl)
      ? webSocketDebuggerUrl
      : null;
  } catch {
    return null;
  }
}

async function isDebuggerEndpointReady(debugPort: number): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${debugPort}/json/version`, {
      signal: AbortSignal.timeout(1_000),
    });

    return response.ok;
  } catch {
    return false;
  }
}

function normalizeUserDataDir(value: string): string {
  return value.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

function createVisualSnapshotId(): string {
  return `visual_snapshot_${Date.now()}_${Math.random().toString(16).slice(2, 10)}`;
}

function createVisualSnapshotFileName(snapshotId: string): string {
  return `${snapshotId.replace(/[^a-zA-Z0-9_-]/g, "_")}.png`;
}

function createVisualSnapshotMetadataFileName(snapshotId: string): string {
  return `${snapshotId.replace(/[^a-zA-Z0-9_-]/g, "_")}.json`;
}

function getVisualSnapshotArtifactDir(userDataDir: string): string {
  return join(userDataDir, "visual-snapshots");
}

async function cleanupExpiredVisualSnapshots(input: {
  artifactDir: string;
  nowMs?: number;
  maxAgeMs?: number;
  maxFiles?: number;
}): Promise<void> {
  const nowMs = input.nowMs ?? Date.now();
  const maxAgeMs = input.maxAgeMs ?? 7 * 24 * 60 * 60 * 1000;
  const maxFiles = input.maxFiles ?? 200;

  try {
    const entries = await readdir(input.artifactDir, { withFileTypes: true });
    const pngEntries = await Promise.all(
      entries
        .filter((entry) => entry.isFile() && entry.name.endsWith(".png"))
        .map(async (entry) => {
          const path = join(input.artifactDir, entry.name);
          const metadataPath = join(
            input.artifactDir,
            `${entry.name.slice(0, -4)}.json`,
          );
          try {
            const stats = await stat(path);
            const expiresAtMs = await readFile(metadataPath, "utf8")
              .then((content) => {
                const payload = JSON.parse(content) as { expiresAt?: unknown };
                return typeof payload.expiresAt === "string"
                  ? Date.parse(payload.expiresAt)
                  : Number.NaN;
              })
              .catch(() => Number.NaN);
            return { path, metadataPath, mtimeMs: stats.mtimeMs, expiresAtMs };
          } catch {
            return null;
          }
        }),
    );
    const files = pngEntries
      .filter(
        (
          entry,
        ): entry is {
          path: string;
          metadataPath: string;
          mtimeMs: number;
          expiresAtMs: number;
        } => entry !== null,
      )
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    const expired = files.filter((entry) => {
      if (Number.isFinite(entry.expiresAtMs)) {
        return entry.expiresAtMs <= nowMs;
      }

      return nowMs - entry.mtimeMs > maxAgeMs;
    });
    const overflow = files.slice(maxFiles);
    const pathsToDelete = new Set<string>();
    [...expired, ...overflow].forEach((entry) => {
      pathsToDelete.add(entry.path);
      pathsToDelete.add(entry.metadataPath);
    });

    await Promise.all(
      [...pathsToDelete].map((path) =>
        rm(path, { force: true }).catch(() => {}),
      ),
    );
  } catch {
    // Retention cleanup is best-effort and must never block browser work.
  }
}

async function safePageTitle(page: Page): Promise<string | null> {
  try {
    const title = await page.title();
    return title.trim() ? title.trim() : null;
  } catch {
    return null;
  }
}

function safePageUrl(page: Page): string | null {
  try {
    const url = page.url();
    if (!url || url === "about:blank") {
      return null;
    }
    return url;
  } catch {
    return null;
  }
}

async function isDebuggerEndpointOwnedByUserDataDir(
  debugPort: number,
  userDataDir: string,
): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${debugPort}/json/version`, {
      signal: AbortSignal.timeout(1_000),
    });

    if (!response.ok) {
      return false;
    }

    const payload = (await response.json()) as Record<string, unknown>;
    const normalizedUserDataDir = normalizeUserDataDir(userDataDir);
    const candidateUserDataDirs = [
      payload.userDataDir,
      payload.userDataDirPath,
      payload.browserUserDataDir,
      payload["User-Data-Dir"],
    ].flatMap((value) =>
      typeof value === "string" && value.trim().length > 0 ? [value] : [],
    );

    return candidateUserDataDirs.some(
      (candidate) => normalizeUserDataDir(candidate) === normalizedUserDataDir,
    );
  } catch {
    return false;
  }
}

async function resolveBrowserDebugPort(
  preferredDebugPort: number,
  userDataDir: string,
): Promise<number> {
  const runningDebugPortForUserDataDir =
    await findRunningChromeDebugPortForUserDataDir(userDataDir);

  if (
    runningDebugPortForUserDataDir !== null &&
    (await isDebuggerEndpointReady(runningDebugPortForUserDataDir))
  ) {
    return runningDebugPortForUserDataDir;
  }

  const activeDebugPortFromProfile = await readDevToolsActivePort(userDataDir);

  if (
    activeDebugPortFromProfile !== null &&
    (await isDebuggerEndpointReady(activeDebugPortFromProfile))
  ) {
    return activeDebugPortFromProfile;
  }

  if (!(await isTcpPortReachable(preferredDebugPort))) {
    return preferredDebugPort;
  }

  if (!(await isDebuggerEndpointReady(preferredDebugPort))) {
    for (
      let candidatePort = preferredDebugPort + 1;
      candidatePort < preferredDebugPort + 20;
      candidatePort += 1
    ) {
      if (!(await isTcpPortReachable(candidatePort))) {
        return candidatePort;
      }
    }

    throw new Error(
      `Remote debugging port ${preferredDebugPort} is occupied by a non-Chrome process. Close that process or set NESTOR_CHROME_DEBUG_PORT to a free port.`,
    );
  }

  if (
    await isDebuggerEndpointOwnedByUserDataDir(preferredDebugPort, userDataDir)
  ) {
    return preferredDebugPort;
  }

  for (
    let candidatePort = preferredDebugPort + 1;
    candidatePort < preferredDebugPort + 20;
    candidatePort += 1
  ) {
    if (!(await isTcpPortReachable(candidatePort))) {
      return candidatePort;
    }
  }

  throw new Error(
    `Remote debugging port ${preferredDebugPort} is already serving another browser session. Close that browser or set NESTOR_CHROME_DEBUG_PORT to a free port.`,
  );
}

async function waitForBrowserConnection<T>(
  connect: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (!signal) return connect();
  signal.throwIfAborted();
  let onAbort!: () => void;
  const stopped = new Promise<never>((_, reject) => {
    onAbort = () =>
      reject(
        signal.reason instanceof Error
          ? signal.reason
          : new Error("Stopped while attaching to Chrome."),
      );
  });
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    return await Promise.race([connect(), stopped]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

/** Recheck endpoint liveness before each reconnect; Stop interrupts backoff. */
export async function attachToLiveDebugger<T>(input: {
  attach(): Promise<T>;
  endpointReady(): Promise<boolean>;
  signal: AbortSignal;
}): Promise<T> {
  return waitForBrowserConnection(async () => {
    let delayMs = 250;
    for (;;) {
      input.signal.throwIfAborted();
      try {
        return await input.attach();
      } catch (cause) {
        input.signal.throwIfAborted();
        if (!(await input.endpointReady()))
          throw new Error(
            "Chrome's debugging endpoint disappeared while attaching.",
            { cause },
          );
        await waitForConnection(delayMs, undefined, { signal: input.signal });
        delayMs = Math.min(4_000, delayMs * 2);
      }
    }
  }, input.signal);
}

async function waitForDebuggerEndpoint(
  debugPort: number,
  chromeProcess?: ChildProcess | null,
  timeoutMs = 20_000,
): Promise<void> {
  const startedAt = Date.now();
  let windowsLauncherExitedAt: number | null = null;

  while (Date.now() - startedAt < timeoutMs) {
    if (await isDebuggerEndpointReady(debugPort)) {
      return;
    }

    if (
      chromeProcess &&
      chromeProcess.exitCode !== null &&
      process.platform !== "win32"
    ) {
      throw new Error(
        `Chrome exited before the remote debugging endpoint on port ${debugPort} became ready.`,
      );
    }

    if (chromeProcess?.exitCode !== null && process.platform === "win32") {
      windowsLauncherExitedAt ??= Date.now();
      if (Date.now() - windowsLauncherExitedAt >= 5_000) {
        throw new Error(
          `Chrome exited before the remote debugging endpoint on port ${debugPort} became ready.`,
        );
      }
    }

    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  throw new Error(
    `Chrome started but the remote debugging endpoint on port ${debugPort} did not become ready within ${timeoutMs}ms.`,
  );
}

async function getPrimaryPage(context: BrowserContext): Promise<Page> {
  const pages = context.pages();
  const openPages = pages.filter((page) => !page.isClosed());
  return openPages[openPages.length - 1] ?? context.newPage();
}

function areExactHttpUrls(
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

async function navigatePageToTarget(input: {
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

async function resolveLivePageForContext(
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

export async function resolveAutomationPageForContext(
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

const MAX_PRE_NAVIGATION_TARGET_RETRIES = 2;

export function isTransientPreNavigationTargetError(error: unknown): boolean {
  const messages: string[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current != null; depth++) {
    if (current instanceof Error) {
      if (current.message) messages.push(current.message);
      if (
        current instanceof ApplicationNavigationError &&
        current.diagnosticDetail
      ) {
        messages.push(current.diagnosticDetail);
      }
      current = current.cause;
    } else {
      if (typeof current === "string") messages.push(current);
      break;
    }
  }
  return messages.some((message) =>
    /target closed|target page, context or browser has been closed|session closed|page closed|new browser page closed before it was ready|browser session is no longer available|browser target is not owned by this connection|browser connection closed/i.test(
      message,
    ),
  );
}

function waitForPreNavigationSettle(
  ms: number,
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(
        signal?.reason instanceof Error
          ? signal.reason
          : new Error("Cancelled"),
      );
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function prepareAutomationPageForTarget(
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

const pendingEmbeddedApplicationTabs = new WeakMap<BrowserContext, number>();

/** Takes a tab now if the browser has room; never waits. */
export function takeEmbeddedApplicationTab(
  context: BrowserContext,
  hostTabCount?: () => number,
  hostWorkingTabCount?: () => number,
  hostHasCapacity?: (reservedTabs: number) => boolean,
  spareWorkingTabs = 0,
): (() => void) | null {
  const pending = pendingEmbeddedApplicationTabs.get(context) ?? 0;
  const occupied =
    Math.max(
      context.pages().filter((page) => !page.isClosed()).length,
      hostTabCount?.() ?? 0,
    ) + pending;
  const working = hostWorkingTabCount
    ? hostWorkingTabCount() + pending
    : occupied;
  // The native host owns its capacity, including tabs hidden from CDP.
  // Keep the old bounded fallback only for hosts without that capability.
  if (
    !(hostHasCapacity
      ? hostHasCapacity(pending + spareWorkingTabs)
      : working < 7 && occupied < (hostWorkingTabCount ? 15 : 7))
  )
    return null;
  pendingEmbeddedApplicationTabs.set(context, pending + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const remaining = (pendingEmbeddedApplicationTabs.get(context) ?? 1) - 1;
    if (remaining > 0) pendingEmbeddedApplicationTabs.set(context, remaining);
    else pendingEmbeddedApplicationTabs.delete(context);
  };
}

export async function reserveEmbeddedApplicationTab(
  context: BrowserContext,
  signal?: AbortSignal,
  closeIdlePage?: () => Promise<boolean>,
  /**
   * Told once when the browser is full and this application waits for a
   * tab. The application waits until a tab frees or it is stopped; the
   * callback lets the caller show that wait on the application.
   */
  onWaiting?: () => void,
  /** The host's own count of open tabs, when it has tabs automation cannot see. */
  hostTabCount?: () => number,
  hostWorkingTabCount?: () => number,
  hostHasCapacity?: (reservedTabs: number) => boolean,
  /** Native working slots left for other workflows when admitting a search. */
  spareWorkingTabs = 0,
): Promise<() => void> {
  // Reserve atomically before creating a page. Native hosts account for their
  // own working/retained tabs; older hosts retain the conservative fallback.
  const startedAt = Date.now();
  let toldWaiting = false;
  let reportedCapacity = false;
  while (true) {
    signal?.throwIfAborted();
    const release = takeEmbeddedApplicationTab(
      context,
      hostTabCount,
      hostWorkingTabCount,
      hostHasCapacity,
      spareWorkingTabs,
    );
    if (release) return release;
    // An empty tab nobody uses (the browser's startup tab) is not worth a
    // form: close it before waiting on the person.
    if (closeIdlePage && (await closeIdlePage())) continue;
    if (!reportedCapacity) {
      reportedCapacity = true;
      reportSelfLimitHit({
        limit: "application_tabs",
        kind: "concurrency",
        value: hostHasCapacity
          ? "host capacity"
          : hostWorkingTabCount
            ? "7 working / 15 total"
            : 7,
        where: "browser-runtime/reserveEmbeddedApplicationTab",
      });
    }
    if (onWaiting) {
      if (!toldWaiting && Date.now() - startedAt >= 2_000) {
        toldWaiting = true;
        onWaiting();
      }
    }
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      }, 250);
      const onAbort = () => {
        clearTimeout(timer);
        reject(
          signal?.reason instanceof Error
            ? signal.reason
            : new DOMException("Aborted", "AbortError"),
        );
      };
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }
}

/** Binds Stop to the currently resolved page, including during navigation. */
export function createDiscoveryPageAbortBinding(signal?: AbortSignal): {
  dispose: () => void;
  onPageResolved: (page: Page) => void;
} {
  let page: Page | null = null;
  const closePageOnAbort = () => {
    if (page && !page.isClosed()) {
      void page.close().catch(() => undefined);
    }
  };
  signal?.addEventListener("abort", closePageOnAbort, { once: true });

  return {
    dispose: () => signal?.removeEventListener("abort", closePageOnAbort),
    onPageResolved: (resolvedPage) => {
      page = resolvedPage;
      if (signal?.aborted) {
        closePageOnAbort();
      }
    },
  };
}

/**
 * How long a prepared page stays open to the person's own submit after they
 * open it to finish it themselves. Job Finder locks it again as soon as it
 * works on that page.
 */
const PERSON_HANDOFF_WINDOW_MS = 12 * 60 * 60 * 1000;

/** Keeps form-recovery closures decoupled from executeApplicationFlow's async frame. */
function createLiveReclaimCheck(
  check: ((result: ApplyExecutionResult) => boolean) | undefined,
  result: ApplyExecutionResult,
): (() => boolean) | undefined {
  return check ? () => check(result) : undefined;
}

function createResumeByteLoader(
  artifact: ExecuteApplicationFlowInput["resumeArtifact"],
): () => Promise<Uint8Array> {
  return () => loadVerifiedResumeBytes(artifact);
}

/** The person pressed this form's Send; a page it cannot read counts too. */
async function sendPressedOn(page: Page): Promise<boolean> {
  return page
    .evaluate(
      () =>
        typeof (
          window as unknown as Record<
            string,
            { sendPressedAt?: number } | undefined
          >
        )["__nestorPrepareOnlyMutationGuardV1"]?.sendPressedAt === "number",
    )
    .catch(() => true);
}

export function createBrowserAgentRuntime(
  options: BrowserAgentRuntimeOptions,
): BrowserSessionRuntime {
  const searchResultCache = createSearchResultCache();
  const debugPort = options.debugPort ?? 9333;
  let activeDebugPort = debugPort;
  const jobExtractor = options.jobExtractor;
  const runtimeAiClient = options.aiClient ?? null;
  let browserPromise: Promise<Browser> | null = null;
  let connectionController: AbortController | null = null;
  let launchedChromeProcess: ChildProcess | null = null;
  let ownsChromeProcess = false;
  const envConcurrency = process.env.NESTOR_APPLICATION_PREPARATION_CONCURRENCY;
  const applicationPreparationScheduler = createApplicationPreparationScheduler(
    envConcurrency === undefined && options.applicationConcurrency
      ? options.applicationConcurrency
      : applicationPreparationConcurrency(envConcurrency),
  );
  const usesEmbeddedBrowserHost = Boolean(options.browserHost);
  const applicationSitePacing = createApplicationSitePacing(
    applicationPreparationScheduler,
  );
  const hostTabCount = options.browserHost?.openTabCount?.bind(
    options.browserHost,
  );
  const hostWorkingTabCount = options.browserHost?.workingTabCount?.bind(
    options.browserHost,
  );
  const hostHasCapacity = options.browserHost?.hasAutomationTabCapacity?.bind(
    options.browserHost,
  );
  const hostAssertAutomationSafe =
    options.browserHost?.assertAutomationSafe?.bind(options.browserHost);
  const preNavigationTargetRetryDelayMs =
    options.preNavigationTargetRetryDelayMs ?? 250;
  // A person can prepare several Ask-before-sending forms or open unrelated
  // tabs. Keep every final action bound to its exact preparation identity.
  const preparedApplicationPages = new Map<string, Page>();
  // Bridge preparation to its already-ready continuation without giving the
  // site to a new form between them. Abandonment/Stop cannot retain a lease.
  const executionHandoffs = new Map<
    string,
    { lease: ApplicationPreparationLease; detach: () => void }
  >();
  function takeExecutionHandoff(
    key: string,
  ): ApplicationPreparationLease | null {
    const held = executionHandoffs.get(key);
    if (!held) return null;
    executionHandoffs.delete(key);
    held.detach();
    return held.lease;
  }
  function handoffExecution(
    key: string,
    lease: ApplicationPreparationLease,
    signal?: AbortSignal,
  ): void {
    takeExecutionHandoff(key)?.release();
    const release = () => takeExecutionHandoff(key)?.release();
    const timeout = setTimeout(release, 5_000);
    timeout.unref();
    executionHandoffs.set(key, {
      lease,
      detach: () => {
        clearTimeout(timeout);
        signal?.removeEventListener("abort", release);
      },
    });
    signal?.addEventListener("abort", release, { once: true });
    if (signal?.aborted) release();
  }
  // Every prepared page carries its own binding key (a window variable and
  // the tab's sessionStorage, which survives same-origin navigation). A
  // takeover or pause drops the automation connection, and every Page handle
  // with it, while the tab itself stays open on the filled form; the key the
  // tab carries finds that exact tab again. No URL is ever compared.
  const PREPARED_PAGE_MARK = "__nestorPreparedApplication";
  // Pages a run is working in right now. A host may share one browser
  // between runs (the desktop app searches several sources and fills an
  // application at once); a run must never reuse, navigate or close a page
  // another run is using.
  const pagesInUse = new Map<Page, number>();
  function usePage(page: Page): () => void {
    pagesInUse.set(page, (pagesInUse.get(page) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const count = (pagesInUse.get(page) ?? 1) - 1;
      if (count <= 0) pagesInUse.delete(page);
      else pagesInUse.set(page, count);
    };
  }
  const pagesInUseByOtherRuns = (): Page[] =>
    [...pagesInUse.keys()].filter((page) => !page.isClosed());
  const markedPreparedApplicationKeys = new Set<string>();
  // Prepared pages the person was handed to finish themselves, until the
  // next continuation or send locks them again.
  const preparedPagesWithPerson = new Set<string>();
  const preparedFormStore = options.preparedFormStore;
  const formRecovery = new Map<
    string,
    {
      files: RecoveryFile[];
      /** Durable identities of `files`, for any later save of this form. */
      attachments: PreparedFormAttachment[];
      guard: (page: Page) => Promise<unknown>;
      snapshot?: PreparedFormSnapshot;
      reopenedStep?: ApplicationPageState["reopenedStep"];
      saved?: PreparedApplicationForm;
      /** The caller can refill this form, so its page may close without a snapshot. */
      refillable?: boolean;
      /** No exact snapshot for this question-only pause. Resume uses the saved review. */
      refillOnly?: boolean;
      /** Live caller check: returns false if closing would lose unrecoverable or post-send state. */
      canReclaim?: () => boolean;
    }
  >();
  const recoveryUnavailable = new Set<string>();
  const recoveringForms = new Map<string, Promise<void>>();
  const hibernatingForms = new Set<string>();
  const formSaveChains = new Map<string, Promise<void>>();

  function runFormSave(
    key: string,
    work: () => Promise<void>,
  ): Promise<void> {
    const previous = formSaveChains.get(key) ?? Promise.resolve();
    const next = previous
      .catch(() => undefined)
      .then(work)
      .finally(() => {
        if (formSaveChains.get(key) === next) formSaveChains.delete(key);
      });
    formSaveChains.set(key, next);
    return next;
  }

  async function saveReviewedPreparedForm(
    key: string,
    page: Page,
  ): Promise<void> {
    await runFormSave(key, async () => {
      const recovery = formRecovery.get(key);
      if (
        !preparedFormStore ||
        !recovery?.saved ||
        recovery.saved.id !== key ||
        page.isClosed()
      )
        return;
      let snapshot: PreparedFormSnapshot | null;
      try {
        snapshot = await capturePreparedForm(page);
      } catch {
        return;
      }
      const attachments =
        snapshot &&
        describePreparedFormAttachments(snapshot, recovery.attachments);
      if (
        formRecovery.get(key) !== recovery ||
        recovery.saved.id !== key ||
        preparedApplicationPages.get(key) !== page ||
        page.isClosed()
      )
        return;
      if (!snapshot || !attachments) {
        if (recovery.saved.snapshot !== null) {
          recovery.saved = {
            ...recovery.saved,
            snapshot: null,
            attachments: [],
            reason: snapshot ? "attachment_unavailable" : "unsupported_form",
            savedAt: new Date().toISOString(),
          };
          await preparedFormStore.save(recovery.saved);
        }
        return;
      }
      if (
        recovery.saved.snapshot &&
        recovery.saved.reason === null &&
        JSON.stringify(recovery.saved.snapshot) === JSON.stringify(snapshot) &&
        JSON.stringify(recovery.saved.attachments) ===
          JSON.stringify(attachments)
      )
        return;
      // Keep recovery.snapshot unset while the page remains live; it marks an
      // evicted or cold-loaded form that must be restored before reuse.
      recovery.saved = {
        ...recovery.saved,
        snapshot,
        attachments,
        reason: null,
        savedAt: new Date().toISOString(),
      };
      await preparedFormStore.save(recovery.saved);
    });
  }

  async function persistNativePreparedForm(
    key: string,
    input: NativePreparedFormSyncInput,
  ): Promise<void> {
    await runFormSave(key, async () => {
      if (input.status === "sent") {
        formRecovery.delete(key);
        recoveryUnavailable.delete(key);
        await preparedFormStore?.delete(key);
        return;
      }
      const recovery = formRecovery.get(key);
      if (!preparedFormStore || !recovery?.saved || recovery.saved.id !== key)
        return;
      // Do not overwrite from a native read while automation holds a live CDP
      // Page, or while the form is evicted, hibernating, or recovering.
      const livePage = preparedApplicationPages.get(key);
      if (
        (livePage && !livePage.isClosed()) ||
        recovery.snapshot ||
        hibernatingForms.has(key) ||
        recoveringForms.has(key)
      )
        return;
      if (input.status === "unsupported") {
        if (recovery.saved.snapshot !== null) {
          recovery.saved = {
            ...recovery.saved,
            snapshot: null,
            attachments: [],
            reason: "unsupported_form",
            savedAt: new Date().toISOString(),
          };
          await preparedFormStore.save(recovery.saved);
        }
        return;
      }
      const attachments = describePreparedFormAttachments(
        input.snapshot,
        recovery.attachments,
      );
      if (
        formRecovery.get(key) !== recovery ||
        recovery.saved.id !== key ||
        recovery.snapshot
      )
        return;
      if (!attachments) {
        if (recovery.saved.snapshot !== null) {
          recovery.saved = {
            ...recovery.saved,
            snapshot: null,
            attachments: [],
            reason: "attachment_unavailable",
            savedAt: new Date().toISOString(),
          };
          await preparedFormStore.save(recovery.saved);
        }
        return;
      }
      if (
        recovery.saved.snapshot &&
        recovery.saved.reason === null &&
        JSON.stringify(recovery.saved.snapshot) ===
          JSON.stringify(input.snapshot) &&
        JSON.stringify(recovery.saved.attachments) ===
          JSON.stringify(attachments)
      )
        return;
      // Keep recovery.snapshot unset while the page remains live; it marks an
      // evicted or cold-loaded form that must be restored before reuse.
      recovery.saved = {
        ...recovery.saved,
        snapshot: input.snapshot,
        attachments,
        reason: null,
        savedAt: new Date().toISOString(),
      };
      await preparedFormStore.save(recovery.saved);
    });
  }

  async function loadSavedForm(
    key: string,
  ): Promise<PreparedApplicationForm | null> {
    const saved = (await preparedFormStore?.get(key)) ?? null;
    if (saved?.snapshot && !formRecovery.has(key)) {
      formRecovery.set(key, {
        snapshot: saved.snapshot,
        saved,
        attachments: saved.attachments,
        files: saved.attachments.map((file) => ({
          name: file.name,
          sha256: file.sha256.toLowerCase(),
          load: async () => {
            const bytes = await preparedFormStore!.loadAttachment(file);
            if (
              createHash("sha256").update(bytes).digest("hex") !== file.sha256
            )
              throw new Error("Attachment changed");
            return bytes;
          },
        })),
        // Recovery does not inherit any old send or intermediate-write window.
        guard: (page) => ensurePrepareOnlyMutationGuard(page, false),
      });
    }
    return saved;
  }

  async function invalidateSavedForm(
    key: string,
    reason: "form_changed" | "attachment_unavailable",
  ) {
    const saved = await preparedFormStore?.get(key);
    if (saved)
      await preparedFormStore!.save({
        ...saved,
        snapshot: null,
        attachments: [],
        reason,
      });
    formRecovery.delete(key);
  }

  async function applicationPageState(
    key: string,
  ): Promise<ApplicationPageState> {
    const live = preparedApplicationPages.get(key);
    if (live && !live.isClosed())
      return { resultId: key, state: "open", reason: null };
    const saved = await loadSavedForm(key);
    if (formRecovery.get(key)?.snapshot) {
      try {
        for (const file of formRecovery.get(key)!.files) await file.load();
      } catch {
        await invalidateSavedForm(key, "attachment_unavailable");
        return {
          resultId: key,
          state: "needs_preparing",
          reason: "attachment_unavailable",
        };
      }
      return { resultId: key, state: "reopenable", reason: null };
    }
    return {
      resultId: key,
      state: "needs_preparing",
      reason: saved?.reason ?? "no_snapshot",
    };
  }

  async function markPreparedPage(key: string, page: Page): Promise<void> {
    if (typeof page.evaluate !== "function") return;
    await page
      .evaluate(
        ({ mark, value }) => {
          (window as unknown as Record<string, unknown>)[mark] = value;
          try {
            window.sessionStorage.setItem(mark, value);
          } catch {
            // Storage can be unavailable on some pages; the variable stays.
          }
        },
        { mark: PREPARED_PAGE_MARK, value: key },
      )
      .catch(() => undefined);
  }

  async function readPreparedPageMark(
    page: Page,
    signal?: AbortSignal,
  ): Promise<string | null> {
    if (typeof page.evaluate !== "function") return null;
    return withBrowserReadLiveness(
      page,
      () =>
        page.evaluate((mark) => {
          const value = (window as unknown as Record<string, unknown>)[mark];
          if (typeof value === "string") return value;
          try {
            return window.sessionStorage.getItem(mark);
          } catch {
            return null;
          }
        }, PREPARED_PAGE_MARK),
      signal,
    ).catch(() => null);
  }

  function bindPreparedApplicationPage(key: string, page: Page): void {
    bindTracePage(page, key, options.browserHost?.capturePageForTrace);
    const alreadyBound = preparedApplicationPages.get(key) === page;
    preparedApplicationPages.set(key, page);
    markedPreparedApplicationKeys.add(key);
    void markPreparedPage(key, page);
    if (alreadyBound) return;
    page.once?.("close", () => {
      if (preparedApplicationPages.get(key) !== page) return;
      preparedApplicationPages.delete(key);
      // CDP detachment also closes Playwright's Page while the native tab
      // remains with the person. Keep its marker until native destruction.
    });
  }

  /**
   * Finds the exact tab of a prepared application again after the automation
   * connection was dropped (the person took over or paused the browser), by
   * the key that tab carries, and only on a browser that is already open.
   */
  async function rebindPreparedApplicationPage(
    key: string,
    onProgress?: (progress: ApplicationPageReopenProgress) => void,
  ): Promise<void> {
    const current = preparedApplicationPages.get(key);
    if (current && !current.isClosed()) {
      // Keep the mark fresh across the form's own navigations.
      await markPreparedPage(key, current);
      return;
    }
    const owned = await options.browserHost?.ownedApplicationPage?.(key);
    if (owned) {
      // A live native tab excludes both a duplicate refill and a mark scan.
      if (owned.page && !owned.page.isClosed()) {
        bindPreparedApplicationPage(key, owned.page);
        await markPreparedPage(key, owned.page);
        await ensurePrepareOnlyMutationGuard(owned.page, false);
      }
      return;
    }
    await loadSavedForm(key);
    const recovery = formRecovery.get(key);
    if (recovery?.snapshot) {
      let pending = recoveringForms.get(key);
      if (!pending) {
        const snapshot = recovery.snapshot;
        delete recovery.reopenedStep;
        pending = (async () => {
          let failure:
            | "form_changed"
            | "attachment_unavailable"
            | "reopen_failed" = "reopen_failed";
          const page = await restorePreparedForm({
            context: await getContext(),
            snapshot,
            files: recovery.files,
            guard: recovery.guard,
            onStepReset: (step) => {
              recovery.reopenedStep = step;
            },
            onProgress: (phase) => onProgress?.({ resultId: key, phase }),
            onFailure: (reason) => {
              failure = reason;
            },
          });
          if (!page) {
            if (failure !== "reopen_failed")
              await invalidateSavedForm(key, failure);
            throw new Error(
              `The saved form could not be refilled exactly (${failure}). ${failure === "reopen_failed" ? "Try opening it again." : "Prepare the application again before sending."}`,
            );
          }
          if (formRecovery.get(key) !== recovery) {
            await page.close({ runBeforeUnload: false });
            throw new Error("Application changed while reopening");
          }
          bindPreparedApplicationPage(key, page);
          await markPreparedPage(key, page);
          delete recovery.snapshot;
          try {
            await options.onApplicationPageRestored?.(
              key,
              page,
              recovery.saved?.label,
            );
          } catch (error) {
            recovery.snapshot = snapshot;
            preparedApplicationPages.delete(key);
            await page.close({ runBeforeUnload: false }).catch(() => undefined);
            throw error;
          }
        })().finally(() => recoveringForms.delete(key));
        recoveringForms.set(key, pending);
      }
      await pending;
      return;
    }
    if (!markedPreparedApplicationKeys.has(key) || !options.browserHost) return;
    const browser = await options.browserHost
      .getOpenBrowser()
      .catch(() => null);
    if (!browser) return;
    const candidates = browser
      .contexts()
      .flatMap((context) => context.pages())
      .filter((page) => !page.isClosed());
    if (!candidates.length) return;
    const probe = new AbortController();
    const matched = await new Promise<Page | null>((resolve) => {
      let remaining = candidates.length;
      let settled = false;
      for (const page of candidates) {
        void readPreparedPageMark(page, probe.signal).then((mark) => {
          if (settled) return;
          if (mark === key) {
            settled = true;
            probe.abort();
            resolve(page);
            return;
          }
          remaining -= 1;
          if (remaining === 0) {
            settled = true;
            resolve(null);
          }
        });
      }
    });
    if (!matched || matched.isClosed()) return;
    bindPreparedApplicationPage(key, matched);
    // The in-page half of the prepare-only guard lives in the tab and
    // survived; its network half went with the old connection.
    await ensurePrepareOnlyMutationGuard(matched, false).catch(() => undefined);
  }

  /** Move only key-scoped recovery state; native ownership needs no CDP Page. */
  async function renameApplicationPageBinding(
    previousKey: string,
    nextKey: string,
  ): Promise<void> {
    if (previousKey === nextKey) return;
    const recovery = formRecovery.get(previousKey);
    formRecovery.delete(previousKey);
    if (recovery) {
      if (recovery.saved) recovery.saved = { ...recovery.saved, id: nextKey };
      formRecovery.set(nextKey, recovery);
    }
    if (recoveryUnavailable.delete(previousKey))
      recoveryUnavailable.add(nextKey);
    if (markedPreparedApplicationKeys.delete(previousKey))
      markedPreparedApplicationKeys.add(nextKey);
    if (preparedPagesWithPerson.delete(previousKey))
      preparedPagesWithPerson.add(nextKey);
    const page = preparedApplicationPages.get(previousKey);
    preparedApplicationPages.delete(previousKey);
    if (page && !page.isClosed()) {
      bindPreparedApplicationPage(nextKey, page);
      await markPreparedPage(nextKey, page);
    }
    await formSaveChains.get(previousKey)?.catch(() => undefined);
    const saved = await preparedFormStore?.get(previousKey);
    if (saved) {
      await preparedFormStore!.save({ ...saved, id: nextKey });
      await preparedFormStore!.delete(previousKey);
    }
  }

  /** Forgets a finished application's page and closes its exact retained tab. */
  async function releaseApplicationPage(key: string): Promise<void> {
    takeExecutionHandoff(key)?.release();
    const hadSnapshot = Boolean(formRecovery.get(key)?.snapshot);
    formRecovery.delete(key);
    recoveryUnavailable.delete(key);
    await formSaveChains.get(key)?.catch(() => undefined);
    await preparedFormStore?.delete(key);
    // Completing an evicted application must not reopen it just to close it.
    if (!hadSnapshot) await rebindPreparedApplicationPage(key);
    const page = preparedApplicationPages.get(key);
    preparedApplicationPages.delete(key);
    markedPreparedApplicationKeys.delete(key);
    preparedPagesWithPerson.delete(key);
    if (page && !page.isClosed()) {
      // The tab that carried the send, such as the mailbox for an
      // application by email, is the final evidence when it is still open.
      const sendPage = taskSendPage(page);
      await traceFinalPage(sendPage ?? page);
      await closeTaskAuxiliaryTabs(page, { keepSendTab: false }).catch(
        () => undefined,
      );
      await sendPage?.close().catch(() => undefined);
      await page.close().catch(() => undefined);
    }
  }

  const getLivePreparedApplicationPages = (): Page[] => [
    ...new Set(
      [...preparedApplicationPages.values()].filter((page) => !page.isClosed()),
    ),
  ];

  async function getProtectedApplicationPages(
    context: BrowserContext,
  ): Promise<Page[]> {
    const roots = new Set([
      ...getLivePreparedApplicationPages(),
      ...pagesInUseByOtherRuns(),
    ]);
    const protectedPages = new Set(roots);
    for (const candidate of context.pages()) {
      if (candidate.isClosed() || protectedPages.has(candidate)) continue;
      let current: Page | null = candidate;
      const seen = new Set<Page>();
      for (let depth = 0; current && depth < 8; depth += 1) {
        if (seen.has(current) || typeof current.opener !== "function") break;
        seen.add(current);
        current = await current.opener().catch(() => null);
        if (current && roots.has(current)) {
          protectedPages.add(candidate);
          break;
        }
      }
    }
    return [...protectedPages];
  }
  const windowBoundsPath = join(
    options.userDataDir,
    "nestor-browser-window-bounds.json",
  );

  function parseManagedBrowserWindowBounds(
    value: unknown,
  ): ManagedBrowserWindowBounds | null {
    if (!isJsonRecord(value)) return null;
    const width = value.width;
    const height = value.height;
    if (
      typeof width !== "number" ||
      typeof height !== "number" ||
      !Number.isFinite(width) ||
      !Number.isFinite(height) ||
      width < 640 ||
      height < 480
    ) {
      return null;
    }
    return {
      width: Math.round(width),
      height: Math.round(height),
      ...(typeof value.x === "number" && Number.isFinite(value.x)
        ? { x: Math.round(value.x) }
        : {}),
      ...(typeof value.y === "number" && Number.isFinite(value.y)
        ? { y: Math.round(value.y) }
        : {}),
      ...(value.windowState === "normal" ||
      value.windowState === "minimized" ||
      value.windowState === "maximized" ||
      value.windowState === "fullscreen"
        ? { windowState: value.windowState }
        : {}),
    };
  }

  async function getBrowserWindowSession(browser: Browser): Promise<{
    session: CDPSession;
    windowId: number;
    bounds: ManagedBrowserWindowBounds;
  } | null> {
    const page = browser.contexts().flatMap((context) => context.pages())[0];
    if (!page) return null;
    const session = await page.context().newCDPSession(page);
    try {
      const info = await session.send("Browser.getWindowForTarget");
      const bounds = parseManagedBrowserWindowBounds(info.bounds);
      if (!bounds) {
        await session.detach().catch(() => undefined);
        return null;
      }
      return {
        session,
        windowId: info.windowId,
        bounds,
      };
    } catch (error) {
      await session.detach().catch(() => undefined);
      throw error;
    }
  }

  async function restoreBrowserWindowBounds(browser: Browser): Promise<void> {
    if (options.headless) return;
    const saved = await readFile(windowBoundsPath, "utf8")
      .then((content) => parseManagedBrowserWindowBounds(JSON.parse(content)))
      .catch(() => null);
    const connection = await getBrowserWindowSession(browser).catch(() => null);
    if (!connection) return;
    try {
      await connection.session.send("Browser.setWindowBounds", {
        windowId: connection.windowId,
        bounds: saved ?? { width: 1280, height: 820, windowState: "normal" },
      });
    } finally {
      await connection.session.detach().catch(() => undefined);
    }
  }

  async function persistBrowserWindowBounds(browser: Browser): Promise<void> {
    if (options.headless) return;
    const connection = await getBrowserWindowSession(browser).catch(() => null);
    if (!connection) return;
    try {
      const parsed = parseManagedBrowserWindowBounds(connection.bounds);
      if (!parsed) return;
      await mkdir(options.userDataDir, { recursive: true });
      const temporaryPath = `${windowBoundsPath}.tmp`;
      await writeFile(temporaryPath, JSON.stringify(parsed), "utf8");
      await rename(temporaryPath, windowBoundsPath);
    } finally {
      await connection.session.detach().catch(() => undefined);
    }
  }
  let currentSessionState = BrowserSessionStateSchema.parse({
    source: "target_site",
    status: "unknown",
    driver: options.browserHost
      ? "embedded_browser_agent"
      : "chrome_profile_agent",
    label: "Browser profile not started",
    detail:
      "Open the dedicated browser profile when you want the agent to reuse a warm or authenticated browser context.",
    lastCheckedAt: new Date().toISOString(),
  });

  function setSessionState(
    source: JobSource,
    status: BrowserSessionState["status"],
    label: string,
    detail: string | null,
  ) {
    currentSessionState = BrowserSessionStateSchema.parse({
      source,
      status,
      driver: options.browserHost
        ? "embedded_browser_agent"
        : "chrome_profile_agent",
      label,
      detail,
      lastCheckedAt: new Date().toISOString(),
    });

    return currentSessionState;
  }

  function resetBrowserConnection(): void {
    preparedApplicationPages.clear();
    browserPromise = null;
    launchedChromeProcess = null;
    ownsChromeProcess = false;
    setSessionState(
      "target_site",
      "unknown",
      "Browser profile not started",
      "Open the dedicated browser profile when you want the agent to reuse a warm or authenticated browser context.",
    );
  }

  function attachBrowserLifecycle(browser: Browser): Browser {
    browser.once("disconnected", () => {
      resetBrowserConnection();
    });

    return browser;
  }

  async function waitForChromeProcessExit(
    chromeProcess: ChildProcess,
    timeoutMs: number,
  ): Promise<boolean> {
    if (chromeProcess.exitCode !== null) {
      return true;
    }

    return new Promise<boolean>((resolve) => {
      const onSettled = () => {
        clearTimeout(timeout);
        chromeProcess.off("exit", onExit);
        chromeProcess.off("error", onError);
      };
      const onExit = () => {
        onSettled();
        resolve(true);
      };
      const onError = () => {
        onSettled();
        resolve(true);
      };
      const timeout = setTimeout(() => {
        onSettled();
        resolve(false);
      }, timeoutMs);

      chromeProcess.once("exit", onExit);
      chromeProcess.once("error", onError);
    });
  }

  async function terminateChromeProcess(
    chromeProcess: ChildProcess | null,
    shouldTerminate: boolean,
  ): Promise<void> {
    if (
      !shouldTerminate ||
      !chromeProcess?.pid ||
      chromeProcess.exitCode !== null
    ) {
      return;
    }

    try {
      if (process.platform === "win32") {
        const taskkill = spawn(
          "taskkill",
          ["/PID", String(chromeProcess.pid), "/T", "/F"],
          {
            stdio: "ignore",
            windowsHide: true,
          },
        );
        await new Promise<void>((resolve) => {
          taskkill.once("exit", () => resolve());
          taskkill.once("error", () => resolve());
        });
        await waitForChromeProcessExit(chromeProcess, 5_000);
        return;
      }

      process.kill(-chromeProcess.pid, "SIGTERM");
      const exitedAfterSigterm = await waitForChromeProcessExit(
        chromeProcess,
        1_000,
      );

      if (!exitedAfterSigterm) {
        process.kill(-chromeProcess.pid, "SIGKILL");
        await waitForChromeProcessExit(chromeProcess, 1_000);
      }
    } catch {
      try {
        chromeProcess.kill("SIGTERM");
        const exitedAfterSigterm = await waitForChromeProcessExit(
          chromeProcess,
          1_000,
        );

        if (!exitedAfterSigterm) {
          chromeProcess.kill("SIGKILL");
          await waitForChromeProcessExit(chromeProcess, 1_000);
        }
      } catch {
        // Ignore cleanup failures here; session reset still clears local state.
      }
    }
  }

  async function terminateLaunchedChromeProcess(): Promise<void> {
    const chromeProcess = launchedChromeProcess;
    const shouldTerminate = ownsChromeProcess;
    launchedChromeProcess = null;
    ownsChromeProcess = false;

    await terminateChromeProcess(chromeProcess, shouldTerminate);
  }

  async function connectBrowser(signal: AbortSignal): Promise<Browser> {
    const { chromium } = await import("playwright");
    const browser = attachBrowserLifecycle(
      await attachToLiveDebugger({
        signal,
        endpointReady: () => isDebuggerEndpointReady(activeDebugPort),
        attach: async () => {
          const endpoint =
            (await getDebuggerWebSocketUrl(activeDebugPort)) ??
            `http://127.0.0.1:${activeDebugPort}`;
          signal.throwIfAborted();
          const connection = await chromium.connectOverCDP(endpoint);
          // Playwright has no signal option. Release a late CDP attachment
          // after Stop; closing this connection disconnects the transport.
          if (signal.aborted) {
            await connection.close();
            signal.throwIfAborted();
          }
          return connection;
        },
      }),
    );
    await restoreBrowserWindowBounds(browser).catch(() => undefined);
    return browser;
  }

  const watchedHostBrowsers = new WeakSet<Browser>();
  let activeHostBrowser: Browser | null = null;

  async function ensureBrowser(signal?: AbortSignal): Promise<Browser> {
    if (options.browserHost) {
      const pending = options.browserHost.connect().then(
        (browser) => {
          activeHostBrowser = browser;
          if (
            !watchedHostBrowsers.has(browser) &&
            typeof browser.once === "function"
          ) {
            watchedHostBrowsers.add(browser);
            browser.once("disconnected", () => {
              if (activeHostBrowser === browser) {
                activeHostBrowser = null;
                browserPromise = null;
              }
            });
          }
          return browser;
        },
        (error: unknown) => {
          if (browserPromise === pending) {
            browserPromise = null;
          }
          throw error;
        },
      );
      browserPromise = pending;
      return pending;
    }
    if (browserPromise) {
      const existing = browserPromise;
      try {
        const browser = await waitForBrowserConnection(() => existing, signal);

        if (browser.isConnected()) {
          return browser;
        }
      } catch {
        signal?.throwIfAborted();
        resetBrowserConnection();
      }
    }

    connectionController = new AbortController();
    const connectionSignal = signal
      ? AbortSignal.any([signal, connectionController.signal])
      : connectionController.signal;
    browserPromise = (async () => {
      connectionSignal.throwIfAborted();
      activeDebugPort = await resolveBrowserDebugPort(
        debugPort,
        options.userDataDir,
      );

      if (!(await isDebuggerEndpointReady(activeDebugPort))) {
        const chromeExecutable = await resolveChromeExecutable(
          options.chromeExecutablePath,
        );

        await mkdir(options.userDataDir, { recursive: true });
        await markManagedChromeProfileExitedCleanly(options.userDataDir);

        const launchArgs = [
          `--remote-debugging-port=${activeDebugPort}`,
          `--user-data-dir=${options.userDataDir}`,
          "--no-first-run",
          "--no-default-browser-check",
          "--disable-session-crashed-bubble",
          "--hide-crash-restore-bubble",
          // Extension service workers can observe or mutate application pages
          // outside the typed runtime boundary. Keep the managed profile's
          // ordinary cookies/session state, but never activate installed
          // extensions in an automation-owned Chrome process.
          "--disable-extensions",
          // Chrome can still start bundled component-extension background
          // workers when ordinary extensions are disabled. Those workers are
          // unrelated to an ATS page but must not make the fail-closed active
          // worker gate reject every fresh managed profile.
          "--disable-component-extensions-with-background-pages",
          "--new-window",
          "about:blank",
        ];

        if (options.headless) {
          launchArgs.push("--headless=new");
        }

        launchedChromeProcess = spawn(chromeExecutable, launchArgs, {
          detached: true,
          stdio: "ignore",
          windowsHide: false,
        });
        ownsChromeProcess = true;
        launchedChromeProcess.once("exit", () => {
          // Chrome on Windows can hand off from the short-lived process returned
          // by spawn to a continuing browser process. The CDP connection owns the
          // authoritative lifecycle after that handoff.
          if (process.platform !== "win32") {
            resetBrowserConnection();
          }
        });
        launchedChromeProcess.unref();

        try {
          await waitForDebuggerEndpoint(activeDebugPort, launchedChromeProcess);
        } catch (error) {
          await terminateLaunchedChromeProcess().catch(() => undefined);
          throw error;
        }
      }

      return connectBrowser(connectionSignal);
    })().catch(async (error: unknown) => {
      await terminateLaunchedChromeProcess().catch(() => undefined);
      resetBrowserConnection();
      throw error;
    });

    return browserPromise;
  }

  async function getContext(signal?: AbortSignal): Promise<BrowserContext> {
    const browser = await ensureBrowser(signal);
    const context = browser.contexts()[0];

    if (!context) {
      throw new Error(
        "Chrome opened but did not expose a default browsing context for automation.",
      );
    }

    configureTraceCapture(context, options.browserHost?.capturePageForTrace);
    return context;
  }

  async function getReadyPage(source: JobSource): Promise<Page> {
    const context = await getContext();
    const page = await resolveLivePageForContext(context, {
      bringToFront: currentSessionState.status !== "ready",
    });
    setSessionState(
      source,
      "ready",
      "Browser profile ready",
      "The dedicated browser profile is open and ready for target-specific discovery.",
    );
    return page;
  }

  async function getPreparedApplicationPage(
    source: JobSource,
    pageBindingKey?: string,
  ): Promise<Page> {
    if (pageBindingKey) {
      await rebindPreparedApplicationPage(pageBindingKey);
      return selectPreparedApplicationPage(
        preparedApplicationPages,
        pageBindingKey,
      );
    }
    return getReadyPage(source);
  }

  async function getAgentRunPage(
    source: JobSource,
    agentOptions: AgentDiscoveryOptions,
    onPageResolved?: (page: Page) => void | Promise<void>,
  ): Promise<Page> {
    if ((agentOptions.sourceCatalog?.length ?? 0) > 0) {
      // Catalog review needs an isolated page only if the agent later chooses
      // to browse. Do not depend on the source landing page being reachable.
      const page = await (await getContext(agentOptions.signal)).newPage();
      await onPageResolved?.(page);
      setSessionState(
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
      const page = await (await getContext(agentOptions.signal)).newPage();
      await onPageResolved?.(page);
      return page;
    }

    const context = await getContext(agentOptions.signal);
    const retainedApplicationPages =
      await getProtectedApplicationPages(context);
    const prepared = await prepareAutomationPageForTarget(context, {
      targetUrl: navigationTarget,
      navigationTimeoutMs: 0,
      acceptTargetOriginAfterTimeout: true,
      bringToFront:
        !agentOptions.inventoryOnly && currentSessionState.status !== "ready",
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
        setSessionState(source, failure.status, failure.label, failure.detail);
      },
    });
    setSessionState(
      source,
      "ready",
      "Browser profile ready",
      "The dedicated browser profile is open and ready for target-specific discovery.",
    );
    return prepared.page;
  }

  async function openSessionAtTarget(input: {
    source: JobSource;
    reuseExistingPage?: boolean;
    targetUrl?: string | null;
  }): Promise<BrowserSessionState> {
    const normalizedTargetUrl =
      typeof input.targetUrl === "string" ? input.targetUrl.trim() : "";
    if (isHttpUrlLike(normalizedTargetUrl)) {
      const context = await getContext();
      const retainedApplicationPages =
        await getProtectedApplicationPages(context);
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
            input.source,
            failure.status,
            failure.label,
            failure.detail,
          );
        },
      });
    } else {
      await getReadyPage(input.source);
    }

    setSessionState(
      input.source,
      "ready",
      "Browser profile ready",
      "The dedicated browser profile is open and ready for target-specific discovery.",
    );

    return BrowserSessionStateSchema.parse({
      ...currentSessionState,
      source: input.source,
    });
  }

  async function captureVisualSnapshotForPage(
    page: Page,
    request: BrowserVisualSnapshotRequest,
  ) {
    const normalizedRequest = BrowserVisualSnapshotRequestSchema.parse(request);
    const viewportSize = page.viewportSize();
    const masks = await verificationInputMasks(page);
    const screenshotBuffer = await page.screenshot({
      type: "png",
      animations: "disabled",
      ...(masks.length > 0 ? { mask: masks } : {}),
      timeout: 0,
      fullPage: normalizedRequest.mode === "full_page",
      ...(normalizedRequest.mode === "region" && normalizedRequest.region
        ? {
            clip: {
              x: normalizedRequest.region.x,
              y: normalizedRequest.region.y,
              width: normalizedRequest.region.width,
              height: normalizedRequest.region.height,
            },
          }
        : {}),
    });
    await tracePage(page, "visual_snapshot", screenshotBuffer);
    const capturedAt = new Date().toISOString();
    const dataUrl = `data:image/png;base64,${screenshotBuffer.toString("base64")}`;
    const snapshotId = createVisualSnapshotId();
    let storagePath: string | null = null;
    const warnings: string[] = [];

    if (
      normalizedRequest.retention.retention !== "temporary" &&
      !pageTraceIsPrivate(page)
    ) {
      try {
        const visualArtifactDir = getVisualSnapshotArtifactDir(
          options.userDataDir,
        );
        await mkdir(visualArtifactDir, { recursive: true });
        await cleanupExpiredVisualSnapshots({ artifactDir: visualArtifactDir });
        storagePath = join(
          visualArtifactDir,
          createVisualSnapshotFileName(snapshotId),
        );
        await writeFile(storagePath, screenshotBuffer);
        await writeFile(
          join(
            visualArtifactDir,
            createVisualSnapshotMetadataFileName(snapshotId),
          ),
          JSON.stringify(
            {
              snapshotId,
              capturedAt,
              purpose: normalizedRequest.purpose,
              mode: normalizedRequest.mode,
              retention: normalizedRequest.retention.retention,
              redactionLevel: normalizedRequest.retention.redactionLevel,
              expiresAt: normalizedRequest.retention.expiresAt,
            },
            null,
            2,
          ),
          "utf8",
        );
      } catch (error) {
        warnings.push(
          `Screenshot was captured in memory but could not be retained on disk: ${error instanceof Error ? error.message : "unknown storage error"}.`,
        );
      }
    }

    return BrowserVisualSnapshotRefSchema.parse({
      id: snapshotId,
      capturedAt,
      url: safePageUrl(page),
      pageTitle: await safePageTitle(page),
      mode: normalizedRequest.mode,
      purpose: normalizedRequest.purpose,
      label: normalizedRequest.label,
      region: normalizedRequest.region,
      viewport: viewportSize
        ? {
            x: 0,
            y: 0,
            width: viewportSize.width,
            height: viewportSize.height,
          }
        : null,
      mimeType: "image/png",
      dataUrl,
      storagePath,
      retention: normalizedRequest.retention,
      warnings,
    });
  }

  async function captureVisualSnapshotForSource(
    source: JobSource,
    request: BrowserVisualSnapshotRequest,
  ) {
    return captureVisualSnapshotForPage(await getReadyPage(source), request);
  }

  async function observeApplicationFormForSource(
    source: JobSource,
    observeOptions?: ObserveApplicationFormOptions,
  ) {
    return observeApplicationFormOnPage(
      await getPreparedApplicationPage(source, observeOptions?.pageBindingKey),
      observeOptions,
    );
  }

  /**
   * The reading and writing hands for the application page this source has
   * open. The page itself never leaves this module: the caller gets a set of
   * bounded operations on it and nothing else.
   */
  function applyPageMechanicsForSource(source: JobSource): ApplyRawPageHands {
    let primaryPage: Page | null = null;
    const onReadyPage = async <TResult>(
      operation: (page: Page) => Promise<TResult>,
    ): Promise<TResult> => {
      const page =
        primaryPage && !primaryPage.isClosed()
          ? primaryPage
          : (primaryPage = await getReadyPage(source));
      trackAccountFlowEntry(page);
      return operation(page);
    };

    return {
      readPage: () =>
        onReadyPage((page) =>
          createPlaywrightApplyPageMechanics(page).readPage(),
        ),
      screenshot: (frame) =>
        onReadyPage((page) =>
          createPlaywrightApplyPageMechanics(page).screenshot!(frame),
        ),
      pointer: (input) =>
        onReadyPage((page) =>
          createPlaywrightApplyPageMechanics(page).pointer!(input),
        ),
      openTab: (url) =>
        onReadyPage((page) =>
          createPlaywrightApplyPageMechanics(page).openTab!(url),
        ),
      switchTab: (id) =>
        onReadyPage((page) =>
          createPlaywrightApplyPageMechanics(page).switchTab!(id),
        ),
      closeTab: (id) =>
        onReadyPage((page) =>
          createPlaywrightApplyPageMechanics(page).closeTab!(id),
        ),
      closeAuxiliaryTabs: () =>
        onReadyPage((page) =>
          createPlaywrightApplyPageMechanics(page).closeAuxiliaryTabs!(),
        ),
      readMailboxSession: () =>
        onReadyPage((page) =>
          createPlaywrightApplyPageMechanics(page).readMailboxSession!(),
        ),
      readProviderSessions: () =>
        onReadyPage((page) =>
          createPlaywrightApplyPageMechanics(page).readProviderSessions!(),
        ),
      readAccountFlowEntry: (origins) =>
        onReadyPage((page) =>
          Promise.resolve(readAccountFlowEntry(page, origins)),
        ),
      fillText: (ref, value) =>
        onReadyPage((page) =>
          createPlaywrightApplyPageMechanics(page).fillText(ref, value),
        ),
      typeKeys: (ref, text, options) =>
        onReadyPage((page) =>
          createPlaywrightApplyPageMechanics(page).typeKeys!(
            ref,
            text,
            options,
          ),
        ),
      chooseOption: (ref, optionLabel) =>
        onReadyPage((page) =>
          createPlaywrightApplyPageMechanics(page).chooseOption(
            ref,
            optionLabel,
          ),
        ),
      selectOption: (ref, optionLabel, options) =>
        onReadyPage((page) =>
          createPlaywrightApplyPageMechanics(page).selectOption!(
            ref,
            optionLabel,
            options,
          ),
        ),
      readOptions: (ref) =>
        onReadyPage((page) =>
          createPlaywrightApplyPageMechanics(page).readOptions!(ref),
        ),
      inspectPicker: (ref, options) =>
        onReadyPage((page) =>
          createPlaywrightApplyPageMechanics(page).inspectPicker!(ref, options),
        ),
      setToggle: (ref, checked) =>
        onReadyPage((page) =>
          createPlaywrightApplyPageMechanics(page).setToggle(ref, checked),
        ),
      uploadFile: (ref, file) =>
        onReadyPage((page) =>
          createPlaywrightApplyPageMechanics(page).uploadFile(ref, file),
        ),
      clickAction: (ref) =>
        onReadyPage((page) =>
          createPlaywrightApplyPageMechanics(page).clickAction(ref),
        ),
      followLink: (ref) =>
        onReadyPage((page) =>
          createPlaywrightApplyPageMechanics(page).followLink(ref),
        ),
      navigate: (...args) =>
        onReadyPage((page) =>
          createPlaywrightApplyPageMechanics(page).navigate(...args),
        ),
      clickElement: (ref, options) =>
        onReadyPage((page) =>
          createPlaywrightApplyPageMechanics(page).clickElement(ref, options),
        ),
      pressKey: (ref, key) =>
        onReadyPage((page) =>
          createPlaywrightApplyPageMechanics(page).pressKey(ref, key),
        ),
      scroll: (direction) =>
        onReadyPage((page) =>
          createPlaywrightApplyPageMechanics(page).scroll(direction),
        ),
      wait: (milliseconds) =>
        onReadyPage((page) =>
          createPlaywrightApplyPageMechanics(page).wait(milliseconds),
        ),
      goBack: () =>
        onReadyPage((page) =>
          createPlaywrightApplyPageMechanics(page).goBack(),
        ),
      readText: (ref) =>
        onReadyPage((page) =>
          createPlaywrightApplyPageMechanics(page).readText(ref),
        ),
      adoptOpenedTab: (index) =>
        onReadyPage((page) =>
          createPlaywrightApplyPageMechanics(page).adoptOpenedTab!(index),
        ),
    };
  }

  /**
   * Installs the guard that keeps a prepare-only run from transmitting
   * anything on this source's application page. The page stays here.
   */
  async function installApplyPrepareOnlyGuardForSource(
    source: JobSource,
    guardInput: {
      intermediateMutationsAuthorized: boolean;
      allowedOrigins: readonly string[];
    },
  ): Promise<void> {
    await ensurePrepareOnlyMutationGuard(
      await getPreparedApplicationPage(source),
      guardInput.intermediateMutationsAuthorized,
      guardInput.allowedOrigins,
    );
  }

  async function executeExactlyOneFinalActionForSource(
    source: JobSource,
    actionInput: ExecuteExactlyOneFinalActionInput,
  ) {
    actionInput.signal?.throwIfAborted();
    const formPage = await getPreparedApplicationPage(
      source,
      actionInput.pageBindingKey,
    );
    // The press lands in the task tab the model works in, such as a mailbox.
    const page = activeTaskPage(formPage);
    // Marks the page in use so tab reclamation cannot close it mid-send.
    const releasePageUse = usePage(page);
    try {
      return await executeExactlyOneFinalActionOnPage(formPage, actionInput);
    } finally {
      await tracePage(page, "final_action");
      releasePageUse();
    }
  }

  return {
    async withTaskPage({ url, signal, host, privatePage }, run) {
      signal.throwIfAborted();
      const context = await getContext(signal);
      const releaseReservation = usesEmbeddedBrowserHost
        ? await reserveEmbeddedApplicationTab(
            context,
            signal,
            undefined,
            host?.onWaitingForBrowserTab,
            hostTabCount,
            hostWorkingTabCount,
            hostHasCapacity,
          )
        : undefined;
      const abort = createDiscoveryPageAbortBinding(signal);
      // Track only pages created by this task, including site-opened windows.
      // A context can also contain personal tabs and live application drafts.
      const owned = new Map<Page, () => void>();
      const track = (page: Page) => {
        if (owned.has(page)) return;
        owned.set(page, usePage(page));
        page.on("popup", track);
      };
      const claim = async (page: Page) => {
        track(page);
        signal.throwIfAborted();
        await host?.onAutomationPage?.(page);
        signal.throwIfAborted();
      };
      let parked = false;
      try {
        signal.throwIfAborted();
        const page = await context.newPage();
        releaseReservation?.();
        if (privatePage || isVerificationMailboxUrl(url)) {
          markPrivateTracePage(page);
        }
        abort.onPageResolved(page);
        await claim(page);
        // The session keeps live popup openers intact across account redirects.
        const session = createPlaywrightApplyPageSession({
          page,
          signal,
          onPage: claim,
        });
        await navigatePageToTarget({ page, targetUrl: url, timeout: 0, signal });
        signal.throwIfAborted();
        const hands = createSitePageMechanics(session, host ?? {});
        if (host?.prepareBrowserCredentials)
          hands.prepareBrowserCredentials = host.prepareBrowserCredentials;
        const { value, keepOpen } = await run(hands, signal);
        signal.throwIfAborted();
        if (!keepOpen || page.isClosed()) return { value, tabId: null };
        // Leave the original page and its sign-in flow, never a temporary
        // tab opened by the model (for example a mailbox).
        await hands.closeAuxiliaryTabs?.();
        signal.throwIfAborted();
        const tabId = (await host?.parkPage(page)) ?? null;
        signal.throwIfAborted();
        parked = true;
        return { value, tabId };
      } catch (error) {
        signal.throwIfAborted();
        throw error;
      } finally {
        abort.dispose();
        releaseReservation?.();
        for (const [page, release] of owned) {
          page.off("popup", track);
          release();
        }
        if (!parked) {
          await Promise.all(
            [...owned.keys()].map(async (page) => {
              if (!page.isClosed()) await page.close().catch(() => undefined);
            }),
          );
        }
      }
    },
    async readRenderedPage(url, readOptions) {
      const context = await getContext(readOptions?.signal);
      let releaseReservedTab: (() => void) | null = null;
      let releasePageUse: (() => void) | null = null;
      const pageAbortBinding = createDiscoveryPageAbortBinding(
        readOptions?.signal,
      );
      try {
        if (usesEmbeddedBrowserHost) {
          releaseReservedTab = await reserveEmbeddedApplicationTab(
            context,
            readOptions?.signal,
            undefined,
            undefined,
            hostTabCount,
            hostWorkingTabCount,
            hostHasCapacity,
            6,
          );
        }
        return await readRenderedPageHtml(context, url, {
          ...readOptions,
          onPage: async (page) => {
            releaseReservedTab?.();
            releaseReservedTab = null;
            releasePageUse?.();
            releasePageUse = usePage(page);
            pageAbortBinding.onPageResolved(page);
            await readOptions?.onPage?.(page);
          },
        });
      } finally {
        releaseReservedTab?.();
        (releasePageUse as (() => void) | null)?.();
        pageAbortBinding.dispose();
      }
    },
    getSessionState(source) {
      return Promise.resolve(
        BrowserSessionStateSchema.parse({
          ...currentSessionState,
          source,
        }),
      );
    },
    async openSession(source, options) {
      return openSessionAtTarget({
        source,
        targetUrl: options?.targetUrl ?? null,
        ...(options?.reuseExistingPage !== undefined
          ? { reuseExistingPage: options.reuseExistingPage }
          : {}),
      });
    },
    async closeSession(source) {
      connectionController?.abort();
      if (
        pagesInUseByOtherRuns().length > 0 ||
        getLivePreparedApplicationPages().length > 0
      ) {
        return BrowserSessionStateSchema.parse({
          ...currentSessionState,
          source,
        });
      }
      if (options.browserHost) {
        await options.browserHost.close();
        resetBrowserConnection();
        return setSessionState(
          source,
          "unknown",
          "Browser closed",
          "Browser pages are closed. Saved sign-ins are kept.",
        );
      }
      const chromeProcess = launchedChromeProcess;
      const shouldTerminateChromeProcess = ownsChromeProcess;
      launchedChromeProcess = null;
      ownsChromeProcess = false;

      try {
        if (browserPromise) {
          const browser = await browserPromise;
          if (shouldTerminateChromeProcess) {
            await persistBrowserWindowBounds(browser).catch(() => undefined);
            const browserClosedGracefully = await browser.close().then(
              () => true,
              () => false,
            );
            if (browserClosedGracefully && chromeProcess) {
              await waitForChromeProcessExit(chromeProcess, 5_000);
            }
          }
        }
      } catch {
        // Ignore browser close failures and continue process cleanup.
      } finally {
        await terminateChromeProcess(
          chromeProcess,
          shouldTerminateChromeProcess,
        ).catch(() => {});
        resetBrowserConnection();
      }

      return setSessionState(
        source,
        "unknown",
        "Browser profile closed",
        "The dedicated browser profile is closed. It will reopen automatically when the next run starts.",
      );
    },
    async inspectSourceAccess(source, input) {
      void source;
      if (options.browserHost) {
        const openBrowser = await options.browserHost.getOpenBrowser();
        if (!openBrowser)
          return createInconclusiveSourceAccessProbeResult(input);
        browserPromise = Promise.resolve(openBrowser);
      }
      if (!browserPromise) {
        return createInconclusiveSourceAccessProbeResult(input);
      }

      const browser = await browserPromise.catch(() => null);
      if (!browser || !browser.isConnected()) {
        return createInconclusiveSourceAccessProbeResult(input);
      }

      const pages = browser.contexts().flatMap((context) => context.pages());
      const page = selectUniqueSourceAccessPage(pages, input.expectedOrigin);
      return page
        ? inspectSourceAccessPage(page, input)
        : createInconclusiveSourceAccessProbeResult(input);
    },
    observeApplicationForm: observeApplicationFormForSource,
    getApplicationPageState: (_source, key) => applicationPageState(key),
    hasSavedApplicationForm: (_source, key) => formRecovery.get(key)?.saved !== undefined,
    async reopenApplicationPage(_source, key, onProgress) {
      const state = await applicationPageState(key);
      if (state.state === "needs_preparing") {
        onProgress?.({ resultId: key, phase: "needs_preparing" });
        return state;
      }
      onProgress?.({ resultId: key, phase: "opening" });
      try {
        await rebindPreparedApplicationPage(key, onProgress);
        const page = selectPreparedApplicationPage(
          preparedApplicationPages,
          key,
        );
        await ensurePrepareOnlyMutationGuard(page, false);
        await closePrepareOnlyAuthorizedFormActionWindow(page);
        await closePrepareOnlyFinalActionWindow(page);
        await focusPreparedApplicationPage(preparedApplicationPages, key);
        onProgress?.({ resultId: key, phase: "ready" });
        const recovery = formRecovery.get(key);
        const reopenedStep = recovery?.reopenedStep;
        if (recovery) delete recovery.reopenedStep;
        return {
          resultId: key,
          state: "open",
          reason: null,
          ...(reopenedStep ? { reopenedStep } : {}),
        };
      } catch {
        const failed = await applicationPageState(key);
        onProgress?.({
          resultId: key,
          phase:
            failed.state === "needs_preparing" ? "needs_preparing" : "failed",
        });
        return { ...failed, reason: failed.reason ?? "reopen_failed" };
      }
    },
    async hasApplicationPageBinding(_source, pageBindingKey) {
      await loadSavedForm(pageBindingKey);
      if (formRecovery.get(pageBindingKey)?.snapshot) return true;
      await rebindPreparedApplicationPage(pageBindingKey);
      try {
        selectPreparedApplicationPage(preparedApplicationPages, pageBindingKey);
        return true;
      } catch {
        return false;
      }
    },
    clearApplicationPageRecovery() {
      formRecovery.clear();
      recoveryUnavailable.clear();
      markedPreparedApplicationKeys.clear();
      preparedPagesWithPerson.clear();
      preparedApplicationPages.clear();
    },
    wakeApplicationScheduler() {
      applicationPreparationScheduler.wake();
    },
    forgetClosedApplicationPage(_source, key) {
      preparedApplicationPages.delete(key);
      if (formRecovery.get(key)?.snapshot) return false;
      markedPreparedApplicationKeys.delete(key);
      preparedPagesWithPerson.delete(key);
      formRecovery.delete(key);
      recoveryUnavailable.delete(key);
      return true;
    },
    async hibernateApplicationPageBinding(_source, key, canDiscard) {
      if (hibernatingForms.has(key)) return false;
      const recovery = formRecovery.get(key);
      const page = preparedApplicationPages.get(key);
      const pageIsFree = () =>
        formRecovery.get(key) === recovery &&
        preparedApplicationPages.get(key) === page &&
        !recovery?.snapshot &&
        canDiscard() &&
        (!recovery?.canReclaim || recovery.canReclaim()) &&
        Boolean(page) &&
        !page!.isClosed() &&
        !pagesInUse.has(page!);
      const pageStillFreeToClose = async (): Promise<boolean> => {
        if (!pageIsFree()) return false;
        // A Ready form is handed to the person for their own Send as soon as
        // it is filled, which alone does not keep its page: Open hands it
        // over again. The person on the page keeps it (canDiscard), and so
        // does a Send they pressed, until Job Finder has read what it did.
        if (preparedPagesWithPerson.has(key) && (await sendPressedOn(page!)))
          return false;
        return pageIsFree();
      };
      if (
        !recovery ||
        recovery.snapshot ||
        (recoveryUnavailable.has(key) && !recovery.refillable) ||
        !page ||
        !(await pageStillFreeToClose())
      )
        return false;
      hibernatingForms.add(key);
      let duplicate: Page | null = null;
      try {
        // A form the caller can refill (Ready or Needs you, filled or not)
        // loses nothing when its page closes: Open or a continue fills it again
        // from what the caller kept. Used whenever the exact snapshot below
        // cannot be made or checked; only a page nobody is using right now.
        const closeForRefill = async (
          invalidReason:
            | "form_changed"
            | "unsupported_form" = "unsupported_form",
        ): Promise<boolean> => {
          if (!recovery.refillable || !(await pageStillFreeToClose()))
            return false;
          if (recovery.saved?.snapshot && preparedFormStore) {
            recovery.saved = {
              ...recovery.saved,
              snapshot: null,
              attachments: [],
              reason: invalidReason,
              savedAt: new Date().toISOString(),
            };
            await preparedFormStore.save(recovery.saved);
            if (!(await pageStillFreeToClose())) return false;
          }
          formRecovery.delete(key);
          recoveryUnavailable.delete(key);
          preparedPagesWithPerson.delete(key);
          preparedApplicationPages.delete(key);
          markedPreparedApplicationKeys.delete(key);
          await page.close({ runBeforeUnload: false });
          return true;
        };
        if (recoveryUnavailable.has(key) || recovery.refillOnly)
          return await closeForRefill();
        const snapshot = await capturePreparedForm(page).catch(() => null);
        // A local wizard can have an identical URL and all the same fields
        // on every step. A refill cannot recreate its in-memory navigation.
        if (snapshot?.step && snapshot.step.index > 1) return false;
        // A form saved for restarts must carry its files' identities, or it
        // would come back unable to attach them; keep the live page instead.
        const attachments =
          snapshot &&
          describePreparedFormAttachments(snapshot, recovery.attachments);
        if (
          !snapshot ||
          (preparedFormStore && !attachments) ||
          snapshot.fields.some((field) =>
            field.files.some(
              (saved) => !matchRecoveryFile(recovery.files, saved),
            ),
          )
        ) {
          // No exact snapshot here (a custom widget, a frame).
          if (await closeForRefill()) return true;
          recoveryUnavailable.add(key);
          return false;
        }
        const restoreOutcome: {
          failure: "form_changed" | "attachment_unavailable" | "reopen_failed";
        } = { failure: "reopen_failed" };
        duplicate = await restorePreparedForm({
          context: page.context(),
          snapshot,
          files: recovery.files,
          guard: recovery.guard,
          onFailure: (reason) => {
            restoreOutcome.failure = reason;
          },
        });
        if (!duplicate) {
          // A temporary navigation/capacity failure or missing attachment file
          // keeps the live page instead of discarding exact recovery for an AI refill.
          if (restoreOutcome.failure === "form_changed")
            return await closeForRefill("form_changed");
          return false;
        }
        // Verification already succeeded inside restorePreparedForm; release
        // the temporary duplicate renderer immediately so it never overlaps
        // with the final readback, store write, or original page close.
        await duplicate
          .close({ runBeforeUnload: false })
          .catch(() => undefined);
        duplicate = null;
        if (!pageIsFree()) return false;
        if (
          JSON.stringify(await capturePreparedForm(page).catch(() => null)) !==
          JSON.stringify(snapshot)
        ) {
          // The live page changed while verifying (for example, post-review
          // edits). Keep it live so nothing is lost; a later pass can capture it.
          return false;
        }
        if (recovery.saved && preparedFormStore) {
          const nextAttachments = attachments ?? [];
          const unchanged =
            recovery.saved.snapshot !== null &&
            recovery.saved.reason === null &&
            JSON.stringify(recovery.saved.snapshot) ===
              JSON.stringify(snapshot) &&
            JSON.stringify(recovery.saved.attachments) ===
              JSON.stringify(nextAttachments);
          if (!unchanged) {
            recovery.saved = {
              ...recovery.saved,
              snapshot,
              attachments: nextAttachments,
              reason: null,
              savedAt: new Date().toISOString(),
            };
            await preparedFormStore.save(recovery.saved);
          }
        }
        // The readback and save awaited: a Send, ownership move, or the person
        // may have taken the page since. Close it only if it is still free right now.
        if (!(await pageStillFreeToClose())) return false;
        recovery.snapshot = snapshot;
        // Release the live-reclaim closure and executionResult once hibernated.
        delete recovery.canReclaim;
        preparedApplicationPages.delete(key);
        preparedPagesWithPerson.delete(key);
        await page.close({ runBeforeUnload: false });
        return true;
      } finally {
        hibernatingForms.delete(key);
        await duplicate
          ?.close({ runBeforeUnload: false })
          .catch(() => undefined);
      }
    },
    async focusApplicationPageBinding(_source, pageBindingKey) {
      try {
        await rebindPreparedApplicationPage(pageBindingKey);
      } catch (error) {
        // Use the existing lost-page recovery in the workspace instead of
        // leaving a changed form marked ready behind a button that loops.
        // A transient failure keeps its snapshot and its cause; Open must
        // not silently turn a no-model reopen into another preparation.
        if (formRecovery.get(pageBindingKey)?.snapshot) throw error;
        formRecovery.delete(pageBindingKey);
        markedPreparedApplicationKeys.delete(pageBindingKey);
        preparedPagesWithPerson.delete(pageBindingKey);
        return false;
      }
      return focusPreparedApplicationPage(
        preparedApplicationPages,
        pageBindingKey,
      );
    },
    async focusRetainedApplicationPage(_source, pageBindingKey) {
      if (options.browserHost?.focusRetainedApplicationPage)
        return options.browserHost.focusRetainedApplicationPage(pageBindingKey);
      return focusPreparedApplicationPage(
        preparedApplicationPages,
        pageBindingKey,
      );
    },
    async readApplicationPageBinding(_source, pageBindingKey) {
      await rebindPreparedApplicationPage(pageBindingKey);
      const page = selectPreparedApplicationPage(
        preparedApplicationPages,
        pageBindingKey,
      );
      const raw = await readRawApplyPage(page);
      return {
        ...raw,
        controls: raw.controls.map((control) =>
          control.inputType.toLowerCase() === "password"
            ? { ...control, value: "" }
            : control,
        ),
      };
    },
    async reloadApplicationPageBinding(
      _source,
      pageBindingKey,
      applicationUrl,
    ) {
      await rebindPreparedApplicationPage(pageBindingKey).catch(
        () => undefined,
      );
      let page = preparedApplicationPages.get(pageBindingKey);
      if (!page || page.isClosed()) {
        if (!applicationUrl || !isHttpUrlLike(applicationUrl))
          throw new Error("The application entry page is unavailable.");
        const context = await getContext();
        const release = usesEmbeddedBrowserHost
          ? await reserveEmbeddedApplicationTab(
              context,
              undefined,
              undefined,
              undefined,
              hostTabCount,
              hostWorkingTabCount,
              hostHasCapacity,
            )
          : () => undefined;
        try {
          page = await context.newPage();
          await ensurePrepareOnlyMutationGuard(page, false);
          allowPrepareOnlyRunNavigation(page, applicationUrl);
          const opened = page;
          await withNavigationLiveness(opened, () =>
            opened.goto(applicationUrl, {
              waitUntil: "domcontentloaded",
              timeout: 0,
            }),
          );
          bindPreparedApplicationPage(pageBindingKey, page);
          await options.onApplicationPageRestored?.(pageBindingKey, page);
          return;
        } catch (error) {
          preparedApplicationPages.delete(pageBindingKey);
          await page?.close({ runBeforeUnload: false }).catch(() => undefined);
          throw error;
        } finally {
          release();
        }
      }
      // Re-enter with GET; never replay a credential, challenge or application POST.
      allowPrepareOnlyRunNavigation(page, applicationUrl ?? page.url());
      const bound = page;
      await withNavigationLiveness(bound, () =>
        bound.goto(applicationUrl ?? bound.url(), {
          waitUntil: "domcontentloaded",
          timeout: 0,
        }),
      );
    },
    async armApplicationFormAction(_source, input) {
      await rebindPreparedApplicationPage(input.pageBindingKey);
      const page = selectPreparedApplicationPage(
        preparedApplicationPages,
        input.pageBindingKey,
      );
      await closePrepareOnlyAuthorizedFormActionWindow(page);
      const raw = await readRawApplyPage(page);
      const action = raw.actions.find(
        (candidate) => (candidate.ref ?? `a${candidate.index}`) === input.ref,
      );
      if (
        raw.url !== input.pageUrl ||
        !action ||
        !action.visible ||
        action.disabled ||
        action.label.trim() !== input.label ||
        action.formAction !== input.formAction ||
        action.formMethod?.toUpperCase() !== input.formMethod
      ) {
        throw new Error(
          "The exact observed form action changed before handoff.",
        );
      }
      await armPlaywrightApplicationFormAction(page, input.ref);
    },
    async closeApplicationFormAction(_source, pageBindingKey) {
      preparedPagesWithPerson.delete(pageBindingKey);
      await rebindPreparedApplicationPage(pageBindingKey);
      const page = preparedApplicationPages.get(pageBindingKey);
      if (!page || page.isClosed()) return;
      await closePrepareOnlyAuthorizedFormActionWindow(page);
      await closePrepareOnlyFinalActionWindow(page);
    },
    async handApplicationPageToPerson(_source, pageBindingKey) {
      await rebindPreparedApplicationPage(pageBindingKey);
      const live = preparedApplicationPages.get(pageBindingKey);
      if (
        (!live || live.isClosed()) &&
        options.browserHost?.applicationPageWithPerson?.(pageBindingKey)
      ) {
        const owned = await options.browserHost
          .ownedApplicationPage?.(pageBindingKey)
          .catch(() => null);
        if (owned && !owned.page) {
          preparedPagesWithPerson.add(pageBindingKey);
          return;
        }
      }
      const page = selectPreparedApplicationPage(
        preparedApplicationPages,
        pageBindingKey,
      );
      if (hasActiveAccountWindow(page))
        return { ok: false, error: ACCOUNT_WINDOW_OPEN_MESSAGE };
      const releasePageUse = usePage(page);
      try {
        await saveReviewedPreparedForm(pageBindingKey, page);
        await openPrepareOnlyFinalActionWindow(page, PERSON_HANDOFF_WINDOW_MS);
        preparedPagesWithPerson.add(pageBindingKey);
      } finally {
        releasePageUse();
      }
    },
    noteApplicationPageWithPerson(_source, pageBindingKey) {
      preparedPagesWithPerson.add(pageBindingKey);
    },
    persistNativePreparedForm(_source, pageBindingKey, input) {
      return persistNativePreparedForm(pageBindingKey, input);
    },
    async readApplicationPageWithPerson(_source, pageBindingKey, readOptions) {
      if (!preparedPagesWithPerson.has(pageBindingKey)) return null;
      const page = preparedApplicationPages.get(pageBindingKey);
      if (!page || page.isClosed()) return null;
      if (readOptions?.onlyIfSendPressed && !(await sendPressedOn(page)))
        return null;
      return readRawApplyPage(page);
    },
    releaseApplicationPageBinding: (_source, key) =>
      releaseApplicationPage(key),
    renameApplicationPageBinding: (_source, previousKey, nextKey) =>
      renameApplicationPageBinding(previousKey, nextKey),
    async transferApplicationPageBinding(_source, previousKey, nextKey) {
      await rebindPreparedApplicationPage(previousKey);
      const page = preparedApplicationPages.get(previousKey);
      if (!page || page.isClosed()) return false;
      if (previousKey === nextKey) return true;
      await closePrepareOnlyAuthorizedFormActionWindow(page);
      await closePrepareOnlyFinalActionWindow(page);
      await renameApplicationPageBinding(previousKey, nextKey);
      preparedPagesWithPerson.delete(previousKey);
      preparedPagesWithPerson.delete(nextKey);
      return true;
    },
    applyPageMechanics: applyPageMechanicsForSource,
    installApplyPrepareOnlyGuard: installApplyPrepareOnlyGuardForSource,
    executeExactlyOneFinalAction: executeExactlyOneFinalActionForSource,
    async withApplicationPageExecution(
      source,
      pageBindingKey,
      operation,
      signal,
    ) {
      void source;
      signal?.throwIfAborted();
      await rebindPreparedApplicationPage(pageBindingKey);
      const page = selectPreparedApplicationPage(
        preparedApplicationPages,
        pageBindingKey,
      );
      const releasePageUse = usePage(page);
      let lease: ApplicationPreparationLease | null = null;
      try {
        lease =
          takeExecutionHandoff(pageBindingKey) ??
          (await applicationPreparationScheduler.acquire(
            page.url(),
            signal,
            "continuation",
          ));
        while (true) {
          signal?.throwIfAborted();
          if (page.isClosed())
            throw new Error("The prepared application page was closed.");
          const currentUrl = page.url();
          await applicationSitePacing.waitForReady(page, lease, signal);
          if (applicationSiteKey(page.url()) === applicationSiteKey(currentUrl))
            break;
        }
        signal?.throwIfAborted();
        const result = await operation();
        // The final Ready check can tick approved declarations after the
        // preparer saved its checkpoint. Persist the actual reviewed form.
        await saveReviewedPreparedForm(pageBindingKey, page);
        return result;
      } finally {
        releasePageUse();
        lease?.release();
      }
    },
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
    executeEasyApply(
      source,
      input: ExecuteEasyApplyInput,
    ): Promise<ApplyExecutionResult> {
      const startedAt = new Date().toISOString();

      return Promise.resolve(
        buildUnsupportedApplyResult({
          job: input.job,
          startedAt,
          mode: "easy_apply",
        }),
      );
    },
    applicationSitePausedUntil(url: string): number | null {
      return applicationPreparationScheduler.pausedUntil(url);
    },
    executeApplicationFlow(
      source,
      input: ExecuteApplicationFlowInput,
      options,
    ): Promise<ApplyExecutionResult> {
      return (async () => {
        const requestedUrl =
          input.startingUrl ??
          input.job.applicationUrl ??
          input.job.canonicalUrl;
        if (input.applicationPageBindingKey)
          takeExecutionHandoff(input.applicationPageBindingKey)?.release();
        const queuedAt = Date.now();
        const preparationLease = await applicationPreparationScheduler.acquire(
          requestedUrl,
          options?.signal,
          "normal",
          input.onApplicationSiteKeyChange,
        );
        console.info(
          `[apply] timing application=${input.applicationPageBindingKey ?? "unbound"} stage=preparation_queue startedAt=${new Date(queuedAt).toISOString()} completedAt=${new Date().toISOString()} durationMs=${Date.now() - queuedAt}`,
        );
        let handedOff = false;
        let applicationPageForVisuals: Page | null = null;
        try {
          const executionStartedAtMs = Date.now();
          const startedAt = new Date(executionStartedAtMs).toISOString();
          const executionTimings: ApplyExecutionTiming[] = [];
          const recordExecutionTiming = (
            stage: ApplyExecutionStage,
            stageStartedAtMs: number,
          ): void => {
            const completedAtMs = Date.now();
            executionTimings.push({
              stage,
              startedAt: new Date(stageStartedAtMs).toISOString(),
              completedAt: new Date(completedAtMs).toISOString(),
              durationMs: Math.max(0, completedAtMs - stageStartedAtMs),
            });
          };
          // A continued run owns one exact prepared Page. Its live URL is more
          // authoritative than a persisted checkpoint URL: the form can move
          // from a listing through several wizard URLs before the checkpoint is
          // written. Requiring the binding also prevents restart recovery from
          // creating a fresh, empty same-URL form and calling it continuation.
          const hasStartAddress = isHttpUrlLike(input.startingUrl ?? "");
          const isContinuation = hasStartAddress && !input.reopenFromAddress;
          if (input.applicationPageBindingKey) {
            await rebindPreparedApplicationPage(
              input.applicationPageBindingKey,
            );
          }
          const retainedContinuationPage = input.applicationPageBindingKey
            ? isContinuation
              ? selectPreparedApplicationPage(
                  preparedApplicationPages,
                  input.applicationPageBindingKey,
                )
              : (preparedApplicationPages.get(
                  input.applicationPageBindingKey,
                ) ?? null)
            : null;
          if (retainedContinuationPage) {
            await closePrepareOnlyAuthorizedFormActionWindow(
              retainedContinuationPage,
            );
          }
          const targetUrl =
            (retainedContinuationPage &&
            isHttpUrlLike(retainedContinuationPage.url())
              ? retainedContinuationPage.url()
              : null) ??
            (hasStartAddress ? input.startingUrl : null) ??
            input.job.applicationUrl ??
            input.job.canonicalUrl;
          await preparationLease.moveTo(targetUrl);
          const resumeFilePath = input.resumeArtifact.filePath.trim();
          const approvedResumeFileExists = resumeFilePath
            ? await pathExists(resumeFilePath)
            : false;
          let executionResult: ApplyExecutionResult;
          let applicationPageOpened = false;

          if (
            input.resumeArtifact.jobId !== input.job.id ||
            !approvedResumeFileExists
          ) {
            const detail =
              "The production runtime refused to open the application because the approved application resume is missing or does not belong to this job.";
            executionResult = buildPreparationResult({
              executionInput: input,
              state: "failed",
              summary: "Approved resume export is missing",
              detail,
              questions: [],
              blocker: {
                code: "missing_resume",
                summary: "A current approved resume export is required.",
                detail,
                questionIds: [],
                sourceDebugEvidenceRefIds: [],
                url: isHttpUrlLike(targetUrl) ? targetUrl : null,
              },
              checkpoints: [],
              checkpointLabel: "Stopped before opening the application",
              checkpointDetail: detail,
              checkpointUrls: isHttpUrlLike(targetUrl) ? [targetUrl] : [],
              lastUrl: isHttpUrlLike(targetUrl) ? targetUrl : null,
              now: startedAt,
              nextActionLabel: "Export and approve the tailored resume",
            });
          } else if (!isHttpUrlLike(targetUrl)) {
            executionResult = buildUnsupportedApplyResult({
              job: input.job,
              startedAt,
              mode: input.mode,
              targetUrl: null,
            });
          } else {
            const browserPreparationStartedAtMs = Date.now();
            let formPreparationStartedAtMs: number | null = null;
            let workingPage: Page | null = null;
            let accountSession: ReturnType<
              typeof createPlaywrightApplyPageSession
            > | null = null;
            let workingPageOwnedByRun = false;
            let releaseReservedTab: (() => void) | null = null;
            let releaseWorkingPageUse: (() => void) | null = null;
            const closeWorkingPageOnAbort = () => {
              if (workingPage && workingPageOwnedByRun) {
                void accountSession?.closeAccountWindow();
                void closeTaskAuxiliaryTabs(workingPage, {
                  keepSendTab: false,
                }).catch(() => undefined);
                void workingPage.close().catch(() => undefined);
              }
            };
            options?.signal?.addEventListener(
              "abort",
              closeWorkingPageOnAbort,
              {
                once: true,
              },
            );
            try {
              let preNavigationRetries = 0;
              for (;;) {
                let runSentinel: ReturnType<
                  typeof createApplicationRunServiceWorkerSentinel
                > | null = null;
                try {
                  const context = await getContext(options?.signal);
                  const pagesBeforeRun = new Set(context.pages());
                  runSentinel = createApplicationRunServiceWorkerSentinel({
                    context,
                    targetUrl,
                  });
                  const boundPage =
                    retainedContinuationPage ??
                    (input.applicationPageBindingKey
                      ? (preparedApplicationPages.get(
                          input.applicationPageBindingKey,
                        ) ?? null)
                      : null);
                  const otherPreparedPages = [
                    ...preparedApplicationPages.entries(),
                  ]
                    .filter(
                      ([key, page]) =>
                        key !== input.applicationPageBindingKey &&
                        !page.isClosed(),
                    )
                    .map(([, page]) => page);
                  const boundPageMatchesTarget =
                    boundPage !== null &&
                    !boundPage.isClosed() &&
                    areExactHttpUrls(boundPage.url(), targetUrl);
                  // Take a free tab while holding the site. Only a full browser
                  // gives the site up, and that wait keeps no tab: the pages
                  // occupying the tabs may need the site to finish, and a
                  // preparation queued behind its site must not hold a working
                  // tab that searches and other sites could use.
                  while (
                    usesEmbeddedBrowserHost &&
                    !boundPageMatchesTarget &&
                    !(releaseReservedTab = takeEmbeddedApplicationTab(
                      context,
                      hostTabCount,
                      hostWorkingTabCount,
                      hostHasCapacity,
                    ))
                  )
                    await preparationLease.suspend(async () =>
                      (
                        await reserveEmbeddedApplicationTab(
                          context,
                          options?.signal,
                          // A blank tab may still be opening for another worker.
                          // The native host owns its actual startup placeholder.
                          undefined,
                          input.onWaitingForBrowserTab
                            ? () => {
                                void Promise.resolve(
                                  input.onWaitingForBrowserTab?.(),
                                ).catch(() => undefined);
                              }
                            : undefined,
                          hostTabCount,
                          hostWorkingTabCount,
                          hostHasCapacity,
                        )
                      )(),
                    );
                  const protectedPreparedPages = [
                    ...otherPreparedPages,
                    ...(boundPage && !boundPageMatchesTarget
                      ? [boundPage]
                      : []),
                    ...(await getProtectedApplicationPages(context)).filter(
                      (page) => page !== boundPage,
                    ),
                  ];
                  const exactTargetOwnedByAnotherPreparation =
                    !boundPageMatchesTarget &&
                    otherPreparedPages.some((page) =>
                      areExactHttpUrls(page.url(), targetUrl),
                    );
                  const prepared = await prepareAutomationPageForTarget(
                    context,
                    {
                      targetUrl,
                      requireExactTarget: true,
                      bringToFront: !usesEmbeddedBrowserHost,
                      closeOtherPages: false,
                      ...(usesEmbeddedBrowserHost && !boundPageMatchesTarget
                        ? { reuseExistingPage: false }
                        : {}),
                      ...(boundPageMatchesTarget
                        ? { preferredPage: boundPage }
                        : {}),
                      ...(protectedPreparedPages.length > 0
                        ? { protectedPages: protectedPreparedPages }
                        : {}),
                      ...(exactTargetOwnedByAnotherPreparation
                        ? { reuseExistingPage: false }
                        : {}),
                      ...(options?.signal ? { signal: options.signal } : {}),
                      onPageResolved: async (page) => {
                        applicationSitePacing.observe(page);
                        releaseReservedTab?.();
                        releaseReservedTab = null;
                        workingPage = page;
                        workingPageOwnedByRun = !pagesBeforeRun.has(page);
                        releaseWorkingPageUse?.();
                        releaseWorkingPageUse = usePage(page);
                        await options?.onAutomationPage?.(page);
                        runSentinel?.attachPage(page);
                        if (options?.signal?.aborted) {
                          closeWorkingPageOnAbort();
                        }
                      },
                      setBlockedState: (detail) => {
                        setSessionState(
                          source,
                          "blocked",
                          "Application navigation failed",
                          detail,
                        );
                      },
                    },
                  );
                  await applicationSitePacing.waitForReady(
                    prepared.page,
                    preparationLease,
                    options?.signal,
                  );
                  applicationPageForVisuals = prepared.page;
                  if (input.applicationPageBindingKey) {
                    bindPreparedApplicationPage(
                      input.applicationPageBindingKey,
                      prepared.page,
                    );
                  }
                  options?.signal?.throwIfAborted();

                  applicationPageOpened = true;
                  recordExecutionTiming(
                    "browser_preparation",
                    browserPreparationStartedAtMs,
                  );
                  setSessionState(
                    source,
                    "ready",
                    "Application page ready",
                    "The Job Finder browser is open at the current application checkpoint.",
                  );
                  formPreparationStartedAtMs = Date.now();
                  const applicationSession = guardApplicationPreparationSession(
                    (accountSession = createPlaywrightApplyPageSession({
                      page: prepared.page,
                      ...(options?.onAutomationPage
                        ? { onPage: options.onAutomationPage }
                        : {}),
                      sentinel: runSentinel,
                      ...(options?.signal ? { signal: options.signal } : {}),
                    })),
                    preparationLease,
                    () =>
                      applicationSitePacing.waitForReady(
                        prepared.page,
                        preparationLease,
                        options?.signal,
                      ),
                    options?.signal,
                  );
                  if (input.prepareTaskLocalCredentials) {
                    await input.prepareTaskLocalCredentials({
                      session: applicationSession,
                      ...(options?.signal ? { signal: options.signal } : {}),
                    });
                    options?.signal?.throwIfAborted();
                  }
                  executionResult = await withTraceScope(
                    { applicationKey: input.applicationPageBindingKey },
                    () =>
                      input.prepareApplicationForm({
                        session: applicationSession,
                        currentUrl: prepared.page.url(),
                        startedAt,
                        ...(options?.signal ? { signal: options.signal } : {}),
                      }),
                  );
                  await preparationLease.moveTo(prepared.page.url());
                  options?.signal?.throwIfAborted();
                  recordExecutionTiming(
                    "form_preparation",
                    formPreparationStartedAtMs,
                  );
                  break;
                } catch (attemptError) {
                  if (
                    !applicationPageOpened &&
                    !options?.signal?.aborted &&
                    preNavigationRetries < MAX_PRE_NAVIGATION_TARGET_RETRIES &&
                    isTransientPreNavigationTargetError(attemptError)
                  ) {
                    // Clean up the failed pre-navigation attempt, verify the
                    // browser host is still active (not paused/closing), settle
                    // briefly and retry before stranding the application.
                    releaseReservedTab?.();
                    releaseReservedTab = null;
                    (releaseWorkingPageUse as (() => void) | null)?.();
                    releaseWorkingPageUse = null;
                    const failedPage = workingPage as Page | null;
                    if (
                      workingPageOwnedByRun &&
                      failedPage &&
                      !failedPage.isClosed()
                    ) {
                      await failedPage.close().catch(() => undefined);
                    }
                    workingPage = null;
                    workingPageOwnedByRun = false;
                    await hostAssertAutomationSafe?.();
                    options?.signal?.throwIfAborted();
                    preNavigationRetries += 1;
                    await waitForPreNavigationSettle(
                      preNavigationTargetRetryDelayMs * preNavigationRetries,
                      options?.signal,
                    );
                    await hostAssertAutomationSafe?.();
                    options?.signal?.throwIfAborted();
                    continue;
                  }
                  throw attemptError;
                } finally {
                  runSentinel?.detach();
                }
              }
            } catch (error) {
              if (options?.signal?.aborted) {
                throw error;
              }
              if (!applicationPageOpened) {
                recordExecutionTiming(
                  "browser_preparation",
                  browserPreparationStartedAtMs,
                );
              } else if (formPreparationStartedAtMs !== null) {
                recordExecutionTiming(
                  "form_preparation",
                  formPreparationStartedAtMs,
                );
              }
              const errorDetail =
                error instanceof Error
                  ? error.message
                  : "The application page could not be inspected safely.";
              if (error instanceof ApplicationNavigationError) {
                // The employer page never opened, so this is a technical failure,
                // not a Needs-you step: report it failed with causal-free copy.
                // Raw transport detail stays in session diagnostics only.
                const unreachableDetail = `${error.userDetail}`;
                executionResult = buildPreparationResult({
                  executionInput: input,
                  state: "failed",
                  summary: error.userSummary,
                  detail: unreachableDetail,
                  questions: [],
                  blocker: {
                    code: "application_page_unreachable",
                    summary: `${error.userSummary}.`,
                    detail: unreachableDetail,
                    questionIds: [],
                    sourceDebugEvidenceRefIds: [],
                    url: isHttpUrlLike(targetUrl) ? targetUrl : null,
                  },
                  checkpoints: [],
                  checkpointLabel: "Failed before the application page opened",
                  checkpointDetail: unreachableDetail,
                  checkpointUrls: isHttpUrlLike(targetUrl) ? [targetUrl] : [],
                  lastUrl: isHttpUrlLike(targetUrl) ? targetUrl : null,
                  now: new Date().toISOString(),
                  nextActionLabel: "Retry preparation",
                });
              } else if (
                (workingPage as Page | null) === null &&
                /Close a browser tab before opening another/i.test(errorDetail)
              ) {
                // The embedded browser refused a new tab for this application,
                // so no page ever opened and there is nothing for the person
                // to look at: a failure to try again, not a Needs-you step.
                const summary = "The Job Finder browser has too many tabs open";
                const unopenedDetail =
                  "Job Finder could not open this application because its browser already has as many tabs as it allows. Nothing was sent. Close tabs you no longer need, then try again.";
                executionResult = buildPreparationResult({
                  executionInput: input,
                  state: "failed",
                  summary,
                  detail: unopenedDetail,
                  questions: [],
                  blocker: {
                    code: "application_page_unreachable",
                    summary: `${summary}.`,
                    detail: unopenedDetail,
                    questionIds: [],
                    sourceDebugEvidenceRefIds: [],
                    url: isHttpUrlLike(targetUrl) ? targetUrl : null,
                  },
                  checkpoints: [],
                  checkpointLabel: "Failed before the application page opened",
                  checkpointDetail: unopenedDetail,
                  checkpointUrls: isHttpUrlLike(targetUrl) ? [targetUrl] : [],
                  lastUrl: isHttpUrlLike(targetUrl) ? targetUrl : null,
                  now: new Date().toISOString(),
                  nextActionLabel: "Retry preparation",
                });
              } else if (
                !applicationPageOpened &&
                isTransientPreNavigationTargetError(error)
              ) {
                // Browser target closed before the application page opened:
                // this is a technical failure to retry, not a Needs-you step.
                const summary = "The browser tab closed before the page opened";
                const unopenedDetail = `Job Finder could not open this application because the browser tab closed during preparation (${errorDetail}). Nothing was sent. Try again.`;
                executionResult = buildPreparationResult({
                  executionInput: input,
                  state: "failed",
                  summary,
                  detail: unopenedDetail,
                  questions: [],
                  blocker: {
                    code: "application_page_unreachable",
                    summary: `${summary}.`,
                    detail: unopenedDetail,
                    questionIds: [],
                    sourceDebugEvidenceRefIds: [],
                    url: isHttpUrlLike(targetUrl) ? targetUrl : null,
                  },
                  checkpoints: [],
                  checkpointLabel: "Failed before the application page opened",
                  checkpointDetail: unopenedDetail,
                  checkpointUrls: isHttpUrlLike(targetUrl) ? [targetUrl] : [],
                  lastUrl: isHttpUrlLike(targetUrl) ? targetUrl : null,
                  now: new Date().toISOString(),
                  nextActionLabel: "Retry preparation",
                });
              } else {
                const detail = `The runtime stopped without submitting after browser preparation failed: ${errorDetail}`;
                executionResult = buildPreparationResult({
                  executionInput: input,
                  summary: "Application preparation stopped safely",
                  detail,
                  questions: [],
                  blocker: {
                    code: "requires_manual_review",
                    summary: "The live application page needs manual review.",
                    detail,
                    questionIds: [],
                    sourceDebugEvidenceRefIds: [],
                    url: targetUrl,
                  },
                  checkpoints: [],
                  checkpointLabel: "Stopped after a safe browser failure",
                  checkpointDetail: detail,
                  checkpointUrls: [targetUrl],
                  lastUrl: targetUrl,
                  now: new Date().toISOString(),
                  nextActionLabel: "Inspect the application page manually",
                });
              }
            } finally {
              releaseReservedTab?.();
              (releaseWorkingPageUse as (() => void) | null)?.();
              options?.signal?.removeEventListener(
                "abort",
                closeWorkingPageOnAbort,
              );
              const pageToClose = workingPage as Page | null;
              if (
                (options?.signal?.aborted || !applicationPageOpened) &&
                workingPageOwnedByRun &&
                pageToClose &&
                !pageToClose.isClosed()
              ) {
                await pageToClose.close().catch(() => undefined);
              }
            }
          }

          const visualDiagnosticsStartedAtMs = Date.now();
          const visualDiagnostics = applicationPageOpened
            ? await buildApplyVisualDiagnostics({
                job: input.job,
                mode: input.mode,
                targetUrl: executionResult.replay.lastUrl ?? targetUrl,
                ...(input.captureVisualSnapshot
                  ? {
                      captureVisualSnapshot: (
                        request: BrowserVisualSnapshotRequest,
                      ) =>
                        applicationPageForVisuals
                          ? captureVisualSnapshotForPage(
                              applicationPageForVisuals,
                              request,
                            )
                          : input.captureVisualSnapshot!(request),
                    }
                  : {}),
                ...(input.analyzeVisualSnapshot
                  ? { analyzeVisualSnapshot: input.analyzeVisualSnapshot }
                  : {}),
              })
            : {
                visualEvidence: [],
                visualObservationSets: [],
                visualCheckpoints: [],
              };
          if (applicationPageOpened) {
            recordExecutionTiming(
              "visual_diagnostics",
              visualDiagnosticsStartedAtMs,
            );
          }
          recordExecutionTiming("total", executionStartedAtMs);
          const lastCheckpointIndex = executionResult.checkpoints.length - 1;

          const liveReclaimCheck = createLiveReclaimCheck(
            input.canReclaimWaitingPage,
            executionResult,
          );
          // Uncertain sends live in the ledger and are covered by the live
          // caller check. Execution outcomes here are application stages.
          const safeForWaitingRecovery = executionResult.outcome !== "submitted";
          // A question-only pause can keep a native form just like Ready.
          // Never reconstruct a login, site challenge or post-send handoff.
          const waitingForAnswer =
            executionResult.state === "paused" &&
            executionResult.outcome === null &&
            executionResult.submittedAt === null &&
            input.restorableByRefill === true &&
            (executionResult.blocker === null ||
              executionResult.blocker.code === "missing_candidate_answer");

          if (
            input.applicationPageBindingKey &&
            (executionResult.state === "ready" || (waitingForAnswer && preparedFormStore)) &&
            safeForWaitingRecovery &&
            preparedApplicationPages.has(input.applicationPageBindingKey)
          ) {
            const resumeArtifact = input.resumeArtifact;
            const attachments = input.applicationAttachments ?? [];
            const available: PreparedFormAttachment[] = [
              ...(resumeArtifact.sha256 &&
              (resumeArtifact.exportArtifactId ||
                resumeArtifact.sourceDocumentId)
                ? [
                    {
                      kind: resumeArtifact.exportArtifactId
                        ? ("resume_export" as const)
                        : ("resume_source" as const),
                      id: (resumeArtifact.exportArtifactId ??
                        resumeArtifact.sourceDocumentId)!,
                      name: resumeArtifact.fileName,
                      sha256: resumeArtifact.sha256.toLowerCase(),
                    },
                  ]
                : []),
              ...attachments.map((file) => ({
                kind: "candidate_asset" as const,
                id: file.assetId,
                name: file.fileName,
                sha256: file.sha256.toLowerCase(),
              })),
            ];
            formRecovery.set(input.applicationPageBindingKey, {
              files: [
                {
                  name: resumeArtifact.fileName,
                  ...(resumeArtifact.sha256
                    ? { sha256: resumeArtifact.sha256.toLowerCase() }
                    : {}),
                  load: createResumeByteLoader(resumeArtifact),
                },
                ...attachments.map((file) => ({
                  name: file.fileName,
                  sha256: file.sha256.toLowerCase(),
                  load: file.loadVerifiedBytes,
                })),
              ],
              attachments: available,
              guard: (page) => ensurePrepareOnlyMutationGuard(page, false),
              ...(liveReclaimCheck ? { canReclaim: liveReclaimCheck } : {}),
            });
            recoveryUnavailable.delete(input.applicationPageBindingKey);
            if (preparedFormStore) {
              const key = input.applicationPageBindingKey;
              const page = preparedApplicationPages.get(key)!;
              let snapshot = await capturePreparedForm(page).catch(() => null);
              let reason: PreparedApplicationForm["reason"] = snapshot
                ? null
                : "unsupported_form";
              const descriptors = snapshot
                ? describePreparedFormAttachments(snapshot, available)
                : null;
              if (snapshot && !descriptors) {
                snapshot = null;
                reason = "attachment_unavailable";
              }
              const saved: PreparedApplicationForm = {
                id: key,
                label: [
                  input.job.location,
                  input.job.title.slice(0, 120),
                  input.job.company.slice(0, 80),
                ]
                  .filter(Boolean)
                  .join(" · ")
                  .slice(0, 280),
                savedAt: new Date().toISOString(),
                snapshot,
                attachments: snapshot ? (descriptors ?? []) : [],
                reason,
              };
              await preparedFormStore.save(saved);
              formRecovery.get(key)!.saved = saved;
            }
          }

          // A Ready or Needs-you form the caller can refill may have its page
          // closed to save memory only when no send outcome or live blocker is
          // active and the live caller check confirms durable recoverable state.
          if (
            input.applicationPageBindingKey &&
            input.restorableByRefill === true &&
            safeForWaitingRecovery &&
            (executionResult.state === "ready" ||
              executionResult.state === "paused") &&
            preparedApplicationPages.has(input.applicationPageBindingKey)
          ) {
            const recovery = formRecovery.get(input.applicationPageBindingKey);
            if (recovery) {
              recovery.refillable = true;
              if (waitingForAnswer && !recovery.saved?.snapshot)
                recovery.refillOnly = true;
              if (liveReclaimCheck) recovery.canReclaim = liveReclaimCheck;
            } else {
              formRecovery.set(input.applicationPageBindingKey, {
                files: [],
                attachments: [],
                guard: (page) => ensurePrepareOnlyMutationGuard(page, false),
                refillable: true,
                ...(executionResult.state === "paused"
                  ? { refillOnly: true }
                  : {}),
                ...(liveReclaimCheck ? { canReclaim: liveReclaimCheck } : {}),
              });
            }
          }

          let retainFailedPage = false;
          if (
            executionResult.state === "failed" &&
            executionResult.submittedAt === null &&
            executionResult.outcome === null &&
            !options?.signal?.aborted &&
            applicationPageOpened &&
            input.applicationPageBindingKey &&
            preparedApplicationPages.has(input.applicationPageBindingKey)
          ) {
            try {
              retainFailedPage =
                input.shouldRetainFailedApplicationPage?.(executionResult) ===
                true;
            } catch {
              // An unavailable retention check keeps terminal cleanup intact.
            }
          }
          if (
            executionResult.state === "submitted" ||
            executionResult.state === "cancelled" ||
            (executionResult.state === "failed" && !retainFailedPage) ||
            executionResult.state === "unsupported"
          ) {
            if (input.applicationPageBindingKey)
              await releaseApplicationPage(input.applicationPageBindingKey);
            else if (
              applicationPageForVisuals &&
              !applicationPageForVisuals.isClosed()
            ) {
              await closeTaskAuxiliaryTabs(applicationPageForVisuals, {
                keepSendTab: false,
              }).catch(() => undefined);
              await applicationPageForVisuals.close().catch(() => undefined);
            }
          } else if (
            applicationPageForVisuals &&
            !applicationPageForVisuals.isClosed()
          ) {
            // Settled or paused application tabs keep only the main form tab
            // (and an active send tab if any); close leftover auxiliary tabs
            // such as verification mailbox tabs so they cannot leak renderers
            // or block waiting-form reclamation.
            await closeTaskAuxiliaryTabs(applicationPageForVisuals, {
              keepSendTab: true,
            }).catch(() => undefined);
          }
          const result = ApplyExecutionResultSchema.parse({
            ...executionResult,
            checkpoints: executionResult.checkpoints.map((checkpoint, index) =>
              index === lastCheckpointIndex
                ? {
                    ...checkpoint,
                    visualEvidence: visualDiagnostics.visualEvidence,
                  }
                : checkpoint,
            ),
            visualEvidence: visualDiagnostics.visualEvidence,
            visualObservationSets: visualDiagnostics.visualObservationSets,
            visualCheckpoints: visualDiagnostics.visualCheckpoints,
            executionTimings,
          });
          if (
            result.state === "ready" &&
            input.submitAuthorized &&
            input.applicationPageBindingKey
          ) {
            handedOff = true;
            handoffExecution(
              input.applicationPageBindingKey,
              preparationLease,
              options?.signal,
            );
          }
          return result;
        } finally {
          if (
            !handedOff &&
            applicationPageForVisuals &&
            !applicationPageForVisuals.isClosed()
          ) {
            await closeTaskAuxiliaryTabs(applicationPageForVisuals, {
              keepSendTab: true,
            }).catch(() => undefined);
          }
          if (!handedOff) preparationLease.release();
        }
      })();
    },
    async captureVisualSnapshot(source, request: BrowserVisualSnapshotRequest) {
      return captureVisualSnapshotForSource(source, request);
    },
    async runAgentDiscovery(
      source: JobSource,
      agentOptions: AgentDiscoveryOptions,
    ): Promise<DiscoveryRunResult> {
      const startedAt = new Date().toISOString();
      const aiClient = agentOptions.aiClient ?? runtimeAiClient;

      if (!jobExtractor) {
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
        searchResultCache,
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
        if (usesEmbeddedBrowserHost) {
          const context = await getContext(agentOptions.signal);
          releaseReservedTab = await reserveEmbeddedApplicationTab(
            context,
            agentOptions.signal,
            undefined,
            () => agentOptions.onWaitingForBrowserTab?.(),
            hostTabCount,
            hostWorkingTabCount,
            hostHasCapacity,
            // Five application preparations and a popup must still fit while
            // a ten-source search runs. Hosts without native capacity keep
            // their existing conservative admission limit.
            6,
          );
        }
        page = await getAgentRunPage(
          source,
          agentOptions,
          async (resolvedPage) => {
            releaseReservedTab?.();
            releaseReservedTab = null;
            page = resolvedPage;
            releaseDiscoveryPageUse?.();
            releaseDiscoveryPageUse = usePage(resolvedPage);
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
          resultCache: searchResultCache,
          hands: createApplyPageHands(
            createSitePageMechanics(
              createPlaywrightApplyPageMechanics(page, agentOptions.signal),
              agentOptions,
            ),
          ),
          page,
          config: agentConfig,
          llmClient: createAgentChatWithToolsBridge(chatWithTools),
          jobExtractor: createJobPageExtractorBridge(jobExtractor),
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
