import { z } from "zod";

export const LiveMeetingTabActionSchema = z.enum([
  /** Finds the meeting and uses the first way to see it that works. */
  "connect",
  /** "Not now": stops offering a meeting for this call. */
  "dismiss",
]);
export type LiveMeetingTabAction = z.infer<typeof LiveMeetingTabActionSchema>;

export const LIVE_TAB_AUDIO = {
  id: "nestor.meeting-tab",
  label: "Connected meeting tab",
} as const;

/**
 * 16 kHz mono samples per audio packet: 96 ms, three VAD frames, the size the
 * speech worker takes. The extension and the app's packetizer are tied to it.
 */
export const LIVE_PCM_PACKET_SAMPLES = 1536;
// Base64 of the packet's 16-bit samples; 3072 bytes encode without padding.
const pcm = z
  .string()
  .length(((LIVE_PCM_PACKET_SAMPLES * 2) / 3) * 4)
  .regex(/^[A-Za-z0-9+/]+$/);

export type LiveTabCommand =
  | { type: "arm"; audio: boolean }
  | { type: "stop" }
  /** Pictures of the meeting tab while it shows, without a toolbar click. */
  | { type: "connect" }
  /** Lets go of the tab. The call stays ready for another. */
  | { type: "release" }
  | ({ type: "settings" } & LiveTabSettings)
  // `since` names the last frame the app kept. The tab answers "unchanged"
  // when its view still matches that frame, without encoding a new one.
  // `whole` overrides `cropPresentation` for one deliberate request.
  // `reasons` asks why a capture failed. Companion 0.3.0 ignores both.
  | {
      type: "capture";
      id: string;
      sample: boolean;
      since?: string;
      whole?: true;
      reasons: true;
    };

const LiveTabFailureSchema = z.enum([
  "loading",
  "no-presentation",
  "moved",
  "no-frame",
  "not-showing",
  /** Chrome isn't drawing the tab: behind a window, minimized or on another desktop. */
  "covered",
]);
export type LiveTabFailure = z.infer<typeof LiveTabFailureSchema>;

const speaker = z.string().trim().min(1).max(70).optional();
const person = z
  .object({
    name: z.string().trim().min(1).max(70),
    muted: z.boolean().optional(),
    hand: z.boolean().optional(),
    cameraOff: z.boolean().optional(),
  })
  .strict();
const message = z
  .object({ author: speaker, text: z.string().trim().min(1).max(1200) })
  .strict();
export const LiveTabCountsSchema = z
  .object({
    Meet: z.number().int().positive().optional(),
    Teams: z.number().int().positive().optional(),
    Zoom: z.number().int().positive().optional(),
  })
  .strict();
export type LiveTabCounts = z.infer<typeof LiveTabCountsSchema>;
export const LiveTabResponseSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("connected"),
      app: z.enum(["Meet", "Teams", "Zoom"]),
      /** Connected by the toolbar click: sound, and pictures from any tab. */
      everywhere: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("showing"),
      showing: z.boolean(),
      /** Not showing because of another window or desktop, not another tab. */
      covered: z.boolean().optional(),
      /** Pictures are of the shared screen alone, from its own video. */
      sharedOnly: z.boolean().optional(),
    })
    .strict(),
  z.object({ type: z.literal("closed") }).strict(),
  z
    .object({
      type: z.literal("participantAudio"),
      name: z.string().trim().min(1).max(70),
      pcm,
    })
    .strict(),
  z
    .object({
      type: z.literal("audio"),
      pcm,
    })
    .strict(),
  z
    .object({
      type: z.literal("signals"),
      labels: z.array(z.string().max(180)).max(24),
      captionName: speaker,
      borderName: speaker,
      /** The only other person, in a call that itself counts two people. */
      other: speaker,
      mixed: z.boolean().optional(),
      activePair: z.tuple([speaker.unwrap(), speaker.unwrap()]).optional(),
      people: z.array(person).max(24).optional(),
      chat: z.array(message).max(3).optional(),
      presenter: speaker,
      shareId: z.number().int().nonnegative().optional(),
      resolution: z
        .string()
        .regex(/^\d{1,5}×\d{1,5}$/)
        .optional(),
      loading: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("failed"),
      id: z.string().uuid(),
      reason: LiveTabFailureSchema.optional(),
    })
    .strict(),
  z.object({ type: z.literal("unchanged"), id: z.string().uuid() }).strict(),
  z
    .object({
      type: z.literal("image"),
      id: z.string().uuid(),
      jpeg: z.string().max(6990508),
      // 160 × 96 bytes of luminance, base64, sent only when asked for.
      sample: z.string().length(20480).optional(),
    })
    .strict(),
]);
export interface LiveTabSettings {
  readonly paused: boolean;
  readonly speakerNames: boolean;
  readonly participantAudio?: boolean;
  readonly captionNames: boolean;
  readonly visualSpeaker: boolean;
  readonly participants?: boolean;
  readonly meetingChat?: boolean;
  readonly cropPresentation?: boolean;
  readonly detectSharing: boolean;
}

export type LiveTabResponse = z.infer<typeof LiveTabResponseSchema>;
