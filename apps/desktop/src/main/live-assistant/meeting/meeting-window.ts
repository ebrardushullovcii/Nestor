import { OverlapRecovery } from "../transcription/overlap-recovery";
import { MeetingShot } from "./meeting-shot";
import type {
  LiveAssistantEvent,
  LiveAssistantSettings,
  LiveMeetingState,
  LiveMeetingTabAction,
  LiveAudioApplication,
} from "@nestor/contracts";
import {
  meetingImage,
  watchMeeting,
  type MeetingTarget,
} from "@nestor/os-integration";
import { MeetingChoices, meetingHelper } from "./meeting-choices";
import { ShareTracker } from "./share-tracker";
import { MeetingBrowser } from "./meeting-browser";
import {
  MeetingObserver,
  signalSettings,
  meetingState,
  lostPresentation,
} from "./meeting-observer";

export class MeetingWindow {
  readonly overlap: OverlapRecovery;
  constructor(paths?: { dir: string; home: string }) {
    this.overlap = new OverlapRecovery(paths);
  }
  private readonly chooser = new MeetingChoices({
    options: (options) => this.emit({ type: "meeting-options", options }),
    connect: (client, title) => {
      this.chooser.reset();
      this.browser.connect(client, title);
    },
  });
  private readonly observer = new MeetingObserver(this.publish.bind(this));
  private readonly tracker: ShareTracker = new ShareTracker(
    () => this.capture(),
    () => this.sharing(),
    (bytes) => this.browser.sampleFor(bytes),
  );
  private follow = false;
  private readonly browser = new MeetingBrowser({
    track: (name, samples) => this.overlap.track(name, samples),
    read: (data) => this.observer.read(data, this.options()),
    changed: () => {
      this.restart();
      this.changed();
    },
  });
  listenAudio = this.browser.listenAudio;
  private readonly shot = new MeetingShot(() => this.image());
  collect = (options: Parameters<ShareTracker["collect"]>[0]) =>
    this.tracker.collect(options);
  private target: MeetingTarget | undefined;
  private stop: (() => void) | undefined;
  private current: LiveMeetingState | null = null;
  private session: string | null = null;
  private active = false;
  private discover = false;
  private signals!: ReturnType<typeof signalSettings>;

  private emit: (event: LiveAssistantEvent) => void = () => undefined;
  private changed: () => void = () => undefined;

  watch(
    settings: LiveAssistantSettings,
    emit: (event: LiveAssistantEvent) => void,
    changed: () => void,
  ) {
    this.emit = emit;
    this.changed = changed;
    this.configure(settings);
  }
  state = () => this.current;
  choices = () => this.chooser.state();
  selected() {
    return !!(this.target || this.browser.title || this.chooser.pairing());
  }
  sharing() {
    return !!this.current?.sharing && this.observer.fresh();
  }
  overlapping = this.observer.samples.overlapping;
  speaker = this.observer.samples.during;
  event(event: LiveAssistantEvent) {
    if (event.type === "settings") this.configure(event.settings);
    if (event.type !== "session") return;
    const id = event.session?.id ?? null;
    const active = event.session?.status === "active";
    if (this.session === id && active === this.active) return;
    if (this.session !== id) this.clearSource();
    this.session = id;
    this.active = active;
    this.refreshChoices();
    this.restart();
  }
  private configure(settings: LiveAssistantSettings) {
    if (this.discover !== settings.questions.discoverMeetings) {
      this.discover = settings.questions.discoverMeetings;
      this.refreshChoices();
    }
    if (this.browser.updateAudio(settings) && this.chooser.pairing())
      this.chooser.reset();
    const signals = signalSettings(settings);
    const q = settings.questions;
    const follow =
      q.followShare && q.mode !== "manual" && q.visuals !== "manual";
    if (
      this.follow === follow &&
      JSON.stringify(this.signals) === JSON.stringify(signals)
    )
      return;
    this.follow = follow;
    this.signals = signals;
    this.restart();
  }
  private refreshChoices() {
    this.chooser.reset();
    if (this.discover && this.active && !this.selected())
      void this.chooser.suggest();
  }
  suggestAudio(apps: LiveAudioApplication[] | null) {
    return apps && this.discover && !this.session
      ? this.chooser.audio(apps)
      : apps;
  }
  list() {
    if (!this.session) throw new Error("Start a call first.");
    return this.chooser.list();
  }
  tabAction(action: LiveMeetingTabAction) {
    if (!this.active || this.target || this.browser.title)
      throw new Error("Resume your call and disconnect the previous source.");
    return this.chooser.action(action, this.browser.audio);
  }
  private clearSource() {
    this.browser.clear();
    this.target = undefined;
  }
  select(token: string | null) {
    const target = token ? this.chooser.resolve(token) : undefined;
    if (!this.session || (token !== null && !target))
      throw new Error("Refresh meeting windows.");
    this.clearSource();
    this.target = target;
    this.chooser.reset();
    this.restart();
    this.changed();
  }
  capture = () => this.shot.capture();
  private image() {
    if (this.target) return meetingImage(meetingHelper(), this.target);
    if (this.chooser.pairing())
      throw new Error(
        "Finish or cancel tab pairing first. No screenshot sent.",
      );
    return this.browser.capture(this.tracker.count !== undefined);
  }
  private publish(
    sharing = false,
    speaker: string | null = null,
    detail: string | null = null,
  ) {
    const details = this.observer.details;
    if (this.observer.switched(this.current, sharing)) {
      this.tracker.stop();
      this.shot.reset();
      this.changed();
    }
    this.tracker.sync(this.follow && sharing && !details.loading, () => {
      const current = this.current;
      if (current?.sharing) this.publish(true, current.speaker, current.detail);
    });
    this.update(
      meetingState({
        title: this.browser.title ?? this.target?.title,
        kind: this.browser.title ? "tab" : "window",
        disconnected: this.browser.disconnected,
        ...details,
        viewCount: this.tracker.count,
        sharing,
        speaker,
        detail,
      }),
    );
  }
  private update(meeting: LiveMeetingState | null) {
    if (JSON.stringify(meeting) === JSON.stringify(this.current)) return;
    const lostShare = this.active && lostPresentation(this.current, meeting);
    this.current = meeting;
    if (lostShare) this.changed();
    this.emit({ type: "meeting", meeting });
  }
  private options() {
    return { ...this.signals, paused: !this.active };
  }
  private restart() {
    this.overlap.clear();
    this.shot.reset();
    this.stop?.();
    this.stop = undefined;
    this.observer.clear();
    this.publish();
    const options = this.options();
    this.browser.configure(options);
    if (
      !this.active ||
      !this.target ||
      !(options.speakerNames || options.detectSharing)
    )
      return;
    this.stop = watchMeeting(
      meetingHelper(),
      this.target,
      (data) => this.observer.read(data, options),
      options,
    );
  }
}
