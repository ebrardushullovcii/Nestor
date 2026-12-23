import { z } from "zod";

import type { ResumeLevel } from "./resumes";
import type { TrackerStatus } from "./tracker";

/**
 * The send key of a person's own "I sent it myself" report. Each report is a
 * send of its own, so no two share a key, and reopening or checking a report
 * keeps the one it has, whoever confirms it next.
 */
export function ownSendReportKey(resultId: string, reportId: string): string {
  return `person_${resultId}_checked_${reportId}`;
}

/** Whether a send key names such a report. Earlier builds gave it no id. */
export function isOwnSendReportKey(key: string | null | undefined): boolean {
  return /^person_.+_checked(?:_[0-9a-f-]+)?$/iu.test(key ?? "");
}

/**
 * How far a sent application got, in order. Unlike a tracker status it never
 * goes back: an interview followed by a rejection stays `interview`.
 */
export const applicationProgressStepValues = [
  "applied",
  "replied",
  "assessment",
  "interview",
  "offer",
] as const;
export type ApplicationProgressStep =
  (typeof applicationProgressStepValues)[number];

/** The steps where the employer asked for more: what counts as an invite. */
export const APPLICATION_INVITE_STEPS: readonly ApplicationProgressStep[] = [
  "assessment",
  "interview",
  "offer",
];

/**
 * What was true when an application was sent. Written once and never changed,
 * so a later rescore, resume rewrite or listing change cannot alter it. A
 * null fact was not known when the record was written; it is never a guess
 * and never today's value.
 */
export interface ApplicationSendRecord {
  applicationId: number;
  /** The Apply attempt that sent it. A later send has its own record. */
  attempt: number;
  sentAt: string;
  recordedAt: string;
  /**
   * `send`: written as the send was recorded. `backfill`: written later, with
   * only the facts the store could still tie to the moment of sending.
   */
  capture: "send" | "backfill";
  /** Who pressed Send, when the send ledger shows it. */
  sentBy: "app" | "person" | null;
  /** The listing as it read then. */
  company: string;
  title: string;
  listingUrl: string;
  /** The fit judgment in effect at the send. */
  fit: {
    score: number;
    /** The reason in a few words; null on judgments that had none. */
    short: string | null;
    summary: string | null;
    scoredAt: string;
    /** The fit rubric's version; null on judgments made before it was kept. */
    scorerVersion: number | null;
  } | null;
  /** When the listing said it was posted. */
  postedAt: string | null;
  /** Whole days between posting and sending. */
  postingAgeDays: number | null;
  /** The site the job was first found on. */
  foundOn: string;
  /** The host the application was sent on (a webmail host for an emailed one). */
  sentTo: string | null;
  resume: {
    level: ResumeLevel | null;
    fileName: string | null;
    /** The exact file: the SHA-256 of its bytes. */
    sha256: string;
    /**
     * `send_ledger`: the file the send ledger bound to the press. `prepared`:
     * the file on the form prepared for it, where the ledger holds no press
     * (the person sent it themselves), so the upload itself is not on record.
     */
    basis: "send_ledger" | "prepared";
  } | null;
}

/** A sent application: its send record and how it has gone since. */
export interface SentApplication {
  /** The job its tracker entry is under now. */
  jobId: number;
  /** Where it stands now. */
  status: TrackerStatus;
  /** The furthest it ever got, from the tracker's status and event history. */
  furthestStep: ApplicationProgressStep;
  record: ApplicationSendRecord;
}

export const applicationOutcomeDimensionValues = [
  "fit_score",
  "posting_age",
  "found_on",
  "sent_to",
  "resume_level",
] as const;
export type ApplicationOutcomeDimension =
  (typeof applicationOutcomeDimensionValues)[number];

export const ApplicationOutcomesInputSchema = z
  .object({
    by: z.enum(applicationOutcomeDimensionValues).optional(),
    /** Only applications sent at or after this moment. */
    since: z.string().datetime({ offset: true }).optional(),
    /** Only applications sent before this moment. */
    until: z.string().datetime({ offset: true }).optional(),
  })
  .strict();
export type ApplicationOutcomesInput = z.input<
  typeof ApplicationOutcomesInputSchema
>;

export interface ApplicationOutcomeTally {
  sent: number;
  /** Reached an assessment, interview or offer at any point. */
  invited: number;
  /** Applications by the furthest step each reached; empty steps are left out. */
  furthest: Partial<Record<ApplicationProgressStep, number>>;
  /** Applications closed now, by how; left out when none. */
  closed: Partial<Record<"rejected" | "withdrawn" | "no_reply", number>>;
}

export interface ApplicationOutcomeGroup extends ApplicationOutcomeTally {
  /** The group's value, or `unknown` where the fact was never recorded. */
  key: string;
}

/** One application that got an invite, with what was true when it was sent. */
export interface InvitedApplication {
  jobId: number;
  company: string;
  title: string;
  furthestStep: ApplicationProgressStep;
  status: TrackerStatus;
  sentAt: string;
  fitScore: number | null;
  fitReason: string | null;
  postingAgeDays: number | null;
  foundOn: string;
  sentTo: string | null;
  resumeLevel: ResumeLevel | null;
}

/** How sent applications turned out, by what was recorded when each was sent. */
export interface ApplicationOutcomes {
  total: ApplicationOutcomeTally;
  /**
   * How many of `total.sent` have each fact on record. The rest are unknown,
   * not zero: nothing kept the fact when they were sent.
   */
  known: {
    fitScore: number;
    fitScorerVersion: number;
    postingAge: number;
    sentTo: number;
    resumeLevel: number;
  };
  /** With `by`: one group per value, including `unknown`. */
  by?: ApplicationOutcomeDimension;
  groups?: ApplicationOutcomeGroup[];
  /** Without `by`: each application that got an invite, newest first. */
  invited?: InvitedApplication[];
}
