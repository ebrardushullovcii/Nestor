import { parseToolArguments, type AgentLoopTool } from "@nestor/agent-runtime";
import {
  sanitizeDurableMailboxEvidence,
  sanitizeRecordedUrl,
  traceSafe,
} from "@nestor/core/run-trace";
import { z } from "zod";
import type { ReplyCheckTrackedApplication } from "./tracked-applications";
import {
  type BoardHostScope,
  resolveObservedHistoryUrl,
} from "./board-address";

export const boardCheckStatusValues = [
  "available",
  "signed_out",
  "unavailable",
] as const;

export type BoardCheckStatus = (typeof boardCheckStatusValues)[number];

export const boardCheckOutcomeValues = [
  "rejected",
  "replied",
  "assessment",
  "interview",
  "offer",
] as const;

export type BoardCheckOutcome = (typeof boardCheckOutcomeValues)[number];

export type BoardCheckFinding = {
  jobId: number;
  outcome: BoardCheckOutcome;
  title: string;
  summary: string | null;
  date: string | null;
};

export type BoardCheckAgentResult = {
  boardStatus: BoardCheckStatus;
  historyUrl: string | null;
  matchedJobIds: number[];
  ambiguousCount: number;
  findings: BoardCheckFinding[];
};

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/u;

const URL_IN_TEXT_RE = /\bhttps?:\/\/[^\s"'<>\\`]+/giu;

function isValidIsoCalendarDate(value: string): boolean {
  if (!ISO_DATE_RE.test(value)) return false;
  const parts = value.split("-").map(Number);
  const year = parts[0];
  const month = parts[1];
  const day = parts[2];
  if (
    year === undefined ||
    month === undefined ||
    day === undefined ||
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day)
  ) {
    return false;
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

const BoardCheckDateSchema = z
  .string()
  .refine(isValidIsoCalendarDate, {
    message: "date must be a valid calendar date in YYYY-MM-DD format or null.",
  })
  .nullable();

const BoardCheckFindingSchema = z
  .object({
    jobId: z.number().int().positive(),
    outcome: z.enum(boardCheckOutcomeValues),
    title: z.string().trim().min(1).max(200),
    summary: z.string().trim().max(1000).nullable(),
    date: BoardCheckDateSchema,
  })
  .strict();

export const BoardCheckAgentResultSchema = z
  .object({
    boardStatus: z.enum(boardCheckStatusValues),
    historyUrl: z.string().nullable(),
    matchedJobIds: z.array(z.number().int().positive()),
    ambiguousCount: z.number().int().min(0),
    findings: z.array(BoardCheckFindingSchema),
  })
  .strict();

const FALLBACK_TITLE_BY_OUTCOME: Record<BoardCheckOutcome, string> = {
  rejected: "Application rejected",
  replied: "Employer replied",
  assessment: "Assessment stage",
  interview: "Interview stage",
  offer: "Offer received",
};

function sanitizeBoardText(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const urlsCleaned = trimmed.replace(URL_IN_TEXT_RE, (rawUrl) => {
    const trailing = rawUrl.match(/[.,;:!?)]+$/u)?.[0] ?? "";
    const candidate = trailing ? rawUrl.slice(0, -trailing.length) : rawUrl;
    const safe = sanitizeRecordedUrl(candidate);
    return safe ? `${safe}${trailing}` : trailing;
  });
  const traced = String(traceSafe(urlsCleaned));
  const cleaned = sanitizeDurableMailboxEvidence(traced)
    .replace(/\s+/gu, " ")
    .trim();
  return cleaned.length > 0 ? cleaned : null;
}

export function createFinishBoardCheckTool(
  applications: readonly ReplyCheckTrackedApplication[],
  scope: BoardHostScope | null,
  visitedUrls: ReadonlySet<string>,
): AgentLoopTool {
  const validJobIds = new Set(applications.map((app) => app.jobId));
  const jobIdField = { type: "integer", enum: [...validJobIds] };
  const nonBlank = { type: "string", minLength: 1, pattern: "\\S" };

  return {
    definition: {
      type: "function",
      function: {
        name: "finish_board_check",
        description:
          "Return the structured result of checking this signed-in job board's application history. Call once when finished.",
        parameters: {
          type: "object",
          properties: {
            boardStatus: {
              type: "string",
              enum: [...boardCheckStatusValues],
            },
            historyUrl: {
              type: ["string", "null"],
              description:
                "Reusable listing history URL observed on this board without query secrets or single-row detail paths, or null if not observed or signed_out/unavailable.",
            },
            matchedJobIds: {
              type: "array",
              items: jobIdField,
              description:
                "Every tracked jobId unambiguously matched on the board's application history, including unchanged rows.",
            },
            ambiguousCount: {
              type: "integer",
              minimum: 0,
              description:
                "Count of board rows with a status change that could belong to more than one tracked application and could not be disambiguated.",
            },
            findings: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  jobId: jobIdField,
                  outcome: {
                    type: "string",
                    enum: [...boardCheckOutcomeValues],
                  },
                  title: { ...nonBlank, maxLength: 200 },
                  summary: { type: ["string", "null"], maxLength: 1000 },
                  date: {
                    type: ["string", "null"],
                    pattern: "^\\d{4}-\\d{2}-\\d{2}$",
                    description:
                      "Actual status-change calendar date in YYYY-MM-DD when explicitly shown on the board, otherwise null. Never use the date originally applied.",
                  },
                },
                required: ["jobId", "outcome", "title", "summary", "date"],
                additionalProperties: false,
              },
            },
          },
          required: [
            "boardStatus",
            "historyUrl",
            "matchedJobIds",
            "ambiguousCount",
            "findings",
          ],
          additionalProperties: false,
        },
      },
    },
    execute: async (raw) => {
      const parsed = await BoardCheckAgentResultSchema.safeParseAsync(
        parseToolArguments(raw),
      );
      if (!parsed.success) {
        return {
          kind: "ok",
          status: "failed",
          content: `finish_board_check contract: ${parsed.error.message}`,
        };
      }

      const data = parsed.data;
      // The board's public posting number and Nestor's jobId are different.
      // Return malformed tool arguments for correction without losing any rows.
      const ids = [
        ...data.matchedJobIds,
        ...data.findings.map((row) => row.jobId),
      ];
      const unknown = ids.find((id) => !validJobIds.has(id));
      if (unknown !== undefined) {
        return {
          kind: "ok",
          status: "failed",
          content: `finish_board_check: ${unknown} is not a tracked jobId here. Use the jobId fields from trackedApplications and return the whole result again.`,
        };
      }
      const sanitizedFindings: BoardCheckFinding[] = [];
      for (const finding of data.findings) {
        const cleanTitle =
          sanitizeBoardText(finding.title) ??
          FALLBACK_TITLE_BY_OUTCOME[finding.outcome];
        const cleanSummary = sanitizeBoardText(finding.summary);
        sanitizedFindings.push({
          jobId: finding.jobId,
          outcome: finding.outcome,
          title: cleanTitle.slice(0, 200),
          summary: cleanSummary ? cleanSummary.slice(0, 1000) : null,
          date: finding.date,
        });
      }

      const matchedSet = new Set(data.matchedJobIds);
      for (const finding of sanitizedFindings) {
        matchedSet.add(finding.jobId);
      }

      const historyUrl =
        data.boardStatus === "available"
          ? resolveObservedHistoryUrl(data.historyUrl, scope, visitedUrls)
          : null;

      const sanitizedResult: BoardCheckAgentResult = {
        boardStatus: data.boardStatus,
        historyUrl,
        matchedJobIds: [...matchedSet],
        ambiguousCount: data.ambiguousCount,
        findings: sanitizedFindings,
      };

      return {
        kind: "finish",
        finish: {
          reason: `Board check finished (${sanitizedResult.boardStatus}).`,
          stuck: false,
          needsPerson: false,
          data: sanitizedResult,
        },
      };
    },
  };
}
