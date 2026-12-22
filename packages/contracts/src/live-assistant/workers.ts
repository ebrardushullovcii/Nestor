import { z } from "zod";
import { LiveAudioChunkInputSchema } from "./sound";

const folder = z.string().min(1);
export const LiveSpeechWorkerOptionsSchema = z.object({ folder });
export type LiveSpeechWorkerOptions = z.infer<
  typeof LiveSpeechWorkerOptionsSchema
>;
const pcm = LiveAudioChunkInputSchema.extend({
  mimeType: z.literal("audio/pcm"),
  /** Read after a delay: leave out the drafts and catch up. */
  late: z.boolean().optional(),
});
export const LiveSpeechWorkerInputSchema = z.union([
  pcm.refine(
    ({ bytes }) =>
      bytes.byteLength > 0 &&
      bytes.byteLength % 2 === 0 &&
      bytes.byteOffset % 2 === 0,
  ),
  z.literal("reset-microphone"),
  z.literal("cancel"),
  z.null(),
]);
export type LiveSpeechWorkerInput = z.infer<typeof LiveSpeechWorkerInputSchema>;
export const LiveSpeechWorkerOutputSchema = z.union([
  z.literal("ready"),
  z.null(),
  z.object({
    chunk: pcm,
    text: z.string(),
    // The recognizer's average certainty. Long turns have none.
    confidence: z.number().min(0).max(1).optional(),
    // started: a voice, before its first words. settled: a short silence, with
    // the whole phrase so far read again. The phrase may still go on.
    phase: z.enum(["started", "settled"]).optional(),
  }),
  z.object({ error: z.string() }),
]);
export type LiveSpeechWorkerOutput = z.infer<
  typeof LiveSpeechWorkerOutputSchema
>;

// A 12-second window at 16 kHz, plus packet alignment at either end.
const voice = z
  .custom<Float32Array>((value) => value instanceof Float32Array)
  .refine((samples) => samples.length > 0 && samples.length <= 200000);
export const LiveOverlapJobSchema = z.object({
  folder,
  model: z.string().min(1),
  voices: z.array(voice).min(1).max(2),
});
export type LiveOverlapJob = z.infer<typeof LiveOverlapJobSchema>;
export const LiveOverlapResultSchema = z.union([
  z.tuple([]),
  z.tuple([z.string(), z.string()]),
]);
