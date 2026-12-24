import { z } from "zod";

/** No score out of 100: a label can be explained with what was said, a number can't. */
export const LiveAnswerLabelSchema = z.enum([
  "strong",
  "could_be_stronger",
  "missed",
  /** Their reply was not recorded well enough to judge. */
  "unclear",
]);
export type LiveAnswerLabel = z.infer<typeof LiveAnswerLabelSchema>;
export const LIVE_ANSWER_LABELS: Record<LiveAnswerLabel, string> = {
  strong: "Strong",
  could_be_stronger: "Could be stronger",
  missed: "Missed",
  unclear: "Not heard well",
};

/** One question of the call and how the person answered it, out loud. */
export const LiveReviewedAnswerSchema = z.object({
  question: z.string().trim().min(1).max(2_000),
  /** "React", "System design", "About you". */
  topic: z.string().trim().max(80).default(""),
  /** The transcript line it was asked in, to open that place in the conversation. */
  lineId: z.string().max(256).nullable().default(null),
  label: LiveAnswerLabelSchema,
  /** The person's own words, as proof for the label. Empty when they said nothing. */
  said: z.string().trim().max(2_000).default(""),
  good: z.string().trim().max(2_000).default(""),
  missing: z.string().trim().max(2_000).default(""),
  /** A better reply made only of what is known about them. Empty when theirs needs none. */
  stronger: z.string().trim().max(4_000).default(""),
});
export type LiveReviewedAnswer = z.infer<typeof LiveReviewedAnswerSchema>;

export const LivePracticePointSchema = z.object({
  title: z.string().trim().min(1).max(200),
  /** What in this call shows it. */
  why: z.string().trim().max(1_000).default(""),
  /** A question to practise it with. */
  question: z.string().trim().min(1).max(1_000),
});
export type LivePracticePoint = z.infer<typeof LivePracticePointSchema>;

export const LiveCallReviewSchema = z.object({
  answers: z.array(LiveReviewedAnswerSchema).max(60).default([]),
  practice: z.array(LivePracticePointSchema).max(3).default([]),
  /** What also came up in earlier interviews. Empty when nothing did. */
  again: z.string().trim().max(1_000).default(""),
});
export type LiveCallReview = z.infer<typeof LiveCallReviewSchema>;
