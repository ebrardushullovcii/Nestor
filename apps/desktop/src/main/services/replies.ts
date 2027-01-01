import { net } from "electron";
import type { CheckRepliesResult, ReplyCheckState } from "@nestor/contracts";
import { isVerificationMailboxUrl } from "@nestor/core/run-trace";
import { createTrackerStore } from "@nestor/db/job-store";
import {
  createReplyCheckService,
  type CheckRepliesOptions,
  type ReplyCheckService,
  type ReplyCheckServiceDeps,
} from "@nestor/job-finder/replies";

import type { EmbeddedBrowser } from "./browser/embedded-browser";
import { getJobStore } from "./job-store";
import { registerServiceStopper } from "./service-stoppers";

let service: ReplyCheckService | null = null;

/**
 * Any open webmail tab (Gmail, Outlook, Yahoo, Proton, a work webmail…), the
 * active one first. Without one, the reply check reopens the mailbox that last
 * worked or the webmail for the person's intended address.
 */
function openMailboxTabUrl(embeddedBrowser?: EmbeddedBrowser): string | null {
  if (!embeddedBrowser) return null;
  try {
    const state = embeddedBrowser.getState();
    const mailboxTabs = state.tabs.filter(
      (tab) => tab.url && isVerificationMailboxUrl(tab.url),
    );
    const match =
      mailboxTabs.find((tab) => tab.id === state.activeTabId) ?? mailboxTabs[0];
    return match?.url ?? null;
  } catch {
    return null;
  }
}

export function startReplyCheckService(
  deps: Pick<
    ReplyCheckServiceDeps,
    | "repository"
    | "browser"
    | "aiClient"
    | "waitForBrowserReady"
    | "onExplicitUserStart"
  > & {
    embeddedBrowser?: EmbeddedBrowser;
    testMailboxUrl?: string | null;
  },
): ReplyCheckService {
  service?.shutdown();
  service = createReplyCheckService({
    store: getJobStore(),
    repository: deps.repository,
    browser: deps.browser,
    aiClient: deps.aiClient,
    connectivity: { isOnline: () => net.isOnline() },
    resolveMailboxUrl: () =>
      deps.testMailboxUrl ?? openMailboxTabUrl(deps.embeddedBrowser),
    ...(deps.waitForBrowserReady
      ? { waitForBrowserReady: deps.waitForBrowserReady }
      : {}),
    ...(deps.onExplicitUserStart
      ? { onExplicitUserStart: deps.onExplicitUserStart }
      : {}),
  });
  registerServiceStopper(stopReplyCheckService);
  return service;
}

/**
 * Callable main-process entry point for running an end-to-end reply check.
 * Used by the Applications/Home "Check replies" action, Assistant `check_replies`,
 * and any future scheduler (pass `{ trigger: "scheduled" }`).
 */
export async function checkApplicationReplies(
  options?: CheckRepliesOptions,
): Promise<CheckRepliesResult> {
  if (!service) {
    const { startJobFinderRuntime } = await import("./job-finder/startup/runtime");
    const runtime = await startJobFinderRuntime();
    return runtime.replyChecks.checkReplies(options);
  }
  return service.checkReplies(options);
}

/** Reads current live or last persisted reply-check state without starting background work. */
export function getReplyCheckStatus(): ReplyCheckState {
  if (service) return service.getStatus();
  const saved = createTrackerStore(getJobStore()).replyCheckStatus();
  return saved.status === "running" ? { ...saved, status: "idle" } : saved;
}

export function stopReplyCheckService(): void {
  service?.shutdown();
  service = null;
}
