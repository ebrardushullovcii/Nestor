import { LIVE_TAB_AUDIO } from "@nestor/contracts";
import type {
  LiveAssistantEvent,
  LiveAssistantSettings,
  LiveTabSettings,
  LiveMeetingState,
  LiveMeetingDetails,
  LiveSightProblem,
} from "@nestor/contracts";
import type { MeetingLabels } from "@nestor/os-integration";
import { meetingSignals, speakerSamples } from "./meeting-signals";
import { NAMES_NEED_ACCESS } from "./meeting-problems";

/** A tab can also tell that a call has only one other person. */
export type TabLabels = MeetingLabels & { other?: string };

export interface MeetingListeners {
  emit(event: LiveAssistantEvent): void;
  /** Chosen, lost, or in sight again. */
  changed(): void;
  /** Connecting a meeting is the choice to use its pictures. */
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
    captionNames: speakerNames,
    // A colored tile border is a guess, and a wrong name is worse than none.
    visualSpeaker: false,
    detectSharing: questions.screenQuestions,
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
  const caption = named(options.captionNames && data.captionName);
  const name =
    explicit.speaker ??
    caption ??
    named(options.visualSpeaker && data.borderName);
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
          resolution: data.resolution,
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
  /** Something the person can allow, while pictures already work. */
  note: string | undefined;
  constructor(
    private readonly publish: (
      sharing?: boolean,
      speaker?: string | null,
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
  private failed(
    error: NonNullable<MeetingLabels["error"]>,
    { speakerNames }: LiveTabSettings,
  ) {
    // One missed read during a title change or a redraw is not a problem.
    if (error !== "closed" && this.fresh()) return;
    this.clear();
    this.note =
      error === "access" && speakerNames ? NAMES_NEED_ACCESS : undefined;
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
    this.note = undefined;
    if (options.speakerNames)
      this.samples.push({
        ...signal.voice,
        mixed,
        pair: signal.pair,
        time: this.lastSeen,
      });
    this.publish(sharing, speaker);
    clearTimeout(this.timer);
    if (sharing || speaker || this.details.mixed || data.chat)
      this.timer = setTimeout(() => {
        this.clear();
        this.publish();
      }, 2500);
  }
}

export function meetingState(
  state: Omit<LiveMeetingState, "title" | "blocked" | "note"> & {
    title: string | undefined;
    blocked: LiveSightProblem | undefined;
    note: string | undefined;
  },
): LiveMeetingState | null {
  const { title, blocked, note, checking, ...rest } = state;
  if (!title) return null;
  return {
    ...rest,
    title,
    ...(blocked ? { blocked } : {}),
    ...(checking ? { checking } : {}),
    ...(note ? { note } : {}),
  };
}
