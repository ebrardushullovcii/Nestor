import type { Browser, Page } from "playwright";
import type { JobPosting } from "@nestor/contracts";
import type { JobFinderAiClient } from "@nestor/ai-providers";
import type { PreparedApplicationFormStore } from "../shared/runtime-types";
import type { TracePageCapture } from "../page/page-trace/trace-bindings";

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
