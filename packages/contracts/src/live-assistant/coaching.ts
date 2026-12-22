import { z } from "zod";
import { LIVE_CONTEXT_LIMIT, LiveInterviewSchema } from "./interview";

const id = z.string().trim().min(1).max(256);
export const LiveSpeakerEditSchema = z.object({
  sessionId: id,
  lineId: id,
  name: z
    .string()
    .trim()
    .max(70)
    .refine((value) => !/[\p{Cc}\p{Cf}[\]]/u.test(value)),
});
export type LiveSpeakerEdit = z.infer<typeof LiveSpeakerEditSchema>;

export const LiveAnswerActionSchema = z.object({
  sessionId: id,
  turnId: id,
  action: z.enum([
    "retry",
    "shorter",
    "simpler",
    "technical",
    "example",
    "part",
  ]),
  part: z.number().int().nonnegative().optional(),
});
export type LiveAnswerAction = z.infer<typeof LiveAnswerActionSchema>;

export const LivePracticeSchema = z.object({
  interview: LiveInterviewSchema,
  jobId: z.number().int().positive().optional(),
  posting: z.boolean(),
  resume: z.boolean(),
  context: z.string().trim().max(LIVE_CONTEXT_LIMIT),
  history: z
    .array(
      z.object({
        prompt: z.string().min(1).max(6000),
        reply: z.string().trim().min(1).max(4000),
      }),
    )
    .max(10),
  finish: z.boolean(),
});
export type LivePractice = z.infer<typeof LivePracticeSchema>;

export interface LiveReadiness {
  microphone: string;
  screen: string;
  shortcuts: string[];
}
export interface LiveProgress {
  sessionId: string;
  title: string;
  startedAt: string;
  round: string;
  goal: string;
  result: string;
  replies: number;
  questions: number;
}
export const LiveReflectionSchema = z.object({
  sessionId: id,
  goal: z.string().trim().max(300),
  result: z.string().trim().max(600),
});
export type LiveReflection = z.infer<typeof LiveReflectionSchema>;

export const LiveFollowUpSchema = z.object({
  sessionId: id,
  text: z.string().max(16_000),
});
export type LiveFollowUp = z.infer<typeof LiveFollowUpSchema>;

export const LiveMarkPartSchema = z.object({
  sessionId: id,
  turnId: id,
  part: z.number().int().nonnegative(),
  checked: z.boolean(),
});
export type LiveMarkPart = z.infer<typeof LiveMarkPartSchema>;
export type LiveChecklists = Readonly<Record<string, readonly number[]>>;
export interface LiveCoachingBridge {
  markPart(input: LiveMarkPart): Promise<void>;
  /** Summarizes the older part of this call now; the next answer uses it. */
  compactContext(): Promise<void>;
  editSpeaker(input: LiveSpeakerEdit): Promise<void>;
  answerAction(input: LiveAnswerAction): Promise<void>;
  /** Writes the follow-up email and keeps it with the call. Never sends it. */
  draftEmail(sessionId: string): Promise<string>;
  saveFollowUp(input: LiveFollowUp): Promise<void>;
  practice(input: LivePractice): Promise<string>;
  readiness(): Promise<LiveReadiness>;
  progress(): Promise<LiveProgress[]>;
  reflect(input: LiveReflection): Promise<void>;
}
