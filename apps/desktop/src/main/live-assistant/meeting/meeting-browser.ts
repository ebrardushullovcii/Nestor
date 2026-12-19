import {
  LIVE_TAB_AUDIO,
  type LiveAssistantSettings,
  type LiveMeetingDetails,
  type LiveTabSettings,
} from "@nestor/contracts";
import type { MeetingLabels } from "@nestor/os-integration";
import { meetingTab } from "./meeting-tab";
import type { MeetingLink } from "./tab-pairing";

// A disconnected source stays selected, so a screenshot shortcut cannot
// accidentally send the entire desktop when the tab or browser goes away.
export class MeetingBrowser {
  private tab: ReturnType<typeof meetingTab> | undefined;
  private listener: ((samples: Float32Array) => void) | undefined;
  title: string | undefined;
  audio = false;
  constructor(
    private readonly events: {
      read: (data: MeetingLabels & LiveMeetingDetails) => void;
      changed: () => void;
      track: (name: string, samples: Float32Array) => void;
    },
  ) {}

  listenAudio = (receive: (samples: Float32Array) => void) => {
    this.listener = receive;
    return () => {
      if (this.listener === receive) this.listener = undefined;
    };
  };

  // A new audio permission requires another deliberate toolbar click.
  updateAudio({ capture }: LiveAssistantSettings) {
    const enabled =
      capture.systemAudio && capture.application?.id === LIVE_TAB_AUDIO.id;
    if (this.audio === enabled) return false;
    this.audio = enabled;
    if (this.tab) {
      this.tab.close();
      this.disconnect();
    }
    return true;
  }
  private disconnect() {
    this.tab = undefined;
    this.events.changed();
  }
  connect(client: MeetingLink, title: string) {
    this.title = title;
    this.tab = meetingTab(client, {
      track: this.events.track,
      audio: (samples) => this.listener?.(samples),
      read: this.events.read,
      disconnected: () => this.disconnect(),
    });
    this.events.changed();
  }
  clear() {
    this.tab?.close();
    this.tab = undefined;
    this.title = undefined;
  }
  get disconnected() {
    return !!this.title && !this.tab;
  }
  configure(settings: LiveTabSettings) {
    this.tab?.configure(settings);
  }
  sampleFor(bytes: Uint8Array) {
    return this.tab?.sampleFor(bytes);
  }
  capture(sample: boolean) {
    if (!this.tab) throw new Error("Reconnect your meeting source first.");
    return this.tab.capture(sample);
  }
}
