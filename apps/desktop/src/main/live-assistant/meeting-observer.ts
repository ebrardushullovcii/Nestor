import { LIVE_TAB_AUDIO } from "@nestor/contracts";
import type {
  LiveAssistantSettings,
  LiveTabSettings,
  LiveMeetingState,
  LiveMeetingDetails,
} from "@nestor/contracts";
import type { MeetingLabels } from "@nestor/os-integration";
import { meetingSignals, speakerSamples } from "./meeting-signals";

export function signalSettings({
  questions,
  capture,
  transcription,
}: LiveAssistantSettings) {
  const speakerNames = questions.speakerNames && capture.systemAudio;
  return {
    speakerNames,
    ...(speakerNames &&
    questions.recoverOverlap &&
    transcription.streaming &&
    transcription.model === "parakeet" &&
    capture.application?.id === LIVE_TAB_AUDIO.id
      ? { participantAudio: true }
      : {}),
    captionNames: speakerNames && questions.captionNames,
    visualSpeaker: speakerNames && questions.visualSpeaker,
    detectSharing: questions.visuals !== "manual" || questions.participants,
    participants: questions.participants,
    meetingChat: questions.meetingChat,
    cropPresentation: questions.cropPresentation,
  };
}

function activePair(data: MeetingLabels, direct?: string[]) {
  if (!data.mixed) return direct;
  return meetingSignals(
    (data.activePair ?? []).map((name) => "Speaking: " + name),
  ).pair;
}

function speakerLabel(data: MeetingLabels, options: LiveTabSettings) {
  const explicit = meetingSignals(data.labels ?? []);
  const mixed = explicit.mixed || !!data.mixed;
  const fallback =
    (options.captionNames && data.captionName) ||
    (options.visualSpeaker && data.borderName);
  const name =
    explicit.speaker ??
    (fallback ? meetingSignals(["Speaking: " + fallback]).speaker : null);
  return {
    sharing:
      !!(options.detectSharing || options.cropPresentation) && explicit.sharing,
    presenter: explicit.presenter,
    speaker: options.speakerNames && !mixed ? name : null,
    mixed,
    pair: activePair(data, explicit.pair),
  };
}

function detailsFor(
  data: LiveMeetingDetails,
  options: LiveTabSettings,
  { sharing, presenter }: ReturnType<typeof speakerLabel>,
): LiveMeetingDetails {
  const who =
    data.presenter ??
    (presenter === "Remote presenter" ? undefined : presenter);
  return {
    ...(options.participants && data.people ? { people: data.people } : {}),
    ...(options.meetingChat && data.chat ? { chat: data.chat } : {}),
    ...(sharing
      ? {
          loading: data.loading,
          resolution: data.resolution,
          shareId: data.shareId,
          ...((options.participants || options.speakerNames) && who
            ? { presenter: who }
            : {}),
        }
      : {}),
  };
}
export class MeetingObserver {
  details: LiveMeetingDetails & { mixed?: boolean } = {};
  readonly samples = speakerSamples();
  private timer?: ReturnType<typeof setTimeout>;
  private lastSeen = 0;
  constructor(
    private readonly publish: (
      sharing?: boolean,
      speaker?: string | null,
      detail?: string | null,
    ) => void,
  ) {}
  switched(current: LiveMeetingState | null, sharing: boolean) {
    if (!current?.sharing || !sharing) return false;
    return (
      current.shareId !== this.details.shareId ||
      current.presenter !== this.details.presenter ||
      (!current.loading && !!this.details.loading)
    );
  }
  fresh() {
    return Date.now() - this.lastSeen < 2500;
  }
  clear() {
    clearTimeout(this.timer);
    this.lastSeen = 0;
    this.details = {};
    this.samples.clear();
  }
  read(data: MeetingLabels & LiveMeetingDetails, options: LiveTabSettings) {
    if (options.paused) return;
    if (data.error) {
      this.clear();
      this.publish(
        false,
        null,
        data.error === "access"
          ? "Allow Accessibility on Mac to read meeting labels."
          : "Can’t read this window. Select it again or use manual controls.",
      );
      return;
    }
    const signal = speakerLabel(data, options);
    const { speaker, sharing, mixed } = signal;
    this.details = detailsFor(data, options, signal);
    if (options.speakerNames && mixed) this.details.mixed = true;
    this.lastSeen = Date.now();
    if (options.speakerNames)
      this.samples.push({
        speaker,
        mixed,
        pair: signal.pair,
        time: this.lastSeen,
      });
    this.publish(sharing, speaker);
    clearTimeout(this.timer);
    if (sharing || speaker || this.details.mixed || data.people || data.chat)
      this.timer = setTimeout(() => {
        this.clear();
        this.publish();
      }, 2500);
  }
}

export function meetingState(
  state: Omit<LiveMeetingState, "title"> & { title: string | undefined },
): LiveMeetingState | null {
  if (!state.title) return null;
  return {
    ...state,
    title: state.title,
    detail: state.disconnected
      ? "Tab disconnected. Screenshots blocked until you reconnect or clear the source."
      : state.detail,
  };
}

export function lostPresentation(
  previous: LiveMeetingState | null,
  next: LiveMeetingState | null,
) {
  return previous?.sharing && next && !next.disconnected && !next.sharing;
}
