import type {
  LiveMeetingApp,
  LiveMeetingOptions,
  LiveMeetingState,
  LiveSightProblem,
} from "@nestor/contracts";
import { CaptureProblem } from "@nestor/live-assistant";
import { friendlyName } from "./window-details";

/** Without a way out, it is only out of sight and comes back by itself. */
const table = {
  hidden: {
    message:
      "Can’t see the meeting while its window is minimized or on another desktop.",
  },
  covered: {
    message:
      "Another window hides the meeting. Keep part of it showing and Nestor sees it again.",
  },
  changed: {
    message:
      "The meeting’s window shows something else right now. Go back to the meeting and Nestor sees it again.",
  },
  closed: { message: "The meeting window closed.", fix: "reconnect" },
  ambiguous: {
    message: "Several windows look like this meeting.",
    fix: "choose-source",
  },
  /** Pictures of the meeting and of the screen need the same permission. */
  permission: {
    message:
      "Nestor isn’t allowed to see your screen. Allow it in the privacy settings.",
    fix: "allow-access",
  },
  access: { message: "Couldn’t read the meeting window.", fix: "reconnect" },
  slow: {
    message:
      "Pictures of the meeting take too long right now. Nestor keeps trying.",
  },
  unavailable: {
    message: "Couldn’t take a picture of the meeting window.",
    fix: "reconnect",
  },
  "tab-not-showing": {
    message:
      "Return to the meeting tab. To keep it visible when you switch tabs, choose Nestor from the browser’s Extensions menu.",
  },
  "tab-covered": {
    message:
      "Another window or desktop hides the meeting. Keep part of it visible, or choose Nestor in the meeting tab’s Extensions menu.",
  },
  "tab-loading": {
    message: "The shared screen is still loading in the meeting tab.",
    fix: "reconnect",
  },
  "tab-no-presentation": {
    message: "Couldn’t find the edges of the shared screen in the meeting tab.",
    fix: "reconnect",
  },
  "tab-moved": {
    message: "The meeting layout kept changing during the screenshot.",
    fix: "reconnect",
  },
  "tab-no-frame": {
    message: "The meeting tab sent no picture.",
    fix: "reconnect",
  },
  "tab-silent": {
    message:
      "The meeting tab sent no picture. Reload Nestor Browser Companion on your browser’s Extensions page.",
    fix: "reconnect",
  },
  "tab-heard": {
    message:
      "Nestor still hears the call. To restore the picture, open the meeting tab and choose Nestor in the Extensions menu.",
  },
  "tab-lost": { message: "Lost the meeting tab. Nestor is reconnecting…" },
  "tab-lost-paused": {
    message: "Lost the meeting tab. Nestor looks for it when you resume.",
  },
  "tab-left": {
    message:
      "You’re no longer in the meeting. End this call, or join again and Nestor reconnects.",
  },
  "tab-click": {
    message:
      "Lost the meeting tab. On that tab, choose Nestor in the Extensions menu.",
  },
  "tab-missing": {
    message:
      "The meeting tab is gone. Open the meeting again, or choose its window.",
    fix: "choose-source",
  },
  "tab-offline": {
    message:
      "Nestor can’t reach the browser or its Nestor extension. Open the browser again, or choose the meeting’s window.",
    fix: "choose-source",
  },
  "none-open": {
    message: "No Meet, Teams or Zoom call is open. Join yours first.",
    fix: "choose-source",
  },
  "not-open": {
    message:
      "That meeting isn’t open any more. Join it again, or choose another.",
    fix: "choose-source",
  },
  several: {
    message: "More than one meeting is open. Choose yours.",
    fix: "choose-source",
  },
  "several-tabs": {
    message:
      "More than one meeting is open. Choose yours here or select Nestor in that tab’s Extensions menu.",
    fix: "choose-source",
  },
} satisfies Record<string, LiveSightProblem>;
/** Why there is no picture of the meeting. Sources report these, never words. */
export type Why = keyof typeof table;
const problems: Record<Why, LiveSightProblem> = table;
export const comesBack = (why: Why) => !problems[why].fix;
/** What comes back by itself stays the reason, whatever a press found. */
export const afterPress = (why?: Why, pressed?: Why) =>
  why && !comesBack(why) ? (pressed ?? why) : why;
/** Connected, but it gives nothing any more. */
export const dead = (why?: Why) =>
  why === "tab-no-frame" || why === "tab-silent";

/** A lost tab: what Nestor does about it, or what they can do. */
export function lostTab(now: {
  active: boolean;
  gaveUp: boolean;
  /** An old extension can't be asked for it. */
  needsClick: boolean;
  ready: boolean;
}): Why {
  if (!now.active) return "tab-lost-paused";
  if (now.needsClick) return "tab-click";
  if (!now.gaveUp) return "tab-lost";
  return now.ready ? "tab-missing" : "tab-offline";
}

/** A picture that failed says the same as the status does. */
export class NoPicture extends CaptureProblem {
  constructor(
    readonly why: Why,
    fix = problems[why].fix,
  ) {
    super(problems[why].message, fix);
  }
}

/** Said while pictures work. The first that is true. */
const notes = {
  standIn:
    "Couldn’t use the meeting tab, so Nestor looks at its window instead.",
  sharedOnly: "The meeting is hidden, so Nestor sees only the shared screen.",
  outdated:
    "The Nestor browser extension is out of date, so pictures of a hidden meeting can be old. Reload it once on your browser’s Extensions page.",
  namesRefused:
    "To show names, allow Accessibility for Nestor in System Settings, under Privacy & Security.",
};
const deaf = {
  click:
    "To hear the call, open the meeting tab and choose Nestor in the browser’s Extensions menu.",
  setup:
    "To hear the meeting tab, go to Settings → Audio and choose Set up extension.",
  closed:
    "Nestor can’t hear the meeting tab, because your browser is closed. Open it again.",
};

/** Everything known about the meeting of the call. Facts, no words. */
export interface Standing extends Record<keyof typeof notes, boolean> {
  title: string | undefined;
  kind: "tab" | "window";
  /** A picture has worked. */
  seen: boolean;
  picturesEnabled: boolean;
  why: Why | undefined;
  offered:
    | { app: LiveMeetingApp; another: boolean; several: Why | undefined }
    | undefined;
  connecting: boolean;
  /** Why the last press didn't work. */
  problem: Why | undefined;
  /** What the call's sound still needs. */
  deaf: keyof typeof deaf | undefined;
}
type OnScreen = Omit<
  LiveMeetingState,
  "title" | "kind" | "blocked" | "checking" | "note"
>;

/** What the person reads about the meeting, and the buttons that go with it. */
export function say(
  now: Standing,
  onScreen: OnScreen,
): { meeting: LiveMeetingState | null; options: LiveMeetingOptions } {
  const { offered, why } = now;
  const problem = now.problem ?? offered?.several;
  const options = {
    offer: offered
      ? {
          title: friendlyName(offered.app),
          ...(offered.another ? { another: true } : {}),
        }
      : null,
    connecting: now.connecting,
    ...(problem && problem !== why ? { problem: problems[problem] } : {}),
    ...(now.deaf && why !== "tab-left" ? { soundHint: deaf[now.deaf] } : {}),
  };
  return { meeting: status(now, onScreen), options };
}
function status(now: Standing, onScreen: OnScreen): LiveMeetingState | null {
  const { title, kind, why, seen, offered } = now;
  if (!title) return null;
  const note = (Object.keys(notes) as (keyof typeof notes)[]).find(
    (fact) => now[fact],
  );
  return {
    ...onScreen,
    title,
    kind,
    ...(why ? { blocked: blocked(why, !!offered) } : {}),
    ...(now.picturesEnabled && !why && !seen ? { checking: true } : {}),
    ...(note ? { note: notes[note] } : {}),
  };
}
/** "Reconnect" must not lead to the meeting that is offered. */
const blocked = (why: Why, offered: boolean): LiveSightProblem =>
  offered && problems[why].fix === "reconnect"
    ? { ...problems[why], fix: "choose-source" }
    : problems[why];
