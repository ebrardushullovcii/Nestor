import { z } from "zod";

import type { JobChange } from "./jobs";

/**
 * Where an application stands, the same on every screen. The job store works
 * it out on read (`packages/db/src/job-store/status/status.ts`); nothing stores it
 * and no screen derives it. Each application is in exactly one lane:
 *
 * - `sent`: a confirmed send, or the person says they applied.
 * - `working`: Nestor has it. Filling in, sending, waiting for its turn,
 *   checking a send, or continuing an emailed code step.
 * - `unconfirmed`: a send only the person can settle.
 * - `needs_you`: an open question or step for the person on this attempt.
 *   Never without one: the person is not sent to Needs you to find nothing.
 * - `parked`: the same, set aside by the person.
 * - `awaiting_approval`: waits for the person to approve its resume.
 * - `ready`: filled in, waiting for the person's Send.
 * - `not_sent`: ended without sending. The reason says why.
 */
export const applicationLaneValues = [
  "sent",
  "working",
  "unconfirmed",
  "needs_you",
  "parked",
  "awaiting_approval",
  "ready",
  "not_sent",
] as const;
export const ApplicationLaneSchema = z.enum(applicationLaneValues);
export type ApplicationLane = z.infer<typeof ApplicationLaneSchema>;

export type ApplicationStatusTone =
  | "active"
  | "critical"
  | "muted"
  | "neutral"
  | "positive"
  | "warning";

interface ReasonWords {
  lane: ApplicationLane;
  /** The badge, the same words wherever this status shows. */
  label: string;
  tone: ApplicationStatusTone;
  /** What it means for the person, in one sentence. */
  hint: string;
  /** What comes next. `act` marks a step that is the person's to take. */
  next: { text: string; act: boolean };
  /** Leads the date in a "status since" line: "Queued Dec 20". */
  since: string;
}

/** Why AI access is missing, in the person's words, by its cause. */
export const AI_ACCESS_CAUSE = {
  funding: "Your AI account has reached its credit or usage limit.",
  authentication: "The AI service didn’t accept your API key.",
  permission: "Your AI account can’t use the selected model.",
  route: "The selected AI model is unavailable or hasn’t been set up.",
  unavailable: "AI service is temporarily unavailable.",
} as const;

const AI_RETRY =
  "Apply will retry automatically when AI access returns. Stop Apply first if you want to apply by hand.";

/**
 * The one set of words. Every screen and the Assistant name a lane and its
 * reason from this table; none keeps its own labels.
 */
export const APPLICATION_STATUS_WORDS = {
  sent: {
    lane: "sent",
    label: "Applied",
    tone: "neutral",
    hint: "Sent.",
    next: { text: "Waiting for a reply", act: false },
    since: "Applied",
  },

  filling: {
    lane: "working",
    label: "Filling in the form",
    tone: "active",
    hint: "Apply is filling in the form.",
    next: { text: "Apply is filling it in", act: false },
    since: "Applying since",
  },
  sending: {
    lane: "working",
    label: "Sending",
    tone: "active",
    hint: "Apply is sending it.",
    next: { text: "Apply is sending it", act: false },
    since: "Applying since",
  },
  queued: {
    lane: "working",
    label: "Waiting to apply",
    tone: "muted",
    hint: "Apply will get to it soon, and it moves to Applied once sent.",
    next: { text: "Apply fills it in next", act: false },
    since: "Queued",
  },
  checking_send: {
    lane: "working",
    label: "Receipt check",
    tone: "active",
    hint: "Nestor is checking whether this application went through. There is nothing for you to do.",
    next: { text: "Nestor checks delivery automatically", act: false },
    since: "Since",
  },
  email_code: {
    lane: "working",
    label: "Confirming by email",
    tone: "active",
    hint: "The site emailed a code after Send. Nestor is finishing that step.",
    next: { text: "Nestor enters the emailed code", act: false },
    since: "Since",
  },
  writing_resume: {
    lane: "working",
    label: "Waiting for its resume",
    tone: "muted",
    hint: "Apply starts once this job’s resume is written.",
    next: { text: "Apply starts when the resume is ready", act: false },
    since: "Queued",
  },
  ai_funding: {
    lane: "working",
    label: "Waiting for AI access",
    tone: "warning",
    hint: `${AI_ACCESS_CAUSE.funding} ${AI_RETRY}`,
    next: { text: "Check AI account", act: true },
    since: "Waiting since",
  },
  ai_authentication: {
    lane: "working",
    label: "Waiting for AI access",
    tone: "warning",
    hint: `${AI_ACCESS_CAUSE.authentication} ${AI_RETRY}`,
    next: { text: "Check AI account", act: true },
    since: "Waiting since",
  },
  ai_permission: {
    lane: "working",
    label: "Waiting for AI access",
    tone: "warning",
    hint: `${AI_ACCESS_CAUSE.permission} ${AI_RETRY}`,
    next: { text: "Check AI account", act: true },
    since: "Waiting since",
  },
  ai_route: {
    lane: "working",
    label: "Waiting for AI access",
    tone: "warning",
    hint: `${AI_ACCESS_CAUSE.route} ${AI_RETRY}`,
    next: { text: "Open AI settings", act: true },
    since: "Waiting since",
  },
  ai_unavailable: {
    lane: "working",
    label: "Waiting for AI access",
    tone: "warning",
    hint: `${AI_ACCESS_CAUSE.unavailable} ${AI_RETRY}`,
    next: { text: "Waiting for AI", act: false },
    since: "Waiting since",
  },
  waiting_for_restart: {
    lane: "working",
    label: "Waiting for a restart",
    tone: "warning",
    hint: "The AI provider refused a request Nestor sent. This application is queued and continues when Nestor restarts.",
    next: { text: "Restart Nestor", act: true },
    since: "Queued",
  },

  check_send: {
    lane: "unconfirmed",
    label: "Sent? Check the site",
    tone: "warning",
    hint: "Apply could not tell whether it went through. Check the site, then say what you found.",
    next: { text: "Check the site", act: true },
    since: "Since",
  },

  question: {
    lane: "needs_you",
    label: "Needs you",
    tone: "warning",
    hint: "Apply is waiting for an answer from you in Needs you.",
    next: { text: "Answer in Needs you", act: true },
    since: "Waiting since",
  },
  sign_in: {
    lane: "needs_you",
    label: "Needs you",
    tone: "warning",
    hint: "Apply is waiting for you to sign in to the site.",
    next: { text: "Sign in from Needs you", act: true },
    since: "Waiting since",
  },
  site_check: {
    lane: "needs_you",
    label: "Needs you",
    tone: "warning",
    hint: "Apply is waiting for a CAPTCHA or verification code only you can enter.",
    next: { text: "Pass the site check in Needs you", act: true },
    since: "Waiting since",
  },
  page_step: {
    lane: "needs_you",
    label: "Needs you",
    tone: "warning",
    hint: "Apply is waiting for a step on the page only you can take.",
    next: { text: "Finish the step in Needs you", act: true },
    since: "Waiting since",
  },
  own_browser: {
    lane: "needs_you",
    label: "Finish in your browser",
    tone: "warning",
    hint: "The site blocked this browser. Your card is waiting in Needs you with the application link and resume file to finish in your browser.",
    next: { text: "Finish in your browser from Needs you", act: true },
    since: "Blocked",
  },
  parked: {
    lane: "parked",
    label: "Parked",
    tone: "muted",
    hint: "You set its question aside. It continues when you answer it in Needs you.",
    next: { text: "Answer it in Needs you when you’re ready", act: false },
    since: "Waiting since",
  },

  resume_approval: {
    lane: "awaiting_approval",
    label: "Needs resume approval",
    tone: "warning",
    hint: "Apply waits until you approve this job’s Aggressive resume in Shortlisted.",
    next: { text: "Review in Shortlisted", act: true },
    since: "Awaiting approval",
  },

  ready_to_send: {
    lane: "ready",
    label: "Ready to send",
    tone: "positive",
    hint: "Filled in and waiting for you to send it.",
    next: { text: "Review it and send", act: true },
    since: "Filled in",
  },

  closed: {
    lane: "not_sent",
    label: "Posting closed",
    tone: "muted",
    hint: "The employer is no longer accepting applications for this posting.",
    next: { text: "Posting closed", act: false },
    since: "Closed",
  },
  skipped: {
    lane: "not_sent",
    label: "Skipped",
    tone: "muted",
    hint: "Apply skipped this posting.",
    next: { text: "Review details", act: false },
    since: "Checked",
  },
  blocked: {
    lane: "not_sent",
    label: "Blocked",
    tone: "warning",
    hint: "The site blocked Nestor’s browser. Apply by hand in your own browser.",
    next: { text: "Apply by hand", act: true },
    since: "Blocked",
  },
  reported_not_sent: {
    lane: "not_sent",
    label: "Not sent",
    tone: "neutral",
    hint: "You marked this application as not sent.",
    next: { text: "Review details", act: true },
    since: "Marked not sent",
  },
  checked_not_sent: {
    lane: "not_sent",
    label: "Not sent",
    tone: "warning",
    hint: "Nestor checked, and this application did not go through.",
    next: { text: "Review details", act: true },
    since: "Tried",
  },
  stopped_by_you: {
    lane: "not_sent",
    label: "Stopped",
    tone: "muted",
    hint: "You stopped Apply on this application.",
    next: { text: "Review details", act: true },
    since: "Stopped",
  },
  stopped_by_assistant: {
    lane: "not_sent",
    label: "Stopped",
    tone: "muted",
    hint: "The assistant stopped Apply on this application from chat.",
    next: { text: "Review details", act: true },
    since: "Stopped",
  },
  stopped_daily_run: {
    lane: "not_sent",
    label: "Stopped",
    tone: "muted",
    hint: "You stopped the daily run while this application was queued or in progress.",
    next: { text: "Review details", act: true },
    since: "Stopped",
  },
  approval_required: {
    lane: "not_sent",
    label: "Stopped",
    tone: "muted",
    hint: "Apply stopped because this job’s Aggressive resume was not approved. Approve it in Shortlisted, then apply again.",
    next: { text: "Review in Shortlisted", act: true },
    since: "Stopped",
  },
  paused_by_pacing: {
    lane: "not_sent",
    label: "Paused",
    tone: "muted",
    hint: "Paused by your limit on applications to one employer. Apply again once the limit allows it.",
    next: { text: "Apply again later", act: false },
    since: "Paused",
  },
  paused_by_site_limit: {
    lane: "not_sent",
    label: "Paused",
    tone: "muted",
    hint: "The site’s application limit was reached before Apply started. Apply again after it resets.",
    next: { text: "Apply again later", act: false },
    since: "Paused",
  },
  declined: {
    lane: "not_sent",
    label: "Stopped",
    tone: "muted",
    hint: "Apply ended this run without filling in or sending anything.",
    next: { text: "Review details", act: true },
    since: "Stopped",
  },
  stopped: {
    lane: "not_sent",
    label: "Stopped",
    tone: "muted",
    hint: "Apply stopped.",
    next: { text: "Review details", act: true },
    since: "Stopped",
  },
  nothing_open: {
    lane: "not_sent",
    label: "Stopped",
    tone: "muted",
    hint: "Apply was waiting on you here, but nothing is open to answer any more. Apply again to continue.",
    next: { text: "Apply again", act: true },
    since: "Stopped",
  },
  failed: {
    lane: "not_sent",
    label: "Could not apply",
    tone: "critical",
    hint: "Apply couldn’t finish this application.",
    next: { text: "Review details", act: true },
    since: "Tried",
  },
  resume_failed: {
    lane: "not_sent",
    label: "Resume not written",
    tone: "warning",
    hint: "Apply can’t start because this job’s resume could not be written. Write it again in Shortlisted.",
    next: { text: "Fix the resume in Shortlisted", act: true },
    since: "Queued",
  },
  left_shortlist: {
    lane: "not_sent",
    label: "Not in Shortlisted",
    tone: "muted",
    hint: "This job is no longer in Shortlisted, so Apply will not pick it up. Shortlist it again to apply.",
    next: { text: "Shortlist it again to apply", act: false },
    since: "Queued",
  },
} as const satisfies Record<string, ReasonWords>;

export type ApplicationReason = keyof typeof APPLICATION_STATUS_WORDS;
export const applicationReasonValues = Object.keys(
  APPLICATION_STATUS_WORDS,
) as [ApplicationReason, ...ApplicationReason[]];
export const ApplicationReasonSchema = z.enum(applicationReasonValues);

/** The lane each reason belongs to; a reason never appears in two lanes. */
export function laneOfReason(reason: ApplicationReason): ApplicationLane {
  return APPLICATION_STATUS_WORDS[reason].lane;
}

/**
 * One application's status. `live` has one definition: not archived, not
 * sent, and still going somewhere (a closed posting or an ended attempt is
 * `not_sent`, so it is never live). Every Needs you list, card, badge and
 * "holding up N" reads it. `archived` is separate from the lane: an archived
 * row appears in the Archived view and in "sent in all", and nowhere else.
 */
export const ApplicationLaneStatusSchema = z.object({
  lane: ApplicationLaneSchema,
  reason: ApplicationReasonSchema,
  live: z.boolean(),
  archived: z.boolean(),
});
export type ApplicationLaneStatus = z.infer<typeof ApplicationLaneStatusSchema>;

/** A lane's own name and what its count counts, for chips, columns and summaries. */
export const APPLICATION_LANE_WORDS: Record<
  ApplicationLane,
  { label: string; hint: string }
> = {
  sent: { label: "Sent", hint: "Applications that were sent." },
  working: {
    label: "Applying",
    hint: "Applications Nestor is working on: queued, being filled in or sent, or having a send checked.",
  },
  unconfirmed: {
    label: "Unconfirmed",
    hint: "Sends Nestor could not confirm. Check the site, then say what you found.",
  },
  needs_you: {
    label: "Needs you",
    hint: "Applications waiting for your answer or a step only you can take.",
  },
  parked: {
    label: "Parked",
    hint: "Applications whose question you set aside for later.",
  },
  awaiting_approval: {
    label: "Awaiting approval",
    hint: "Applications waiting for you to approve an Aggressive resume.",
  },
  ready: {
    label: "Ready",
    hint: "Filled-in applications ready for you to send.",
  },
  not_sent: {
    label: "Not sent",
    hint: "Applications that ended before sending: stopped, skipped, blocked, failed or closed.",
  },
};

/** The words for one application's status, as every screen shows them. */
export function describeApplicationStatus(
  status: Pick<ApplicationLaneStatus, "reason">,
): Omit<ReasonWords, "lane"> {
  const { label, tone, hint, next, since } =
    APPLICATION_STATUS_WORDS[status.reason];
  return { label, tone, hint, next, since };
}

/*
 * What the person is offered follows from where the application stands,
 * never from its stored state or from the sentence a run left behind.
 */

/** Send is offered for a filled form waiting to be sent, and for nothing else. */
export function applicationOffersSend(
  status: Pick<ApplicationLaneStatus, "lane">,
): boolean {
  return status.lane === "ready";
}

/**
 * Only the person can settle this send: checking it and saying what they
 * found is theirs to do. An older press on an attempt that has since ended
 * is history, kept as a record and asking for nothing.
 */
export function applicationSendNeedsSettling(
  status: Pick<ApplicationLaneStatus, "lane">,
): boolean {
  return status.lane === "unconfirmed";
}

/**
 * Nestor is settling the send itself, by checking for a receipt or entering
 * the code the site emailed: the person has nothing to do or to mark.
 */
export function nestorIsSettlingSend(
  status: Pick<ApplicationLaneStatus, "reason">,
): boolean {
  return status.reason === "checking_send" || status.reason === "email_code";
}

/**
 * Applications counted by what they are. One application is in exactly one
 * lane, so the lanes add up to every unarchived application.
 */
export interface ApplicationStatusCounts {
  /** Unarchived applications in each lane. */
  lanes: Record<ApplicationLane, number>;
  /** The same applications by reason; reasons with none are left out. */
  reasons: Partial<Record<ApplicationReason, number>>;
  /** Archived applications, whatever lane they are in. */
  archived: number;
  /** Every application ever sent, archived ones included. */
  sentInAll: number;
}

/**
 * What a working application waits for when nothing is running it and
 * Apply's worker cannot take it yet: its resume still to be written, AI
 * access, or a restart of Nestor. Null for Apply's own work: being filled in
 * or sent, waiting only for its turn, or a send Nestor is settling.
 */
export function applyWaitOf(
  reason: ApplicationReason,
): "resume" | "ai" | "restart" | null {
  if (reason === "writing_resume") return "resume";
  if (reason === "waiting_for_restart") return "restart";
  return laneOfReason(reason) === "working" && reason.startsWith("ai_")
    ? "ai"
    : null;
}

/**
 * The working lane by what is true of it. `underWay` is what "Apply is
 * working on" counts: only what is running or what the worker can take. An
 * application that waits for something else is counted by what it waits for
 * and never as work. The four add up to `lanes.working`.
 */
export function applyWorkCounts(counts: Pick<ApplicationStatusCounts, "reasons">) {
  const work = { underWay: 0, waitingForResume: 0, waitingForAi: 0, waitingForRestart: 0 };
  for (const reason of applicationReasonValues) {
    if (laneOfReason(reason) !== "working") continue;
    const n = counts.reasons[reason] ?? 0;
    const wait = applyWaitOf(reason);
    if (wait === "resume") work.waitingForResume += n;
    else if (wait === "ai") work.waitingForAi += n;
    else if (wait === "restart") work.waitingForRestart += n;
    else work.underWay += n;
  }
  return work;
}

export function emptyApplicationStatusCounts(): ApplicationStatusCounts {
  return {
    lanes: Object.fromEntries(
      applicationLaneValues.map((lane) => [lane, 0]),
    ) as Record<ApplicationLane, number>,
    reasons: {},
    archived: 0,
    sentInAll: 0,
  };
}

/**
 * Whether a committed write can change any application's lane, `live` or
 * `archived`. Every mounted screen that shows a status, a status count or a
 * Needs you list reads again on these, so no screen keeps a row another
 * screen already moved. One policy, used by every such subscription:
 *
 * - `application`: Apply's own state, questions and answers.
 * - `tracker`: archive, restore, a hiring stage set by hand, and their Undo.
 * - `move`, `undo`, `stage`: a job leaving Shortlisted stops its application,
 *   and a listing found closed ends one.
 * - `resume`: approval and writing decide what Apply may pick up.
 * - `settings`: the default resume level decides what waits for approval.
 *
 * A search saving jobs (`found`), a fit score (`fit`) and form progress
 * (`application_progress`) never move an application between lanes.
 */
export function changesApplicationStatus(
  change: Pick<JobChange, "cause" | "deliveryChanged">,
): boolean {
  return (
    change.deliveryChanged === true ||
    change.cause === "application" ||
    change.cause === "tracker" ||
    change.cause === "move" ||
    change.cause === "undo" ||
    change.cause === "stage" ||
    change.cause === "resume" ||
    change.cause === "settings"
  );
}
