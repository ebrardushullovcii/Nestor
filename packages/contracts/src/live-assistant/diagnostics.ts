import { z } from "zod";
import { LiveSpeakerSchema } from "./session";
import type { LiveAudioApplication, LiveModelTask } from "./settings";

export const LiveAudioTestSchema = z.object({
  speaker: LiveSpeakerSchema,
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
  | { active: true }
  | { error: string; denied?: boolean }
);

export interface LiveDiagnosticBridge {
  /** Downloads and verifies the local English speech model once. */
  installSpeechModel(): Promise<void>;
  testModel(
    task: LiveModelTask,
  ): Promise<{ latencyMs: number; firstTextMs: number | null }>;
  cancelAudioTest(): Promise<void>;
  testAudio(input: LiveAudioTest): Promise<{ latencyMs: number; text: string }>;
  listAudioApplications(): Promise<
    (LiveAudioApplication & { suggestedFor?: string })[] | null
  >;
  captureApplication(
    input: LiveApplicationCapture,
    listener: (packet: LiveApplicationPacket) => void,
  ): () => void;
}
