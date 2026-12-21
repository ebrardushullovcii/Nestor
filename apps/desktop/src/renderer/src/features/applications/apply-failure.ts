import type { ApplicationDetails } from "@nestor/contracts";
import { aiAccessWait } from "./ai-access-wait";
import {
  classifyFailure,
  plainBrowserFailureText,
} from "@renderer/features/job-finder/lib/describe-failure";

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
  // A queued retry paused by per-employer pacing or site-quota cooldown owns
  // its current stop reason; never let an earlier attempt's `browser_blocked`
  // or refusal metadata contradict it.
  if (
    details.application.state === "stopped" &&
    (!receipt || receipt.outcome === "not_submitted") &&
    /^Paused\s+(?:by your per-employer pacing limit|because\b)/iu.test(
      details.application.error?.trim() ?? "",
    )
  ) {
    return null;
  }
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
  const coded = machineReason(text, "failed");
  if (coded) return coded.cause;
  const browser = browserReason(text);
  if (browser) return browser;
  if (unreadable(text)) return GENERIC;
  // A domain or URL in a recorded stop is part of the sentence.
  const first = text.split(/(?<=[.!?])\s+|\n/u, 1)[0]!.trim();
  if (unreadable(first)) return GENERIC;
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

/**
 * A recorded error that is a data dump rather than a sentence: a JSON or
 * schema-validation payload (`[\n  {\n    "code": …`), a lone bracket, or a
 * fragment with too few letters or digits to say anything. Its first line
 * is not a cause ("[." on the card), so the caller says so plainly.
 */
function unreadable(text: string): boolean {
  const trimmed = text.trim();
  if (/^[[{]/u.test(trimmed)) return true;
  if (/^[[\]{}()\s.,:;!?"'`-]*$/u.test(trimmed)) return true;
  return (trimmed.match(/[\p{L}\p{N}]/gu)?.length ?? 0) < 3;
}

/**
 * A raw Playwright/Chromium error (`page.goto: net::ERR_…`, `Timeout 30000ms
 * exceeded`, a call log) in plain words: the first sentence of the same
 * wording the posting check uses, without its Recheck advice.
 */
function browserReason(text: string): string | null {
  const plain = plainBrowserFailureText(text);
  if (!plain.technicalDetails) return null;
  return plain.message.split(/(?<=[.!?])\s+/u, 1)[0]!.trim() || GENERIC;
}

export interface ApplyReasonCopy {
  cause: string;
  /** What the person can do next, in the words of the buttons beside it. */
  recovery: string | null;
}

/**
 * Stops and failures recorded as a machine code (`missing_candidate_answer`,
 * `browser_blocked`, a check name) or as the store's placeholder for a
 * missing reason, in plain words with a next step. A code is never shown
 * to the person; a sentence the run recorded is.
 */
const CODE_COPY: Record<string, ApplyReasonCopy> = {
  missing_candidate_answer: {
    cause: "Apply stopped while it waited for an answer only you can give.",
    recovery:
      "Use Apply again and answer the question in Needs you, or Apply by hand.",
  },
  eligibility_conflict_confirmation: {
    cause:
      "Apply stopped to ask whether you meet a location or language requirement in this posting.",
    recovery:
      "Use Apply again and answer it in Needs you, or Apply by hand if you meet it.",
  },
  requires_manual_review: {
    cause: "The site needed a step Apply can’t do on its own.",
    recovery: "Apply by hand, or use Apply again.",
  },
  unsupported_apply_path: {
    cause: "Apply couldn’t fill in this kind of application form.",
    recovery: "Apply by hand on the employer’s site.",
  },
  missing_consent: {
    cause: "The site asked for your consent before Apply could continue.",
    recovery: "Use Apply again and answer it in Needs you, or Apply by hand.",
  },
  external_redirect: {
    cause: "The application continued on another website.",
    recovery: "Apply by hand there, or use Apply again.",
  },
  site_login_required: {
    cause: "The site asked you to sign in.",
    recovery: "Sign in to the site in Browser, then use Apply again.",
  },
  browser_blocked: {
    cause: "The employer’s site blocked Nestor’s browser.",
    recovery: "Apply by hand in your own browser.",
  },
  application_closed: {
    cause: "The employer closed this posting.",
    recovery: null,
  },
  application_page_unreachable: {
    cause: "Apply couldn’t open this job’s page.",
    recovery: "Use Apply again, or open the listing to apply by hand.",
  },
  missing_resume: {
    cause: "Apply couldn’t find the resume file.",
    recovery: "Check the resume in Shortlisted, then use Apply again.",
  },
  site_saves_as_you_go: {
    cause:
      "This form saves each answer to the site as it’s typed, so Apply paused before typing.",
    recovery: "Use Apply again and allow it in Needs you, or Apply by hand.",
  },
};

const MACHINE_CODE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+\.?$/u;

/** The store's placeholder when a run ended without saving its reason. */
const UNRECORDED_FAILURE =
  "Application stopped with an unrecorded error before completion.";

function machineReason(
  text: string,
  state: "failed" | "stopped",
): ApplyReasonCopy | null {
  if (text === UNRECORDED_FAILURE)
    return {
      cause:
        state === "stopped"
          ? "Apply stopped, and no reason was recorded."
          : "Apply couldn’t finish, and no reason was recorded.",
      recovery: "Use Apply again, or Apply by hand.",
    };
  if (!MACHINE_CODE.test(text)) return null;
  const code = text.replace(/\.$/u, "");
  return (
    CODE_COPY[code] ?? {
      cause:
        state === "stopped"
          ? "Apply stopped, and no readable reason was recorded."
          : "Apply couldn’t finish, and no readable reason was recorded.",
      recovery: "Use Apply again, or Apply by hand.",
    }
  );
}

/**
 * Why a stopped (or failed) run ended, for the detail: a recorded sentence
 * stays whole, and a machine code becomes a plain sentence with its next
 * step. `recovery` is null when the run's own sentence is shown, so the
 * caller keeps its usual next step.
 */
export function describeApplyReason(
  reason: string | null | undefined,
  state: "failed" | "stopped",
): ApplyReasonCopy | null {
  const text = reason?.trim() ?? "";
  if (!text) return null;
  const coded = machineReason(text, state);
  if (coded) return coded;
  const browser = browserReason(text);
  if (browser)
    return { cause: browser, recovery: "Use Apply again, or Apply by hand." };
  if (unreadable(text))
    return {
      cause:
        state === "stopped"
          ? "Apply stopped, and no readable reason was recorded."
          : "Apply couldn’t finish, and no readable reason was recorded.",
      recovery: "Use Apply again, or Apply by hand.",
    };
  return { cause: text, recovery: null };
}

/** A recorded reason in any state, with a machine code in plain words. */
export function plainApplyReason(reason: string): string {
  const text = reason.trim();
  if (!MACHINE_CODE.test(text)) {
    const browser = browserReason(text);
    if (browser) return browser;
    return text && unreadable(text) ? "Nestor recorded no readable reason." : text;
  }
  return (
    CODE_COPY[text.replace(/\.$/u, "")]?.cause ??
    "Nestor recorded no readable reason."
  );
}

const PAGE_NOT_OPENED =
  /could not (?:load|open) (?:this|the) (?:employer|application) page|could not open the application page|ApplicationNavigationError/iu;

const KIND_CAUSE: Partial<Record<ReturnType<typeof classifyFailure>, string>> =
  {
    offline: "Apply couldn’t connect.",
    timed_out: "Apply timed out.",
    paused: "Work was paused before Apply finished.",
    file_missing: "Apply couldn’t open a file.",
  };
