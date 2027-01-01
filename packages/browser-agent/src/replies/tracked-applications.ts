import {
  parseToolArguments,
  type AgentLoopTool,
  type AgentLoopToolOutcome,
} from "@nestor/agent-runtime";
import {
  type MailboxReceiptState,
  replyCheckOutcomeValues,
  type ReplyCheckOutcome,
  type TrackerEvent,
  type TrackerEventAtPrecision,
  type TrackerStatus,
  type TrackerStatusSource,
} from "@nestor/contracts";
import { sanitizeRecordedUrl } from "@nestor/core/run-trace";
import { sanitizeReplyText } from "./reply-text";
import type { ReplyCheckAgentInput } from "./reply-check-agent";
import { asNonBlank, ok } from "../page-tools/tool-kit";

export interface ReplyCheckTrackedApplication {
  jobId: number;
  company: string;
  title: string;
  location: string;
  url: string;
  applyUrl: string | null;
  status: TrackerStatus;
  statusSource: TrackerStatusSource;
  appliedAt: string | null;
  statusAt: string;
  statusAtPrecision?: TrackerEventAtPrecision;
  manualStatusAt: string | null;
  archivedAt: string | null;
  events: readonly TrackerEvent[];
  /**
   * Where the check stands on this send's own receipt email; null or absent
   * when Nestor recorded no confirmed send for the role.
   */
  mailboxReceipt?: MailboxReceiptState | null;
}

/** The identity fields a finding would carry, checked against processed mail. */
export interface ReplyCheckMessageLookup {
  jobId: number;
  outcome: ReplyCheckOutcome;
  receivedAt: string | null;
  dueAt: string | null;
  messageRef: { messageDate: string; subjectKey: string };
}

/** A check time alone says nothing about when the last message arrived. */
export function latestMailboxEventAt(
  app: ReplyCheckTrackedApplication,
): string | null {
  let latest: { ms: number; iso: string } | null = null;
  for (const event of app.events) {
    if (event.source !== "mailbox" || event.atPrecision === "unknown") continue;
    const ms = Date.parse(event.at);
    if (Number.isFinite(ms) && (!latest || ms > latest.ms)) {
      latest = { ms, iso: event.at };
    }
  }
  return latest?.iso ?? null;
}

/** The calendar day of a moment where the person is, as their mailbox dates it. */
export function localDay(iso: string | null, timeZone: string): string | null {
  const ms = iso === null ? NaN : Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  try {
    // en-CA writes the date as YYYY-MM-DD.
    return new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(ms);
  } catch {
    return new Date(ms).toISOString().slice(0, 10);
  }
}

// Keep the complete role index on each turn. Only expand the histories
// the model requests, so a large tracker does not crowd out the inbox.
export function createReplyApplicationTool(
  applications: readonly ReplyCheckTrackedApplication[],
  mailboxOrigins: ReadonlySet<string>,
): AgentLoopTool {
  return {
    definition: {
      type: "function",
      function: {
        name: "read_reply_applications",
        description:
          "Get application and event history for any job IDs in trackedApplications, including all roles that could match a reply. For statusAtPrecision and event atPrecision, 'day' means only the calendar day in timeZone is known. With 'unknown', statusAt or at is only when Nestor recorded the update. The employer's timing is unknown.",
        parameters: {
          type: "object",
          properties: { jobIds: { type: "array", items: { type: "integer" } } },
          required: ["jobIds"],
          additionalProperties: false,
        },
      },
    },
    execute: (raw) => {
      const ids = parseToolArguments(raw).jobIds;
      const requested = new Set(Array.isArray(ids) ? ids : []);
      const details = applications
        .filter((app) => requested.has(app.jobId))
        .map((app) => ({
          jobId: app.jobId,
          company: app.company,
          title: app.title,
          location: app.location,
          postingUrl: sanitizeRecordedUrl(app.url),
          applicationUrl: app.applyUrl
            ? sanitizeRecordedUrl(app.applyUrl)
            : null,
          status: app.status,
          statusSource: app.statusSource,
          appliedAt: app.appliedAt,
          statusAt: app.statusAt,
          statusAtPrecision: app.statusAtPrecision,
          manualStatusAt: app.manualStatusAt,
          archived: app.archivedAt !== null,
          existingEvents: app.events.map((event) => ({
            id: event.id,
            kind: event.kind,
            at: event.at,
            title: event.title,
            ...(event.kind === "assessment" || event.kind === "interview"
              ? {
                  eventStatus:
                    event.eventStatus ??
                    (event.doneAt
                      ? event.kind === "assessment"
                        ? "submitted"
                        : "completed"
                      : "open"),
                }
              : {}),
            notes: sanitizeReplyText(event.body, mailboxOrigins),
            dueAt: event.dueAt,
            doneAt: event.doneAt,
            place: event.place,
            source: event.source ?? "manual",
            editedByPerson: Boolean(event.editedAt),
            ...(event.atPrecision ? { atPrecision: event.atPrecision } : {}),
          })),
        }));
      return Promise.resolve<AgentLoopToolOutcome>({
        kind: "ok",
        content: JSON.stringify(details),
      });
    },
  };
}

export function createMessageProcessedTool(
  validJobIds: ReadonlySet<number>,
  isMessageProcessed: NonNullable<ReplyCheckAgentInput["isMessageProcessed"]>,
): AgentLoopTool {
  return {
    definition: {
      type: "function",
      function: {
        name: "was_message_processed",
        description:
          "Check whether an earlier reply check already recorded a message for a tracked role, or the person undid that update. Compares one-way fingerprints of the identity fields; nothing is stored or shown.",
        parameters: {
          type: "object",
          properties: {
            jobId: { type: "integer", minimum: 1 },
            outcome: {
              type: "string",
              enum: [...replyCheckOutcomeValues],
            },
            subjectKey: { type: "string", minLength: 1 },
            messageDate: { type: "string", minLength: 1 },
            receivedAt: { type: ["string", "null"] },
            dueAt: { type: ["string", "null"] },
          },
          required: ["jobId", "outcome", "subjectKey", "messageDate"],
          additionalProperties: false,
        },
      },
    },
    execute: (raw) => {
      const args = parseToolArguments(raw);
      const jobId = typeof args.jobId === "number" ? args.jobId : NaN;
      const outcome = replyCheckOutcomeValues.find(
        (value) => value === args.outcome,
      );
      const subjectKey = asNonBlank(args.subjectKey);
      const messageDate = asNonBlank(args.messageDate);
      if (!validJobIds.has(jobId) || !outcome || !subjectKey || !messageDate) {
        return Promise.resolve(
          ok(
            "was_message_processed needs a tracked jobId, an outcome, subjectKey and messageDate.",
          ),
        );
      }
      const timestamp = (value: unknown) => {
        const text = asNonBlank(value);
        return text && Number.isFinite(Date.parse(text)) ? text : null;
      };
      const processed = isMessageProcessed({
        jobId,
        outcome,
        receivedAt: timestamp(args.receivedAt),
        dueAt: timestamp(args.dueAt),
        messageRef: { messageDate, subjectKey },
      });
      return Promise.resolve(
        ok(
          processed
            ? "Already processed: an earlier check recorded this message for that role, or the person undid it. It will not be applied again."
            : "Not processed yet.",
        ),
      );
    },
  };
}
