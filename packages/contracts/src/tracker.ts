import { z } from "zod";

import type { AppCommandDefinition } from "./app-commands";

import {
  APPLICATION_LANE_WORDS,
  ApplicationLaneSchema,
  ApplicationReasonSchema,
  type ApplicationLane,
} from "./application-lanes";
import {
  ApplicationOutcomesInputSchema,
  type ApplicationOutcomes,
} from "./application-send-record";
import {
  ApplicationModelWaitSchema,
  ApplicationWorkStateSchema,
} from "./applications";
import { JobIdSchema, type JobDetail } from "./jobs";

/**
 * Where an application stands. `applying` covers in-flight work before it is
 * sent (Apply's own work state says which step); `not_sent` covers unsent
 * terminal outcomes (failed, stopped, posting closed, or skipped); the rest
 * is the hiring side, set by the person or, for `applied`, by the send itself.
 */
export const trackerStatusValues = [
  "applying",
  "not_sent",
  "applied",
  "replied",
  "assessment",
  "interview",
  "offer",
  "rejected",
  "withdrawn",
  "no_reply",
] as const;
export const TrackerStatusSchema = z.enum(trackerStatusValues);
export type TrackerStatus = z.infer<typeof TrackerStatusSchema>;

/** Statuses that end an application; the board keeps them in one column. */
export const CLOSED_TRACKER_STATUSES: readonly TrackerStatus[] = [
  "rejected",
  "withdrawn",
  "no_reply",
];

/**
 * What a list can filter and count by. An application that is not sent yet is
 * named by its lane, one filter per lane: `applying` (Nestor is working on
 * it), `ready`, `needs_you`, `unconfirmed`, `awaiting_approval`, `parked`
 * and `not_sent`. A sent one is named by its hiring stage. Together these
 * form an exact partition of all non-archived tracker rows, so every count
 * opens exactly the rows it counted.
 */
export const trackerFilterStatusValues = [
  "applying",
  "ready",
  "needs_you",
  "unconfirmed",
  "awaiting_approval",
  "parked",
  "not_sent",
  "applied",
  "replied",
  "assessment",
  "interview",
  "offer",
  "rejected",
  "withdrawn",
  "no_reply",
] as const;
export const TrackerFilterStatusSchema = z.enum(trackerFilterStatusValues);
export type TrackerFilterStatus = z.infer<typeof TrackerFilterStatusSchema>;

export type TrackerStatusCounts = Record<TrackerFilterStatus, number>;

/** The filter each unsent lane is listed under. A sent application is listed by its stage. */
export const TRACKER_FILTER_OF_LANE: Record<
  Exclude<ApplicationLane, "sent">,
  TrackerFilterStatus
> = {
  working: "applying",
  ready: "ready",
  needs_you: "needs_you",
  unconfirmed: "unconfirmed",
  awaiting_approval: "awaiting_approval",
  parked: "parked",
  not_sent: "not_sent",
};

export const TRACKER_STATUS_LABEL: Record<TrackerStatus, string> = {
  applying: "Applying",
  not_sent: "Not sent",
  applied: "Applied",
  replied: "Heard back",
  assessment: "Assessment",
  interview: "Interview",
  offer: "Offer",
  rejected: "Rejected",
  withdrawn: "Withdrawn",
  no_reply: "No reply",
};

/**
 * Each filter's own name: a lane's for an application not yet sent, the
 * hiring stage's once it is. Summaries name counts by these.
 */
export const TRACKER_FILTER_LABEL: Record<TrackerFilterStatus, string> = {
  ...TRACKER_STATUS_LABEL,
  applying: APPLICATION_LANE_WORDS.working.label,
  ready: APPLICATION_LANE_WORDS.ready.label,
  needs_you: APPLICATION_LANE_WORDS.needs_you.label,
  unconfirmed: APPLICATION_LANE_WORDS.unconfirmed.label,
  awaiting_approval: APPLICATION_LANE_WORDS.awaiting_approval.label,
  parked: APPLICATION_LANE_WORDS.parked.label,
  not_sent: APPLICATION_LANE_WORDS.not_sent.label,
};

/**
 * How long an `applied` application goes without news before Applications'
 * "Quiet" filter and Home's next step offer to follow it up or close it.
 */
export const TRACKER_QUIET_DAYS = 14;

/** `recent`: last status change first. `applied`: newest sent first. `next`: soonest interview or reminder first. */
export const trackerSortValues = ["recent", "applied", "next"] as const;
export const TrackerSortSchema = z.enum(trackerSortValues);
export type TrackerSort = z.infer<typeof TrackerSortSchema>;

/** Which applications a list or board column shows; every field is indexed. */
export const TrackerFilterSchema = z
  .object({
    /** Any of these; empty means all. */
    statuses: z
      .array(TrackerFilterStatusSchema)
      .max(trackerFilterStatusValues.length)
      .default([]),
    tag: z.string().max(60).nullable().default(null),
    /** Exact case-insensitive employer filter. */
    company: z.string().max(200).nullable().optional(),
    /** Words in the title, company or location. */
    text: z.string().max(200).default(""),
    /** Only applications with a reminder or interview due by now. */
    due: z.boolean().default(false),
    /**
     * `unconfirmed`: sends only the person can settle, the same rows as the
     * `unconfirmed` status and as Home's "Check N unconfirmed sends".
     * `recent_replies`: replies in the last seven days.
     */
    activity: z.enum(["unconfirmed", "recent_replies"]).nullable().optional(),
    /** Only `applied` ones with no news for this many days and no interview or reminder still open. */
    quietForDays: z.number().int().min(1).max(365).nullable().default(null),
    /** When true, lists archived records instead of active ones. */
    archived: z.boolean().default(false),
  })
  .strict();
export type TrackerFilter = z.infer<typeof TrackerFilterSchema>;
export type TrackerFilterInput = z.input<typeof TrackerFilterSchema>;

/** Navigation applies this state to the same list the person uses. */
export const AssistantTrackerViewSchema = TrackerFilterSchema.partial()
  .extend({
    sort: TrackerSortSchema.optional(),
    layout: z.enum(["list", "board"]).optional(),
    density: z.enum(["compact", "comfortable"]).optional(),
    columns: z
      .array(z.enum(["status", "since", "applied", "next", "tags"]))
      .min(1)
      .max(5)
      .refine(
        (columns) => new Set(columns).size === columns.length,
        "Columns must be unique.",
      )
      .optional(),
    selectedIds: z.array(JobIdSchema).max(50).optional(),
    all: z.boolean().optional(),
  })
  .strict();
export type AssistantTrackerView = z.infer<typeof AssistantTrackerViewSchema>;

export const TrackerListQuerySchema = TrackerFilterSchema.extend({
  sort: TrackerSortSchema.default("recent"),
  cursor: z.string().max(400).nullable().default(null),
  limit: z.number().int().min(1).max(200).default(50),
}).strict();
export type TrackerListQueryInput = z.input<typeof TrackerListQuerySchema>;

/**
 * Which automatic check reported a reply-tracking change: the signed-in
 * mailbox, or the application status a signed-in job board shows.
 */
export const trackerReplySourceValues = ["mailbox", "board"] as const;
export const TrackerReplySourceSchema = z.enum(trackerReplySourceValues);
export type TrackerReplySource = z.infer<typeof TrackerReplySourceSchema>;

export const trackerStatusSourceValues = [
  "apply",
  "manual",
  "mailbox",
  "board",
] as const;
export const TrackerStatusSourceSchema = z.enum(trackerStatusSourceValues);
export type TrackerStatusSource = z.infer<typeof TrackerStatusSourceSchema>;

export const trackerEventSourceValues = ["manual", "mailbox", "board"] as const;
export const TrackerEventSourceSchema = z.enum(trackerEventSourceValues);
export type TrackerEventSource = z.infer<typeof TrackerEventSourceSchema>;
export const trackerEventAtPrecisionValues = ["day", "unknown"] as const;
export const TrackerEventAtPrecisionSchema = z.enum(trackerEventAtPrecisionValues);
export type TrackerEventAtPrecision = z.infer<typeof TrackerEventAtPrecisionSchema>;

export const trackerEventStatusValues = [
  "open",
  "in_progress",
  "submitted",
  "completed",
  "passed",
  "failed",
  "cancelled",
] as const;
export const TrackerEventStatusSchema = z.enum(trackerEventStatusValues);
export type TrackerEventStatus = z.infer<typeof TrackerEventStatusSchema>;

/** Event statuses that settle an interview, assessment or reminder (sets doneAt). */
export const SETTLED_TRACKER_EVENT_STATUSES: readonly TrackerEventStatus[] = [
  "submitted",
  "completed",
  "passed",
  "failed",
  "cancelled",
];

export function isSettledTrackerEventStatus(
  status: TrackerEventStatus | null | undefined,
): boolean {
  return (
    status !== null &&
    status !== undefined &&
    SETTLED_TRACKER_EVENT_STATUSES.includes(status)
  );
}

export const TrackerRowSchema = z.object({
  id: JobIdSchema,
  title: z.string(),
  company: z.string(),
  location: z.string(),
  /**
   * The hiring stage once sent. Before that it follows the lane: `not_sent`
   * for an application that ended without sending, `applying` otherwise.
   */
  status: TrackerStatusSchema,
  /** Where the application stands, as every screen names it. */
  lane: ApplicationLaneSchema,
  reason: ApplicationReasonSchema,
  /** Not archived, not sent, and still going somewhere. */
  live: z.boolean(),
  /** Latest assessment/interview event status for the row's current stage, when set. */
  stageEventStatus: TrackerEventStatusSchema.nullable().optional(),
  statusAt: z.string(),
  /** For automatic statuses, "day" gives the known day and "unknown" only the recording time. */
  statusAtPrecision: TrackerEventAtPrecisionSchema.optional(),
  /**
   * Where the current tracker status came from when a check set it: the
   * mailbox reply check, or a signed-in job board's application status.
   */
  statusSource: TrackerStatusSourceSchema.optional(),
  /** The original send time can predate a later correction or status change. */
  attemptedAt: z.string().optional(),
  /** When the pending receipt check is scheduled to run (ISO-8601), if delayed for an observed release window. */
  receiptCheckAt: z.string().optional(),
  /** Only while Apply fills in the form: what the AI request is waiting on. */
  modelWait: ApplicationModelWaitSchema.optional(),
  /**
   * Apply's stored step until sent; null once sent or when added by hand.
   * It says what an action may do next, never what the status is: read
   * `lane` and `reason` for that.
   */
  work: ApplicationWorkStateSchema.nullable(),
  /** The sentence the run recorded, shown as detail. Never read to decide a status. */
  workError: z.string().nullable(),
  appliedAt: z.string().nullable(),
  /** The next interview or reminder still open, if any. */
  nextAt: z.string().nullable(),
  nextTitle: z.string().nullable(),
  /** When this inactive row was archived out of the active queue; null while active. */
  archivedAt: z.string().nullable().optional(),
  tags: z.array(z.string()),
});
export type TrackerRow = z.infer<typeof TrackerRowSchema>;

export interface TrackerPage {
  rows: TrackerRow[];
  nextCursor: string | null;
  /** Rows matching the full filter across all pages. */
  total: number;
  totalCapped: boolean;
  /** Every unarchived application by status, whatever this query searches for. */
  counts: TrackerStatusCounts;
  /**
   * The same counts among the applications that match this query's company,
   * tag and text: what each stage opens while those stay set. Equal to
   * `counts` when none of the three is set.
   */
  matchingCounts?: TrackerStatusCounts;
  /** Total archived applications (receipts, history and artifacts preserved). */
  archivedCount?: number;
}

export const trackerEventKindValues = [
  "status",
  "reply",
  "interview",
  "assessment",
  "reminder",
  "note",
] as const;
export const TrackerEventKindSchema = z.enum(trackerEventKindValues);
export type TrackerEventKind = z.infer<typeof TrackerEventKindSchema>;

export const trackerEventDuePrecisionValues = ["day"] as const;
export const TrackerEventDuePrecisionSchema = z.enum(
  trackerEventDuePrecisionValues,
);
export type TrackerEventDuePrecision = z.infer<
  typeof TrackerEventDuePrecisionSchema
>;

/** One thing that happened, or is due, on an application. */
export const TrackerEventSchema = z.object({
  id: z.number().int().positive(),
  kind: TrackerEventKindSchema,
  at: z.string(),
  title: z.string(),
  body: z.string().nullable(),
  /** Interviews, assessments and reminders: when. */
  dueAt: z.string().nullable(),
  /** Interviews, assessments and reminders: when it was done or dropped. */
  doneAt: z.string().nullable(),
  /** Interviews and assessments: structured progress/outcome status. */
  eventStatus: TrackerEventStatusSchema.optional(),
  /** Interviews and assessments: where, or the meeting/submission link. */
  place: z.string().nullable(),
  /** Honest attribution: entered manually, detected from the signed-in mailbox, or shown by a signed-in job board. */
  source: TrackerEventSourceSchema.optional(),
  /** Set when the person manually edited this entry after creation. */
  editedAt: z.string().nullable().optional(),
  /**
   * Set only when `at` is not an exact moment. "day": the source showed only
   * the calendar day, and `at` is midday of that day in the person's time
   * zone (never later than when it was recorded). "unknown": even the day was
   * unknown, and `at` is when Nestor recorded the entry.
   */
  atPrecision: TrackerEventAtPrecisionSchema.optional(),
  /** Set to "day" for date-only deadlines (omitted for exact timestamps). */
  dueAtPrecision: TrackerEventDuePrecisionSchema.optional(),
  /** Prior due time when a mailbox reschedule updated this event in place. */
  previousDueAt: z.string().nullable().optional(),
  /** When the mailbox reschedule occurred, if updated in place. */
  rescheduledAt: z.string().nullable().optional(),
});
export type TrackerEvent = z.infer<typeof TrackerEventSchema>;

export interface TrackedApplication {
  job: JobDetail;
  row: TrackerRow;
  /** Newest first. */
  events: TrackerEvent[];
}

const IdsSchema = z.array(JobIdSchema).min(1).max(1000);

export const TrackerSelectionSchema = z.union([
  z.object({ ids: IdsSchema }).strict(),
  z
    .object({
      filter: TrackerFilterSchema,
      except: z.array(JobIdSchema).max(1000).default([]),
    })
    .strict(),
]);
export type TrackerSelectionInput = z.input<typeof TrackerSelectionSchema>;

export const AddTrackerEventInputSchema = z
  .object({
    jobId: JobIdSchema,
    kind: z.enum(["reply", "interview", "assessment", "reminder", "note"]),
    title: z.string().trim().min(1).max(200),
    body: z.string().max(5000).nullable().default(null),
    dueAt: z.string().datetime({ offset: true }).nullable().default(null),
    dueAtPrecision: TrackerEventDuePrecisionSchema.nullable().optional(),
    place: z.string().max(500).nullable().default(null),
    eventStatus: TrackerEventStatusSchema.optional(),
  })
  .strict();
export type AddTrackerEventInput = z.input<typeof AddTrackerEventInputSchema>;

export const UpdateTrackerEventInputSchema = z
  .object({
    id: z.number().int().positive(),
    title: z.string().trim().min(1).max(200).optional(),
    body: z.string().max(5000).nullable().optional(),
    dueAt: z.string().datetime({ offset: true }).nullable().optional(),
    dueAtPrecision: TrackerEventDuePrecisionSchema.nullable().optional(),
    place: z.string().max(500).nullable().optional(),
    done: z.boolean().optional(),
    nextStatus: TrackerStatusSchema.optional(),
    eventStatus: TrackerEventStatusSchema.optional(),
  })
  .strict();
export type UpdateTrackerEventInput = z.input<
  typeof UpdateTrackerEventInputSchema
>;

export const ScheduleQuerySchema = z
  .object({
    scope: z.enum(["upcoming", "past", "all"]).default("all"),
    kind: z.enum(["interview", "assessment", "reminder"]).nullable().optional(),
    from: z.string().datetime({ offset: true }).nullable().optional(),
    to: z.string().datetime({ offset: true }).nullable().optional(),
    limit: z.number().int().min(1).max(1000).default(500),
  })
  .strict();
export type ScheduleQuery = z.infer<typeof ScheduleQuerySchema>;
export type ScheduleQueryInput = z.input<typeof ScheduleQuerySchema>;

export interface ScheduleEventItem {
  jobId: number;
  company: string;
  title: string;
  status: TrackerStatus;
  event: TrackerEvent;
}

export interface ScheduleUndatedItem {
  jobId: number;
  company: string;
  title: string;
  status: "interview" | "assessment" | "offer";
  statusAt: string;
}

export interface ScheduleResponse {
  events: ScheduleEventItem[];
  undated: ScheduleUndatedItem[];
  /**
   * Open dated entries on active applications that have not passed yet, as
   * the Schedule's sidebar count reads them (`JobStageCounts.scheduleThisWeek`).
   * Named before it covered every day ahead.
   */
  thisWeekCount: number;
}

export const TrackerViewSchema = z.object({
  id: z.number().int().positive(),
  name: z.string().trim().min(1).max(60),
  filter: TrackerFilterSchema,
  sort: TrackerSortSchema,
});
export type TrackerView = z.infer<typeof TrackerViewSchema>;

export interface TrackerReplyChange {
  undoId: number;
  jobId: number;
  at: string;
  company: string;
  title: string;
  statusBefore: TrackerStatus;
  statusAfter: TrackerStatus;
  /** Live tracker state alongside the historical change, when the tracker row still exists. */
  currentStatus?: TrackerStatus;
  currentStatusSource?: TrackerStatusSource;
  outcome: string;
  automatic: boolean;
  /** True when the person explicitly assigned an unattributed reply to this role. */
  assigned?: boolean;
  /** Which check made the change. Changes recorded before boards were checked are "mailbox". */
  source?: TrackerReplySource;
}

/** Local opt-in for checking replies to tracked applications. Times are epoch milliseconds. */
export const ReplyCheckScheduleSchema = z.object({
  enabled: z.boolean(),
  checking: z.boolean(),
  paused: z.boolean(),
  browserClosed: z.boolean(),
  nextCheckAt: z.number().int().nullable(),
  lastCheckedAt: z.number().int().nullable(),
  lastFailedAt: z.number().int().nullable(),
  boardSummary: z.string().nullable().optional(),
  boardChanges: z.object({
    count: z.number().int().nonnegative(),
    through: z.number().int().nonnegative(),
  }).optional(),
});
export type ReplyCheckSchedule = z.infer<typeof ReplyCheckScheduleSchema>;
export const SetReplyCheckScheduleSchema = z.object({ enabled: z.boolean() }).strict();
/** Turns mailbox checks on or off, or marks mailbox changes through an undo id reviewed. */
export const ReplyScheduleActionSchema = z.union([
  SetReplyCheckScheduleSchema,
  z.object({ reviewedThrough: z.number().int().positive() }).strict(),
]);
export type ReplyScheduleAction = z.infer<typeof ReplyScheduleActionSchema>;
export const BoardScheduleActionSchema = z.union([
  SetReplyCheckScheduleSchema,
  z.object({ reviewedThrough: z.number().int().positive() }).strict(),
]);
export type BoardScheduleAction = z.infer<typeof BoardScheduleActionSchema>;

export const TrackerExportInputSchema = TrackerFilterSchema.extend({
  sort: TrackerSortSchema.default("recent"),
}).strict();
export type TrackerExportInput = z.input<typeof TrackerExportInputSchema>;

export const replyCheckOutcomeValues = [
  "replied",
  "assessment",
  "assessment_completed",
  "interview",
  "interview_rescheduled",
  "offer",
  "rejected",
] as const;
export const ReplyCheckOutcomeSchema = z.enum(replyCheckOutcomeValues);
export type ReplyCheckOutcome = z.infer<typeof ReplyCheckOutcomeSchema>;

/**
 * Ephemeral message identity used ONLY in memory to compute an opaque SHA-256
 * dedupe fingerprint; raw fields are never persisted to SQLite, logs or traces.
 */
export const ReplyCheckMessageRefSchema = z
  .object({
    messageDate: z.string().trim().min(1).max(120),
    senderHint: z.string().trim().min(1).max(160).optional(),
    subjectKey: z.string().trim().min(1).max(300),
  })
  .strict();
export type ReplyCheckMessageRef = z.infer<typeof ReplyCheckMessageRefSchema>;

const ReplyCheckFindingKeySchema = z.string().trim().min(1).max(80);

export const ReplyCheckFindingSchema = z
  .object({
    jobId: JobIdSchema,
    outcome: ReplyCheckOutcomeSchema,
    title: z.string().trim().min(1).max(200),
    summary: z.string().trim().max(1000).nullable().default(null),
    receivedAt: z.string().datetime({ offset: true }).nullable().default(null),
    dueAt: z.string().datetime({ offset: true }).nullable().default(null),
    place: z.string().trim().max(500).nullable().default(null),
    completeEventId: z.number().int().positive().nullable().optional(),
    stageChange: z.enum(["advance", "keep", "reopen_or_correct"]).optional(),
    rescheduleEventId: z.number().int().positive().nullable().default(null),
    cancelEventIds: z.array(z.number().int().positive()).default([]),
    /**
     * Opaque label for this finding within one check (e.g. "f1"), so a later
     * finding in the same chronological batch can reschedule or cancel the
     * interview this one records before it is persisted. Never stored.
     */
    key: ReplyCheckFindingKeySchema.optional(),
    /** Earlier finding (same check) whose interview this message reschedules. */
    rescheduleFindingKey: ReplyCheckFindingKeySchema.nullable().optional(),
    /** Earlier findings (same check) whose interviews this message cancels. */
    cancelFindingKeys: z.array(ReplyCheckFindingKeySchema).optional(),
    keepCurrentStatus: z.boolean().optional(),
    messageRef: ReplyCheckMessageRefSchema,
  })
  .strict();
export type ReplyCheckFinding = z.infer<typeof ReplyCheckFindingSchema>;

export const ReplyCheckAmbiguousSchema = z
  .object({
    candidateJobIds: z.array(JobIdSchema).min(1),
    company: z.string().trim().min(1).max(160),
    reason: z.string().trim().min(1).max(300),
    /**
     * What the message reported, as for a finding, so the person can assign
     * it to one of the candidate roles. messageRef is hashed per candidate
     * role in memory and never stored; the reason is never stored.
     */
    outcome: ReplyCheckOutcomeSchema.optional(),
    title: z.string().trim().min(1).max(200).optional(),
    summary: z.string().trim().max(1000).nullable().optional(),
    receivedAt: z.string().datetime({ offset: true }).nullable().optional(),
    dueAt: z.string().datetime({ offset: true }).nullable().optional(),
    place: z.string().trim().max(500).nullable().optional(),
    keepCurrentStatus: z.boolean().optional(),
    messageRef: ReplyCheckMessageRefSchema.optional(),
  })
  .strict();
export type ReplyCheckAmbiguous = z.infer<typeof ReplyCheckAmbiguousSchema>;

/**
 * Where the mailbox check stands on a sent application's own receipt email
 * (the employer's "we received your application"): still to look for, seen,
 * or looked for after it would normally have arrived and not seen.
 */
export const mailboxReceiptStateValues = [
  "awaiting",
  "receipt_observed",
  "no_receipt_observed",
] as const;
export const MailboxReceiptStateSchema = z.enum(mailboxReceiptStateValues);
export type MailboxReceiptState = z.infer<typeof MailboxReceiptStateSchema>;

/** What one mailbox check found for one sent application's receipt email. */
export const ReplyCheckReceiptSchema = z
  .object({
    jobId: JobIdSchema,
    result: z.enum(["receipt_observed", "no_receipt_observed"]),
    receivedAt: z.string().datetime({ offset: true }).nullable().default(null),
  })
  .strict();
export type ReplyCheckReceipt = z.infer<typeof ReplyCheckReceiptSchema>;

export const ReplyCheckAgentResultSchema = z
  .object({
    mailboxStatus: z.enum(["available", "signed_out", "unavailable"]),
    statusNote: z.string().trim().max(400).nullable().default(null),
    findings: z.array(ReplyCheckFindingSchema).default([]),
    ambiguous: z.array(ReplyCheckAmbiguousSchema).default([]),
    /** Receipt emails for sent applications; omitted means none were reported. */
    receipts: z.array(ReplyCheckReceiptSchema).optional(),
  })
  .strict();
export type ReplyCheckAgentResult = z.infer<typeof ReplyCheckAgentResultSchema>;

/**
 * What the model reports: the receipt emails it found, and the sent dates whose
 * mail it read to the end. Only an application sent on one of those dates can
 * be recorded as having no receipt.
 */
export const ReplyCheckReportSchema = ReplyCheckAgentResultSchema.extend({
  receipts: z.array(ReplyCheckReceiptSchema.omit({ result: true })).default([]),
  receiptDatesRead: z
    .array(z.object({ from: z.string().date(), to: z.string().date() }).strict())
    .default([]),
}).strict();

export const replyCheckAvailabilityValues = [
  "available",
  "signed_out",
  "unavailable",
  "no_applications",
  "ai_unavailable",
] as const;
export const ReplyCheckAvailabilitySchema = z.enum(replyCheckAvailabilityValues);
export type ReplyCheckAvailability = z.infer<
  typeof ReplyCheckAvailabilitySchema
>;

export const replyCheckStatusValues = [
  "idle",
  "running",
  "completed",
  "unavailable",
  "failed",
] as const;
export const ReplyCheckStatusSchema = z.enum(replyCheckStatusValues);
export type ReplyCheckStatus = z.infer<typeof ReplyCheckStatusSchema>;

export const ReplyCheckUpdateSummarySchema = z.object({
  jobId: JobIdSchema,
  company: z.string(),
  title: z.string(),
  outcome: ReplyCheckOutcomeSchema,
  statusBefore: TrackerStatusSchema,
  statusAfter: TrackerStatusSchema,
  statusChanged: z.boolean(),
  eventTitles: z.array(z.string()),
});
export type ReplyCheckUpdateSummary = z.infer<
  typeof ReplyCheckUpdateSummarySchema
>;

/** One unattributed reply: what it reported and the roles it could be about. */
export const ReplyCheckPossibleMatchSchema = z.object({
  id: z.number().int().nonnegative(),
  /** Null for a reply recorded before checks kept what it reported. */
  outcome: ReplyCheckOutcomeSchema.nullable(),
  title: z.string().nullable(),
  /** Safe paraphrased summary kept for the update; never raw email text. */
  summary: z.string().nullable().optional(),
  /** When the reply arrived, omitted/null when arrival time was unknown. */
  occurredAt: z.string().nullable().optional(),
  /** Set to "day" when only the calendar day of arrival was known. */
  occurredAtPrecision: TrackerEventAtPrecisionSchema.optional(),
  /** Scheduled interview or assessment/offer due date when present. */
  dueAt: z.string().nullable().optional(),
  /** Interview location or meeting link when present. */
  place: z.string().nullable().optional(),
  /** True when assigning this reply should record the note/event without changing stage. */
  keepCurrentStatus: z.boolean().optional(),
  foundAt: z.string(),
  roles: z.array(z.object({
    jobId: JobIdSchema,
    company: z.string(),
    title: z.string(),
  })),
});
export type ReplyCheckPossibleMatch = z.infer<typeof ReplyCheckPossibleMatchSchema>;

/** Privacy-safe persisted state of the latest reply check (no raw email data). */
export const ReplyCheckStateSchema = z.object({
  status: ReplyCheckStatusSchema,
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  checkedApplications: z.number().int().min(0),
  updatedApplications: z.number().int().min(0),
  addedEvents: z.number().int().min(0),
  updatedEvents: z.number().int().min(0),
  ambiguousCount: z.number().int().min(0),
  /**
   * Replies a check could not attribute to one role, kept across later
   * checks until the person assigns or dismisses them.
   */
  possibleMatches: z.array(ReplyCheckPossibleMatchSchema).optional(),
  /** Mailbox changes still undoable that the person has not marked reviewed. */
  changesToReview: z.object({
    count: z.number().int().nonnegative(),
    through: z.number().int().nonnegative(),
  }).optional(),
  undoId: z.number().int().positive().nullable(),
  availability: ReplyCheckAvailabilitySchema.nullable(),
  summary: z.string().nullable(),
  error: z.string().nullable(),
});
export type ReplyCheckState = z.infer<typeof ReplyCheckStateSchema>;

export const CheckRepliesInputSchema = z
  .object({
    /** Optional specific tracked job IDs to check; omit to check all eligible tracked applications. */
    jobIds: z.array(JobIdSchema).min(1).optional(),
  })
  .strict();
export type CheckRepliesInput = z.input<typeof CheckRepliesInputSchema>;

export interface CheckRepliesResult extends ReplyCheckState, TrackerChange {
  updates: ReplyCheckUpdateSummary[];
  ambiguous: ReplyCheckAmbiguous[];
}

/** The tracker's commands; the screen and the Assistant both call these. */
export const TRACKER_COMMANDS = {
  check_replies: {
    effect: "local_write",
    description:
      "Read-only check of the signed-in mailbox for employer replies, interviews, assessments, offers, and rejections; updates tracker with Undo. Never sends mail.",
    input: CheckRepliesInputSchema,
  },
  get_reply_check_status: {
    effect: "read",
    description:
      "Latest reply-check status, counts and availability. Does not open the mailbox.",
    input: z.object({}).strict(),
  },
  export_applications: {
    effect: "local_write",
    description:
      "Exports the Applications matching this filter and sort as CSV. The person chooses the file. Report only the outputPath returned; null means cancelled.",
    input: TrackerExportInputSchema,
  },
  list_reply_changes: {
    effect: "read",
    description: "Mailbox updates by job, newest first. Use undo_tracker_change with both undoId and jobId to undo just that job.",
    input: z.object({}).strict(),
  },
  resolve_possible_match: {
    effect: "local_write",
    description:
      "Assigns a possibleMatches reply to jobId (undoable) or dismisses it (jobId: null). Set keepCurrentStatus: true to log without changing stage.",
    input: z.object({
      id: z.number().int().nonnegative(),
      jobId: JobIdSchema.nullable(),
      keepCurrentStatus: z.boolean().optional(),
    }).strict(),
  },
  list_tracker_agenda: {
    effect: "read",
    description:
      "Upcoming and overdue events, earliest first. Display dates in local time.",
    input: z
      .object({
        days: z.number().int().min(1).max(60).default(14),
        limit: z.number().int().min(1).max(100).default(40),
      })
      .strict(),
  },
  list_schedule: {
    effect: "read",
    description:
      "Dated interviews, assessments and reminders on active applications, plus undated active interview/assessment/offer roles.",
    input: ScheduleQuerySchema,
  },
  list_applications: {
    effect: "read",
    description:
      "Applications with stage, Apply step, tags and next event. Supports filters and pagination.",
    input: TrackerListQuerySchema,
  },
  get_application: {
    effect: "read",
    description:
      "One application with its listing, stage and full event history.",
    input: z.object({ jobId: JobIdSchema }).strict(),
  },
  get_application_outcomes: {
    effect: "read",
    description:
      "How sent applications turned out, by what was recorded at send. Counts the furthest step each reached, so a later rejection never hides an invite. Without by: totals and each invited application; by groups them.",
    input: ApplicationOutcomesInputSchema,
  },
  set_status: {
    effect: "local_write",
    description:
      "Moves sent applications (by IDs or filtered selection) to a post-send status. Returns undoId for undo_tracker_change.",
    input: z
      .object({
        selection: TrackerSelectionSchema,
        status: TrackerStatusSchema.exclude(["applying", "not_sent"]),
      })
      .strict(),
  },
  set_archived: {
    effect: "local_write",
    description:
      "Archives inactive (not_sent/closed) applications while keeping receipts and history, or restores archived ones (archived: false). Returns undoId.",
    input: z
      .object({
        selection: TrackerSelectionSchema,
        archived: z.boolean(),
      })
      .strict(),
  },
  undo_tracker_change: {
    effect: "local_write",
    description:
      "Undoes a tracker change by undoId, optionally for just one jobId. Preserves later edits.",
    input: z.object({
      undoId: z.number().int().positive(),
      jobId: JobIdSchema.optional(),
    }).strict(),
  },
  add_event: {
    effect: "local_write",
    description:
      "Logs a reply, schedules an interview, sets a reminder or adds a note on one application.",
    input: AddTrackerEventInputSchema,
  },
  update_event: {
    effect: "local_write",
    description:
      "Edits notes, eventStatus or done. Optional nextStatus changes hiring stage in the same Undo.",
    input: UpdateTrackerEventInputSchema,
  },
  delete_event: {
    effect: "local_write",
    description: "Deletes a reply, interview, reminder or note.",
    input: z.object({ id: z.number().int().positive() }).strict(),
  },
  set_tags: {
    effect: "local_write",
    description:
      "Adds and removes tags on applications by IDs or the whole filtered selection (except some).",
    input: z
      .object({
        selection: TrackerSelectionSchema,
        add: z.array(z.string().trim().min(1).max(60)).max(20).default([]),
        remove: z.array(z.string().trim().min(1).max(60)).max(20).default([]),
      })
      .strict(),
  },
  list_tags: {
    effect: "read",
    description: "Every tag in use, with how many applications carry it.",
    input: z.object({}).strict(),
  },
  list_views: {
    effect: "read",
    description: "The saved views: a named filter and sort.",
    input: z.object({}).strict(),
  },
  save_view: {
    effect: "local_write",
    description:
      "Saves a filter and sort under a name; the same name replaces it.",
    input: z
      .object({
        name: z.string().trim().min(1).max(60),
        filter: TrackerFilterSchema,
        sort: TrackerSortSchema.default("recent"),
      })
      .strict(),
  },
  delete_view: {
    effect: "local_write",
    description: "Deletes a saved view.",
    input: z.object({ id: z.number().int().positive() }).strict(),
  },
} as const satisfies Record<string, AppCommandDefinition>;

export type TrackerCommandName = keyof typeof TRACKER_COMMANDS;
export type TrackerCommandInput<K extends TrackerCommandName> = z.input<
  (typeof TRACKER_COMMANDS)[K]["input"]
>;
/** A command's input after parsing, defaults filled in. */
export type TrackerCommandParsedInput<K extends TrackerCommandName> = z.output<
  (typeof TRACKER_COMMANDS)[K]["input"]
>;

export interface TrackerChange {
  undoId: number | null;
  undoCount: number;
}

export interface TrackerCommandOutputs {
  check_replies: CheckRepliesResult;
  get_reply_check_status: ReplyCheckState;
  export_applications: TrackerExportResult;
  list_tracker_agenda: { jobId: number; job: string; event: TrackerEvent }[];
  list_schedule: ScheduleResponse;
  list_reply_changes: TrackerReplyChange[];
  resolve_possible_match: { resolved: boolean; update: ReplyCheckUpdateSummary | null } & TrackerChange;
  list_applications: TrackerPage;
  get_application: TrackedApplication | null;
  get_application_outcomes: ApplicationOutcomes;
  set_status: { changed: number } & TrackerChange;
  set_archived: { changed: number } & TrackerChange;
  undo_tracker_change: { changed: number; skipped: number };
  add_event: TrackerEvent & TrackerChange;
  update_event: TrackerEvent & TrackerChange;
  delete_event: { deleted: boolean } & TrackerChange;
  set_tags: { changed: number } & TrackerChange;
  list_tags: { tags: { tag: string; count: number }[] };
  list_views: { views: TrackerView[] };
  save_view: TrackerView & TrackerChange;
  delete_view: { deleted: boolean } & TrackerChange;
}
export type TrackerCommandOutput<K extends TrackerCommandName> =
  TrackerCommandOutputs[K];

export {
  TRACKER_EXPORT_CHANNEL,
  TRACKER_BOARD_SCHEDULE_CHANNEL,
  TRACKER_REPLY_SCHEDULE_CHANNEL,
  TRACKER_RUN_CHANNEL,
} from "./ipc-channels";
/** What Export did: the file it wrote and how many rows, or null when cancelled. */
export interface TrackerExportResult {
  outputPath: string | null;
  rows: number;
}
