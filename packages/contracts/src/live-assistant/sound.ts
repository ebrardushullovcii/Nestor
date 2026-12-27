import { z } from "zod";
import { IsoDateTimeSchema, NonEmptyStringSchema } from "../base";
import type { LiveSpeechDownload } from "./diagnostics";
import { LiveSpeakerSchema, type LiveSpeaker } from "./session";

const BytesSchema = z.custom<Uint8Array>(
  (value) => value instanceof Uint8Array,
  "Expected bytes.",
);

/** Empty `bytes` means the chunk was silent: nothing to transcribe, but they paused. */
export const LiveAudioChunkInputSchema = z.object({
  sessionId: NonEmptyStringSchema,
  speaker: LiveSpeakerSchema,
  mimeType: NonEmptyStringSchema,
  bytes: BytesSchema.refine((bytes) => bytes.byteLength <= 8 * 1024 * 1024),
  startedAt: IsoDateTimeSchema,
  endedAt: IsoDateTimeSchema,
  /** Set by continuous capture. Older senders rely on the inactivity timer. */
  endOfUtterance: z.boolean().optional(),
});
export type LiveAudioChunkInput = z.infer<typeof LiveAudioChunkInputSchema>;

/**
 * Why one side of the call isn't heard. `reconnecting`: Nestor keeps trying.
 * `lost`: it needs the person. `muted`: the microphone sends exact zeros.
 * The last two are not failures. `silent`: nothing has been heard yet, so the
 * source may be wrong. `quiet`: it was heard before; people read and think.
 * `unread`: it is heard, but no words can be made out in it.
 */
export interface LiveSoundProblem {
  readonly state:
    | "reconnecting"
    /** This computer doesn't let Nestor hear it: only the person can allow it. */
    | "refused"
    | "lost"
    | "unread"
    | "muted"
    | "silent"
    | "quiet";
  readonly message: string;
}

/** `stopped`: no engine works, but the sound is kept and Nestor tries again. */
export interface LiveCaptionDelay {
  readonly state: "starting" | "behind" | "stopped";
  readonly message: string;
}

/** Everything that can be wrong with hearing a call. */
export type LiveSoundState =
  | LiveSoundProblem["state"]
  | LiveCaptionDelay["state"];

/** The one answer to "can Nestor hear it", for every window. */
export type LiveSound = {
  readonly captions: LiveCaptionDelay | null;
} & Readonly<
  Record<
    LiveSpeaker,
    {
      /** Goes up when the person asks to try again; the recorder reopens. */
      readonly attempt: number;
      /** Any sound came from it since the call or this source began. */
      readonly heard: boolean;
      readonly problem: LiveSoundProblem | null;
    }
  >
>;

/** The window that records lost its source. Sound arriving again ends it. */
export const LiveSoundReportSchema = z.object({
  sessionId: z.string().min(1),
  speaker: LiveSpeakerSchema,
  problem: z.object({
    state: z.enum(["reconnecting", "refused"]),
    message: z.string().min(1).max(500),
  }),
});
export type LiveSoundReport = z.infer<typeof LiveSoundReportSchema>;

/** The pages of the computer's privacy settings Nestor depends on. */
export const LivePrivacyPageSchema = z.enum([
  "microphone",
  "screen",
  "accessibility",
]);
export type LivePrivacyPage = z.infer<typeof LivePrivacyPageSchema>;

/** "granted", or what the computer says instead; "not-determined" until it was asked. */
export type LivePrivacyAccess = Readonly<
  Record<LivePrivacyPage, string> & {
    /** Window capture can be allowed while the Mac blocks all computer audio. */
    screenRecording: string;
    /** The application listed in macOS privacy settings. */
    macApp?: "Electron" | "Nestor";
  }
>;

/** What this computer still needs before Nestor can hear a call. */
export interface LiveHearing {
  readonly speechDownload?: LiveSpeechDownload;
  readonly access?: LivePrivacyAccess;
}
export type LiveHearingEvent =
  | { readonly type: "speech-model"; readonly download: LiveSpeechDownload }
  | { readonly type: "access"; readonly access: LivePrivacyAccess };

export interface LiveSoundBridge {
  refreshPrivacy(): Promise<void>;
  openPrivacy(page: LivePrivacyPage): Promise<void>;
  sendAudio(input: LiveAudioChunkInput): Promise<void>;
  reportSound(input: LiveSoundReport): Promise<void>;
  /** Opens one source again; never another one instead. */
  retrySound(speaker: LiveSpeaker): Promise<void>;
}
