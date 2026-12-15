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
  jobId: z.number().int().positive(),
  interview: LiveInterviewSchema,
});
export const LivePrepareSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("clear") }),
  selection.extend({ action: z.literal("select") }),
  selection.extend({ action: z.literal("clearChat") }),
  selection.extend({ action: z.literal("summarize"), context }),
  selection.extend({ action: z.literal("company") }),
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
  chat?: LivePrepTurn[];
  generating?: "summarize" | "company" | "ask" | null;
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

/** An open round or an application in Interview with no open rounds. */
export interface LiveInterviewEntry {
  job: LiveJobLink;
  eventId: number | null;
  round: string | null;
  dueAt: string | null;
  place: string | null;
}
