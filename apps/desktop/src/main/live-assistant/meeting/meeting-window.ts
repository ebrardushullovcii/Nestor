import type {
  LiveAssistantEvent,
  LiveAssistantSettings,
  LiveAudioApplication,
  LiveMeetingState,
  LiveMeetingTabAction,
} from "@nestor/contracts";
import { sightProblem } from "@nestor/live-assistant";
import { OverlapRecovery } from "../transcription/overlap-recovery";
import { connectMeeting } from "./connect-meeting";
import { MeetingBrowser, soundHint } from "./meeting-browser";
import { MeetingChoices } from "./meeting-choices";
import {
  MeetingObserver,
  meetingState,
  signalSettings,
  type MeetingListeners,
} from "./meeting-observer";
import { MeetingSource } from "./meeting-source";
import { MeetingStandby } from "./meeting-standby";
import { ShareTracker } from "./share-tracker";

/** People often join after pressing Start, so keep looking during the call. */
const SCAN_MS = 8000;

/** The meeting of the current call: finding it, connecting it, reading it. */
export class MeetingWindow {
  readonly overlap: OverlapRecovery;
  constructor(paths?: { dir: string; home: string }) {
    this.overlap = new OverlapRecovery(paths);
  }
  private listeners: MeetingListeners | undefined;
  private readonly chooser = new MeetingChoices((options) =>
    this.listeners?.emit({ type: "meeting-options", options }),
  );
  private readonly observer = new MeetingObserver(this.publish.bind(this));
  private readonly browser: MeetingBrowser = new MeetingBrowser({
    track: (name, samples) => this.overlap.track(name, samples),
    read: (data) => this.observer.read(data, this.options()),
    sight: (state) => this.source.look((sight) => sight.tab(state)),
  });
  private readonly source: MeetingSource = new MeetingSource(this.browser, {
    read: (data) => this.observer.read(data, this.options()),
    sampling: () => this.tracker.count !== undefined,
    changed: () => {
      if (this.source.blocked) this.observer.clear();
      this.hint();
      this.publish(this.sharing(), this.current?.speaker);
      this.listeners?.changed();
    },
  });
  private readonly standby = new MeetingStandby((link, tab) => {
    this.observer.clear();
    this.chooser.finish();
    this.source.useTab(link, tab);
    this.listeners?.allowPictures();
  });
  private readonly tracker: ShareTracker = new ShareTracker(
    () => this.source.capture(),
    () => this.sharing(),
    (bytes) => this.browser.sampleFor(bytes),
  );
  private current: LiveMeetingState | null = null;
  private session: string | null = null;
  private active = false;
  private offers = false;
  private follow = false;
  private signals!: ReturnType<typeof signalSettings>;
  private timer: ReturnType<typeof setTimeout> | undefined;

  watch(settings: LiveAssistantSettings, listeners: MeetingListeners) {
    this.listeners = listeners;
    this.configure(settings);
  }
  listenAudio = this.browser.listenAudio;
  overlapping = this.observer.samples.overlapping;
  speaker = this.observer.samples.during;
  state = () => this.current;
  choices = () => this.chooser.state();
  selected = () => !!this.source.title;
  blocked = () => this.source.blocked;
  sharing = () => !!this.current?.sharing && this.observer.fresh();
  view = (at: number) => this.tracker.view(at);
  collect: ShareTracker["collect"] = (options) => this.tracker.collect(options);
  capture = (wholeTab = false) => this.source.capture(wholeTab);

  event(event: LiveAssistantEvent) {
    if (event.type === "settings") this.configure(event.settings);
    if (event.type !== "session") return;
    const id = event.session?.id ?? null;
    const active = event.session?.status === "active";
    if (this.session === id && active === this.active) return;
    if (this.session !== id) this.forget();
    this.session = id;
    this.active = active;
    this.restart();
    this.scan();
  }
  private forget() {
    this.standby.stop();
    this.source.clear();
    this.chooser.reset();
  }
  private configure(settings: LiveAssistantSettings) {
    const { mode, screenQuestions } = settings.questions;
    this.offers = mode !== "manual";
    if (this.browser.updateAudio(settings)) this.rearm();
    const signals = signalSettings(settings);
    const follow = screenQuestions && this.offers;
    if (
      this.follow === follow &&
      JSON.stringify(this.signals) === JSON.stringify(signals)
    )
      return;
    this.follow = follow;
    this.signals = signals;
    this.restart();
  }
  // The browser is told once per call whether it may pass on the sound.
  private rearm() {
    const connected = this.source.kind === "tab" && this.selected();
    this.standby.stop();
    if (!this.active) return;
    if (connected) {
      this.source.clear();
      void this.connect().catch(() => undefined);
    } else this.scan();
  }
  private scan() {
    clearTimeout(this.timer);
    if (!this.active) return;
    void this.look().finally(() => {
      clearTimeout(this.timer);
      if (this.active) this.timer = setTimeout(() => this.scan(), SCAN_MS);
    });
  }
  private async look() {
    // Open for the whole call, so a click in the browser always works.
    await this.standby.refresh(this.browser.audio);
    this.hint();
    if (this.offers && !this.selected() && !this.chooser.busy())
      await this.chooser.scan(this.standby.counts);
  }
  private hint() {
    const ready = this.standby.ready();
    this.chooser.hint(this.active ? soundHint(this.browser, ready) : undefined);
  }
  suggestAudio(apps: LiveAudioApplication[] | null) {
    return apps && !this.session ? this.chooser.audio(apps) : apps;
  }
  list() {
    if (!this.session) throw new Error("Start a call first.");
    return this.chooser.list();
  }
  async tabAction(action: LiveMeetingTabAction) {
    if (action === "dismiss") this.chooser.dismiss();
    else await this.connect();
  }
  private async connect() {
    if (!this.active) throw new Error("Resume your call first.");
    if (this.chooser.busy()) return;
    const { session } = this;
    const live = () => this.active && this.session === session;
    this.chooser.start();
    const { source, standby, chooser } = this;
    const problem = await connectMeeting({ source, standby }, chooser, {
      audio: this.browser.audio,
      live,
    }).then(
      () => undefined,
      (error: unknown) => sightProblem(error).message,
    );
    if (!live()) return;
    this.chooser.finish(problem);
    if (this.selected()) this.listeners?.allowPictures();
  }
  select(token: string | null) {
    const target = token ? this.chooser.resolve(token) : undefined;
    if (!this.session || (token !== null && !target))
      throw new Error("Refresh meeting windows.");
    this.observer.clear();
    if (target) {
      this.source.useWindow(target);
      this.chooser.finish();
      this.listeners?.allowPictures();
    } else {
      this.source.clear();
      // They let go of it, so don't ask for it again in this call.
      this.chooser.dismiss();
    }
  }
  private publish(sharing = false, speaker: string | null | undefined = null) {
    const { details, note } = this.observer;
    if (this.observer.switched(this.current, sharing)) {
      this.tracker.stop();
      this.source.reset();
    }
    this.tracker.sync(this.follow && sharing && !details.loading, () => {
      const { current } = this;
      if (current?.sharing) this.publish(true, current.speaker);
    });
    const { title, kind, blocked, proven } = this.source;
    this.update(
      meetingState({
        title,
        kind,
        ...details,
        viewCount: this.tracker.count,
        sharing,
        speaker: speaker ?? null,
        blocked,
        checking: !blocked && !proven,
        note: this.source.note ?? note,
      }),
    );
  }
  private update(meeting: LiveMeetingState | null) {
    if (JSON.stringify(meeting) === JSON.stringify(this.current)) return;
    this.current = meeting;
    this.listeners?.emit({ type: "meeting", meeting });
  }
  private options = () => ({ ...this.signals, paused: !this.active });
  private restart() {
    this.overlap.clear();
    this.observer.clear();
    this.source.configure(this.options());
    this.publish();
  }
}
