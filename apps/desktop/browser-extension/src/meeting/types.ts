// Message shapes for meeting capture. What crosses to the desktop app comes
// from @nestor/contracts as types only, so the bundle gains no code and a
// change on either side fails the type check instead of the call.
import type {
  LiveMeetingApp,
  LiveTabCommand,
  LiveTabFailure,
  LiveTabResponse,
} from "@nestor/contracts";
import type { FrameRequest } from "./frame-image";

export type MeetingApp = LiveMeetingApp;
export type TabSettings = Omit<
  Extract<LiveTabCommand, { type: "settings" }>,
  "captionNames" | "visualSpeaker"
>;
/** Which meeting tab Nestor asks for. */
export type WantedTab = Omit<
  Extract<LiveTabCommand, { type: "connect" }>,
  "type"
>;
export type TabCapture = {
  type: "capture";
  id: string;
  sample?: true;
  since?: string;
  whole?: true;
  /** Desktops before 0.3.1 reject a reply that carries a reason. */
  reasons?: true;
};
export type CaptureFailure = LiveTabFailure;
export type ToDesktop = LiveTabResponse;
export type SignalsData = Extract<LiveTabResponse, { type: "signals" }>;
export type ParticipantAudioData = Extract<
  LiveTabResponse,
  { type: "participantAudio" }
>;
export type ChatMessage = NonNullable<SignalsData["chat"]>[number];

/** A presentation's place in the tab, as fractions of the viewport. */
export interface Crop {
  box: [left: number, top: number, right: number, bottom: number];
  width: number;
  height: number;
  aspect: number;
}
export type Surface = Crop | { loading: true } | { detached: true };
export interface MeetingView {
  media?: Surface | undefined;
  shareId?: number | undefined;
}

/** Service worker → offscreen document. */
export type ToOffscreen =
  | { type: "start"; streamId: string; audio: boolean }
  | { type: "pause"; paused: boolean }
  | {
      type: "capture";
      id: string;
      sample?: true;
      since?: string;
      crop: Crop | undefined;
    };
/** Offscreen document → service worker. */
export type FromOffscreen =
  | { type: "ready" }
  | Extract<
      LiveTabResponse,
      { type: "audio" | "image" | "failed" | "unchanged" }
    >;

/** Service worker → page watcher. An empty message is a heartbeat. */
export type ToWatcher =
  | { settings: TabSettings; revision: number }
  | { settings?: undefined; revision?: undefined };
/** Page watcher → service worker. */
export interface FromWatcher {
  revision: number;
  ended?: true;
  data?: SignalsData | ParticipantAudioData;
}

/** One connected meeting tab. The call can outlive it and connect another. */
export interface MeetingSession {
  id: string;
  audio: boolean;
  /** Pictures while the tab shows; the toolbar click adds sound and pictures from anywhere. */
  mode: "visible" | "stream";
  deadline: ReturnType<typeof setTimeout>;
  tabId: number;
  app: MeetingApp;
  url: string | undefined;
  documentId?: string;
  opening?: Promise<void>;
  port?: chrome.runtime.Port;
  signals?: chrome.runtime.Port;
  settings?: TabSettings;
  started?: true;
  live?: true;
  /** It is connected but gave no picture, so a click connects it anew. */
  broken?: boolean;
  pending?: string | null;
  request?: TabCapture;
  retried?: boolean;
  captureTimer?: ReturnType<typeof setTimeout>;
  monitor?: ReturnType<typeof setInterval>;
  looking?: ReturnType<typeof setInterval>;
  revision?: number;
  frameView?: MeetingView | undefined;
  /** What Nestor was last told it can see, and when a shared frame last came. */
  sight?: string | undefined;
  sharedAt?: number;
  looks?: "once" | "again";
}

declare global {
  // Set by the page watcher; read by the service worker at capture time.
  var nestorMeetingView: (() => MeetingView) | undefined;
  var nestorSharedFrame:
    | ((request?: FrameRequest) => Promise<FromOffscreen | boolean>)
    | undefined;
}
