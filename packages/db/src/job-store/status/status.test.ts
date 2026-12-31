import {
  AGGRESSIVE_APPROVAL_REQUIRED_ERROR,
  AI_ACCESS_MESSAGES,
  AI_SERVICE_PAUSED_MESSAGE,
  APPLICATION_NOT_SENT_BY_PERSON,
  APPLICATION_STOP_REASONS,
  JobFilterSchema,
  NESTOR_REQUEST_REJECTED_MESSAGE,
  SubmissionOutcomeRecordSchema,
  TRACKER_FILTER_OF_LANE,
  applicationLaneValues,
  applicationOffersSend,
  applicationSendNeedsSettling,
  applyWorkCounts,
  applicationReasonValues,
  laneOfReason,
  nestorIsSettlingSend,
  trackerFilterStatusValues,
  type ApplicationLane,
  type ApplicationReason,
  type SubmissionOutcomeRecord,
} from "@nestor/contracts";
import { expect, it, onTestFinished } from "vitest";

import { createActivityStore } from "../overview/activity";
import { createApplicationStore } from "../applications/application-store";
import { buildEmployerNeedsYouSummaryForJob } from "../needs-you/employers/employer-needs-you-summary";
import { employerHoldsApply } from "../needs-you/employers/employer-needs-you-hold";
import {
  readEmployerRowsHoldingApply,
  readOpenEmployerNeedsYouRows,
} from "../needs-you/employers/employer-needs-you-rows";
import { createHomeStore } from "../overview/home";

import { createNeedsYouStore } from "../needs-you/needs-you";
import { readNeedsYouWorkload } from "../needs-you/cards/workload";
import { createResumeStore } from "../resumes/resumes";
import { approveOriginalResumesForTests } from "../test-seeds";
import { createTrackerStore } from "../tracker/tracker";
import {
  APPLICATION_MAY_BE_WORKING,
  APPLICATION_STATUS_VIEW,
  NEEDS_YOU_ITEM_IS_OPEN_WORK,
  liveApplicationWaitsOnItem,
} from "./status";
import type { JobStore } from "../shared/store";
import { openJobStore } from "../open-job-store";
import {
  countApplicationActions,
  countSentInAll,
  jobIdsInLanes,
  readApplicationStatusCounts,
  readApplicationStatuses,
} from "./application-status-reads";

/**
 * The status rule against a real store. Each row is one application as the
 * store would hold it; the table says which lane, reason and `live` it gets.
 */

type Resume = {
  level?: "original" | "tailored" | "aggressive";
  state?: "queued" | "writing" | "ready" | "failed";
  approved?: boolean;
};

interface Item {
  kind?: "question" | "sign_in" | "captcha" | "mfa" | "other";
  parked?: boolean;
  /** Linked to an earlier attempt than the application's current one. */
  earlierAttempt?: boolean;
  /** A handoff to the person's own browser. */
  ownBrowser?: boolean;
}

interface Case {
  name: string;
  stage?: "found" | "hidden" | "shortlisted" | "resume" | "applied";
  hideOwner?: "person" | "closed_listing";
  /** Null: a tracker row with no Apply run. */
  state:
    | "queued"
    | "running"
    | "needs_you"
    | "ready"
    | "submitting"
    | "submitted"
    | "stopped"
    | "failed"
    | "uncertain"
    | null;
  disposition?: "skipped" | "blocked";
  closed?: boolean;
  error?: string;
  resume?: Resume | null;
  items?: Item[];
  /** The watcher saw the page is no longer held by the person: the worker may re-enter it. */
  accessRetryReady?: boolean;
  /** `pending`: Nestor checks the send. Otherwise how the check ended. */
  receiptCheck?: "pending" | "stopped" | "failed";
  /** The send record kept on the row. `checked_not_sent`: a receipt check found it was not sent. */
  receipt?: "uncertain" | "email_code" | "not_sent" | "checked_not_sent";
  /**
   * What the send ledger has come to hold for that send since the row was
   * written. `confirmed`: a check or a confirmation email found it was sent,
   * and the row does not show it yet.
   */
  ledger?: "confirmed";
  trackerStatus?: string;
  archived?: boolean;
  sitePaused?: boolean;
  /** Its form has answers in it, as a run that got that far leaves it. */
  filledForm?: boolean;
  lane: ApplicationLane;
  reason: ApplicationReason;
}

const READY: Resume = { level: "tailored", state: "ready" };

const CASES: Case[] = [
  // Sent.
  {
    name: "a confirmed send",
    stage: "applied",
    state: "submitted",
    lane: "sent",
    reason: "sent",
  },
  {
    name: "marked applied by hand, no Apply run",
    stage: "applied",
    state: null,
    trackerStatus: "applied",
    lane: "sent",
    reason: "sent",
  },
  {
    name: "sent and the employer replied",
    stage: "applied",
    state: "submitted",
    trackerStatus: "interview",
    lane: "sent",
    reason: "sent",
  },
  {
    name: "sent, then rejected, then archived",
    stage: "applied",
    state: "submitted",
    trackerStatus: "rejected",
    archived: true,
    lane: "sent",
    reason: "sent",
  },
  {
    name: "a confirmed send whose tracker row never moved on",
    stage: "applied",
    state: "submitted",
    trackerStatus: "applying",
    lane: "sent",
    reason: "sent",
  },
  {
    name: "the same, archived",
    stage: "applied",
    state: "submitted",
    trackerStatus: "not_sent",
    archived: true,
    lane: "sent",
    reason: "sent",
  },

  // A send the ledger holds as confirmed is sent, whatever the row still says.
  {
    name: "an uncertain send the ledger has since confirmed",
    state: "uncertain",
    receipt: "uncertain",
    ledger: "confirmed",
    lane: "sent",
    reason: "sent",
  },
  {
    name: "stopped after a press the ledger has since confirmed",
    state: "stopped",
    receipt: "uncertain",
    ledger: "confirmed",
    lane: "sent",
    reason: "sent",
  },
  {
    name: "failed with a question open after a press the ledger has since confirmed",
    state: "failed",
    error: "The browser closed.",
    items: [{}],
    receipt: "uncertain",
    ledger: "confirmed",
    lane: "sent",
    reason: "sent",
  },
  {
    name: "archived, and the ledger has since confirmed its send",
    state: "stopped",
    receipt: "uncertain",
    ledger: "confirmed",
    archived: true,
    lane: "sent",
    reason: "sent",
  },

  // A send still open.
  {
    name: "Nestor is checking the send",
    state: "uncertain",
    receiptCheck: "pending",
    lane: "working",
    reason: "checking_send",
  },
  {
    name: "Send turned into an emailed code step",
    state: "uncertain",
    receipt: "email_code",
    lane: "working",
    reason: "email_code",
  },
  {
    name: "a send with no receipt at all",
    state: "uncertain",
    lane: "unconfirmed",
    reason: "check_send",
  },
  {
    name: "an uncertain send",
    state: "uncertain",
    receipt: "uncertain",
    lane: "unconfirmed",
    reason: "check_send",
  },
  {
    name: "a check that ended without a finding",
    state: "uncertain",
    receipt: "uncertain",
    receiptCheck: "failed",
    lane: "unconfirmed",
    reason: "check_send",
  },
  {
    name: "an uncertain send whose listing closed later",
    stage: "hidden",
    hideOwner: "closed_listing",
    state: "uncertain",
    receipt: "uncertain",
    lane: "unconfirmed",
    reason: "check_send",
  },
  {
    name: "a send settled as not sent",
    state: "uncertain",
    receipt: "not_sent",
    lane: "not_sent",
    reason: "stopped",
  },

  // An older uncertain press is history once the attempt stopped.
  {
    name: "stopped after an uncertain press",
    state: "stopped",
    receipt: "uncertain",
    lane: "not_sent",
    reason: "stopped",
  },
  {
    name: "failed after an uncertain press",
    state: "failed",
    error: "The page did not load.",
    receipt: "uncertain",
    lane: "not_sent",
    reason: "failed",
  },
  {
    name: "closed after an uncertain press",
    state: "stopped",
    closed: true,
    receipt: "uncertain",
    lane: "not_sent",
    reason: "closed",
  },

  // Waiting on the person.
  {
    name: "an open question",
    state: "needs_you",
    items: [{}],
    lane: "needs_you",
    reason: "question",
  },
  {
    name: "a failed attempt with an open question",
    state: "failed",
    error: "The browser closed.",
    items: [{}],
    lane: "needs_you",
    reason: "question",
  },
  {
    name: "a sign-in holding a queued application",
    state: "queued",
    resume: READY,
    items: [{ kind: "sign_in" }],
    lane: "needs_you",
    reason: "sign_in",
  },
  {
    name: "a CAPTCHA holding a running application",
    state: "running",
    resume: READY,
    items: [{ kind: "captcha" }],
    lane: "needs_you",
    reason: "site_check",
  },
  {
    name: "a page step",
    state: "needs_you",
    items: [{ kind: "other" }],
    lane: "needs_you",
    reason: "page_step",
  },
  {
    name: "a sign-in outranks a question",
    state: "needs_you",
    items: [{}, { kind: "sign_in" }],
    lane: "needs_you",
    reason: "sign_in",
  },
  {
    name: "a handoff to the person's own browser",
    state: "needs_you",
    disposition: "blocked",
    items: [{ kind: "other", ownBrowser: true }],
    lane: "needs_you",
    reason: "own_browser",
  },
  {
    name: "a question does not hold a queued application",
    state: "queued",
    resume: READY,
    items: [{}],
    lane: "working",
    reason: "queued",
  },
  {
    name: "one parked question and one open",
    state: "needs_you",
    items: [{ parked: true }, {}],
    lane: "needs_you",
    reason: "question",
  },
  {
    name: "every question parked",
    state: "needs_you",
    items: [{ parked: true }],
    lane: "parked",
    reason: "parked",
  },
  {
    name: "a question before its resume approval",
    state: "needs_you",
    resume: { level: "aggressive", state: "ready" },
    items: [{}],
    lane: "needs_you",
    reason: "question",
  },
  {
    name: "queued behind an unapproved Aggressive resume",
    state: "queued",
    resume: { level: "aggressive", state: "ready" },
    lane: "awaiting_approval",
    reason: "resume_approval",
  },
  {
    name: "queued with an approved Aggressive resume",
    state: "queued",
    resume: { level: "aggressive", state: "ready", approved: true },
    lane: "working",
    reason: "queued",
  },
  {
    name: "a filled form",
    state: "ready",
    resume: READY,
    lane: "ready",
    reason: "ready_to_send",
  },
  {
    name: "a legacy ready row that declined",
    state: "ready",
    resume: READY,
    error: "Did not apply: the role is on site.",
    lane: "not_sent",
    reason: "declined",
  },

  // Says it waits on the person, with nothing open on this attempt: nobody
  // is sent to Needs you to find nothing there.
  {
    name: "waiting with no item on this attempt",
    state: "needs_you",
    items: [{ earlierAttempt: true }],
    lane: "not_sent",
    reason: "nothing_open",
  },
  {
    name: "waiting with no item at all",
    state: "needs_you",
    lane: "not_sent",
    reason: "nothing_open",
  },
  {
    name: "handed to the person's browser with no item left",
    state: "needs_you",
    disposition: "blocked",
    lane: "not_sent",
    reason: "blocked",
  },
  {
    name: "waiting with nothing open, and the worker is about to take it up again",
    state: "needs_you",
    resume: READY,
    accessRetryReady: true,
    lane: "working",
    reason: "queued",
  },
  {
    name: "the same, but its resume is not ready for Apply",
    state: "needs_you",
    resume: { level: "tailored", state: "writing" },
    accessRetryReady: true,
    lane: "not_sent",
    reason: "nothing_open",
  },

  // Working.
  {
    name: "filling in",
    state: "running",
    resume: READY,
    lane: "working",
    reason: "filling",
  },
  {
    name: "sending",
    state: "submitting",
    resume: READY,
    lane: "working",
    reason: "sending",
  },
  {
    name: "queued and claimable",
    state: "queued",
    resume: READY,
    lane: "working",
    reason: "queued",
  },
  {
    name: "queued while its resume is written",
    state: "queued",
    resume: { level: "tailored", state: "writing" },
    lane: "working",
    reason: "writing_resume",
  },
  {
    name: "queued with no resume yet",
    state: "queued",
    resume: null,
    lane: "working",
    reason: "writing_resume",
  },
  {
    name: "queued until Nestor restarts",
    state: "queued",
    resume: READY,
    error: NESTOR_REQUEST_REJECTED_MESSAGE,
    lane: "working",
    reason: "waiting_for_restart",
  },
  {
    name: "waiting for AI credit",
    state: "failed",
    resume: READY,
    error: AI_ACCESS_MESSAGES.funding,
    lane: "working",
    reason: "ai_funding",
  },
  {
    name: "waiting for an AI model",
    state: "failed",
    resume: READY,
    error: `Apply: ${AI_ACCESS_MESSAGES.route}`,
    lane: "working",
    reason: "ai_route",
  },
  {
    name: "waiting for a working AI key",
    state: "failed",
    resume: READY,
    error: AI_ACCESS_MESSAGES.authentication,
    lane: "working",
    reason: "ai_authentication",
  },
  {
    name: "waiting for access to the AI model",
    state: "failed",
    resume: READY,
    error: AI_ACCESS_MESSAGES.permission,
    lane: "working",
    reason: "ai_permission",
  },
  {
    name: "waiting for Nestor's AI service",
    state: "failed",
    resume: READY,
    error: AI_SERVICE_PAUSED_MESSAGE,
    lane: "working",
    reason: "ai_unavailable",
  },

  // A queued row the worker cannot claim says what it waits for.
  {
    name: "queued but its resume failed",
    state: "queued",
    resume: { level: "tailored", state: "failed" },
    lane: "not_sent",
    reason: "resume_failed",
  },
  {
    name: "queued but no longer shortlisted",
    stage: "found",
    state: "queued",
    resume: READY,
    lane: "not_sent",
    reason: "left_shortlist",
  },

  // Ended without sending, with the reason.
  {
    name: "could not apply",
    state: "failed",
    error: "The page did not load.",
    lane: "not_sent",
    reason: "failed",
  },
  {
    name: "a check found the send did not go out",
    state: "failed",
    error: "The site did not take the application.",
    receipt: "checked_not_sent",
    lane: "not_sent",
    reason: "checked_not_sent",
  },
  {
    name: "sent by hand after Apply failed with a question open",
    stage: "applied",
    state: "failed",
    error: "The browser closed.",
    items: [{}],
    trackerStatus: "applied",
    lane: "sent",
    reason: "sent",
  },
  {
    name: "posting closed",
    state: "stopped",
    closed: true,
    lane: "not_sent",
    reason: "closed",
  },
  {
    name: "the listing closed under an open question",
    stage: "hidden",
    hideOwner: "closed_listing",
    state: "failed",
    error: "The browser closed.",
    items: [{}],
    lane: "not_sent",
    reason: "failed",
  },
  {
    name: "the listing closed under a filled form",
    stage: "hidden",
    hideOwner: "closed_listing",
    state: "ready",
    lane: "not_sent",
    reason: "closed",
  },
  {
    name: "a legacy ready row that declined, its listing closed since",
    stage: "hidden",
    hideOwner: "closed_listing",
    state: "ready",
    resume: READY,
    error: "Did not apply: the role is on site.",
    lane: "not_sent",
    reason: "declined",
  },
  {
    name: "skipped",
    state: "stopped",
    disposition: "skipped",
    error: "Skipped in Needs you.",
    lane: "not_sent",
    reason: "skipped",
  },
  {
    name: "blocked and ended",
    state: "stopped",
    disposition: "blocked",
    error: "The site refused this browser.",
    lane: "not_sent",
    reason: "blocked",
  },
  {
    name: "the person stopped it",
    state: "stopped",
    error: APPLICATION_STOP_REASONS.person,
    lane: "not_sent",
    reason: "stopped_by_you",
  },
  {
    name: "the assistant stopped it",
    state: "stopped",
    error: APPLICATION_STOP_REASONS.assistant,
    lane: "not_sent",
    reason: "stopped_by_assistant",
  },
  {
    name: "the daily run was stopped",
    state: "stopped",
    error: APPLICATION_STOP_REASONS.daily_run_stop,
    lane: "not_sent",
    reason: "stopped_daily_run",
  },
  {
    name: "the person said it was not sent",
    state: "stopped",
    error: APPLICATION_NOT_SENT_BY_PERSON,
    receipt: "not_sent",
    lane: "not_sent",
    reason: "reported_not_sent",
  },
  {
    name: "stopped for an unapproved resume",
    state: "stopped",
    error: AGGRESSIVE_APPROVAL_REQUIRED_ERROR,
    lane: "not_sent",
    reason: "approval_required",
  },
  {
    name: "the same, its sentence saved with a stray space",
    state: "stopped",
    error: `${AGGRESSIVE_APPROVAL_REQUIRED_ERROR} `,
    lane: "not_sent",
    reason: "approval_required",
  },
  {
    name: "paused by the employer pacing limit",
    state: "stopped",
    error:
      "Paused by your per-employer pacing limit (2 applications to Acme in 7 days). Change this in Settings > Applying.",
    lane: "not_sent",
    reason: "paused_by_pacing",
  },
  {
    name: "paused by a site limit before starting",
    state: "stopped",
    sitePaused: true,
    error:
      'Paused by site application quota on jobs.example: "Weekly limit" (reset time unknown).',
    lane: "not_sent",
    reason: "paused_by_site_limit",
  },
  {
    name: "the model declined",
    state: "stopped",
    error: "Declined: the posting requires on-site work.",
    lane: "not_sent",
    reason: "stopped",
  },
  {
    name: "archived after stopping",
    state: "stopped",
    error: "Declined.",
    archived: true,
    lane: "not_sent",
    reason: "stopped",
  },
  {
    name: "declined before the state was saved, with a line break before the sentence",
    state: "ready",
    filledForm: true,
    error:
      "\u2003\n\t\ufeffThe model finished without sending: it asks for a licence.\r\n\u2028",
    lane: "not_sent",
    reason: "declined",
  },
];

const at = (minute: number) =>
  `2026-12-05T10:${String(minute).padStart(2, "0")}:00.000Z`;

function receiptFor(
  jobId: number,
  applicationId: number,
  kind: NonNullable<Case["receipt"]> | "confirmed",
): SubmissionOutcomeRecord {
  const notSent = kind === "not_sent" || kind === "checked_not_sent";
  if (kind === "confirmed")
    // A later record of the same send: it shares the key, not the id.
    return SubmissionOutcomeRecordSchema.parse({
      ...receiptFor(jobId, applicationId, "uncertain"),
      id: `outcome_${applicationId}_confirmed`,
      outcome: "submitted",
      verifiedAt: at(3),
      evidence: [
        {
          id: `evidence_${applicationId}_confirmed`,
          kind: "employer_site_state",
          observedAt: at(3),
          destination: { origin: "https://board.test", safePath: `/${jobId}` },
          artifactRefId: null,
          summary: "The site shows the application.",
        },
      ],
      retry: { eligible: false, blockReason: "submission_confirmed" },
    });
  return SubmissionOutcomeRecordSchema.parse({
    id: `outcome_${applicationId}`,
    preflightId: `pre_${applicationId}`,
    idempotencyKey: `send_${applicationId}`,
    authorityEnvelopeId: `application_${applicationId}`,
    authorityRevision: 1,
    runId: `application_run_${applicationId}`,
    jobId: String(jobId),
    resultId: `application_${applicationId}_attempt_1`,
    applicationRecordId: `application_${applicationId}`,
    outcome: notSent ? "not_submitted" : "outcome_uncertain",
    attemptedAt: at(0),
    verifiedAt: kind === "checked_not_sent" ? at(2) : null,
    evidence:
      kind === "checked_not_sent"
        ? [
            {
              id: `evidence_${applicationId}`,
              kind: "employer_site_state",
              observedAt: at(2),
              destination: {
                origin: "https://board.test",
                safePath: `/${jobId}`,
              },
              receiptCheck: {
                automatic: true,
                investigations: [
                  { channel: "employer_site", result: "no_receipt_observed" },
                ],
              },
              artifactRefId: null,
              summary: "The site shows no application.",
            },
          ]
        : [],
    retry:
      kind === "checked_not_sent"
        ? { eligible: false, blockReason: "policy_decision" }
        : notSent
          ? { eligible: true, blockReason: null }
          : { eligible: false, blockReason: "outcome_uncertain" },
    ...(kind === "checked_not_sent"
      ? { browserAction: { reason: "model_observed_outcome" } }
      : {}),
    ...(kind === "email_code"
      ? { browserAction: { reason: "awaiting_email_verification" } }
      : {}),
  });
}

/**
 * Writes a send to the ledger the way a later check does: the press as it
 * was first recorded, the confirmed record after it, and the send's key
 * pointing at the confirmed one. The application's own row is left alone.
 */
function confirmInLedger(
  store: JobStore,
  first: SubmissionOutcomeRecord,
  confirmed: SubmissionOutcomeRecord,
) {
  for (const record of [first, confirmed])
    store
      .sql("INSERT INTO send_outcomes (id, job_id, value) VALUES (?, ?, ?)")
      .run(record.id, record.jobId, JSON.stringify(record));
  const { outcome, id, attemptedAt, verifiedAt, evidence, retry, ...lineage } =
    confirmed;
  void [attemptedAt, verifiedAt, evidence, retry];
  store
    .sql(
      "INSERT INTO send_keys (id, idempotency_key, preflight_id, value) VALUES (?, ?, ?, ?)",
    )
    .run(
      `key_${lineage.idempotencyKey}`,
      lineage.idempotencyKey,
      lineage.preflightId,
      JSON.stringify({
        id: `key_${lineage.idempotencyKey}`,
        idempotencyKey: lineage.idempotencyKey,
        preflightId: lineage.preflightId,
        authorityEnvelopeId: lineage.authorityEnvelopeId,
        authorityRevision: lineage.authorityRevision,
        runId: lineage.runId,
        jobId: lineage.jobId,
        resultId: lineage.resultId,
        applicationRecordId: lineage.applicationRecordId,
        status: "resolved",
        revision: 2,
        createdAt: at(0),
        updatedAt: at(3),
        armedAt: at(0),
        outcomeId: id,
        outcome,
        revokedAt: null,
      }),
    );
}

function seed(store: JobStore, cases: readonly Case[]) {
  const { sql } = store;
  let taskId = 0;
  cases.forEach((entry, index) => {
    const jobId = index + 1;
    const stage = entry.stage ?? "shortlisted";
    sql(
      `INSERT INTO jobs (id, stage, stage_at, hide_owner, title, company, location, found_at, seen_at, source_label, url)
       VALUES (?, ?, 0, ?, ?, ?, 'Remote', 0, 0, 'Board', ?)`,
    ).run(
      jobId,
      stage,
      entry.hideOwner ?? null,
      `Role ${jobId}`,
      `Company ${jobId}`,
      `https://board.test/${jobId}`,
    );
    const resume = entry.resume === undefined ? READY : entry.resume;
    if (resume)
      sql(
        `INSERT INTO resumes (job_id, level, state, updated_at, approved_at) VALUES (?, ?, ?, 1, ?)`,
      ).run(
        jobId,
        resume.level ?? "tailored",
        resume.state ?? "ready",
        resume.approved ? 2 : null,
      );
    if (entry.state === null) {
      sql(
        "INSERT INTO tracker (job_id, status, status_at, applied_at) VALUES (?, ?, 1, 1)",
      ).run(jobId, entry.trackerStatus ?? "applied");
    } else {
      // Queue it the way Apply does, then put it in the state under test.
      // The application takes its job's id, so one number names both.
      sql(
        `INSERT INTO applications (id, job_id, mode, state, queued_at, updated_at)
         VALUES (?, ?, 'autonomous_submit', 'queued', 1, 1)`,
      ).run(jobId, jobId);
      const receipt = entry.receipt
        ? receiptFor(jobId, jobId, entry.receipt)
        : null;
      sql(
        `UPDATE applications SET state = ?, disposition = ?, posting_closed = ?,
           error = ?, submitted_at = ?, site_quota_paused = ?, attempt = ?,
           submission_outcome_id = ?, submission_outcome_json = ? WHERE job_id = ?`,
      ).run(
        entry.state,
        entry.disposition ?? null,
        entry.closed ? 1 : 0,
        entry.error ?? null,
        entry.state === "submitted" ? 5 : null,
        entry.sitePaused ? 1 : 0,
        entry.sitePaused ? 0 : 1,
        receipt?.id ?? null,
        receipt ? JSON.stringify(receipt) : null,
        jobId,
      );
      if (entry.trackerStatus)
        sql("UPDATE tracker SET status = ? WHERE job_id = ?").run(
          entry.trackerStatus,
          jobId,
        );
      if (entry.ledger === "confirmed" && receipt)
        confirmInLedger(store, receipt, receiptFor(jobId, jobId, "confirmed"));
    }
    if (entry.accessRetryReady)
      sql(
        `INSERT INTO application_details (application_id, attempt, resume_artifact_json, profile_digest, access_recheck)
         VALUES (?, 1, '{}', '', 2)`,
      ).run(jobId);
    if (entry.filledForm)
      sql(
        `INSERT INTO application_details (application_id, attempt, resume_artifact_json, execution_json, review_json, profile_digest)
         VALUES (?, 1, '{}', '{}', '{"answers":[{}]}', '')`,
      ).run(jobId);
    if (entry.receiptCheck)
      sql(
        "INSERT INTO application_receipt_checks (application_id, attempt, interruption) VALUES (?, 1, ?)",
      ).run(
        jobId,
        entry.receiptCheck === "pending" ? null : entry.receiptCheck,
      );
    for (const [position, item] of (entry.items ?? []).entries()) {
      taskId += 1;
      sql(
        `INSERT INTO needs_you (id, kind, answer_key, country, site_origin, prompt, input, options_json, opened_at, parked_at, blocked_url)
         VALUES (?, ?, ?, '', '', ?, 'text', '[]', 1, ?, ?)`,
      ).run(
        taskId,
        item.kind ?? "question",
        `key_${taskId}`,
        `Prompt ${taskId}`,
        item.parked ? 2 : null,
        item.ownBrowser ? `https://board.test/${jobId}/apply` : null,
      );
      sql(
        `INSERT INTO application_needs_you (application_id, attempt, field_key, task_id) VALUES (?, ?, ?, ?)`,
      ).run(jobId, item.earlierAttempt ? 0 : 1, `field_${position}`, taskId);
    }
    if (entry.archived)
      sql("UPDATE tracker SET archived_at = 9 WHERE job_id = ?").run(jobId);
  });
}

function open(cases: readonly Case[]) {
  const store = openJobStore(":memory:");
  onTestFinished(() => store.close());
  seed(store, cases);
  return store;
}

it.each(CASES.map((entry, index) => [entry.name, entry, index] as const))(
  "%s",
  (_name, entry, index) => {
    const store = open(CASES);
    const jobId = index + 1;
    const status = readApplicationStatuses(store.sql, [jobId]).get(jobId);
    expect(status).toEqual({
      lane: entry.lane,
      reason: entry.reason,
      archived: entry.archived === true,
      live:
        !entry.archived && entry.lane !== "sent" && entry.lane !== "not_sent",
    });
  },
);

it("names a lane for every reason and never two", () => {
  for (const entry of CASES)
    expect(laneOfReason(entry.reason)).toBe(entry.lane);
  // The table is complete: every reason the words name has a row here.
  expect([...new Set(CASES.map((entry) => entry.reason))].sort()).toEqual(
    [...applicationReasonValues].sort(),
  );
});

it("gives SQL the lane and live the readers give", () => {
  const store = open(CASES);
  const rows = store
    .sql(
      `SELECT s.job_id, s.lane, s.reason, s.live, s.archived FROM ${APPLICATION_STATUS_VIEW} s ORDER BY s.job_id`,
    )
    .all() as {
    job_id: number;
    lane: string;
    reason: string;
    live: number;
    archived: number;
  }[];
  expect(rows).toHaveLength(CASES.length);
  for (const row of rows) {
    const entry = CASES[row.job_id - 1]!;
    expect([row.lane, row.reason, row.live === 1, row.archived === 1]).toEqual([
      entry.lane,
      entry.reason,
      !entry.archived && entry.lane !== "sent" && entry.lane !== "not_sent",
      entry.archived === true,
    ]);
  }
});

it("counts every unarchived application in exactly one lane", () => {
  const store = open(CASES);
  const counts = readApplicationStatusCounts(store.sql);
  const active = CASES.filter((entry) => !entry.archived);
  for (const lane of applicationLaneValues)
    expect([lane, counts.lanes[lane]]).toEqual([
      lane,
      active.filter((entry) => entry.lane === lane).length,
    ]);
  expect(Object.values(counts.lanes).reduce((sum, n) => sum + n, 0)).toBe(
    active.length,
  );
  expect(Object.values(counts.reasons).reduce((sum, n) => sum + n, 0)).toBe(
    active.length,
  );
  expect(counts.archived).toBe(CASES.filter((entry) => entry.archived).length);
  // "Sent in all" keeps the archived ones.
  expect(counts.sentInAll).toBe(
    CASES.filter((entry) => entry.lane === "sent").length,
  );
});

it("lists exactly the jobs it counted", () => {
  const store = open(CASES);
  const counts = readApplicationStatusCounts(store.sql);
  for (const lane of applicationLaneValues) {
    const ids = jobIdsInLanes(store.sql, [lane]);
    expect([lane, ids.length]).toEqual([lane, counts.lanes[lane]]);
    expect(ids).toEqual(
      CASES.flatMap((entry, index) =>
        entry.lane === lane && !entry.archived ? [index + 1] : [],
      ),
    );
  }
});

it("keeps a Needs you item only while a live application waits on it", () => {
  const cases: Case[] = [
    {
      name: "waiting",
      state: "needs_you",
      items: [{}],
      lane: "needs_you",
      reason: "question",
    },
    {
      name: "archived",
      state: "failed",
      error: "x",
      items: [{}],
      archived: true,
      lane: "needs_you",
      reason: "question",
    },
    {
      name: "stopped",
      state: "stopped",
      items: [{}],
      lane: "not_sent",
      reason: "stopped",
    },
    {
      name: "closed",
      state: "stopped",
      closed: true,
      items: [{}],
      lane: "not_sent",
      reason: "closed",
    },
    {
      name: "skipped",
      state: "stopped",
      disposition: "skipped",
      items: [{}],
      lane: "not_sent",
      reason: "skipped",
    },
    {
      name: "ready",
      state: "ready",
      items: [{}],
      lane: "ready",
      reason: "ready_to_send",
    },
    {
      name: "parked",
      state: "needs_you",
      items: [{ parked: true }],
      lane: "parked",
      reason: "parked",
    },
  ];
  const store = open(cases);
  // A stop resolves its own items; reopen them to prove the rule alone hides them.
  store.sql("UPDATE needs_you SET resolved_at = NULL").run();
  store
    .sql(
      `INSERT INTO needs_you (id, kind, answer_key, country, site_origin, prompt, input, options_json, opened_at)
       VALUES (90, 'question', 'standalone', '', '', 'Standalone', 'text', '[]', 1)`,
    )
    .run();
  const open_ = (
    store
      .sql(
        `SELECT t.id FROM needs_you t WHERE t.resolved_at IS NULL AND ${NEEDS_YOU_ITEM_IS_OPEN_WORK} ORDER BY t.id`,
      )
      .all() as { id: number }[]
  ).map((row) => row.id);
  // The waiting application's item, the parked one, and the one no application holds.
  expect(open_).toEqual([1, 7, 90]);
});

it("moves with the facts: archive and restore, park and unpark", () => {
  const store = open([
    { name: "stopped", state: "stopped", lane: "not_sent", reason: "stopped" },
    {
      name: "waiting",
      state: "needs_you",
      items: [{}],
      lane: "needs_you",
      reason: "question",
    },
  ]);
  const read = (jobId: number) =>
    readApplicationStatuses(store.sql, [jobId]).get(jobId)!;
  store.sql("UPDATE tracker SET archived_at = 5 WHERE job_id = 1").run();
  expect(read(1)).toMatchObject({
    lane: "not_sent",
    archived: true,
    live: false,
  });
  expect(readApplicationStatusCounts(store.sql).lanes.not_sent).toBe(0);
  store.sql("UPDATE tracker SET archived_at = NULL WHERE job_id = 1").run();
  expect(read(1)).toMatchObject({ lane: "not_sent", archived: false });
  expect(readApplicationStatusCounts(store.sql).lanes.not_sent).toBe(1);

  store.sql("UPDATE needs_you SET parked_at = 5 WHERE id = 1").run();
  expect(read(2)).toMatchObject({
    lane: "parked",
    reason: "parked",
    live: true,
  });
  store.sql("UPDATE needs_you SET parked_at = NULL WHERE id = 1").run();
  expect(read(2)).toMatchObject({ lane: "needs_you", reason: "question" });
  // Archiving a waiting application takes it out of every live reading.
  store.sql("UPDATE tracker SET archived_at = 5 WHERE job_id = 2").run();
  expect(read(2)).toMatchObject({
    lane: "needs_you",
    archived: true,
    live: false,
  });
});

it("archives exactly what ended, and brings back what Apply takes up again", () => {
  const store = open(CASES);
  const tracker = createTrackerStore(store);
  const all = CASES.map((_entry, index) => index + 1);
  const read = () => readApplicationStatuses(store.sql, all);
  const before = read();
  const counted = readApplicationStatusCounts(store.sql);

  // "Archive everything": only an application that ended goes.
  tracker.setArchived(all, true);
  const archived = read();
  const moved: number[] = [];
  CASES.forEach((entry, index) => {
    const jobId = index + 1;
    const ended =
      (entry.lane === "not_sent" && entry.state !== "queued") ||
      ["rejected", "withdrawn", "no_reply"].includes(entry.trackerStatus ?? "");
    expect([entry.name, archived.get(jobId)!.archived]).toEqual([
      entry.name,
      entry.archived === true || ended,
    ]);
    // Archiving never changes where an application stands.
    expect([entry.name, archived.get(jobId)!.reason]).toEqual([
      entry.name,
      entry.reason,
    ]);
    if (!entry.archived && ended) moved.push(jobId);
  });
  // Everything still waiting or under way is untouched, by id and by count.
  const after = readApplicationStatusCounts(store.sql);
  for (const lane of applicationLaneValues)
    if (lane !== "not_sent" && lane !== "sent")
      expect([
        lane,
        jobIdsInLanes(store.sql, [lane]),
        after.lanes[lane],
      ]).toEqual([
        lane,
        all.filter(
          (id) => before.get(id)!.live && before.get(id)!.lane === lane,
        ),
        counted.lanes[lane],
      ]);
  expect(jobIdsInLanes(store.sql, ["not_sent"])).toEqual(
    all.filter((id) => {
      const entry = CASES[id - 1]!;
      return entry.lane === "not_sent" && entry.state === "queued";
    }),
  );
  expect(after.sentInAll).toBe(counted.sentInAll);

  // Restore them: every application reads exactly as it did.
  tracker.setArchived(moved, false);
  expect(read()).toEqual(before);
  expect(readApplicationStatusCounts(store.sql)).toEqual(counted);

  // An archived row Apply takes up again comes back on its own.
  const declined = CASES.findIndex((entry) => entry.reason === "declined") + 1;
  tracker.setArchived([declined], true);
  expect(read().get(declined)).toMatchObject({ archived: true, live: false });
  store
    .sql(
      "UPDATE applications SET state = 'queued', error = NULL WHERE job_id = ?",
    )
    .run(declined);
  expect(read().get(declined)).toEqual({
    lane: "working",
    reason: "queued",
    archived: false,
    live: true,
  });
});

it("lists under each Applications filter exactly the rows its chip counted", () => {
  const store = open(CASES);
  const tracker = createTrackerStore(store);
  const { counts } = tracker.list({ limit: 1 });
  const seen = new Map<number, string>();
  for (const filter of trackerFilterStatusValues) {
    const rows = [...tracker.each({ statuses: [filter] })];
    expect([filter, rows.length]).toEqual([filter, counts[filter]]);
    for (const row of rows) {
      // Each application sits under exactly one filter, the one its lane names.
      expect([row.id, seen.get(row.id)]).toEqual([row.id, undefined]);
      seen.set(row.id, filter);
      expect([row.id, filter]).toEqual([
        row.id,
        row.lane === "sent" ? row.status : TRACKER_FILTER_OF_LANE[row.lane],
      ]);
    }
  }
  // Together the filters hold every application the person has not archived.
  expect([...seen.keys()].sort((a, b) => a - b)).toEqual(
    CASES.flatMap((entry, index) => (entry.archived ? [] : [index + 1])),
  );
  expect(
    [...tracker.each({ archived: true })]
      .map((row) => row.id)
      .sort((a, b) => a - b),
  ).toEqual(
    CASES.flatMap((entry, index) => (entry.archived ? [index + 1] : [])),
  );
  // The Unconfirmed quick filter is the unconfirmed lane, nothing more.
  expect(
    [...tracker.each({ activity: "unconfirmed" })].map((row) => row.id),
  ).toEqual(
    [...tracker.each({ statuses: ["unconfirmed"] })].map((row) => row.id),
  );
});

/** Every seeded item with the application it is linked to, all reopened. */
function reopenedLinks(store: JobStore) {
  // A stop resolves its own items; reopen them so the rule alone decides.
  store.sql("UPDATE needs_you SET resolved_at = NULL").run();
  return store
    .sql(
      `SELECT n.task_id AS taskId, a.job_id AS jobId, a.state, a.attempt AS attempt,
         n.attempt AS linkAttempt, nt.kind,
         ${liveApplicationWaitsOnItem("nt")} AS waits
       FROM application_needs_you n JOIN applications a ON a.id = n.application_id
       JOIN needs_you nt ON nt.id = n.task_id ORDER BY n.task_id`,
    )
    .all() as {
    taskId: number;
    jobId: number;
    state: string;
    attempt: number;
    linkAttempt: number;
    kind: string;
    waits: number;
  }[];
}

it("holds an item up only for a live application that waits on it", () => {
  // The same tests the rule makes, said again in the table's own terms, so
  // the short form Needs you reads cannot drift from the rule unnoticed.
  const extra: Case[] = [
    {
      name: "archived while waiting",
      state: "needs_you",
      items: [{}],
      archived: true,
      lane: "needs_you",
      reason: "question",
    },
    {
      name: "stopped with its question left open",
      state: "stopped",
      items: [{}],
      lane: "not_sent",
      reason: "stopped",
    },
    {
      name: "closed with its question left open",
      state: "needs_you",
      closed: true,
      items: [{}],
      lane: "not_sent",
      reason: "closed",
    },
    {
      name: "skipped with its question left open",
      state: "needs_you",
      disposition: "skipped",
      items: [{}],
      lane: "not_sent",
      reason: "skipped",
    },
    {
      name: "a filled form with an old question",
      state: "ready",
      items: [{}],
      lane: "ready",
      reason: "ready_to_send",
    },
    {
      name: "an uncertain send with an old question",
      state: "uncertain",
      items: [{}],
      lane: "unconfirmed",
      reason: "check_send",
    },
  ];
  const cases = [...CASES, ...extra];
  const store = open(cases);
  const links = reopenedLinks(store);
  const statuses = readApplicationStatuses(
    store.sql,
    cases.map((_entry, index) => index + 1),
  );
  expect(links.length).toBeGreaterThan(20);
  for (const link of links) {
    const entry = cases[link.jobId - 1]!;
    const waits =
      link.linkAttempt === link.attempt &&
      (["needs_you", "failed"].includes(link.state) ||
        (link.kind !== "question" &&
          ["queued", "running"].includes(link.state)));
    expect([entry.name, link.waits === 1]).toEqual([
      entry.name,
      waits && statuses.get(link.jobId)!.live,
    ]);
  }
  // Each reading is exercised: some items held up, some not.
  expect(new Set(links.map((link) => link.waits))).toEqual(new Set([0, 1]));
});

it("narrows a lane only to the states it can come from", () => {
  const store = open(CASES);
  const counts = readApplicationStatusCounts(store.sql);
  // Needs you's two lists count what the lanes count.
  expect(countApplicationActions(store.sql)).toEqual({
    ready: counts.lanes.ready,
    unconfirmed: counts.lanes.unconfirmed,
  });
  const applications = createApplicationStore(store);
  for (const [state, lane] of [
    ["ready", "ready"],
    ["uncertain", "unconfirmed"],
  ] as const)
    expect(
      applications
        .listApplications({ state, limit: 200 })
        .rows.map((row) => row.jobId)
        .sort((a, b) => a - b),
    ).toEqual(jobIdsInLanes(store.sql, [lane]));
  // Nothing Apply is working on sits outside the states Activity looks in.
  expect(
    store
      .sql(
        `SELECT s.job_id FROM ${APPLICATION_STATUS_VIEW} s
         JOIN applications a ON a.id = s.application_id
         WHERE s.lane = 'working' AND NOT (${APPLICATION_MAY_BE_WORKING})`,
      )
      .all(),
  ).toEqual([]);
  // "Sent in all" is every sent application, however it is counted.
  expect(countSentInAll(store.sql)).toBe(counts.sentInAll);
  expect(store.stageCounts().sentInAll ?? store.stageCounts().applied).toBe(
    counts.sentInAll,
  );
});

it("never compiles the rule again to read it", () => {
  // The rule makes a statement long. SQLite compiles a statement again when
  // a value it read while planning is bound once more, which for these would
  // cost more than running them (statements.ts, `fixedPlan`). It asks the
  // authorizer about every table and column each time it compiles.
  const store = open(CASES);
  const tracker = createTrackerStore(store);
  const applications = createApplicationStore(store);
  const home = createHomeStore(store);
  const activity = createActivityStore(store);
  const needsYou = createNeedsYouStore(store, () => undefined);
  const resumes = createResumeStore(store);
  const readers: Record<string, () => unknown> = {
    "applications list": () => tracker.list({ limit: 50 }),
    "applications filter": () =>
      tracker.list({
        limit: 50,
        statuses: ["applying", "needs_you", "applied"],
      }),
    "applications search": () =>
      tracker.list({ limit: 50, text: "role", company: "Company 3" }),
    "one application": () => tracker.getRow(1),
    home: () => home.summary({ utcOffsetMinutes: 0 }),
    "needs you counts": () => needsYou.counts(),
    "needs you list": () => needsYou.list({ limit: 50, kind: "question" }),
    "needs you details": () => needsYou.details(1),
    activity: () => activity.feed(),
    "sidebar counts": () => store.stageCounts(),
    "forms to send": () =>
      applications.listApplications({ state: "ready", limit: 50 }),
    "applications for jobs": () => applications.forJobs([1, 2, 3]),
    "shortlisted statuses": () =>
      resumes.statusCounts(JobFilterSchema.parse({ stage: "shortlisted" })),
    "shortlisted filter": () =>
      store.listJobs({
        stage: "shortlisted",
        shortlistStatus: "needs_you",
        limit: 50,
      }),
    "shortlisted applications": () => resumes.shortlistApplications([1, 2, 3]),
    "command palette": () => store.searchPalette("role", 8),
  };
  // Setting the authorizer makes every statement compile once more, so it
  // goes on first and each reader then runs until its statements are ready.
  let asked = 0;
  store.db.setAuthorizer(() => {
    asked += 1;
    return 0;
  });
  for (const read of Object.values(readers)) {
    read();
    read();
  }
  for (const [name, read] of Object.entries(readers)) {
    asked = 0;
    read();
    // A text search and the ledger's version each compile a line of their
    // own (a handful of questions). The rule alone asks hundreds.
    expect([name, asked < 150]).toEqual([name, true]);
  }
});

it("counts as Apply's work only what runs or what its worker can take", () => {
  const cases: Case[] = [
    {
      name: "filling in",
      state: "running",
      resume: READY,
      lane: "working",
      reason: "filling",
    },
    {
      name: "queued and claimable",
      state: "queued",
      resume: READY,
      lane: "working",
      reason: "queued",
    },
    {
      name: "waiting, about to be taken up again",
      state: "needs_you",
      resume: READY,
      accessRetryReady: true,
      lane: "working",
      reason: "queued",
    },
    {
      name: "queued while its resume is written",
      state: "queued",
      resume: { level: "tailored", state: "writing" },
      lane: "working",
      reason: "writing_resume",
    },
    {
      name: "queued with no resume yet",
      state: "queued",
      resume: null,
      lane: "working",
      reason: "writing_resume",
    },
    {
      name: "waiting for AI credit",
      state: "failed",
      resume: READY,
      error: AI_ACCESS_MESSAGES.funding,
      lane: "working",
      reason: "ai_funding",
    },
    {
      name: "queued until Nestor restarts",
      state: "queued",
      resume: READY,
      error: NESTOR_REQUEST_REJECTED_MESSAGE,
      lane: "working",
      reason: "waiting_for_restart",
    },
    {
      name: "waiting with nothing open",
      state: "needs_you",
      lane: "not_sent",
      reason: "nothing_open",
    },
  ];
  const store = open(cases);
  const counts = readApplicationStatusCounts(store.sql);
  expect(counts.lanes.working).toBe(7);
  // "Apply is working on 3", and each of the rest says what it waits for.
  expect(applyWorkCounts(counts)).toEqual({
    underWay: 3,
    waitingForResume: 2,
    waitingForAi: 1,
    waitingForRestart: 1,
  });
  // What the rule calls queued is what the worker's own test would take.
  // (A restart wait is held back by the worker's memory of the refusal, not
  // by its test, so it is asked about with that application named.)
  const restartWait =
    cases.findIndex((entry) => entry.reason === "waiting_for_restart") + 1;
  const claimable = [
    ...createApplicationStore(store).claimableWork(new Set([restartWait]), {
      settledBy: Date.now(),
      activeIds: [],
    }),
  ]
    .map((row) => row.id)
    .sort((a, b) => a - b);
  expect(claimable).toEqual(
    cases.flatMap((entry, index) =>
      entry.reason === "queued" ? [index + 1] : [],
    ),
  );
  // Activity lists Apply's work without the two that wait for a resume.
  const listed = createActivityStore(store)
    .feed()
    .applications.map((row) => row.jobId)
    .sort((a, b) => a - b);
  expect(listed).toEqual(
    cases.flatMap((entry, index) =>
      entry.lane === "working" && entry.reason !== "writing_resume"
        ? [index + 1]
        : [],
    ),
  );
});

it("sends nobody to Needs you for an application with nothing to answer", () => {
  // Its only question belongs to an earlier attempt.
  const store = open([
    {
      name: "waiting with no item on this attempt",
      state: "needs_you",
      items: [{ earlierAttempt: true }],
      lane: "not_sent",
      reason: "nothing_open",
    },
    {
      name: "waiting on an open question",
      state: "needs_you",
      items: [{}],
      lane: "needs_you",
      reason: "question",
    },
  ]);
  const counts = readApplicationStatusCounts(store.sql);
  expect([counts.lanes.needs_you, counts.lanes.not_sent]).toEqual([1, 1]);
  // One waiting application, one card, and one application behind that card.
  const workload = readNeedsYouWorkload(store);
  expect([workload.cards, workload.blocked]).toEqual([1, 1]);
  expect(jobIdsInLanes(store.sql, ["needs_you"])).toEqual([2]);
  // It did not send, so the person can archive it or apply again.
  const tracker = createTrackerStore(store);
  expect(
    [...tracker.each({ statuses: ["not_sent"] })].map((row) => row.id),
  ).toEqual([1]);
  expect(
    [...tracker.each({ statuses: ["needs_you"] })].map((row) => row.id),
  ).toEqual([2]);
});

it("offers Send only for a filled form waiting to be sent", () => {
  // Send follows the lane, never the stored state: a row can still be stored
  // as `ready` after its run declined, its listing closed or the site
  // blocked it, and none of those is a form to send.
  const store = open(CASES);
  const rows = new Map(
    createApplicationStore(store)
      .forJobs(CASES.map((_entry, index) => index + 1))
      .map((row) => [row.jobId, row]),
  );
  const storedAsReady: string[] = [];
  CASES.forEach((entry, index) => {
    const row = rows.get(index + 1);
    if (!row) return;
    expect([entry.name, applicationOffersSend(row.status)]).toEqual([
      entry.name,
      entry.lane === "ready",
    ]);
    if (entry.state === "ready" && !entry.disposition && !entry.closed)
      storedAsReady.push(`${entry.name}: ${row.status.reason}`);
  });
  expect(storedAsReady).toEqual([
    "a filled form: ready_to_send",
    "a legacy ready row that declined: declined",
    "the listing closed under a filled form: closed",
    // The decline is what ended it, so it still reads as declined.
    "a legacy ready row that declined, its listing closed since: declined",
    "declined before the state was saved, with a line break before the sentence: declined",
  ]);
  // The lists of forms to send hold the one form, and nothing else.
  expect(jobIdsInLanes(store.sql, ["ready"])).toEqual([
    CASES.findIndex((entry) => entry.name === "a filled form") + 1,
  ]);
  expect(countApplicationActions(store.sql).ready).toBe(1);
});

it("asks the person to settle a send only when nobody else can", () => {
  const store = open(CASES);
  const statuses = readApplicationStatuses(
    store.sql,
    CASES.map((_entry, index) => index + 1),
  );
  const asked: string[] = [];
  const nestorHasIt: string[] = [];
  CASES.forEach((entry, index) => {
    const status = statuses.get(index + 1)!;
    if (applicationSendNeedsSettling(status)) asked.push(entry.name);
    if (nestorIsSettlingSend(status)) nestorHasIt.push(entry.name);
  });
  // An older press on an attempt that stopped, failed or closed since, a
  // send Nestor is checking and a code it is entering are not in this list.
  expect(asked).toEqual([
    "a send with no receipt at all",
    "an uncertain send",
    "a check that ended without a finding",
    "an uncertain send whose listing closed later",
  ]);
  expect(nestorHasIt).toEqual([
    "Nestor is checking the send",
    "Send turned into an emailed code step",
  ]);
});

it("calls a send the ledger has confirmed sent on every reading", () => {
  // Two presses left unsure. A later check wrote one confirmation to the send
  // ledger, and that application's row does not show it yet. It is sent: not
  // a send for the person to settle, and counted with the rest.
  const store = open([
    {
      name: "confirmed in the ledger",
      state: "uncertain",
      receipt: "uncertain",
      ledger: "confirmed",
      lane: "sent",
      reason: "sent",
    },
    {
      name: "still unsure",
      state: "uncertain",
      receipt: "uncertain",
      lane: "unconfirmed",
      reason: "check_send",
    },
  ]);
  expect(readApplicationStatuses(store.sql, [1, 2])).toEqual(
    new Map([
      [1, { lane: "sent", reason: "sent", archived: false, live: false }],
      [
        2,
        {
          lane: "unconfirmed",
          reason: "check_send",
          archived: false,
          live: true,
        },
      ],
    ]),
  );
  // Applications: under Applied, and out of Unconfirmed, list and chip alike.
  const tracker = createTrackerStore(store);
  const listed = (filter: Parameters<typeof tracker.each>[0]) =>
    [...tracker.each(filter)].map((row) => row.id);
  expect(listed({ statuses: ["applied"] })).toEqual([1]);
  expect(listed({ statuses: ["unconfirmed"] })).toEqual([2]);
  expect(listed({ activity: "unconfirmed" })).toEqual([2]);
  const { counts } = tracker.list({ limit: 1 });
  expect([counts.applied, counts.unconfirmed]).toEqual([1, 1]);
  // Home, Needs you and the sidebar count the same.
  const { applications } = createHomeStore(store).summary({
    utcOffsetMinutes: 0,
  });
  expect([
    applications.lanes.sent,
    applications.lanes.unconfirmed,
    applications.sentInAll,
  ]).toEqual([1, 1, 1]);
  expect(countApplicationActions(store.sql).unconfirmed).toBe(1);
  expect(
    createApplicationStore(store)
      .listApplications({ state: "uncertain", limit: 50 })
      .rows.map((row) => row.jobId),
  ).toEqual([2]);
  expect(store.stageCounts().sentInAll).toBe(1);
});

it("opens from Home's Apply step exactly the approved jobs it counted", () => {
  const store = open([
    {
      name: "skipped, then approved again",
      state: "stopped",
      disposition: "skipped",
      error: "Skipped.",
      lane: "not_sent",
      reason: "skipped",
    },
    {
      name: "a send still to check",
      state: "uncertain",
      receipt: "uncertain",
      lane: "unconfirmed",
      reason: "check_send",
    },
    {
      name: "waiting on a question",
      state: "needs_you",
      items: [{}],
      lane: "needs_you",
      reason: "question",
    },
  ]);
  // Two more jobs with no application yet: one at the employer whose other
  // application waits on that question, one somewhere else.
  for (const [id, company] of [
    [4, "Company 3"],
    [5, "Company 5"],
  ] as const)
    store
      .sql(
        `INSERT INTO jobs (id, stage, stage_at, title, company, location, found_at, seen_at, source_label, url)
         VALUES (?, 'shortlisted', 1, ?, ?, 'Remote', 0, 0, 'Board', ?)`,
      )
      .run(id, `Role ${id}`, company, `https://board.test/${id}`);
  approveOriginalResumesForTests(store, [1, 2, 3, 4, 5]);

  const approved = JobFilterSchema.parse({ stage: "resume" });
  const takesNow = JobFilterSchema.parse({
    stage: "resume",
    shortlistStatus: "apply_now",
  });
  const listed = () =>
    store
      .listJobs({ ...takesNow, limit: 50 })
      .rows.map((row) => row.id)
      .sort((a, b) => a - b);
  // Five approved jobs, two of which "Apply to all" takes now: not the send
  // still to check, not the one waiting on its question, and not the other
  // role at that employer.
  expect(store.countJobs(approved)).toBe(5);
  expect(listed()).toEqual([1, 5]);
  expect(store.countJobs(takesNow)).toBe(2);
  expect(
    createHomeStore(store).summary({ utcOffsetMinutes: 0 }).readyToApply,
  ).toBe(2);
  // The short employer test agrees with the one bulk Apply reports by.
  const holding = readEmployerRowsHoldingApply(store);
  for (const [id, company] of [
    [1, "Company 1"],
    [4, "Company 3"],
    [5, "Company 5"],
  ] as const)
    expect([id, employerHoldsApply(holding, id, company)]).toEqual([
      id,
      buildEmployerNeedsYouSummaryForJob(holding, id, company) !== null,
    ]);

  // And a press on "Apply to all" queues exactly those.
  const result = createApplicationStore(store).applyJobs({
    selection: { filter: approved, except: [] },
    bulk: true,
    skipEmployersWithOpenNeedsYou: true,
  });
  expect([...result.queuedJobIds].sort((a, b) => a - b)).toEqual([1, 5]);
  expect(result.skipped.map((skip) => [skip.jobId, skip.reason])).toEqual([
    [4, "employer_needs_you"],
  ]);
  // Nothing is left for the step to count, and the filter is empty with it.
  expect(listed()).toEqual([]);
  expect(
    createHomeStore(store).summary({ utcOffsetMinutes: 0 }).readyToApply,
  ).toBe(0);
});

it("counts each stage within the search a stage chip keeps", () => {
  // A stage chip keeps the search, the company and the tag. Its number must
  // be the rows it then lists, not every application in that stage.
  const store = open(CASES);
  const tracker = createTrackerStore(store);
  const company = `Company ${CASES.findIndex((entry) => entry.name === "an open question") + 1}`;
  const all = tracker.list({ limit: 1 });
  expect(all.matchingCounts).toEqual(all.counts);
  expect(all.counts.needs_you).toBeGreaterThan(3);
  store
    .sql(
      "INSERT INTO tracker_tags (job_id, tag) VALUES (1, 'keep'), (30, 'keep'), (40, 'keep')",
    )
    .run();
  for (const scope of [
    { company },
    { text: "Role 2" },
    { tag: "keep" },
    { company, text: "Role" },
  ]) {
    const page = tracker.list({ ...scope, limit: 1 });
    // The whole-profile counts stay what they were.
    expect(page.counts).toEqual(all.counts);
    let listed = 0;
    for (const filter of trackerFilterStatusValues) {
      const rows = [...tracker.each({ ...scope, statuses: [filter] })];
      expect([scope, filter, rows.length]).toEqual([
        scope,
        filter,
        page.matchingCounts![filter],
      ]);
      listed += rows.length;
    }
    expect(listed).toBe(page.total);
    expect(listed).toBeGreaterThan(0);
  }
  // One of several waiting applications is at this employer.
  expect(tracker.list({ company, limit: 1 }).matchingCounts!.needs_you).toBe(1);
});

it("names an ended application on its Shortlisted row exactly when the list files the job under it", () => {
  const approved: Resume = {
    level: "tailored",
    state: "ready",
    approved: true,
  };
  const cases: Case[] = [
    // To review, each with a ready Tailored resume.
    {
      name: "blocked",
      state: "stopped",
      disposition: "blocked",
      error: "The site refused this browser.",
      lane: "not_sent",
      reason: "blocked",
    },
    {
      name: "a legacy ready row that declined",
      state: "ready",
      error: "Did not apply: the role is on site.",
      lane: "not_sent",
      reason: "declined",
    },
    {
      name: "marked not sent by the person",
      state: "stopped",
      error: APPLICATION_NOT_SENT_BY_PERSON,
      receipt: "not_sent",
      lane: "not_sent",
      reason: "reported_not_sent",
    },
    {
      name: "stopped while its resume is rewritten",
      state: "stopped",
      error: "Declined.",
      resume: { level: "tailored", state: "writing" },
      lane: "not_sent",
      reason: "stopped",
    },
    // Approved since the application ended: the ending is history.
    {
      name: "skipped, then approved again",
      stage: "resume",
      state: "stopped",
      disposition: "skipped",
      error: "Skipped.",
      resume: approved,
      lane: "not_sent",
      reason: "skipped",
    },
    // In play or failed: the application itself leads the row.
    {
      name: "could not apply",
      state: "failed",
      error: "The page did not load.",
      lane: "not_sent",
      reason: "failed",
    },
    {
      name: "an open question",
      state: "needs_you",
      items: [{}],
      lane: "needs_you",
      reason: "question",
    },
  ];
  const store = open(cases);
  const ids = cases.map((_entry, index) => index + 1);
  const rows = createResumeStore(store).shortlistApplications(ids);
  const filed = new Set<number>();
  for (const stage of ["shortlisted", "resume"] as const)
    for (const shortlistStatus of ["stopped", "not_sent"] as const)
      for (const row of store.listJobs({ stage, shortlistStatus, limit: 50 })
        .rows)
        filed.add(row.id);
  expect([...filed].sort((a, b) => a - b)).toEqual([1, 2, 3]);
  for (const id of ids)
    expect([
      cases[id - 1]!.name,
      rows.get(id)?.endedApplication?.shown === true,
    ]).toEqual([cases[id - 1]!.name, filed.has(id)]);
  // The other four are not an ended application to name: a resume that has
  // more to say, an approval since, and two applications that lead themselves.
  expect(ids.map((id) => rows.get(id)?.application?.reason ?? null)).toEqual([
    null,
    null,
    null,
    null,
    null,
    "failed",
    "question",
  ]);
});

it("keeps an archived application out of Shortlisted and Home", () => {
  // Two jobs. Apply could not finish one, and its failure shows on
  // Shortlisted until the person archives it. The other's posting was found
  // closed, which stays true of the job after its application is archived.
  const store = open([
    {
      name: "could not apply",
      stage: "resume",
      state: "failed",
      error: "The page did not load.",
      resume: { level: "tailored", state: "ready", approved: true },
      lane: "not_sent",
      reason: "failed",
    },
    {
      name: "posting closed",
      stage: "shortlisted",
      state: "stopped",
      closed: true,
      lane: "not_sent",
      reason: "closed",
    },
  ]);
  const resumes = createResumeStore(store);
  const tracker = createTrackerStore(store);
  const approved = JobFilterSchema.parse({ stage: "resume" });
  const read = () => ({
    approvedCounts: resumes.statusCounts(approved),
    failedFilter: store.countJobs(
      JobFilterSchema.parse({
        stage: "resume",
        shortlistStatus: "apply_failed",
      }),
    ),
    rows: [...resumes.shortlistApplications([1, 2]).entries()].map(
      ([jobId, entry]) => [jobId, entry.application?.reason ?? null],
    ),
    homeFailures:
      createHomeStore(store).summary({ utcOffsetMinutes: 0 }).shortlisted
        ?.approvedStatusCounts?.apply_failed ?? 0,
    toReview:
      store.stageCounts().shortlistedToReview ??
      store.stageCounts().shortlisted,
    stages: store
      .sql("SELECT stage FROM jobs ORDER BY id")
      .all()
      .map((row) => row.stage),
  });
  const before = read();
  expect(before).toMatchObject({
    approvedCounts: { apply_failed: 1 },
    failedFilter: 1,
    rows: [
      [1, "failed"],
      [2, "closed"],
    ],
    homeFailures: 1,
    // The closed posting is not the person's to review.
    toReview: 0,
  });

  tracker.setArchived([1, 2], true);
  expect(
    store
      .sql(
        "SELECT job_id FROM tracker WHERE archived_at IS NOT NULL ORDER BY job_id",
      )
      .all(),
  ).toEqual([{ job_id: 1 }, { job_id: 2 }]);
  const archived = read();
  expect(archived.approvedCounts.apply_failed).toBeUndefined();
  // The failed one reads by its resume again.
  expect(archived.approvedCounts).toMatchObject({ approved_ready: 1 });
  expect(archived).toMatchObject({
    failedFilter: 0,
    // Still closed, so its pane offers no new application there.
    rows: [[2, "closed"]],
    homeFailures: 0,
    toReview: 0,
    // Archiving an application never moves its job.
    stages: before.stages,
  });

  // Restored, both read exactly as they did.
  tracker.setArchived([1, 2], false);
  expect(read()).toEqual(before);
});

it("leaves what bulk Apply queues to Apply's own employer test", () => {
  // A failed application waits on a question, and its listing has since been
  // hidden as closed. The application has ended, so no screen lists the
  // question any more. Apply still holds that employer back, exactly as it
  // did before the status rule: the rule says what screens show and never
  // changes what Apply picks up.
  const store = open([
    {
      name: "waiting on a question, listing closed since",
      stage: "hidden",
      hideOwner: "closed_listing",
      state: "failed",
      error: "The browser closed.",
      items: [{}],
      lane: "not_sent",
      reason: "failed",
    },
  ]);
  // Another role at the same employer, approved and ready for Apply.
  store
    .sql(
      `INSERT INTO jobs (id, stage, stage_at, title, company, location, found_at, seen_at, source_label, url)
       VALUES (2, 'shortlisted', 1, 'Role 2', 'Company 1', 'Remote', 0, 0, 'Board', 'https://board.test/2')`,
    )
    .run();
  approveOriginalResumesForTests(store, [2]);

  expect(readOpenEmployerNeedsYouRows(store)).toEqual([]);
  expect(readEmployerRowsHoldingApply(store).map((row) => row.jobId)).toEqual([
    1,
  ]);
  // Home's count of what Apply would take is Apply's own answer.
  expect(
    createHomeStore(store).summary({ utcOffsetMinutes: 0 }).readyToApply,
  ).toBe(0);

  const result = createApplicationStore(store).applyJobs({
    selection: {
      filter: JobFilterSchema.parse({ stage: "resume" }),
      except: [],
    },
    bulk: true,
    skipEmployersWithOpenNeedsYou: true,
  });
  expect([
    result.queued,
    result.skipped.map((skip) => [skip.jobId, skip.reason]),
  ]).toEqual([0, [[2, "employer_needs_you"]]]);
  expect(
    store.sql("SELECT COUNT(*) AS n FROM applications WHERE job_id = 2").get(),
  ).toEqual({ n: 0 });
});
