import { verificationIsPrivate, traceSafe } from "@nestor/core/run-trace";
import type { AgentLoopTool } from "@nestor/agent-runtime";
import {
  JobPostingSchema,
  postingDateEvidenceOf,
  SourceDebugPhaseEvidenceSchema,
  type BrowserAgentRunCheckpoint,
  type JobPosting,
} from "@nestor/contracts";
import type { JobExtractor } from "../../agent/contracts";
import { inspectBotCheckInterstitial } from "../shared/bot-check";
import { postingUrlKey } from "../shared/known-postings";
import type { SearchRun } from "./search-run";
import { SEARCH_CONTEXT_PART_CHARS } from "./context-size";
import { fingerprint } from "../shared/job-identity";

// Runaway protection only: productive searches routinely need hundreds of turns.
/** How long one search turn may wait for the model before it is asked again. */

export function jobKey(
  job: Pick<JobPosting, "canonicalUrl" | "sourceJobId" | "source">,
): string {
  const url = job.canonicalUrl ? postingUrlKey(job.canonicalUrl) : null;
  return url ? `url:${url}` : `id:${job.source}:${job.sourceJobId}`;
}

export function addsDateEvidence(previous: JobPosting, next: JobPosting) {
  const before = postingDateEvidenceOf(previous);
  const after = postingDateEvidenceOf(next);
  return Boolean(
    (next.postedAt && !previous.postedAt) ||
    (after?.card && after.card.text !== before?.card?.text) ||
    (after?.detail && after.detail.text !== before?.detail?.text),
  );
}

export function mergePostingDates(
  previous: JobPosting,
  next: JobPosting,
  base = next,
): JobPosting {
  const before = postingDateEvidenceOf(previous);
  const after = postingDateEvidenceOf(next);
  return {
    ...base,
    postedAt: next.postedAt ?? previous.postedAt,
    postedAtText: next.postedAtText ?? previous.postedAtText,
    ...(before || after
      ? { postingDateEvidence: { ...before, ...after } }
      : {}),
  };
}

export function asStringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter(
        (entry): entry is string =>
          typeof entry === "string" && entry.trim().length > 0,
      )
    : [];
}

/**
 * One turn of the run, in the person's words.
 *
 * The loop's own note names the tool and quotes its answer; that is for the
 * record. What the person watches is what the agent is doing on the site.
 */
export function describeStepForPerson(note: string): string {
  const match = /^(\w+) → (.*)$/su.exec(note);
  if (!match) return note.slice(0, 200);
  const [, tool, rest] = match;
  const detail = (rest ?? "").split("\n")[0] ?? "";
  const address =
    /(?:Opened|to|Went back to) (https?:\/\/[^\s.]+(?:\.[^\s.]+)*?)\.?(?:\s|$)/u.exec(
      detail,
    )?.[1];
  const label = /"([^"]+)"/u.exec(detail)?.[1];
  switch (tool) {
    case "observe":
      return "Looking at the page.";
    case "read_text":
      return "Reading the page.";
    case "navigate":
      return address ? `Opening ${address}.` : "Opening a page.";
    case "follow_link":
      return label ? `Following "${label}".` : "Following a link.";
    case "click":
      return label ? `Pressing "${label}".` : "Pressing something on the page.";
    case "type":
      return "Typing into a field.";
    case "select":
      return label ? `Choosing "${label}".` : "Choosing an option.";
    case "set_checkbox":
      return "Ticking a box.";
    case "scroll":
      return "Scrolling for more.";
    case "wait":
      return "Waiting for the page to settle.";
    case "go_back":
      return "Going back.";
    case "extract_jobs":
      return /^(?:Saved|Read) no new/u.test(detail)
        ? "Read the page; nothing new here."
        : /^(?:Saved|Read) \d/u.test(detail)
          ? `${detail.replace(/:$/u, "")}.`
          : "Reading the jobs on this page.";
    case "saved_jobs":
      return "Checking what is already saved.";
    case "read_page_api":
      return "Reading job data provided by this site.";
    case "finish":
      return "Finishing.";
    default:
      return detail.slice(0, 200) || "Working.";
  }
}

export function recordListingRead(run: SearchRun, url: string, text: string) {
  const pageKey = fingerprint([url, text]);
  const lastMovement = run.lastReadMovementByUrl.get(url);
  if (
    !run.coveredPageKeys.has(pageKey) &&
    (lastMovement === undefined || run.pageMovementRevision > lastMovement)
  ) {
    run.inspectedPageUrls.push(url);
  }
  run.coveredPageKeys.add(pageKey);
  run.lastReadMovementByUrl.set(url, run.pageMovementRevision);
}

export function mechanicallyPending(run: SearchRun, job: JobPosting) {
  return (
    run.pendingMechanical.size > 0 && run.pendingMechanical.has(jobKey(job))
  );
}

export function savedCount(run: SearchRun) {
  return run.collected.filter(
    (job) => !mechanicallyPending(run, job) && !job.searchRejection,
  ).length;
}

export function keep(run: SearchRun, job: JobPosting): boolean {
  const key = jobKey(job);
  if (run.catalogKeys && !run.catalogKeys.has(key)) {
    run.outsideCatalog.add(job.canonicalUrl);
    run.outsideCatalogAttempts += 1;
    return false;
  }
  if (run.known.has(key)) return false;
  run.known.add(key);
  run.collected.push(job);
  return true;
}

export function storePageRead(run: SearchRun, text: string) {
  return run.contextParts.store(text, SEARCH_CONTEXT_PART_CHARS);
}

export function sampleCount(run: SearchRun) {
  return `Recorded verification samples so far: ${run.collected.length}.`;
}

export function withCheckProgress(run: SearchRun, view: string) {
  return run.isSourceCheck ? `${sampleCount(run)}\n${view}` : view;
}

export async function checkBotCheck(run: SearchRun) {
  const observation = run.pageTools.state.observation;
  if (!observation) return null;
  const isBotCheck = await inspectBotCheckInterstitial(
    observation,
    run.input.page,
    run.input.hasChallengeElement,
  );
  run.botCheckObservation = isBotCheck ? observation : null;
  const repeated = run.trackBotCheck(observation.url, isBotCheck);
  return repeated && observation.url ? new URL(observation.url).host : null;
}

// Count once per tool, not once per internal pre/post-action page read.
export function withBotCheckHandoff(
  run: SearchRun,
  tool: AgentLoopTool,
): AgentLoopTool {
  return {
    ...tool,
    execute: async (raw, context) => {
      const before = run.observationRevision;
      const outcome = await tool.execute(raw, context);
      if (
        outcome.kind === "ok" &&
        [
          "navigate",
          "click",
          "go_back",
          "follow_link",
          "next_page",
          "press_key",
          "select",
        ].includes(tool.definition.function.name)
      )
        run.pageMovementRevision += 1;
      // Only a fresh page read can show a new bot check; re-reading the page
      // after every tool would slow long searches for nothing.
      if (outcome.kind !== "ok" || run.observationRevision === before) {
        return outcome;
      }
      const host = await checkBotCheck(run);
      return host
        ? {
            ...outcome,
            content: `${outcome.content}\n\nThis page is a bot check, seen twice in a row on ${host}. Use the available browser tools and saved permissions to attempt it. If a real attempt still fails, report what you tried and hand off on this open page. Jobs saved so far are kept.`,
          }
        : outcome;
    },
  };
}

export function emit(
  run: SearchRun,
  currentAction: string,
  message: string,
): void {
  run.input.onProgress?.({
    currentUrl:
      run.pageTools.state.observation?.url ??
      run.config.startingUrls[0] ??
      "about:blank",
    jobsFound: run.isSourceCheck ? run.collected.length : savedCount(run),
    stepCount: run.steps,
    currentAction,
    message,
    targetId: null,
    adapterKind: run.config.source,
  });
}

export function checkpoint(run: SearchRun): Promise<void> {
  if (!run.config.onCheckpoint || verificationIsPrivate())
    return Promise.resolve();
  const saved = run.checkpointQueue.then(async () => {
    if (!run.config.onCheckpoint || verificationIsPrivate()) return;
    run.checkpointRevision += 1;
    for (const url of run.pageTools.state.visitedUrls.slice(run.visitedChecked))
      if (/^https?:/iu.test(url) && traceSafe(url) === url)
        run.safeVisitedUrls.add(url);
    run.visitedChecked = run.pageTools.state.visitedUrls.length;
    const currentUrl = run.pageTools.state.observation?.url;
    if (currentUrl && run.safeVisitedUrls.has(currentUrl))
      run.lastCheckpointUrl = currentUrl;
    const snapshot: BrowserAgentRunCheckpoint = {
      revision: run.checkpointRevision,
      savedAt: run.now().toISOString(),
      currentUrl: run.lastCheckpointUrl,
      lastStableUrl: run.lastCheckpointUrl,
      stepCount: run.steps,
      collectedJobs: run.collected.filter(
        (job) => !mechanicallyPending(run, job),
      ),
      visitedUrls: [...run.safeVisitedUrls],
      remainingWork: run.remainingWork.map((work) => String(traceSafe(work))),
      deferredWork: traceSafe(run.deferredWork) as SearchRun["deferredWork"],
      priorCoverage: run.config.resumeCheckpoint?.priorCoverage,
      unreadPages: [...run.pendingPageReads]
        .filter(([url]) => /^https?:/iu.test(url) && traceSafe(url) === url)
        .map(([url, parts]) => ({ url, parts })),
      phaseEvidence: SourceDebugPhaseEvidenceSchema.parse({}),
    };
    await run.config.onCheckpoint(snapshot);
  });
  run.checkpointQueue = saved.catch(() => undefined);
  return saved;
}

export function toPosting(
  run: SearchRun,
  partial: Awaited<ReturnType<JobExtractor["extractJobsFromPage"]>>[number],
): JobPosting | null {
  const parsed = JobPostingSchema.safeParse({
    ...partial,
    source: run.config.source,
    discoveryMethod: "browser_agent",
    collectionMethod: "fallback_search",
    discoveredAt: run.now().toISOString(),
    salaryText: partial.salaryText ?? null,
  });
  return parsed.success ? parsed.data : null;
}

export function describeSave(
  run: SearchRun,
  added: JobPosting[],
  seen: number,
  ignored = 0,
): string {
  const rejected = added.filter((job) => job.searchRejection);
  const saved = added.filter((job) => !job.searchRejection);
  const dupes = seen - added.length - ignored;
  const verb = run.isSourceCheck ? "Read" : "Saved";
  const lines = [
    saved.length === 0
      ? `${verb} no new postings.`
      : `${verb} ${saved.length} new posting${saved.length === 1 ? "" : "s"}${run.isSourceCheck ? " as samples for this check" : ""}:`,
    ...saved.map(
      (job) =>
        `- ${job.title} — ${job.company} (${job.location})${
          job.requestedListingMatch
            ? job.requestedListingMatch.same
              ? " — the requested listing"
              : ` — not the requested listing: ${job.requestedListingMatch.reason}`
            : ""
        }`,
    ),
    rejected.length > 0
      ? `${rejected.length} rejected: ${rejected.map((job) => `${job.title}: ${job.searchRejection?.reason}`).join("; ")}`
      : null,
    dupes > 0
      ? `${dupes} on this page ${dupes === 1 ? "was" : "were"} already ${run.isSourceCheck ? "read" : "saved"}.`
      : null,
    ignored > 0
      ? `Ignored ${ignored} posting${ignored === 1 ? "" : "s"} outside this source's complete public feed. They were not saved under this source. Review the configured source catalog instead.`
      : null,
    run.isSourceCheck
      ? sampleCount(run)
      : run.config.inventoryOnly
        ? `${savedCount(run)} listing card${savedCount(run) === 1 ? "" : "s"} collected so far from ${run.inspectedPageUrls.length} results ${run.inspectedPageUrls.length === 1 ? "view" : "views"} read in this run.`
        : `${savedCount(run)} saved so far.`,
  ];
  return lines.filter((line): line is string => line !== null).join("\n");
}
