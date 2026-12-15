import { z } from "zod";
import { LiveSpeakerSchema } from "./session";
import type { LiveAudioApplication, LiveModelTask } from "./settings";

export const LiveAudioTestSchema = z.object({
  speaker: LiveSpeakerSchema,
  mimeType: z.enum(["audio/wav", "audio/pcm"]),
  bytes: z
    .instanceof(Uint8Array)
    .refine(
      (bytes) =>
        bytes.length > 0 && bytes.length <= 160044 && bytes.length % 2 === 0,
    ),
});
export type LiveAudioTest = z.infer<typeof LiveAudioTestSchema>;

export const LiveApplicationCaptureSchema = z.object({
  token: z.string().uuid(),
  sessionId: z.string().min(1).nullable(),
  applicationId: z.string().min(1).max(255),
});
export type LiveApplicationCapture = z.infer<
  typeof LiveApplicationCaptureSchema
>;
export type LiveApplicationPacket = { token: string } & (
  | { samples: Float32Array }
  | { error: string }
);

export interface LiveDiagnosticBridge {
  testModel(
    task: LiveModelTask,
  ): Promise<{ latencyMs: number; firstTextMs: number | null }>;
  cancelAudioTest(): Promise<void>;
  testAudio(input: LiveAudioTest): Promise<{ latencyMs: number; text: string }>;
  listAudioApplications(): Promise<LiveAudioApplication[] | null>;
  captureApplication(
    input: LiveApplicationCapture,
    listener: (packet: LiveApplicationPacket) => void,
  ): () => void;
}
