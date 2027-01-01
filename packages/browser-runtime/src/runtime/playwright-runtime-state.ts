import type { ChildProcess } from "node:child_process";
import { join } from "node:path";
import type { Browser, Page } from "playwright";
import {
  BrowserSessionStateSchema,
  type ApplicationPageState,
  type PreparedApplicationForm,
  type PreparedFormAttachment,
  type BrowserSessionState,
} from "@nestor/contracts";
import { createSearchResultCache } from "./discovery/browser-agent";
import type { PreparedFormSnapshot } from "../prepared-form/prepared-form-recovery";
import {
  applicationPreparationConcurrency,
  createApplicationPreparationScheduler,
  type ApplicationPreparationLease,
} from "../pacing/application-preparation-scheduler";
import { createApplicationSitePacing } from "../pacing/application-site-pacing";
import type { BrowserAgentRuntimeOptions } from "./runtime-options";
import type { RecoveryFile } from "../prepared-form/restore-form";

/** What is needed to open one prepared form again after its page closed. */
interface FormRecovery {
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

/** The browser this runtime started or joined. */
interface BrowserConnection {
  activeDebugPort: number;
  browserPromise: Promise<Browser> | null;
  connectionController: AbortController | null;
  launchedChromeProcess: ChildProcess | null;
  ownsChromeProcess: boolean;
  activeHostBrowser: Browser | null;
  currentSessionState: BrowserSessionState;
}

function createBrowserConnection(
  options: BrowserAgentRuntimeOptions,
): BrowserConnection {
  return {
    activeDebugPort: options.debugPort ?? 9333,
    browserPromise: null,
    connectionController: null,
    launchedChromeProcess: null,
    ownsChromeProcess: false,
    activeHostBrowser: null,
    currentSessionState: BrowserSessionStateSchema.parse({
      source: "target_site",
      status: "unknown",
      driver: options.browserHost
        ? "embedded_browser_agent"
        : "chrome_profile_agent",
      label: "Browser profile not started",
      detail:
        "Open the dedicated browser profile when you want the agent to reuse a warm or authenticated browser context.",
      lastCheckedAt: new Date().toISOString(),
    }),
  };
}

/** The prepared forms, and the pages they are open on. */
function createPreparedForms() {
  return {
    // A person can prepare several Ask-before-sending forms or open unrelated
    // tabs. Keep every final action bound to its exact preparation identity.
    preparedApplicationPages: new Map<string, Page>(),
    // Bridge preparation to its already-ready continuation without giving the
    // site to a new form between them. Abandonment/Stop cannot retain a lease.
    executionHandoffs: new Map<
      string,
      { lease: ApplicationPreparationLease; detach: () => void }
    >(),
    // Pages a run is working in right now. A host may share one browser
    // between runs (the desktop app searches several sources and fills an
    // application at once); a run must never reuse, navigate or close a page
    // another run is using.
    pagesInUse: new Map<Page, number>(),
    markedPreparedApplicationKeys: new Set<string>(),
    // Prepared pages the person was handed to finish themselves, until the
    // next continuation or send locks them again.
    preparedPagesWithPerson: new Set<string>(),
    formRecovery: new Map<string, FormRecovery>(),
    recoveryUnavailable: new Set<string>(),
    recoveringForms: new Map<string, Promise<void>>(),
    hibernatingForms: new Set<string>(),
    formSaveChains: new Map<string, Promise<void>>(),
  };
}

/** What the browser host (the desktop app) can tell about its tabs. */
function readHostFacts(options: BrowserAgentRuntimeOptions) {
  const host = options.browserHost;
  return {
    usesEmbeddedBrowserHost: Boolean(host),
    hostTabCount: host?.openTabCount?.bind(host),
    hostWorkingTabCount: host?.workingTabCount?.bind(host),
    hostHasCapacity: host?.hasAutomationTabCapacity?.bind(host),
    hostAssertAutomationSafe: host?.assertAutomationSafe?.bind(host),
    watchedHostBrowsers: new WeakSet<Browser>(),
  };
}

/** What one browser runtime keeps: its connection, the pages in use and the forms prepared for sending. */
export function createRuntimeState(options: BrowserAgentRuntimeOptions) {
  const envConcurrency = process.env.NESTOR_APPLICATION_PREPARATION_CONCURRENCY;
  const applicationPreparationScheduler = createApplicationPreparationScheduler(
    envConcurrency === undefined && options.applicationConcurrency
      ? options.applicationConcurrency
      : applicationPreparationConcurrency(envConcurrency),
  );
  return {
    ...createBrowserConnection(options),
    ...createPreparedForms(),
    ...readHostFacts(options),
    options,
    searchResultCache: createSearchResultCache(),
    debugPort: options.debugPort ?? 9333,
    jobExtractor: options.jobExtractor,
    runtimeAiClient: options.aiClient ?? null,
    applicationPreparationScheduler,
    applicationSitePacing: createApplicationSitePacing(
      applicationPreparationScheduler,
    ),
    preNavigationTargetRetryDelayMs:
      options.preNavigationTargetRetryDelayMs ?? 250,
    preparedFormStore: options.preparedFormStore,
    windowBoundsPath: join(
      options.userDataDir,
      "nestor-browser-window-bounds.json",
    ),
  };
}

export type RuntimeState = ReturnType<typeof createRuntimeState>;

export function pagesInUseByOtherRuns(runtime: RuntimeState): Page[] {
  return [...runtime.pagesInUse.keys()].filter((page) => !page.isClosed());
}

export function getLivePreparedApplicationPages(runtime: RuntimeState): Page[] {
  return [
    ...new Set(
      [...runtime.preparedApplicationPages.values()].filter(
        (page) => !page.isClosed(),
      ),
    ),
  ];
}
