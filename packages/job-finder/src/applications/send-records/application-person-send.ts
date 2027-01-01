import { applicationIdentity } from "../application-identity";

import { settleAllUnsettledApplicationSends } from "../receipts/uncertain-send-settlement";
import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import {
  applicationPageUrl,
  SubmissionOutcomeRecordSchema,
  type ApplicationRow,
  type SubmissionOutcomeRecord,
  ownSendReportKey,
  APPLICATION_NOT_SENT_BY_PERSON,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import type { JobStore } from "@nestor/db/job-store";
import { randomUUID } from "node:crypto";
import type { ApplicationServiceDeps } from "../admission/application-service-deps";

type CreateApplicationPersonSendInput = {
  applications: ApplicationStore;
  jobs: JobStore;
  deps: ApplicationServiceDeps;
  scheduleReceiptCheckWake: (nextCheckAt: number | null) => void;
  active: Map<number, AbortController>;
  uncertainCheckControllers: Map<number, AbortController>;
  personSends: Map<number, Set<AbortController>>;
  closeAllPages: (id: number, maxAttempt: number) => Promise<void>;
  browser: BrowserSessionRuntime;
  current: (row: ApplicationRow) => boolean;
  offline: () => boolean;
  planLateReceiptCheck: (row: ApplicationRow) => void;
  waiting: Map<number, number>;
};

export function createApplicationPersonSend({
  applications,
  jobs,
  deps,
  scheduleReceiptCheckWake,
  active,
  uncertainCheckControllers,
  personSends,
  closeAllPages,
  browser,
  current,
  offline,
  planLateReceiptCheck,
  waiting,
}: CreateApplicationPersonSendInput) {
  /**
   * The person checked the site after a send the app could not confirm and
   * says what it shows. Their word settles the row: sent moves it to
   * Applied; not sent stops it, so nothing sends it again by itself.
   */
  async function reportSendByPerson(
    id: number,
    sent: boolean,
  ): Promise<boolean> {
    const row = applications.getApplication(id);
    if (!row || row.state === "submitted" || row.submittedAt !== null)
      return false;
    const job = jobs.getJob(row.jobId);
    const previous = applications.getSubmissionReceipt(id);
    function readReportedSendPage() {
      return (
        applications.getWork(id)?.reviewCard?.pageUrl ??
        (job ? applicationPageUrl(job) : null) ??
        job?.url ??
        null
      );
    }
    const page = readReportedSendPage();
    const destination =
      page && URL.canParse(page)
        ? (() => {
            const parsed = new URL(page);
            return { origin: parsed.origin, safePath: parsed.pathname };
          })()
        : (previous?.evidence[0]?.destination ?? null);
    if (!destination) return false;
    const identity = applicationIdentity(id, row.attempt);
    const at = new Date().toISOString();
    const summary = personSendReportSummary(sent);
    const settled = await settleAllUnsettledApplicationSends({
      repository: deps.authorityRepository,
      jobId: String(row.jobId),
      applicationRecordId: identity.applicationRecordId,
      resolution: sent ? "submitted" : "not_submitted",
      evidenceKind: "operator_confirmation",
      summary,
      destination,
      primarySendCallId:
        previous?.outcome === "outcome_uncertain"
          ? previous.idempotencyKey
          : null,
      now: at,
    });
    if (
      !settled.allSettled ||
      settled.effectiveAfter.unsettledNonWaiting.length > 0
    ) {
      return false;
    }
    const receipt = buildPersonSendReceipt({
      identity,
      sent,
      previous,
      settled,
      at,
      row,
      destination,
      summary,
    });
    if (!applications.reportSendByPerson(id, receipt)) return false;
    scheduleReceiptCheckWake(applications.nextPendingReceiptCheckAt());
    active.get(id)?.abort();
    uncertainCheckControllers.get(id)?.abort();
    for (const controller of personSends.get(id) ?? []) controller.abort();
    await closeAllPages(id, row.attempt);
    return true;
  }

  /**
   * The person pressed the form's send on the site in their own window, and
   * the site has not confirmed it. From that press the application is
   * Uncertain. Their page stays available for checking and an explicit
   * outcome can settle the recorded press without another send.
   */
  async function recordPersonPress(
    row: ApplicationRow,
    attempt: number,
  ): Promise<boolean> {
    const identity = applicationIdentity(row.id, attempt);
    const page = await browser
      .readApplicationPageWithPerson?.("target_site", identity.resultId, {
        onlyIfSendPressed: true,
      })
      .catch(() => null);
    const pressedAt = page?.sendPressedAt;
    return (
      !!page?.url &&
      !!pressedAt &&
      recordPersonSend(row, attempt, pressedAt, page.url)
    );
  }

  function recordPersonSend(
    row: ApplicationRow,
    attempt: number,
    pressedAt: string,
    pageUrl: string,
  ): boolean {
    if (Date.parse(pressedAt) < Date.parse(row.updatedAt) || !current(row))
      return false;
    const receipt = personReceipt(row, attempt, {
      kind: "pressed",
      at: pressedAt,
      url: new URL(pageUrl),
    });
    if (!applications.recordSubmission(row.id, attempt, receipt)) return false;
    // As after Apply's own uncertain send: check now when offline, and
    // schedule the delayed mailbox check either way.
    if (offline()) applications.scheduleReceiptCheck(row.id, attempt);
    planLateReceiptCheck({ ...row, attempt });
    waiting.delete(row.id);
    return true;
  }
  return { reportSendByPerson, recordPersonPress, recordPersonSend };
}

function buildPersonSendReceipt(input: {
  identity: ReturnType<typeof applicationIdentity>;
  sent: boolean;
  previous: SubmissionOutcomeRecord | null;
  settled: Awaited<ReturnType<typeof settleAllUnsettledApplicationSends>>;
  at: string;
  row: ApplicationRow;
  destination: SubmissionOutcomeRecord["evidence"][number]["destination"];
  summary: string;
}) {
  const { identity, sent, previous, settled, at, row, destination, summary } =
    input;
  // Sent, reopened and sent again is another send, so each report has an id
  // of its own.
  const key = ownSendReportKey(identity.resultId, randomUUID());
  // Their "sent" is not about a press the site refused. It is a send of
  // their own, so that press's form is never shown as what went out.
  const settles =
    sent && previous?.outcome === "not_submitted" ? null : previous;
  const receipt =
    settled.primaryOutcome ??
    SubmissionOutcomeRecordSchema.parse({
      id: key,
      preflightId: settles?.preflightId ?? key,
      idempotencyKey: settles?.idempotencyKey ?? key,
      authorityEnvelopeId: settles?.authorityEnvelopeId ?? key,
      authorityRevision: settles?.authorityRevision ?? 1,
      ...identity,
      jobId: String(row.jobId),
      outcome: sent ? "submitted" : "not_submitted",
      attemptedAt: settles?.attemptedAt ?? at,
      verifiedAt: sent ? at : null,
      evidence: [
        {
          id: key,
          kind: "operator_confirmation",
          observedAt: at,
          destination,
          artifactRefId: null,
          summary,
        },
      ],
      retry: {
        eligible: false,
        blockReason: sent ? "submission_confirmed" : "policy_decision",
      },
    });

  return receipt;
}

/** A receipt for the person's own send on the site, by its own key. */
function personReceipt(
  row: ApplicationRow,
  attempt: number,
  outcome:
    | { kind: "pressed"; at: string; url: URL }
    | { kind: "confirmed"; attemptedAt: string; url: URL; summary: string },
): SubmissionOutcomeRecord {
  const identity = applicationIdentity(row.id, attempt);
  const key = `person_${identity.resultId}`;
  const at = new Date().toISOString();
  const confirmed = outcome.kind === "confirmed";
  return SubmissionOutcomeRecordSchema.parse({
    id: confirmed ? key : `${key}_pressed`,
    preflightId: key,
    idempotencyKey: key,
    authorityEnvelopeId: key,
    authorityRevision: 1,
    ...identity,
    jobId: String(row.jobId),
    outcome: confirmed ? "submitted" : "outcome_uncertain",
    attemptedAt: confirmed ? outcome.attemptedAt : outcome.at,
    verifiedAt: confirmed ? at : null,
    evidence: [
      {
        id: key,
        kind: "employer_site_state",
        observedAt: at,
        destination: {
          origin: outcome.url.origin,
          safePath: outcome.url.pathname,
        },
        artifactRefId: null,
        summary: confirmed
          ? outcome.summary
          : "You pressed send on the site; it has not confirmed the application yet.",
      },
    ],
    retry: {
      eligible: false,
      blockReason: confirmed ? "submission_confirmed" : "outcome_uncertain",
    },
  });
}

/**
 * What the ledger says when the person settles a send ("It went through" /
 * "It didn’t go through", or reporting a send by hand). It records only what
 * they chose. Where they looked (the employer's site, their email or
 * anything else) is not asked, so it is never written.
 */
export function personSendReportSummary(sent: boolean): string {
  return sent
    ? "You reported that this application was sent."
    : APPLICATION_NOT_SENT_BY_PERSON;
}

/**
 * An uncertain send call of the same posting, settled to not sent beside the
 * one the person reported. It names the record it follows, not a check.
 */
export function personReportSiblingSummary(sent: boolean): string {
  return sent
    ? "You reported that this application was sent; this other uncertain attempt is recorded as not sent."
    : personSendReportSummary(false);
}

/**
 * An uncertain send call settled to not sent because another send of the
 * posting is already recorded as sent. That record may not be a confirmation.
 */
export const ALREADY_RECORDED_SIBLING_SUMMARY =
  "Another send of this posting is already recorded as sent; this uncertain attempt is recorded as not sent.";
