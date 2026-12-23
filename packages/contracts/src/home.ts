import { z } from "zod";

import type { ApplicationStatusCounts } from "./application-lanes";
import type { JobStageCounts, ShortlistStatus } from "./jobs";
import type { ResumePostingExclusionKind } from "./resumes";
import type {
  TrackerEventDuePrecision,
  TrackerReplyChange,
  TrackerStatus,
  TrackerStatusCounts,
} from "./tracker";

/** How many days Home's activity chart covers, today included. */
export const HOME_ACTIVITY_DAYS = 30;
/** The window "sent recently" covers, for where those applications stand now. */
export const HOME_RECENT_DAYS = 30;

export { HOME_SUMMARY_CHANNEL } from "./ipc-channels";

export const HomeSummaryInputSchema = z
  .object({
    /** The person's offset from UTC, so days start at their midnight. */
    utcOffsetMinutes: z.number().int().min(-840).max(840),
  })
  .strict();
export type HomeSummaryInput = z.input<typeof HomeSummaryInputSchema>;

/** One local day of activity, oldest first. */
export interface HomeActivityDay {
  /** `YYYY-MM-DD` in the person's time. */
  day: string;
  sent: number;
  replies: number;
}

/** An interview, assessment or reminder that is due, soonest (or most overdue) first. */
export interface HomeUpcoming {
  jobId: number;
  company: string;
  title: string;
  kind: "interview" | "assessment" | "reminder";
  what: string;
  at: string;
  dueAtPrecision?: TrackerEventDuePrecision;
  place: string | null;
}

/**
 * Structured Shortlisted counts read directly from the same
 * status and retry queries Shortlisted uses. Keeps unknown older rows honest
 * without text classification.
 */
export interface HomeShortlistedSummary {
  /** Counts by ShortlistStatus on the To review tab (`stage = 'shortlisted'`). */
  statusCounts: Partial<Record<ShortlistStatus, number>>;
  /** Separate counts from Approved. Failed and uncertain attempts need their own links. */
  approvedStatusCounts?: Partial<Record<ShortlistStatus, number>>;
  /** Retryable failed-resume counts on the To review tab, matching Shortlisted's retry controls. */
  retryCounts: { failures: number; postings: number };
  /**
   * Structured `person_exclusion` subtypes recorded in `posting_result_json`.
   * Older `person_exclusion` rows without an `exclusionKind` remain counted
   * under `statusCounts.person_exclusion` without guessing a subtype.
   */
  exclusionKinds?: Partial<Record<ResumePostingExclusionKind, number>>;
}

/** Everything Home shows, read from indexed store columns in one call. */
export interface HomeSummary {
  jobs: JobStageCounts;
  tracker: TrackerStatusCounts;
  /**
   * Shortlisted ("To review") resume totals: `writing` covers actively writing
   * and queued rows; `toReview` covers ready unapproved drafts (`resume_ready`
   * plus `needs_approval`); `failed` covers actual writing and AI-access
   * failures (`write_failed` plus `ai_access`), never posting exclusions or
   * unverified reads.
   */
  resumes: { writing: number; toReview: number; failed: number };
  /** Structured Shortlisted status and retry counts for both tabs. */
  shortlisted?: HomeShortlistedSummary;
  /**
   * The approved jobs a press on "Apply to all" takes now: the ones Apply
   * can take, without those at an employer an open Needs you item holds
   * back. The `apply_now` filter on Shortlisted's Approved tab lists them.
   */
  readyToApply: number;
  /**
   * Applications by where they stand, each number named by what it counts:
   * `lanes.working` is what Apply is working on, `lanes.needs_you` the
   * applications paused on the person, `lanes.unconfirmed` the sends to
   * check, and so on. The same counts Applications lists and Needs you
   * waits on; Home adds and subtracts nothing.
   */
  applications: ApplicationStatusCounts;
  /**
   * Open Needs you items: questions for applications, site sign-ins, and
   * CAPTCHA or verification codes, and application handoffs. `signInSites` counts the sign-ins as
   * Needs you shows them, one per job site (host, without "www.").
   */
  needsYou: {
    /**
     * What the Needs you badge counts: one per card, plus filled forms to
     * send, sends to check and job site setup steps. AI account steps live
     * outside the job store and are added by the screen.
     */
    total: number;
    questions: number;
    signIns: number;
    signInSites: number;
    /** Personal actions requested by job-site profile setup. */
    siteProfiles?: number;
    checks: number;
    applicationHandoffs: number;
  };
  /**
   * Signed-in job boards that the latest automatic board check found signed out
   * (distinct hosts, excluding hosts already tracked in `needsYou.signInSites`).
   */
  signedOutBoards?: string[];
  /**
   * Open interviews still ahead (or going on now, for an hour after they
   * start) through the next 7 days. One that already ended is waiting for an
   * outcome, never counted here.
   */
  interviewsThisWeek: number;
  /**
   * Active applications at the interview, assessment or offer stage with no
   * open dated entry: Schedule's "Needs a date" rows. Omitted when 0.
   */
  undatedScheduleCount?: number;
  /**
   * Applications whose next interview or reminder is due: the same rows as
   * Applications' "Follow-ups due" filter (archived ones excluded).
   */
  followUpsDue: number;
  /** Latest reversible updates, newest first. */
  recentChanges?: TrackerReplyChange[];
  /**
   * Applied applications with no news for `TRACKER_QUIET_DAYS` and nothing
   * scheduled: the same rows as Applications' "Quiet" filter.
   */
  quietApplied?: number;
  /** Every open interview and reminder `upcoming` was cut from. */
  upcomingTotal?: number;
  /** Jobs found since the person's midnight that are still in Find jobs. */
  foundToday: number;
  days: HomeActivityDay[];
  /** Applications sent in the last `HOME_RECENT_DAYS`, by status now. */
  recent: Record<TrackerStatus, number>;
  upcoming: HomeUpcoming[];
}
