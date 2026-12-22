import type {
  LiveAudioApplication,
  LiveMeetingApp,
  LiveMeetingOptions,
  LiveSightProblem,
  LiveTabCounts,
} from "@nestor/contracts";
import { meetingWindows, type MeetingTarget } from "@nestor/os-integration";
import { systemPreferences } from "electron";
import { randomUUID } from "node:crypto";
import { meetingHelper } from "./meeting-helper";
import {
  friendlyName,
  provider,
  windowOrder,
  windowRow,
} from "./window-details";

/** Windows that look like a meeting, without asking for any permission. */
async function discover() {
  try {
    return (await meetingWindows(meetingHelper(), true)).filter(provider);
  } catch {
    return [];
  }
}

/** Which meeting to offer, and the list behind "Choose another". */
export class MeetingChoices {
  private generation = 0;
  private listed = new Map<string, MeetingTarget>();
  private found: LiveMeetingApp | undefined;
  private dismissed = false;
  private connecting = false;
  private problem: LiveSightProblem | undefined;
  private soundHint: string | undefined;
  constructor(
    private readonly publish: (options: LiveMeetingOptions) => void,
  ) {}
  state(): LiveMeetingOptions {
    return {
      offer:
        this.found && !this.dismissed
          ? { title: friendlyName(this.found) }
          : null,
      connecting: this.connecting,
      ...(this.problem ? { problem: this.problem } : {}),
      ...(this.soundHint ? { soundHint: this.soundHint } : {}),
    };
  }
  private change(apply: () => void) {
    const before = JSON.stringify(this.state());
    apply();
    if (JSON.stringify(this.state()) !== before) this.publish(this.state());
  }
  /** The app of the meeting "Use it" is about. */
  offered() {
    return this.dismissed ? undefined : this.found;
  }
  busy() {
    return this.connecting;
  }
  hint(soundHint: string | undefined) {
    this.change(() => {
      this.soundHint = soundHint;
    });
  }
  /** Keeps looking during the call: people often join after pressing Start. */
  async scan(tabs: LiveTabCounts | undefined) {
    const { generation } = this;
    const [tab] = Object.keys(tabs ?? {}) as LiveMeetingApp[];
    const window = tab ? undefined : (await discover())[0];
    if (generation !== this.generation) return;
    const app = tab ?? (window && provider(window));
    this.change(() => {
      this.found = app;
    });
  }
  start() {
    this.change(() => {
      this.connecting = true;
      this.problem = undefined;
    });
  }
  finish(problem?: LiveSightProblem) {
    this.change(() => {
      this.connecting = false;
      this.problem = problem;
      if (!problem) this.found = undefined;
    });
  }
  /** The meeting of this call is in sight, so no other is offered. */
  withdraw() {
    this.change(() => {
      this.found = undefined;
    });
  }
  dismiss() {
    this.change(() => {
      this.dismissed = true;
      this.problem = undefined;
    });
  }
  reset() {
    this.generation++;
    this.listed.clear();
    this.change(() => {
      this.found = undefined;
      this.dismissed = false;
      this.connecting = false;
      this.problem = undefined;
      this.soundHint = undefined;
    });
  }
  resolve(token: string) {
    return this.listed.get(token);
  }
  /** Meeting windows, best first. Asks for screen recording access if needed. */
  async meetings() {
    const windows = await meetingWindows(meetingHelper());
    return windows
      .filter(provider)
      .sort((a, b) => Number(!!a.floating) - Number(!!b.floating));
  }
  /** The same, without anyone asking: only where that is allowed already. */
  async allowed() {
    if (
      process.platform === "darwin" &&
      systemPreferences.getMediaAccessStatus("screen") !== "granted"
    )
      return [];
    return this.meetings().catch(() => []);
  }
  async list() {
    const { generation } = this;
    const windows = await meetingWindows(meetingHelper());
    if (generation !== this.generation) throw new Error("Call changed.");
    this.listed.clear();
    return windows
      .map((target) => {
        const token = randomUUID();
        this.listed.set(token, target);
        return windowRow(token, target);
      })
      .sort(windowOrder);
  }
  async audio(apps: LiveAudioApplication[]) {
    const matches = await discover();
    return apps.map((app) => {
      const target = matches.find((m) => m.appId === app.id);
      return target ? { ...app, suggestedFor: provider(target)! } : app;
    });
  }
}
