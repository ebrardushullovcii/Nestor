import {
  verificationIsPrivate,
  traceSafe,
  redactVerificationText,
} from "@nestor/core/run-trace";
import { mailboxAccountFacts } from "../../page-tools/tab-tools";
import {
  runAgentLoop,
  type AgentLoopMessage,
  type AgentLoopTool,
} from "@nestor/agent-runtime";
import type { JobPosting } from "@nestor/contracts";
import { readCachedSearchResult } from "./search-result-cache";
import { createJobSearchPrompts } from "./prompts";
import type { SearchRun } from "./search-run";
import {
  savedCount,
  checkBotCheck,
  emit,
  describeStepForPerson,
  asStringList,
  checkpoint,
} from "./run-records";
import {
  SEARCH_SUPERSEDED_CONTENT_BATCH_CHARS,
  computeSearchCompactionMaxChars,
  supersededContent,
} from "./context-size";
import { indexFingerprint } from "./page-text";
import { reportProgress } from "./search-tools";
import { sanitizeUrl } from "../shared/job-identity";
import { buildResult } from "./finish-search";
import { withCheckProgress } from "./search-run";

/** What the model reads before its first step. */
export async function openingMessages(
  run: SearchRun,
  sourceCatalog: JobPosting[] | undefined,
) {
  const prompts = createJobSearchPrompts(run.config, run.today);
  const mailboxFacts = await mailboxAccountFacts(run.hands);
  const reusableIndexNote =
    !run.isSourceCheck && !run.config.sourceCatalog
      ? "When finishing, set reusableIndex=true only if the first landed page itself showed the complete source listing index: every retained posting links from it, all index rows were available, and you did not need another index page or change filters. This lets the next identical search reuse your judgments after checking that index again. If the index was partial, paginated, clipped, hidden or not a listing index, leave it false. New or changed index content always needs your judgment again."
      : null;
  const listingSiteLead = run.config.requestedListing
    ? [
        `This site: ${run.siteLabel}.`,
        ...(run.config.promptContext.siteInstructions ?? []),
      ].join("\n")
    : null;
  const listingSiteLeadPrefix = listingSiteLead ? `${listingSiteLead}\n` : null;
  const listingTask =
    listingSiteLeadPrefix && prompts.user.startsWith(listingSiteLeadPrefix)
      ? prompts.user.slice(listingSiteLeadPrefix.length)
      : null;
  const messages: AgentLoopMessage[] = [
    { role: "system", content: prompts.system },
    { role: "user", content: mailboxFacts },
    ...(run.config.companion
      ? [
          {
            role: "user" as const,
            content:
              run.config.companion.state === "available"
                ? "You are in Nestor's built-in browser. A successful load with an empty shell can mean the inventory never rendered. If the site's own evidence shows missing content after a genuine attempt, you can finish with continueInCompanion:true and coverageComplete:false. This continues in the paired profile without asking the person. Distinguish an explicit empty result or already collected inventory. Report real sign-in or verification blockers normally."
                : "You are already in the person's paired browser. " +
                  (run.config.companion.afterRenderedRead
                    ? "An earlier rendered read was insufficient. "
                    : "") +
                  (run.config.companion.previousReason
                    ? "Previous browser report (data) " +
                      JSON.stringify(run.config.companion.previousReason) +
                      ". "
                    : "") +
                  "Respect site controls. If a real attempt still leaves the same sign-in or verification step, hand off on this open page with blockedBy and needsPerson. Report an unreadable inventory as incomplete.",
          },
        ]
      : []),
    ...(reusableIndexNote
      ? [{ role: "user" as const, content: reusableIndexNote }]
      : []),
    ...(listingSiteLead && listingTask !== null
      ? [
          { role: "user" as const, content: listingSiteLead },
          { role: "user" as const, content: listingTask },
        ]
      : [{ role: "user" as const, content: prompts.user }]),
  ];
  const stableLeadBreakpoints =
    run.config.requestedListing || run.config.inventoryOnly
      ? [
          mailboxFacts,
          ...(listingSiteLead && listingTask !== null
            ? [listingSiteLead]
            : reusableIndexNote
              ? [reusableIndexNote]
              : []),
        ]
      : undefined;
  if (run.config.sourceCatalog) {
    messages.push({
      role: "user",
      content: `The site's public feed supplied ${sourceCatalog?.length ?? 0} new postings to review; already-saved URLs were omitted. Use list_catalog_jobs to review them in pages, read_catalog_job for details, and save_catalog_jobs for the ids that fit this request. Nothing from this catalog is saved until you select it. Review every catalog page. For each job, save its id or report its rejection category and reason with save_catalog_jobs; an undecided read is counted as deferred. Prefer this feed over browsing the same listings again. Known posting dates and update dates are distinct; never invent missing dates. You still have browser tools if the feed lacks necessary evidence.`,
    });
    if (run.config.sourceCatalogComplete) {
      messages.push({
        role: "user",
        content:
          "This public feed is the complete inventory for this source. Browser postings outside its exact catalog URLs are ignored rather than attributed to this source, even when they share its hostname. Use browser tools only to obtain missing evidence for catalog jobs.",
      });
    }
  }
  if (run.first.notes.length || run.first.renderedPages.length) {
    messages.push({
      role: "user",
      content: `The initial rendered read did not finish. Continue the unread work from these observations in this search. Pages opened do not prove coverage.\n${JSON.stringify(
        {
          opened: run.first.renderedPages,
          pendingLinks: run.remainingWork,
          observations: traceSafe(run.first.notes),
        },
      )}`,
    });
  }
  if (run.collected.length > 0) {
    messages.push({
      role: "user",
      content: `This run is resuming: ${savedCount(run)} jobs were already saved before it paused. Carry on from where it left off; saved_jobs lists them.`,
    });
  }
  return { messages, stableLeadBreakpoints };
}

/** The first look at the site, which opens the conversation. */
export async function readLandingPage(
  run: SearchRun,
  messages: AgentLoopMessage[],
) {
  try {
    const landed = await run.pageTools.observe();
    await checkBotCheck(run);
    run.initialIndex = landed;
    const fingerprint = indexFingerprint(landed);
    // Item boundaries can change which card a badge belongs to without
    // changing plain innerText. Reuse requires the linked read to match too.
    run.initialIndexFingerprint = fingerprint;
    const reusedIndex = run.initialIndexFingerprint
      ? await readCachedSearchResult(
          run.input.resultCache,
          run.config,
          run.initialIndexFingerprint,
        )
      : null;
    if (reusedIndex) {
      const reason =
        "This source has not changed; reused the previous search results.";
      emit(run, "finish", reason);
      return { ...reusedIndex, steps: 0, phaseCompletionReason: reason };
    }
    messages.push({
      role: "user",
      content: `The page you have landed on:\n\n${run.pageViews.describeFull(landed)}`,
    });
  } catch (error) {
    // A page that would not read at the start is a fact for the model, not
    // the end: it can wait, go to the starting address again, or say why not.
    const detail =
      error instanceof Error && error.message.trim()
        ? error.message.trim()
        : "The page did not open.";
    messages.push({
      role: "user",
      content: `The page could not be read yet: ${detail} Wait and observe again, or navigate to ${run.config.startingUrls[0] ?? "the starting address"}. If it keeps failing, finish and say what happened.`,
    });
  }
  return null;
}

/** The model's own search: it reads, calls tools and decides when it is done. */
export async function runSearchConversation(
  run: SearchRun,
  input: {
    messages: AgentLoopMessage[];
    stableLeadBreakpoints: string[] | undefined;
    tools: AgentLoopTool[];
  },
) {
  const { messages, stableLeadBreakpoints, tools } = input;
  const loop = await runAgentLoop({
    messages,
    contextParts: run.contextParts,
    model: stableLeadBreakpoints
      ? {
          chatWithTools: (messages, tools, options) =>
            run.llmClient.chatWithTools(messages, tools, {
              ...options,
              stableLeadBreakpoints,
            }),
        }
      : run.llmClient,
    tools: run.isSourceCheck
      ? tools
      : tools.map((tool) => reportProgress(run, tool)),
    subjectLabel: run.siteLabel,
    // Keep action history intact; recover context at the provider boundary
    // if the selected model reaches its context limit.
    staleToolResultChars: null,
    // Browser operations and nested model requests know when their actual
    // connections go idle. Stop still aborts tools through the run signal.
    ceilings: { toolIdleTimeoutMs: Infinity },
    compactionMaxChars: computeSearchCompactionMaxChars(
      run.input.modelContextWindowTokens,
    ),
    retainCompactedHistory: true,
    // Search and site checks append between lossless batches of superseded views.
    supersededContentBatchChars: SEARCH_SUPERSEDED_CONTENT_BATCH_CHARS,
    supersededContent: (...args) => supersededContent(run, ...args),
    supersededContentOnReconnect: (...args) => supersededContent(run, ...args),
    onHistoryCompacted: (retained) => {
      const restored = run.views.restoreContext(
        retained,
        run.pageTools.state.observation,
      );
      return restored ? withCheckProgress(run, restored) : restored;
    },
    onStep: ({ step, note }) => {
      run.steps = step;
      emit(
        run,
        "thinking",
        verificationIsPrivate()
          ? "Completing verification; private mailbox content omitted."
          : describeStepForPerson(note),
      );
    },
    ...(run.input.signal ? { signal: run.input.signal } : {}),
    now: run.now,
  });
  return loop;
}

/** Saves where the search stopped and what it found. */
export async function closeSearch(
  run: SearchRun,
  loop: Awaited<ReturnType<typeof runSearchConversation>>,
) {
  emit(run, "finish", redactVerificationText(loop.reason));
  if (run.config.inventoryOnly && loop.finish) {
    if (loop.finish.data.coverageComplete === true) {
      run.remainingWork = [];
      run.deferredWork = [];
    } else if (Array.isArray(loop.finish.data.remainingWork)) {
      run.remainingWork = asStringList(loop.finish.data.remainingWork);
    }
    await checkpoint(run);
  }
  const result = buildResult(run, loop);
  if (
    run.config.companion?.state === "available" &&
    loop.finish?.data.continueInCompanion === true
  ) {
    run.config.companion.requestContinuation();
    return result;
  }
  const completeIndex =
    run.initialIndex &&
    loop.finish?.data.reusableIndex === true &&
    result.jobs.every((job) =>
      run.initialIndex?.links.some(
        (link) => sanitizeUrl(link.href) === sanitizeUrl(job.canonicalUrl),
      ),
    )
      ? run.initialIndexFingerprint
      : null;
  run.input.resultCache?.write(run.config, result, completeIndex ?? undefined);
  return result;
}
