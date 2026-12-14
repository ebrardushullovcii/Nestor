import type { ApplicationDetails } from "@nestor/contracts";
import { aiAccessWait } from "./ai-access-wait";
import { classifyFailure } from "@renderer/features/job-finder/lib/describe-failure";

export interface StructuredOutcomeCopy {
  kind: "employer_refusal" | "software_error" | "person_not_sent" | "checked_not_sent" | "ai_access";
  /** Short badge label when distinct from the default work-state label. */
  badgeLabel?: string;
  cause: string;
  recovery: string | null;
}

/**
 * Derives a clear cause and recovery ONLY from structured persisted evidence
 * (receipt outcome/requests/reason, blockerCode, requestRejected,
 * siteQuotaReached and the same persisted access messages as Apply).
 */
export function describeStructuredFailure(
  details: ApplicationDetails,
): StructuredOutcomeCopy | null {
  const { receipt, blockerCode, requestRejected, siteQuotaReached } = details;
  const paused =
    details.application.state === "failed" &&
    (!receipt || receipt.outcome === "not_submitted") &&
    aiAccessWait(details.application.error);
  if (paused)
    return {
      kind: "ai_access",
      badgeLabel: paused.label,
      cause: paused.cause,
      recovery: paused.recovery,
    };
  if (
    receipt?.outcome === "not_submitted" &&
    receipt.evidence.some((entry) => entry.kind === "operator_confirmation")
  ) {
    const previouslyUnconfirmed = details.sendHistory?.some(
      (entry) =>
        entry.idempotencyKey === receipt.idempotencyKey &&
        entry.outcome === "outcome_uncertain",
    );
    return {
      kind: "person_not_sent",
      badgeLabel: "Not sent",
      cause: "You marked this application as not sent.",
      recovery: previouslyUnconfirmed
        ? "The employer may still have received it. Check the site before sending another copy."
        : "Use Apply again or Apply by hand to start a new attempt, or Archive if you’re done with it.",
    };
  }
  // A later investigation settles the original attempt. Its conclusion is
  // more current than the transport error still recorded on the first click.
  const finding = receipt?.evidence.find((entry) => entry.receiptCheck);
  if (receipt?.outcome === "not_submitted" && finding) {
    return {
      kind: "checked_not_sent",
      badgeLabel: "Not sent",
      cause: finding.summary,
      recovery: "Use Apply again or Apply by hand to start a new attempt.",
    };
  }
  if (siteQuotaReached) {
    return {
      kind: "employer_refusal",
      badgeLabel: "Site limit reached",
      cause:
        siteQuotaReached.scope === "employer"
          ? "The employer’s site refused this application because of an application limit."
          : "The site refused this application because of an application limit.",
      recovery:
        "Wait for the limit to reset, or check the site before applying again.",
    };
  }
  const finalRequests =
    receipt?.browserAction?.requestsAfterClick?.filter(
      (request) => request.finalSubmit,
    ) ?? [];
  const clientRefusal = finalRequests.find(
    (request) =>
      request.status !== null && request.status >= 400 && request.status < 500,
  );
  if (requestRejected || clientRefusal) {
    return {
      kind: "employer_refusal",
      badgeLabel: "Site refused",
      cause: clientRefusal
        ? `The employer’s site refused the submission (HTTP ${clientRefusal.status}).`
        : "The employer’s site refused the submission.",
      recovery:
        "Try Apply by hand in your browser, or use Apply again if the issue clears.",
    };
  }
  if (blockerCode === "browser_blocked") {
    return {
      kind: "employer_refusal",
      badgeLabel: "Site blocked browser",
      cause: "The employer’s site blocked Nestor’s browser.",
      recovery: "Apply by hand in your own browser.",
    };
  }
  if (blockerCode === "application_closed") {
    return {
      kind: "employer_refusal",
      cause: "The employer closed this posting.",
      recovery: null,
    };
  }
  if (receipt?.browserAction?.reason === "runtime_exception") {
    return {
      kind: "software_error",
      cause: "Nestor hit a software error while submitting.",
      recovery: "Use Apply again, or Apply by hand.",
    };
  }
  if (blockerCode === "application_page_unreachable") {
    return {
      kind: "software_error",
      cause: "Apply couldn’t open this job’s page.",
      recovery: "Use Apply again, or open the listing to apply by hand.",
    };
  }
  if (blockerCode === "missing_resume") {
    return {
      kind: "software_error",
      cause: "Apply couldn’t find the resume file.",
      recovery: "Check the resume in Shortlisted, then use Apply again.",
    };
  }
  const serverError = finalRequests.find(
    (request) => request.status !== null && request.status >= 500,
  );
  if (serverError) {
    return {
      kind: "software_error",
      cause: `The employer’s server returned an error (HTTP ${serverError.status}).`,
      recovery: "Use Apply again later, or Apply by hand.",
    };
  }
  const networkError = finalRequests.find(
    (request) => request.status === null && request.failure !== null,
  );
  if (networkError) {
    return {
      kind: "software_error",
      cause: "The browser couldn’t complete the submission request.",
      recovery: "Use Apply again, or Apply by hand.",
    };
  }
  return null;
}

/**
 * Why Apply stopped, as one plain sentence in the words of the buttons
 * beside it (Try again, Apply by hand). The engine's own text ("The
 * dedicated browser could not load this employer page, so preparation
 * stopped… Retry preparation…") repeated itself, named machinery and
 * offered a recovery the buttons already are, so it never reaches the
 * screen whole: known causes get their own sentence, and an unknown reason
 * keeps its first recorded sentence.
 */
export function applyFailureCause(reason: string | null | undefined): string {
  const text = reason?.trim() ?? "";
  if (!text) return GENERIC;
  // A domain or URL in a recorded stop is part of the sentence.
  const first = text.split(/(?<=[.!?])\s+|\n/u, 1)[0]!.trim();
  if (PAGE_NOT_OPENED.test(first)) return "Apply couldn’t open this job’s page.";
  // A timeout can be the model or a form control. A missing file needn't
  // be a resume, and a missing record needn't be the employer's page.
  const known = KIND_CAUSE[classifyFailure(first)];
  if (known) return known;
  return /[.!?…]["”]?$/u.test(first) ? first : `${first}.`;
}

/** A failure alone does not establish what the site received. */
export function applyFailureLine(reason: string | null | undefined): string {
  return applyFailureCause(reason);
}

const GENERIC = "Apply couldn’t finish this application.";

const PAGE_NOT_OPENED =
  /could not (?:load|open) (?:this|the) (?:employer|application) page|could not open the application page|ApplicationNavigationError/iu;

const KIND_CAUSE: Partial<Record<ReturnType<typeof classifyFailure>, string>> =
  {
    offline: "Apply couldn’t connect.",
    timed_out: "Apply timed out.",
    paused: "Work was paused before Apply finished.",
    file_missing: "Apply couldn’t open a file.",
  };
