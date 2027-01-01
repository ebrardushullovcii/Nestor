import {
  parseToolArguments,
  type AgentLoopFinish,
  type AgentLoopTool,
} from "@nestor/agent-runtime";
import {
  AgentDebugFindingsSchema,
  DeferredDiscoveryWorkSchema,
  SourceDebugPhaseEvidenceSchema,
  type AgentDebugFindings,
  type DiscoveryAccessBlockerReason,
  type SourceDebugPhaseCompletionMode,
} from "@nestor/contracts";
import type { ApplyFormObservation } from "../../apply/types";
import type { AgentResult } from "../../types";
import { sanitizeUrl } from "../job-identity";
import { LISTING_INDEX_GUIDANCE } from "../job-search-prompts";
import type { SearchRun } from "./search-run";
import { asStringList, savedCount } from "./run-records";
import { deferredSchema } from "./extract-page-jobs";

function toBlockerReason(
  value: unknown,
  observation: ApplyFormObservation | null,
  observedBotCheck: boolean,
): DiscoveryAccessBlockerReason | null {
  switch (value) {
    case "sign_in":
      return "auth_required";
    case "security_check":
      return "site_protection";
    default:
      if (observedBotCheck) return "site_protection";
      return observation?.controls.some(
        (control) => control.visible && control.credentialRole === "password",
      ) || observation?.blocker?.code === "site_login_required"
        ? "auth_required"
        : value === "manual_step"
          ? "manual_step_required"
          : null;
  }
}

/** Every listing page this search read or passed through. */
export function listCoveredPages(run: SearchRun) {
  // Pages covered: every listing page read, plus every other address the
  // search visited (numbered pages and search results the model moved
  // through without marking a read), except a posting's own page and a
  // page the model said is not a listing page. An address counts once
  // unless a read saw a new page there.
  // One results page, however its address is written: no fragment, no
  // trailing slash, no empty fields, fields in a fixed order.
  const pageAddress = (url: string) => {
    try {
      const parsed = new URL(url);
      const fields = [...parsed.searchParams]
        .filter(([, value]) => value !== "")
        .sort(([a], [b]) => a.localeCompare(b));
      const query = new URLSearchParams(fields).toString();
      return `${parsed.origin}${parsed.pathname.replace(/\/$/u, "")}${query ? `?${query}` : ""}`;
    } catch {
      return url;
    }
  };
  const postingAddresses = new Set(
    [...run.collected, ...run.inspectedCatalog.values()].flatMap((job) =>
      [job.canonicalUrl, job.applicationUrl]
        .filter((url): url is string => Boolean(url))
        .map(pageAddress),
    ),
  );
  // Pages a resumed search loaded before it stopped belong to that search.
  const inheritedAddresses = new Set(run.resumedVisitedUrls.map(pageAddress));
  const coveredPageUrls = [...run.inspectedPageUrls];
  const coveredAddresses = new Set([
    ...inheritedAddresses,
    ...coveredPageUrls.map(pageAddress),
    ...[...run.nonListingUrls].map(pageAddress),
  ]);
  for (const url of run.pageTools.state.visitedUrls) {
    const address = pageAddress(url);
    if (
      !/^https?:/iu.test(url) ||
      postingAddresses.has(address) ||
      coveredAddresses.has(address)
    )
      continue;
    coveredAddresses.add(address);
    coveredPageUrls.push(url);
  }
  return coveredPageUrls;
}

export function buildResult(
  run: SearchRun,
  loop: {
    ending: string;
    reason: string;
    finish: AgentLoopFinish | null;
  },
): AgentResult {
  if (run.outsideCatalog.size > 0) {
    run.notes.push(
      `Ignored ${run.outsideCatalog.size} posting${run.outsideCatalog.size === 1 ? "" : "s"} outside this source's complete public feed; they were not saved under this source.`,
    );
  }
  const finish = loop.finish;
  const findings: AgentDebugFindings | null = finish
    ? AgentDebugFindingsSchema.parse({
        summary:
          typeof finish.data.summary === "string" && finish.data.summary.trim()
            ? finish.data.summary.trim()
            : null,
        reliableControls: asStringList(finish.data.reliableControls),
        trickyFilters: asStringList(finish.data.trickyFilters),
        navigationTips: asStringList(finish.data.navigationTips),
        applyTips: asStringList(finish.data.applyTips),
        warnings: asStringList(finish.data.warnings),
      })
    : null;
  const hasFindings =
    findings !== null &&
    (findings.summary !== null ||
      findings.reliableControls.length +
        findings.trickyFilters.length +
        findings.navigationTips.length +
        findings.applyTips.length +
        findings.warnings.length >
        0);

  const workLeft = run.config.inventoryOnly
    ? run.remainingWork
    : finish?.data.coverageComplete === true
      ? []
      : asStringList(finish?.data.remainingWork);
  const finishedCleanly =
    loop.ending === "finished" &&
    finish &&
    !finish.stuck &&
    !finish.needsPerson &&
    finish.data.coverageComplete !== false &&
    (!run.config.inventoryOnly || run.deferredWork.length === 0) &&
    workLeft.length === 0;
  if (workLeft.length)
    run.notes.push(`Work left by the model: ${workLeft.join("; ")}`);
  const listingIndexUrl = finish?.data.listingIndexUrl;
  const unfinishedReads =
    run.pendingPageReads.size > 0 &&
    (run.isSourceCheck ||
      run.config.retainAllFound ||
      savedCount(run) < run.config.targetJobCount);
  if (unfinishedReads) {
    run.notes.push(
      `Some page reads were left unfinished: ${[...run.pendingPageReads].map(([url, parts]) => `${url} (${parts} unread parts)`).join("; ")}.`,
    );
  }
  const blocker = finish?.needsPerson
    ? (toBlockerReason(
        finish.data.blockedBy,
        run.pageTools.state.observation,
        run.botCheckObservation !== null &&
          run.botCheckObservation === run.pageTools.state.observation,
      ) ?? "manual_step_required")
    : null;

  const error =
    loop.ending === "finished" && finish
      ? finish.needsPerson
        ? loop.reason
        : finish.stuck
          ? `Job Finder stopped on ${run.siteLabel} because it got stuck: ${loop.reason}`
          : undefined
      : loop.ending === "aborted"
        ? undefined
        : loop.reason;

  const phaseCompletionMode: SourceDebugPhaseCompletionMode | null =
    loop.ending === "finished"
      ? finish?.stuck
        ? "stalled"
        : blocker === "auth_required"
          ? "blocked_auth"
          : blocker === "site_protection"
            ? "blocked_site_protection"
            : blocker
              ? "blocked_manual_step"
              : "structured_finish"
      : loop.ending === "stalled"
        ? "stalled"
        : loop.ending === "aborted"
          ? "interrupted"
          : loop.ending === "browser_failed"
            ? "runtime_failed"
            : hasFindings
              ? "timed_out_with_partial_evidence"
              : "timed_out_without_evidence";

  const phaseEvidence = run.isSourceCheck
    ? SourceDebugPhaseEvidenceSchema.parse({
        routeSignals: run.pageTools.state.visitedUrls.map(
          (url) => sanitizeUrl(url) ?? url,
        ),
        warnings: findings?.warnings ?? [],
      })
    : null;
  const coveredPageUrls = listCoveredPages(run);
  return {
    deferredListingPageUrls: [...run.inspectedCatalog]
      .filter(([key]) => !run.known.has(key))
      .map(
        ([, job]) =>
          job.producingPageUrl ??
          run.config.startingUrls[0] ??
          job.canonicalUrl,
      ),
    duplicateListings: run.duplicateListings,
    duplicateListingPageUrls: run.duplicateListingPageUrls,
    coveredPageUrls,
    unreadableListings: run.unreadableListings,
    pagesCovered: coveredPageUrls.length,
    jobs: [...run.collected],
    ...(run.config.requestedListing &&
    typeof listingIndexUrl === "string" &&
    /^https?:\/\//iu.test(listingIndexUrl)
      ? { listingIndexUrl }
      : {}),
    steps: run.steps,
    incomplete: !finishedCleanly || unfinishedReads,
    ...(error ? { error } : {}),
    ...(run.notes.length > 0 ? { warning: run.notes.join(" ") } : {}),
    transcriptMessageCount: 0,
    reviewTranscript: [],
    compactionState: null,
    compactionUsedFallbackTrigger: false,
    phaseCompletionMode,
    phaseCompletionReason: loop.reason,
    phaseEvidence,
    debugFindings: findings,
    ...(blocker ? { accessBlockerReason: blocker } : {}),
    ...(blocker && run.pageTools.state.observation?.url
      ? { parkedPageUrl: run.pageTools.state.observation.url }
      : {}),
  };
}

export const remainingWorkProperty = {
  type: "array",
  items: { type: "string" },
  description:
    "Optional restart notes for unread in-scope work remaining in this collection. Record only the next observed page, query, filter, control or API cursor still left to read within the requested scope (never out-of-scope listings excluded by a date or filter window). When supplied, this replaces your previous restart notes.",
};

export const deferredWorkProperty = {
  type: "array",
  description:
    "Replace the outstanding work with observations and a nextStep for each unread batch or button-only role. Keep the exact public pagination cursor, filters, observed links and control labels. Omit secrets and unknown fields. Save directly linked roles through save_jobs_from_data now. Send [] once resolved.",
  items: {
    type: "object",
    properties: Object.fromEntries(
      Object.keys(DeferredDiscoveryWorkSchema.shape).map((key) => [
        key,
        key === "filters"
          ? { type: "array", items: { type: "string" } }
          : { type: "string" },
      ]),
    ),
    required: ["nextStep"],
    additionalProperties: false,
  },
};

/** Ends the search with the model's own report. */
export function createFinishSearchTool(run: SearchRun): AgentLoopTool {
  return {
    definition: {
      type: "function",
      function: {
        name: "finish",
        description: run.isSourceCheck
          ? "Finish the check. The reason is your report: which pages you were on, what you tried, what the site did. Put what you proved into the structured fields; leave a field empty rather than guess."
          : run.config.inventoryOnly
            ? "Finish when you covered the requested search or cannot continue. Follow reachable in-scope pages now. If any remain unread, set coverageComplete to false, describe what stopped you in reason and save the observed next steps in deferredWork."
            : "Finish when you have the jobs asked for, when the site has no more relevant results, when only the person can go further, or when you are genuinely stuck. The reason is your report to the person: which page you were on, what you tried, what the site did, and what they would have to do.",
        parameters: {
          type: "object",
          properties: {
            reason: {
              type: "string",
              description: "Your report, in plain sentences.",
            },
            stuck: {
              type: "boolean",
              description: "true when you could not make progress.",
            },
            coverageComplete: {
              type: "boolean",
              description: run.isSourceCheck
                ? "Whether you completed the steps requested in this site's check."
                : "Your coverage judgment: true when all in-scope listings have been covered (including when pagination stopped because remaining listings are outside the postedWithin window or filter scope); false only when unread in-scope result pages, cards or API pages remain.",
            },
            ...(run.config.requestedListing
              ? {
                  listingIndexUrl: {
                    type: "string",
                    description: LISTING_INDEX_GUIDANCE,
                  },
                }
              : {}),
            ...(run.config.inventoryOnly
              ? { deferredWork: deferredWorkProperty }
              : {}),
            remainingWork: {
              type: "array",
              items: { type: "string" },
              description: run.isSourceCheck
                ? "Steps of the site check that you could not verify. Leave empty when the check is complete."
                : "Unread in-scope pages, cards, queries or API cursors left behind, including their observed addresses or identifiers. Must be empty ([]) when coverageComplete is true or nothing in-scope remains unread — never put out-of-scope listings excluded by a date or filter window or explanatory notes here (mention those in reason instead).",
            },
            needsPerson: {
              type: "boolean",
              description: run.config.requestedListing
                ? "true only when the vacancy's own description cannot be read without the person signing in or completing a site check. Keep false when the full vacancy was read, even if applying requires sign-in or profile setup."
                : "true when the person has to do something on the site first.",
            },
            continueInCompanion: {
              type: "boolean",
              description:
                "When Companion is available and this browser cannot display the listings, choose true to continue in the paired browser. Record unread work and why. A genuine empty result needs no switch.",
            },
            blockedBy: {
              type: "string",
              enum: ["sign_in", "security_check", "manual_step"],
              description:
                "With needsPerson: account login is sign_in; CAPTCHA, Cloudflare and human/browser verification are security_check; other prerequisites are manual_step.",
            },
            reusableIndex: {
              type: "boolean",
              description:
                "True only when the first landed page was the complete listing index for this source, all retained jobs link from that index, and there were no later index pages, hidden rows or filter changes. Never true for a job detail page, partial index, source check, login or security page.",
            },
            summary: {
              type: "string",
              description: "One proven takeaway about this site.",
            },
            reliableControls: { type: "array", items: { type: "string" } },
            trickyFilters: { type: "array", items: { type: "string" } },
            navigationTips: { type: "array", items: { type: "string" } },
            applyTips: { type: "array", items: { type: "string" } },
            warnings: { type: "array", items: { type: "string" } },
          },
          required: ["reason"],
        },
      },
    },
    execute: (raw) => {
      const args = parseToolArguments(raw);
      const deferred = deferredSchema.safeParse(args.deferredWork);
      if (!deferred.success)
        return Promise.resolve({
          kind: "ok" as const,
          content: deferred.error.message,
        });
      if (run.config.inventoryOnly && deferred.data)
        run.deferredWork = deferred.data;
      const reason =
        typeof args.reason === "string" && args.reason.trim()
          ? args.reason.trim()
          : "Finished without saying why.";
      return Promise.resolve({
        kind: "finish" as const,
        finish: {
          reason,
          stuck: args.stuck === true,
          needsPerson: args.needsPerson === true,
          data: args,
        },
      });
    },
  };
}
