import { z } from "zod";
import type { LiveJobLink } from "./session";

export const LiveInterviewSchema = z.enum([
  "general",
  "intro",
  "technical",
  "mixed",
  "behavioral",
  "final",
  "other",
]);
export type LiveInterview = z.infer<typeof LiveInterviewSchema>;
export const LIVE_TECHNICAL_INTERVIEWS: readonly LiveInterview[] = [
  "technical",
  "mixed",
];
export const LIVE_INTERVIEWS: Record<LiveInterview, string> = {
  general: "General call",
  intro: "Introduction",
  technical: "Technical",
  mixed: "Introduction + technical",
  behavioral: "Behavioral",
  final: "Final round",
  other: "Other interview",
};

const context = z.string().trim().max(4000).optional();
const selection = z.object({
  browse: z.boolean().optional(),
  jobId: z.number().int().positive(),
  interview: LiveInterviewSchema,
});
export const LivePrepareSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("clear") }),
  selection.extend({ action: z.literal("select") }),
  selection.extend({ action: z.literal("clearChat") }),
  selection.extend({ action: z.literal("summarize"), context }),
  selection.extend({ action: z.literal("company") }),
  selection.extend({ action: z.literal("compare") }),
  selection.extend({
    action: z.literal("ask"),
    context,
    question: z.string().trim().min(1).max(2000),
  }),
  selection.extend({
    action: z.literal("openings"),
    region: z.string().trim().max(120),
  }),
]);
export type LivePrepare = z.infer<typeof LivePrepareSchema>;

export interface LiveOpening {
  title: string;
  location: string;
  pay: string | null;
  url: string | null;
  postedAt: string | null;
}
export interface LiveJobFacts extends Omit<LiveOpening, "title"> {
  domain?: string | null;
  job: LiveJobLink;
  submittedAt: string | null;
  team: string;
  overview: string;
  skills: string[];
  board: string | null;
  source: string;
}
export interface LivePrepTurn {
  question: string;
  answer: string;
}
export interface LiveInterviewBrief {
  facts: LiveJobFacts;
  interview: LiveInterview;
  summary?: string;
  companySummary?: string;
  comparison?: string | null;
  chat?: LivePrepTurn[];
  pendingChat?: LivePrepTurn | null;
  generating?: "summarize" | "company" | "compare" | "ask" | null;
  error?: string | null;
  searching?: boolean;
  searchError?: string | null;
  openings?: {
    region: string;
    checkedAt: string;
    roles: LiveOpening[];
    more: boolean;
    source: string;
  };
}

/** What an application sent to the employer, as Job Finder recorded it at the send. */
export interface LiveSentApplication {
  sentAt: string | null;
  site: string | null;
  resume: {
    fileName: string | null;
    /** Job Finder's résumé level: original, light, tailored or aggressive. */
    level: string | null;
    text: string | null;
  } | null;
  answers: { question: string; answer: string; written: boolean }[];
  letter: string | null;
}

/** Opens one schedule round, as a clicked interview reminder asks. */
export interface LiveRoundTarget {
  jobId: number;
  eventId: number | null;
}

/** Stable identity shared by the schedule and saved round completion. */
export function LiveInterviewKey(
  entry: Pick<LiveInterviewEntry, "job" | "eventId">,
) {
  return entry.job.id + ":" + (entry.eventId ?? "waiting");
}

/** An open round or an application in Interview with no open rounds. */
export interface LiveInterviewEntry {
  job: LiveJobLink;
  eventId: number | null;
  round: string | null;
  dueAt: string | null;
  place: string | null;
}
