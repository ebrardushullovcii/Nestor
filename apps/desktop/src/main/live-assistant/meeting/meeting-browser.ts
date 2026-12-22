import {
  LIVE_TAB_AUDIO,
  type LiveAssistantSettings,
  type LiveMeetingDetails,
  type LiveTabSettings,
} from "@nestor/contracts";
import type { MeetingLabels } from "@nestor/os-integration";
import type { ConnectedTab, MeetingLink } from "./call-link";
import { tabLost } from "./meeting-problems";
import { meetingTab } from "./meeting-tab";
import { friendlyName } from "./window-details";

/** The connected meeting tab. A lost one stays selected until replaced. */
export class MeetingBrowser {
  private tab: ReturnType<typeof meetingTab> | undefined;
  private listener: ((samples: Float32Array) => void) | undefined;
  title: string | undefined;
  /** Call audio comes from the meeting tab. */
  audio = false;
  /** Connected by the click in the browser, which also allows its sound. */
  everywhere = false;
  constructor(
    private readonly events: {
      read: (data: MeetingLabels & LiveMeetingDetails) => void;
      sight: (state: "gone" | "behind" | "showing") => void;
      track: (name: string, samples: Float32Array) => void;
    },
  ) {}

  listenAudio = (receive: (samples: Float32Array) => void) => {
    this.listener = receive;
    return () => {
      if (this.listener === receive) this.listener = undefined;
    };
  };

  updateAudio({ capture }: LiveAssistantSettings) {
    const enabled =
      capture.systemAudio && capture.application?.id === LIVE_TAB_AUDIO.id;
    if (this.audio === enabled) return false;
    this.audio = enabled;
    return true;
  }
  connect(client: MeetingLink, { app, everywhere }: ConnectedTab) {
    this.title = friendlyName(app);
    this.everywhere = !!everywhere;
    this.tab = meetingTab(client, {
      track: this.events.track,
      audio: (samples) => this.listener?.(samples),
      read: this.events.read,
      showing: (showing) => this.events.sight(showing ? "showing" : "behind"),
      disconnected: () => {
        this.tab = undefined;
        this.everywhere = false;
        this.events.sight("gone");
      },
    });
  }
  clear() {
    this.tab?.close();
    this.tab = undefined;
    this.title = undefined;
    this.everywhere = false;
  }
  configure(settings: LiveTabSettings) {
    this.tab?.configure(settings);
  }
  sampleFor(bytes: Uint8Array) {
    return this.tab?.sampleFor(bytes);
  }
  capture(options: { sample: boolean; whole: boolean }) {
    if (!this.tab) throw tabLost();
    return this.tab.capture(options);
  }
}

/** What is still needed to hear a call through its tab. */
export function soundHint(
  { audio, everywhere }: MeetingBrowser,
  paired: boolean,
) {
  if (!audio || everywhere) return;
  return paired
    ? "To hear the call, click the Nestor icon on the meeting tab once."
    : "Nestor can’t hear the meeting tab until your browser is paired in Settings.";
}
