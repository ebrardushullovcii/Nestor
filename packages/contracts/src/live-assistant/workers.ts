import { z } from "zod";
import { LiveAudioChunkInputSchema } from "./commands";
import { LiveSpeechModelSchema } from "./settings";

const pauseMs = z.number().int().min(200).max(30000);
const folder = z.string().min(1);
export const LiveSpeechWorkerOptionsSchema = z.object({ folder, pauseMs });
export const LiveSpeechWorkerConfigSchema =
  LiveSpeechWorkerOptionsSchema.extend({
    model: LiveSpeechModelSchema,
  });
export type LiveSpeechWorkerConfig = z.infer<
  typeof LiveSpeechWorkerConfigSchema
>;
const pcm = LiveAudioChunkInputSchema.extend({
  mimeType: z.literal("audio/pcm"),
});
export const LiveSpeechWorkerInputSchema = z.union([
  pcm.refine(
    ({ bytes }) =>
      bytes.byteLength > 0 &&
      bytes.byteLength % 2 === 0 &&
      bytes.byteOffset % 2 === 0,
  ),
  z.object({ pauseMs }).strict(),
  z.literal("reset-microphone"),
  z.literal("cancel"),
  z.null(),
]);
export type LiveSpeechWorkerInput = z.infer<typeof LiveSpeechWorkerInputSchema>;
export const LiveSpeechWorkerOutputSchema = z.union([
  z.literal("ready"),
  z.null(),
  z.object({ chunk: pcm, text: z.string() }),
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
