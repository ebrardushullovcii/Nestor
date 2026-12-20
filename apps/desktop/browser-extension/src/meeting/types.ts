// Message shapes for meeting capture. What crosses to the desktop app comes
// from @nestor/contracts as types only, so the bundle gains no code and a
// change on either side fails the type check instead of the call.
import type { LiveTabCommand, LiveTabResponse } from "@nestor/contracts";

export type MeetingApp = "Meet" | "Teams" | "Zoom";
export type TabSettings = Extract<LiveTabCommand, { type: "settings" }>;
export type TabCapture = {
  type: "capture";
  id: string;
  sample?: true;
  since?: string;
};
export type ToDesktop = LiveTabResponse;
export type SignalsData = Extract<LiveTabResponse, { type: "signals" }>;
export type ParticipantAudioData = Extract<
  LiveTabResponse,
  { type: "participantAudio" }
>;
export type Person = NonNullable<SignalsData["people"]>[number];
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
    }
  | { type: "stop" };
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

/** One connected meeting tab, from the desktop's arm command to stop. */
export interface MeetingSession {
  id: string;
  audio: boolean;
  deadline: ReturnType<typeof setTimeout>;
  tabId?: number;
  app?: MeetingApp;
  url?: string | undefined;
  documentId?: string;
  opening?: Promise<void>;
  port?: chrome.runtime.Port;
  signals?: chrome.runtime.Port;
  settings?: TabSettings;
  started?: true;
  pending?: string | null;
  captureTimer?: ReturnType<typeof setTimeout>;
  monitor?: ReturnType<typeof setInterval>;
  revision?: number;
  frameView?: string;
}

declare global {
  // Set by the page watcher; read by the service worker at capture time.
  var nestorMeetingView: (() => MeetingView) | undefined;
}
