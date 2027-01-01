import {
  withVerificationPrivacy,
  redactVerificationData,
} from "@nestor/core/run-trace";
import { intendedAccountEmail } from "@nestor/contracts";
import {
  withConversationKey,
  withReasoningTask,
  type LLMClient,
} from "../agent/contracts";
import type { ApplyPageHands } from "../apply/types";
import { withBrowserPermissions } from "../browser-permission-policy";
import type { AgentResult } from "../types";
import { readCachedSearchResult } from "./site-search/search-result-cache";
import {
  type JobSearchAgentInput,
  type FirstListings,
  SearchRun,
} from "./site-search/search-run";
import { keep, emit } from "./site-search/run-records";
import { readFirstPage } from "./site-search/first-page";
import {
  createSearchTools,
  createCatalogTools,
} from "./site-search/search-tools";
import {
  openingMessages,
  readLandingPage,
  runSearchConversation,
  closeSearch,
} from "./site-search/conversation";

export { summarizeObservedPageDates } from "./shared/observed-dates";

export async function runJobSearchAgent(
  input: JobSearchAgentInput,
): Promise<AgentResult> {
  return withVerificationPrivacy(async () => {
    try {
      return redactVerificationData(await runJobSearchAgentPrivate(input));
    } finally {
      await input.hands.closeAuxiliaryTabs?.();
    }
  });
}

async function runJobSearchAgentPrivate(
  input: JobSearchAgentInput,
): Promise<AgentResult> {
  const config = input.config;
  const hands = withBrowserPermissions(input.hands, {
    ...config,
    readIntendedAccountEmail:
      config.readIntendedAccountEmail ??
      (() => intendedAccountEmail(config.userProfile)),
  });
  const now = input.now ?? (() => new Date());
  const isSourceCheck = Boolean(config.promptContext.taskPacket);
  const siteLabel = config.promptContext.siteLabel;
  // Search and source-check turns are short navigation decisions. Each
  // site's run is one conversation: concurrent sites sharing one gateway
  // session lost their cached prefixes to each other (R8: a third of search
  // turns read nothing from the cache while other sites were in flight).
  // Browser listing reads run sequentially per site; keying them per site
  // rather than per posting URL lets each listing reuse the cached system,
  // tool, mailbox and site-instruction prefix on turn 1.
  const listingSiteKey = (() => {
    const label = siteLabel.trim();
    if (label) return label;
    try {
      return new URL(
        config.requestedListing?.url ?? config.startingUrls[0] ?? "",
      ).hostname.toLowerCase();
    } catch {
      return "unknown-site";
    }
  })();
  // Browser listing reads run sequentially per site during discovery, so keying
  // ordinary reads per site lets consecutive listings reuse the opening prefix.
  // Pre-writer eligibility verifications run concurrently across multiple jobs
  // from the same board, so each verification gets its own conversation key to
  // avoid evicting sibling transcripts from the provider's prompt cache.
  const llmClient = withConversationKey(
    withReasoningTask(input.llmClient, "search"),
    config.requestedListing
      ? config.requestedListing.verifyEligibility
        ? `search:verify:${config.source}:${listingSiteKey}:${config.requestedListing.url}`
        : `search:listing:${config.source}:${listingSiteKey}`
      : `search:${config.source}:${config.startingUrls[0] ?? siteLabel}`,
  );

  input.signal?.throwIfAborted();
  const reused = await readCachedSearchResult(input.resultCache, config);
  if (reused) {
    input.onProgress?.({
      currentUrl: config.startingUrls[0] ?? "about:blank",
      jobsFound: reused.jobs.length,
      stepCount: 0,
      currentAction: "finish",
      message:
        "This source has not changed; reused the previous search results.",
      targetId: null,
      adapterKind: config.source,
    });
    return {
      ...reused,
      steps: 0,
      phaseCompletionReason:
        "This source has not changed; reused the previous search results.",
    };
  }
  const answer = await readFirstPage(input, {
    config,
    isSourceCheck,
    now,
    llmClient,
    siteLabel,
    hands,
  });
  if (answer.stop) return answer.stop;
  const { mechanicallyCollected, pendingMechanical, collectionNotes } = answer;
  const { renderedPages, remainingWork } = answer;
  return searchSite(input, hands, now, llmClient, {
    jobs: mechanicallyCollected,
    pendingKeys: pendingMechanical,
    notes: collectionNotes,
    renderedPages,
    remainingWork,
  });
}

async function searchSite(
  input: JobSearchAgentInput,
  hands: ApplyPageHands,
  now: () => Date,
  llmClient: LLMClient,
  first: FirstListings,
): Promise<AgentResult> {
  const run = new SearchRun(input, hands, now, llmClient, first);

  for (const job of [
    ...(run.config.resumeCheckpoint?.collectedJobs ?? []),
    ...run.first.jobs,
  ]) {
    keep(run, job);
  }
  for (const url of run.config.resumeCheckpoint?.visitedUrls ?? []) {
    if (!run.pageTools.state.visitedUrls.includes(url))
      run.pageTools.state.visitedUrls.push(url);
  }
  const { sourceCatalog, catalogTools } = await createCatalogTools(run);
  const { messages, stableLeadBreakpoints } = await openingMessages(
    run,
    sourceCatalog,
  );
  const answer = await readLandingPage(run, messages);
  if (answer) return answer;

  emit(
    run,
    "thinking",
    run.isSourceCheck
      ? `Checking ${run.siteLabel}.`
      : `Searching ${run.siteLabel}.`,
  );

  const tools = createSearchTools(run, catalogTools);
  const loop = await runSearchConversation(run, {
    messages,
    stableLeadBreakpoints,
    tools,
  });
  return await closeSearch(run, loop);
}
