import type { z } from "zod";
import {
  parseToolArguments,
  type AgentLoopTool,
  type AgentLoopToolDefinition,
} from "@nestor/agent-runtime";
import {
  ReplyCheckReportSchema,
  replyCheckOutcomeValues,
  type ReplyCheckAgentResult,
  type ReplyCheckFinding,
  type ReplyCheckOutcome,
  type ReplyCheckReceipt,
} from "@nestor/contracts";
import {
  sanitizeReplyText,
  sanitizeVisibleReplyText,
  sanitizeMeetingPlace,
} from "./reply-text";
import {
  type ReplyCheckTrackedApplication,
  localDay,
} from "./tracked-applications";

const FALLBACK_TITLE_BY_OUTCOME: Record<ReplyCheckOutcome, string> = {
  replied: "Employer reply",
  assessment: "Assessment invitation",
  assessment_completed: "Assessment completed",
  interview: "Interview invitation",
  interview_rescheduled: "Interview rescheduled",
  offer: "Offer received",
  rejected: "Application rejected",
};

const nonBlank = { type: "string", minLength: 1, pattern: "\\S" };

const FINISH_REPLY_CHECK: AgentLoopToolDefinition = {
  type: "function",
  function: {
    name: "finish_reply_check",
    description:
      "Return the structured result of checking the signed-in mailbox for tracked application replies. Call once when finished.",
    parameters: {
      type: "object",
      properties: {
        mailboxStatus: {
          type: "string",
          enum: ["available", "signed_out", "unavailable"],
        },
        statusNote: {
          type: ["string", "null"],
          description:
            "Optional short plain-language status note (no raw email content, headers, codes, or mailbox URLs).",
        },
        findings: {
          type: "array",
          items: {
            type: "object",
            properties: {
              jobId: { type: "integer", minimum: 1 },
              outcome: {
                type: "string",
                enum: [...replyCheckOutcomeValues],
              },
              title: nonBlank,
              summary: { type: ["string", "null"] },
              receivedAt: {
                type: ["string", "null"],
                description:
                  "ISO-8601 timestamp with timezone offset when the email was received, or null.",
              },
              dueAt: {
                type: ["string", "null"],
                description:
                  "ISO-8601 timestamp with timezone offset for a confirmed interview or concrete deadline, or null.",
              },
              place: {
                type: ["string", "null"],
                description:
                  "Meeting platform, location, or clean non-secret meeting link, or null.",
              },
              key: {
                type: "string",
                description:
                  'Short label unique within this check (e.g. "f1") so later findings can refer to this one.',
              },
              completeEventId: {
                type: ["integer", "null"],
                minimum: 1,
                description:
                  "For assessment_completed, the exact open assessment id in existingEvents.",
              },
              stageChange: {
                type: "string",
                enum: ["advance", "keep", "reopen_or_correct"],
              },
              keepCurrentStatus: {
                type: "boolean",
                description:
                  "Record the event but keep the current stage for historical or informational messages.",
              },
              rescheduleEventId: {
                type: ["integer", "null"],
                description:
                  "When outcome is interview_rescheduled, the id of the existing interview event from existingEvents.",
              },
              rescheduleFindingKey: {
                type: ["string", "null"],
                description:
                  "When outcome is interview_rescheduled and the interview was reported by an earlier finding in this same check, that finding's key.",
              },
              cancelEventIds: {
                type: "array",
                items: { type: "integer", minimum: 1 },
                description:
                  "IDs of existing open interviews explicitly cancelled by this message.",
              },
              cancelFindingKeys: {
                type: "array",
                items: { type: "string" },
                description:
                  "Keys of interview findings earlier in this same check that this message cancels.",
              },
              messageRef: {
                type: "object",
                properties: {
                  messageDate: {
                    ...nonBlank,
                    description:
                      "When the message arrived: ISO-8601 with offset when the mailbox shows a time, else the calendar date as YYYY-MM-DD. Only a time or date the mailbox shows; the tracker records a date-only message on that day without a time.",
                  },
                  subjectKey: nonBlank,
                },
                required: ["messageDate", "subjectKey"],
                additionalProperties: false,
              },
            },
            required: ["jobId", "outcome", "title", "messageRef"],
            additionalProperties: false,
          },
        },
        ambiguous: {
          type: "array",
          items: {
            type: "object",
            properties: {
              candidateJobIds: {
                type: "array",
                items: { type: "integer", minimum: 1 },
                minItems: 1,
              },
              company: nonBlank,
              reason: nonBlank,
              outcome: {
                type: "string",
                enum: [...replyCheckOutcomeValues],
              },
              title: nonBlank,
              summary: { type: ["string", "null"] },
              receivedAt: { type: ["string", "null"] },
              dueAt: { type: ["string", "null"] },
              place: { type: ["string", "null"] },
              keepCurrentStatus: {
                type: "boolean",
                description:
                  "Set true when assigning this message should record the note/event without overwriting a later stage.",
              },
              messageRef: {
                type: "object",
                properties: {
                  messageDate: nonBlank,
                  subjectKey: nonBlank,
                },
                required: ["messageDate", "subjectKey"],
                additionalProperties: false,
              },
            },
            required: [
              "candidateJobIds",
              "company",
              "reason",
              "outcome",
              "title",
              "messageRef",
            ],
            additionalProperties: false,
          },
        },
        receipts: {
          type: "array",
          description:
            "The receipt emails you found (acknowledgements that an application was received), for applications whose mailboxReceipt is not null.",
          items: {
            type: "object",
            properties: {
              jobId: { type: "integer", minimum: 1 },
              receivedAt: {
                type: ["string", "null"],
                description:
                  "ISO-8601 timestamp with timezone offset when the receipt arrived, or null.",
              },
            },
            required: ["jobId"],
            additionalProperties: false,
          },
        },
        receiptDatesRead: {
          type: "array",
          description:
            "Stretches of sent dates whose receipt mail you read to the last page of results. An awaiting application sent on one of these dates and missing from receipts is recorded as having none. Leave out any other date.",
          items: {
            type: "object",
            properties: {
              from: {
                type: "string",
                description: "First sent date, YYYY-MM-DD.",
              },
              to: {
                type: "string",
                description: "Last sent date, YYYY-MM-DD.",
              },
            },
            required: ["from", "to"],
            additionalProperties: false,
          },
        },
      },
      required: ["mailboxStatus", "findings", "ambiguous"],
      additionalProperties: false,
    },
  },
};

type Report = z.infer<typeof ReplyCheckReportSchema>;
type Origins = ReadonlySet<string>;
type Tracked = ReadonlyMap<number, ReplyCheckTrackedApplication>;

/** Names the tracker already holds, which may stay readable in a finding. */
const knownNames = (app: ReplyCheckTrackedApplication) => [
  app.company,
  app.title,
  app.location,
];

/** The model's answer, with private mailbox text taken out before it is kept. */
export function createFinishReplyCheckTool(
  applications: readonly ReplyCheckTrackedApplication[],
  mailboxOrigins: Origins,
  timeZone: string,
): AgentLoopTool {
  const tracked: Tracked = new Map(applications.map((app) => [app.jobId, app]));
  return {
    definition: FINISH_REPLY_CHECK,
    execute: async (raw) => {
      const parsed = await ReplyCheckReportSchema.safeParseAsync(
        parseToolArguments(raw),
      );
      if (!parsed.success) {
        return {
          kind: "ok",
          status: "failed",
          content: `finish_reply_check contract: ${parsed.error.message}`,
        };
      }
      const report = parsed.data;
      const receipts = readReceipts(report, tracked, timeZone);
      const result: ReplyCheckAgentResult = {
        mailboxStatus: report.mailboxStatus,
        statusNote: sanitizeVisibleReplyText(report.statusNote, mailboxOrigins),
        findings: report.findings.flatMap((finding) => {
          const app = tracked.get(finding.jobId);
          return app ? [cleanFinding(finding, app, mailboxOrigins)] : [];
        }),
        ambiguous: report.ambiguous.flatMap((entry) =>
          cleanAmbiguous(entry, tracked, mailboxOrigins),
        ),
        ...(receipts.length ? { receipts } : {}),
      };
      return {
        kind: "finish",
        finish: {
          reason:
            result.statusNote ??
            `Mailbox check finished (${result.mailboxStatus}).`,
          stuck: false,
          needsPerson: false,
          data: result,
        },
      };
    },
  };
}

function cleanFinding(
  finding: Report["findings"][number],
  app: ReplyCheckTrackedApplication,
  origins: Origins,
): ReplyCheckFinding {
  const names = knownNames(app);
  const title =
    sanitizeVisibleReplyText(finding.title, origins, names) ??
    FALLBACK_TITLE_BY_OUTCOME[finding.outcome];
  const summary = sanitizeVisibleReplyText(finding.summary, origins, names);
  const place = sanitizeMeetingPlace(finding.place, origins);
  return {
    ...finding,
    title: title.slice(0, 200),
    summary: summary?.slice(0, 1000) ?? null,
    place: place?.slice(0, 500) ?? null,
  };
}

/** A message that fits several roles, kept for the person to assign. */
function cleanAmbiguous(
  entry: Report["ambiguous"][number],
  tracked: Tracked,
  origins: Origins,
): ReplyCheckAgentResult["ambiguous"] {
  const candidateJobIds = [...new Set(entry.candidateJobIds)].filter((id) =>
    tracked.has(id),
  );
  if (candidateJobIds.length === 0) return [];
  const names = candidateJobIds.flatMap((id) => knownNames(tracked.get(id)!));
  const title =
    sanitizeVisibleReplyText(entry.title, origins, names) ??
    (entry.outcome ? FALLBACK_TITLE_BY_OUTCOME[entry.outcome] : null);
  const summary = sanitizeVisibleReplyText(entry.summary, origins, names);
  const place = sanitizeMeetingPlace(entry.place, origins);
  return [
    {
      candidateJobIds,
      company: sanitizeReplyText(entry.company, origins) ?? entry.company,
      reason:
        sanitizeReplyText(entry.reason, origins) ??
        "Could match multiple tracked applications at this employer.",
      ...(entry.outcome && entry.messageRef
        ? {
            outcome: entry.outcome,
            ...(title ? { title: title.slice(0, 200) } : {}),
            summary: summary?.slice(0, 1000) ?? null,
            receivedAt: entry.receivedAt ?? null,
            dueAt: entry.dueAt ?? null,
            place: place?.slice(0, 500) ?? null,
            messageRef: entry.messageRef,
          }
        : {}),
    },
  ];
}

function readReceipts(
  report: Report,
  tracked: Tracked,
  timeZone: string,
): ReplyCheckReceipt[] {
  const receipts = new Map<number, ReplyCheckReceipt>();
  for (const { jobId, receivedAt } of report.receipts) {
    if (tracked.get(jobId)?.mailboxReceipt == null) continue;
    receipts.set(jobId, { jobId, result: "receipt_observed", receivedAt });
  }
  // A miss is recorded only for mail the model says it read to the end.
  for (const { jobId, appliedAt, mailboxReceipt } of tracked.values()) {
    const sentOn = localDay(appliedAt, timeZone);
    if (mailboxReceipt !== "awaiting" || !sentOn || receipts.has(jobId))
      continue;
    if (
      report.receiptDatesRead.some(
        ({ from, to }) => from <= sentOn && sentOn <= to,
      )
    )
      receipts.set(jobId, {
        jobId,
        result: "no_receipt_observed",
        receivedAt: null,
      });
  }
  return [...receipts.values()];
}
