import { z } from "zod";
import type { LiveJobLink } from "./session";
import { LiveSourcesSchema, type LiveSources } from "./sources";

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

/** Room for a pasted job description or an agenda. */
export const LIVE_CONTEXT_LIMIT = 20_000;
/** Prep for a call without a linked job. */
export const LIVE_NO_JOB = 0;

const context = z.string().trim().max(LIVE_CONTEXT_LIMIT).optional();
const selection = z.object({
  browse: z.boolean().optional(),
  jobId: z.number().int().nonnegative(),
  interview: LiveInterviewSchema,
});
export const LivePrepareSchema = z.discriminatedUnion("action", [
  selection.extend({
    action: z.literal("select"),
    /** The saved call it is opened from. What that was not to use stays out, and without a job the prep is its own. */
    sessionId: z.string().min(1).max(256).optional(),
    /** Off: nothing about the job is written by itself, because that sends the posting. */
    posting: z.boolean().optional(),
  }),
  selection.extend({ action: z.literal("clearChat") }),
  /** The answer that is being written in the prep chat. */
  selection.extend({ action: z.literal("stop") }),
  selection.extend({ action: z.literal("summarize"), context }),
  selection.extend({ action: z.literal("company") }),
  selection.extend({ action: z.literal("compare") }),
  selection.extend({
    action: z.literal("ask"),
    context,
    question: z.string().trim().min(1).max(2000),
    /** Left out: the posting only. */
    sources: LiveSourcesSchema.optional(),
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
  /** The person stopped it, so this is only its beginning, or nothing. */
  stopped?: boolean;
}
export interface LiveInterviewBrief {
  /** The saved call this prep belongs to, when it has no job. */
  sessionId?: string;
  /** What the saved call it was opened from was allowed to use. */
  sources?: LiveSources | undefined;
  facts: LiveJobFacts;
  interview: LiveInterview;
  summary?: string;
  companySummary?: string;
  comparison?: string | null;
  chat?: LivePrepTurn[];
  pendingChat?: LivePrepTurn | null;
  /** The role and the company are being summarized because the job was linked. */
  digesting?: boolean;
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

/** What the employer wrote, as Job Finder saved it. It stays when they take the page down. */
export interface LivePosting {
  /** What they ask for. */
  asks: string[];
  /** Nice to have. */
  extras: string[];
  duties: string[];
  text: string;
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

/** The pages of Live Assistant settings; a link to one always names it. */
export const LiveSettingsSectionSchema = z.enum([
  "model",
  "audio",
  "permissions",
  "tests",
  "privacy",
  "answers",
  "popup",
  "shortcuts",
  "automation",
]);
export type LiveSettingsSection = z.infer<typeof LiveSettingsSectionSchema>;

/** Opens one schedule round, as a clicked interview reminder asks, a page of the settings, or where the CV is added. */
export type LiveOpenTarget =
  | { jobId: number; eventId: number | null }
  | { settings: LiveSettingsSection }
  | { cv: true };

/** Stable identity shared by the schedule and saved round completion. */
export function LiveInterviewKey(
  entry: Pick<LiveInterviewEntry, "job" | "eventId">,
) {
  return entry.job.id + ":" + (entry.eventId ?? "waiting");
}

/** The key the same job had while it waited for its first date. */
export const LiveUndatedKey = (key: string) => key.replace(/:.*$/, ":waiting");

/** A round, or an application in Interview with no open rounds. */
export interface LiveInterviewEntry {
  job: LiveJobLink;
  eventId: number | null;
  round: string | null;
  dueAt: string | null;
  place: string | null;
  /** Ticked off in Job Finder, or held with Nestor. */
  done: boolean;
}

/** The job behind an interview, and its rounds, as Job Finder has them. */
export interface LiveInterviewBridge {
  openPosting(url: string): Promise<void>;
  listInterviews(): Promise<LiveInterviewEntry[]>;
  /** Opens a scheduled interview's meeting link in the default browser. */
  openMeeting(url: string): Promise<void>;
  jobPosting(jobId: number): Promise<LivePosting | null>;
  sentApplication(jobId: number): Promise<LiveSentApplication | null>;
  onOpenRound(listener: (target: LiveOpenTarget) => void): () => void;
}
