import {
  LIVE_TAB_AUDIO,
  type LiveAssistantSettings,
  type LiveMeetingDetails,
  type LiveTabSettings,
} from "@nestor/contracts";
import type { TabLabels } from "./meeting-observer";
import type { ConnectedTab, MeetingLink } from "./call-link";
import { SHARED_ONLY } from "./meeting-problems";
import type { TabSight } from "./meeting-sight";
import { meetingTab, type TabView } from "./meeting-tab";
import { friendlyName } from "./window-details";

/** The connected meeting tab. A lost one stays selected until replaced. */
export class MeetingBrowser {
  private tab: ReturnType<typeof meetingTab> | undefined;
  private listener: ((samples: Float32Array) => void) | undefined;
  /** The meeting in it, which stays known after the tab is lost. */
  meeting: ConnectedTab | undefined;
  /** Call audio comes from the meeting tab. */
  audio = false;
  note: string | undefined;
  constructor(
    private readonly events: {
      read: (data: TabLabels & LiveMeetingDetails) => void;
      sight: (state: TabSight) => void;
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
  get title() {
    return this.meeting && friendlyName(this.meeting.app);
  }
  /** Connected by the click in the browser, which also allows its sound. */
  get everywhere() {
    return !!this.tab && !!this.meeting?.everywhere;
  }
  connect(client: MeetingLink, meeting: ConnectedTab) {
    this.meeting = meeting;
    this.note = undefined;
    this.tab = meetingTab(client, {
      track: this.events.track,
      audio: (samples) => this.listener?.(samples),
      read: this.events.read,
      showing: (view) => this.show(view),
      disconnected: () => {
        this.tab = undefined;
        this.note = undefined;
        this.events.sight("gone");
      },
    });
  }
  private show({ showing, covered, sharedOnly }: TabView) {
    this.note = sharedOnly ? SHARED_ONLY : undefined;
    this.events.sight(showing ? "showing" : covered ? "covered" : "behind");
  }
  clear() {
    this.tab?.close();
    this.tab = undefined;
    this.meeting = undefined;
    this.note = undefined;
  }
  configure(settings: LiveTabSettings) {
    this.tab?.configure(settings);
  }
  sampleFor(bytes: Uint8Array) {
    return this.tab?.sampleFor(bytes);
  }
  /** Nothing while the tab is lost. */
  capture(options: { sample: boolean; whole: boolean }) {
    return this.tab?.capture(options);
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
    : "Nestor can’t hear the meeting tab until the browser extension is set up in Settings.";
}
