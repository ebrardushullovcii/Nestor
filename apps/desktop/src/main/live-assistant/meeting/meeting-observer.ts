import { LIVE_TAB_AUDIO } from "@nestor/contracts";
import type {
  LiveAssistantEvent,
  LiveAssistantSettings,
  LiveTabSettings,
  LiveMeetingState,
  LiveMeetingDetails,
} from "@nestor/contracts";
import type { MeetingLabels } from "@nestor/os-integration";
import { meetingSignals, speakerSamples } from "./meeting-signals";

/** What only a tab can tell. */
export type TabLabels = MeetingLabels & {
  /** The only other person in the call. */
  other?: string;
  /** Marked as speaking at the same time. */
  activePair?: readonly string[];
};

export interface MeetingListeners {
  emit(event: LiveAssistantEvent): void;
  /** Another meeting, lost, or in sight again. */
  changed(): void;
  /** The person connected a meeting, which is the choice to use its pictures. */
  allowPictures(): void;
}

export function signalSettings({ questions, capture }: LiveAssistantSettings) {
  const speakerNames = questions.speakerNames && capture.systemAudio;
  return {
    speakerNames,
    ...(speakerNames &&
    questions.recoverOverlap &&
    capture.application?.id === LIVE_TAB_AUDIO.id
      ? { participantAudio: true }
      : {}),
    detectSharing: questions.screenQuestions,
    meetingChat: questions.meetingChat,
    cropPresentation: questions.cropPresentation,
    // For Companion 0.3.0 only.
    captionNames: speakerNames,
    visualSpeaker: false as const,
  };
}

function activePair(data: TabLabels, direct?: string[]) {
  if (!data.mixed) return direct;
  return meetingSignals(
    (data.activePair ?? []).map((name) => "Speaking: " + name),
  ).pair;
}

const named = (name: string | false | undefined) =>
  name ? meetingSignals(["Speaking: " + name]).speaker : null;

/** Marked by the meeting, or the only other person, is sure. A caption is not yet. */
function voiceOf(
  data: TabLabels,
  speaking: string | null,
  caption: string | null,
) {
  const sure = speaking ?? named(data.other);
  return { speaker: sure ?? caption, caption: !sure && !!caption };
}

function speakerLabel(data: TabLabels, options: LiveTabSettings) {
  const explicit = meetingSignals(data.labels ?? []);
  const mixed = explicit.mixed || !!data.mixed;
  const caption = named(options.speakerNames && data.captionName);
  const name = explicit.speaker ?? caption;
  return {
    sharing:
      !!(options.detectSharing || options.cropPresentation) && explicit.sharing,
    presenter: explicit.presenter,
    speaker: options.speakerNames && !mixed ? name : null,
    /** Who said it, when they say something now. */
    voice: mixed ? { speaker: null } : voiceOf(data, explicit.speaker, caption),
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
    ...(options.meetingChat && data.chat ? { chat: data.chat } : {}),
    ...(sharing
      ? {
          loading: data.loading,
          shareId: data.shareId,
          ...(options.speakerNames && who ? { presenter: who } : {}),
        }
      : {}),
  };
}
export class MeetingObserver {
  details: LiveMeetingDetails & { mixed?: boolean } = {};
  readonly samples = speakerSamples();
  private timer?: ReturnType<typeof setTimeout>;
  private lastSeen = 0;
  /** What the last look at the meeting said. */
  private shared = false;
  speaker: string | null = null;
  /** The system keeps the names to itself, while pictures already work. */
  namesRefused = false;
  constructor(private readonly publish: () => void) {}
  get sharing() {
    return this.shared && this.fresh();
  }
  switched(current: LiveMeetingState | null) {
    if (!current?.sharing || !this.sharing) return false;
    return (
      current.shareId !== this.details.shareId ||
      current.presenter !== this.details.presenter ||
      (!current.loading && !!this.details.loading)
    );
  }
  private fresh() {
    return Date.now() - this.lastSeen < 2500;
  }
  clear() {
    clearTimeout(this.timer);
    this.lastSeen = 0;
    this.details = {};
    this.shared = false;
    this.speaker = null;
    this.samples.clear();
  }
  private failed(
    error: NonNullable<MeetingLabels["error"]>,
    { speakerNames }: LiveTabSettings,
  ) {
    // One missed read during a title change or a redraw is not a problem.
    if (error !== "closed" && this.fresh()) return;
    this.clear();
    this.namesRefused = error === "access" && speakerNames;
    this.publish();
  }
  read(data: TabLabels & LiveMeetingDetails, options: LiveTabSettings) {
    if (options.paused) return;
    if (data.error) return this.failed(data.error, options);
    const signal = speakerLabel(data, options);
    const { speaker, sharing, mixed } = signal;
    this.details = detailsFor(data, options, signal);
    if (options.speakerNames && mixed) this.details.mixed = true;
    this.lastSeen = Date.now();
    this.shared = sharing;
    this.speaker = speaker;
    this.namesRefused = false;
    if (options.speakerNames)
      this.samples.push({
        ...signal.voice,
        mixed,
        pair: signal.pair,
        time: this.lastSeen,
      });
    this.publish();
    clearTimeout(this.timer);
    if (sharing || speaker || this.details.mixed || data.chat)
      this.timer = setTimeout(() => {
        this.clear();
        this.publish();
      }, 2500);
  }
}
