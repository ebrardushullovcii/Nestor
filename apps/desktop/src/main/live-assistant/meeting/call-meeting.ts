import {
  LIVE_TAB_AUDIO,
  type LiveAssistantEvent,
  type LiveAssistantSettings,
  type LiveAudioApplication,
  type LiveMeetingOptions,
  type LiveMeetingState,
  type LiveMeetingTabAction,
} from "@nestor/contracts";
import { MeetingFinder } from "./meeting-finder";
import {
  MeetingObserver,
  signalSettings,
  type MeetingListeners,
} from "./meeting-observer";
import { NoPicture, say } from "./meeting-words";
import { WindowList, withMeetings } from "./open-windows";
import { ShareTracker } from "./share-tracker";

const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);

/** The meeting of the current call, for the rest of Nestor. */
export class MeetingWindow {
  private listeners: MeetingListeners | undefined;
  private readonly windows = new WindowList();
  private readonly observer = new MeetingObserver(() => this.publish());
  private readonly finder: MeetingFinder = new MeetingFinder({
    changed: () => this.changed(),
    read: (data) => this.observer.read(data, this.options()),
    sampling: () => this.tracker.running,
  });
  private readonly source = this.finder.source;
  private readonly tracker: ShareTracker = new ShareTracker(
    () => this.capture(),
    () => this.sharing(),
    this.source.sampleFor,
  );
  private current: LiveMeetingState | null = null;
  private asked: LiveMeetingOptions = { offer: null, connecting: false };
  /** What the core last heard about: which meeting, and whether it can be seen. */
  private told: unknown;
  private session: string | null = null;
  private active = false;
  private follow = false;
  private signals!: ReturnType<typeof signalSettings>;

  watch(settings: LiveAssistantSettings, listeners: MeetingListeners) {
    this.listeners = listeners;
    this.configure(settings);
  }
  screenAllowed = () => this.finder.screenAllowed();
  listenAudio = this.source.listenAudio;
  speaker = this.observer.samples.during;
  state = () => this.current;
  choices = () => this.asked;
  get connection() {
    return this.source.connection;
  }
  selected = () => !!this.source.title;
  blocked = () => this.current?.blocked;
  sharing = () => this.observer.sharing;
  view = (at: number) => this.tracker.view(at);
  collect: ShareTracker["collect"] = (options) => this.tracker.collect(options);
  async capture(wholeTab = false) {
    const { why } = this.finder;
    if (why && this.source.lost) throw new NoPicture(why);
    return this.source.capture(wholeTab);
  }

  event(event: LiveAssistantEvent) {
    if (event.type === "settings") this.configure(event.settings);
    if (event.type !== "session") return;
    const id = event.session?.id ?? null;
    const active = event.session?.status === "active";
    if (this.session === id && active === this.active) return;
    if (this.session !== id) {
      this.finder.forget();
      this.windows.clear();
    }
    this.session = id;
    this.active = active;
    this.restart();
    this.finder.run(active);
    this.publish();
  }
  private configure(settings: LiveAssistantSettings) {
    const { questions, capture } = settings;
    // Choosing an audio source or window never opts someone back into pictures.
    const offers = questions.screenQuestions && questions.mode !== "manual";
    const audio =
      capture.systemAudio && capture.application?.id === LIVE_TAB_AUDIO.id;
    this.finder.configure({ offers, audio });
    const signals = signalSettings(settings);
    if (this.follow === offers && same(this.signals, signals))
      return this.publish();
    this.follow = offers;
    this.signals = signals;
    this.restart();
  }
  suggestAudio(apps: LiveAudioApplication[] | null) {
    return apps && !this.session ? withMeetings(apps) : apps;
  }
  list() {
    if (!this.session) throw new Error("Start a call first.");
    const { finder, source } = this;
    const unread = !!finder.why || source.standIn || source.declined;
    return this.windows.read(finder.tabs(), unread);
  }
  async tabAction(action: LiveMeetingTabAction) {
    if (action === "dismiss") this.finder.dismiss(false);
    else await this.finder.connect();
  }
  select(token: string | null) {
    const choice = token ? this.windows.find(token) : undefined;
    if (!this.session || (token !== null && !choice))
      throw new Error("Refresh meeting windows.");
    if (!choice) this.finder.dismiss(true);
    else if ("tab" in choice) return this.finder.chooseTab(choice.tab);
    else this.finder.choose(choice.window);
  }
  /** Another meeting, or whether this one can be seen. */
  private changed() {
    const { connection, seen } = this.source;
    const told = [connection, seen, this.finder.why];
    const news = !same(told, this.told);
    this.told = told;
    if (news && !seen) this.observer.clear();
    this.publish();
    if (!news) return;
    try {
      this.listeners?.changed();
    } catch (error) {
      // What goes wrong with a question must not leave the meeting half connected.
      console.error("[Meeting] Couldn’t use the change of meeting.", error);
    }
  }
  private publish() {
    const { observer, source } = this;
    const { details, namesRefused, sharing, speaker } = observer;
    if (observer.switched(this.current)) {
      this.tracker.stop();
      source.reset();
    }
    const shows = sharing && !details.loading && !source.failing;
    this.tracker.sync(this.follow && shows);
    const { meeting, options } = say(
      { ...this.finder.standing(), namesRefused },
      { ...details, sharing, speaker },
    );
    if (!same(meeting, this.current)) {
      this.current = meeting;
      this.listeners?.emit({ type: "meeting", meeting });
    }
    if (same(options, this.asked)) return;
    this.asked = options;
    this.listeners?.emit({ type: "meeting-options", options });
  }
  private options = () => ({ ...this.signals, paused: !this.active });
  private restart() {
    this.observer.clear();
    this.source.configure(this.options());
  }
}
