import type { ReplyCheckState } from "@nestor/contracts";
import type { createTrackerStore } from "@nestor/db/job-store";
import type { JobFinderAiClient } from "@nestor/ai-providers";
import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import type { JobFinderRepository } from "@nestor/db";
import type { JobStore } from "@nestor/db/job-store";

export interface CheckRepliesOptions {
  /** Who invoked this check: user/assistant ("manual") or the scheduler ("scheduled"). */
  trigger?: "manual" | "scheduled";
  /** Optional subset of tracked job IDs; omit to inspect all eligible sent applications. */
  jobIds?: readonly number[];
  /** Optional explicit mailbox URL (e.g. a local replica mailbox or specific signed-in account). */
  mailboxUrl?: string | null;
  /** Optional abort signal for cancellation. */
  signal?: AbortSignal;
}

export interface ReplyCheckServiceDeps {
  store: JobStore;
  repository: Pick<JobFinderRepository, "getProfile">;
  browser: Pick<BrowserSessionRuntime, "withTaskPage">;
  aiClient: Pick<JobFinderAiClient, "chatWithTools" | "getStatus">;
  /**
   * An open webmail tab to start from, if any. Without one the check reopens
   * the mailbox that last worked, else the webmail for the intended address.
   */
  resolveMailboxUrl?: () => string | null | Promise<string | null>;
  connectivity?: { isOnline(): boolean };
  waitForBrowserReady?: () => Promise<void>;
  onExplicitUserStart?: () => void;
  now?: () => number;
}

export interface ReplyCheckExecution {
  deps: ReplyCheckServiceDeps;
  tracker: ReturnType<typeof createTrackerStore>;
  now: () => number;
  persistState: (state: ReplyCheckState) => ReplyCheckState;
  lifecycle: { closing: boolean };
}
