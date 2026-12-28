import { z } from "zod";
import { LiveCaptionTimingSchema } from "./session";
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
  pcm
    .extend({
      timing: LiveCaptionTimingSchema.pick({
        captureMs: true,
        queueMs: true,
        restarts: true,
      }).optional(),
      vocabulary: z.array(z.string().min(1).max(64)).max(32).optional(),
    })
    .refine(
      ({ bytes }) =>
        bytes.byteLength > 0 &&
        bytes.byteLength % 2 === 0 &&
        bytes.byteOffset % 2 === 0,
    ),
  /** The person's phrase ends here, for another microphone. */
  z.literal("end-microphone"),
  z.literal("cancel"),
  z.null(),
]);
export type LiveSpeechWorkerInput = z.infer<typeof LiveSpeechWorkerInputSchema>;
export const LiveSpeechWorkerOutputSchema = z.union([
  z.literal("ready"),
  z.null(),
  z.object({
    chunk: pcm,
    timing: LiveCaptionTimingSchema.optional(),
    text: z.string(),
    alternateTerm: z.string().min(1).max(64).optional(),
    revision: z
      .object({ before: z.string().min(1), revised: z.string().min(1) })
      .optional(),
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
