import { z } from "zod";

export const LiveMeetingTabActionSchema = z.enum([
  /** Finds the meeting and uses the first way to see it that works. */
  "connect",
  /** "Not now": stops offering a meeting for this call. */
  "dismiss",
]);
export type LiveMeetingTabAction = z.infer<typeof LiveMeetingTabActionSchema>;

const LiveMeetingAppSchema = z.enum(["Meet", "Teams", "Zoom"]);
export type LiveMeetingApp = z.infer<typeof LiveMeetingAppSchema>;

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
  /**
   * Pictures of the meeting tab while it shows, without a toolbar click. After
   * `lost`, only that same meeting: its own tab, or one with its fingerprint.
   * `tab` is one they chose from the list. `alone`: nobody pressed for it, so
   * only while they are in that call and no other meeting tab is open.
   */
  | {
      type: "connect";
      app?: LiveMeetingApp;
      lost?: { meeting?: string };
      tab?: number;
      alone?: boolean;
    }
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
/** A row to choose from: a window, or a tab. */
export interface LiveMeetingWindow {
  readonly token: string;
  readonly title: string;
  readonly app?: string;
  /** Set when the title names a meeting. */
  readonly meeting?: LiveMeetingApp;
  /** Stays above other windows, like a meeting's picture-in-picture. */
  readonly floating?: boolean;
  /** A tab of the paired browser, whether or not it is the one in front. */
  readonly tab?: boolean;
}
/** The open meeting tabs, asked for only when the person wants to choose. */
export const LiveTabListSchema = z.array(
  z.object({
    id: z.number().int(),
    app: LiveMeetingAppSchema,
    title: z.string().max(300),
  }),
);
export type LiveListedTab = z.infer<typeof LiveTabListSchema>[number];
export const LiveTabResponseSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("connected"),
      app: LiveMeetingAppSchema,
      /**
       * A fingerprint of the meeting in the tab's address, which tells whether
       * two are the same but not which. Not every address names its meeting.
       */
      meeting: z
        .string()
        .regex(/^[0-9a-f]{64}$/)
        .optional(),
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
  z
    .object({
      type: z.literal("closed"),
      /** The call in the tab is over. The page often keeps the meeting's address. */
      left: z.boolean().optional(),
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
      /** The only other person, in a call that itself counts two people. */
      other: speaker,
      mixed: z.boolean().optional(),
      chat: z.array(message).max(3).optional(),
      presenter: speaker,
      shareId: z.number().int().nonnegative().optional(),
      // Unused. Companion 0.3.0 sends them, and an unknown field would lose
      // the whole message. They go when 0.3.0 is no longer supported.
      resolution: z
        .string()
        .regex(/^\d{1,5}×\d{1,5}$/)
        .optional(),
      activePair: z.tuple([speaker.unwrap(), speaker.unwrap()]).optional(),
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
  readonly meetingChat?: boolean;
  readonly cropPresentation?: boolean;
  readonly detectSharing: boolean;
  /**
   * Nothing reads these any more: captions count whenever names are wanted, and
   * a coloured tile border never does. Companion 0.3.0 refuses settings without
   * them, so they are sent until it is no longer supported.
   */
  readonly captionNames: boolean;
  readonly visualSpeaker: false;
}

export type LiveTabResponse = z.infer<typeof LiveTabResponseSchema>;
