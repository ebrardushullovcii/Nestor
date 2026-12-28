import {
  LIVE_TAB_AUDIO,
  type LiveCaptionDelay,
  type LivePrivacyPage,
  type LivePrivacyAccess,
  type LiveSoundProblem,
  type LiveSpeaker,
} from "@nestor/contracts";
import type { LiveViewState } from "../state/apply-live-event";

/** The states in which speech is being heard. */
const LISTENING: ReadonlySet<string> = new Set([
  "Listening",
  "Mic only",
  "Call audio only",
]);

const ENDING = "Saving the call";
/** Nothing listens: no source is on, or the speech model is missing. */
const NOT_LISTENING = "Not listening";
export const isDeaf = (status: string | undefined) => status === NOT_LISTENING;
/** After End, in every window, until the call is saved. */
export const ENDING_NOTE = "Writing down the last words, then saving the call.";
/** Something can listen: a source is on, and what writes it down is there. */
const canListen = ({ status, settings: { capture } }: LiveViewState) =>
  status.transcription.ready && (capture.microphone || capture.systemAudio);
/** In place of the first words, wherever they would appear. */
export const pausedNote = (view: LiveViewState) =>
  canListen(view)
    ? "Paused. Press Resume to listen."
    : "Paused. No audio source is on, or the speech model isn’t installed.";

/** Nothing is wrong, only silent: said without an alarm. */
const QUIET: ReadonlySet<string> = new Set([
  ENDING,
  "No sound yet",
  "Call is quiet",
  "Captions behind",
  "Captions starting",
]);

/** One colour for a status in every window: heard, only quiet, or something to put right. */
export function callLook(status: string | undefined) {
  if (!status || LISTENING.has(status)) return "heard";
  return QUIET.has(status) ? "quiet" : "warning";
}

/** With the sound coming in, worst first. */
const HEARD_BUT = {
  unread: "No captions",
  muted: "Mic is silent",
  silent: "No sound yet",
  quiet: "Call is quiet",
} as const;

const CAPTIONS = {
  behind: "Captions behind",
  starting: "Captions starting",
  stopped: "Captions stopped",
} as const;

function captionProblem(delay: LiveCaptionDelay | null | undefined) {
  return delay
    ? {
        speaker: "them" as const,
        status: CAPTIONS[delay.state],
        message: delay.message,
        state: delay.state,
      }
    : null;
}

/** Nothing to do but wait, so that is all it says. */
const RECONNECTING = {
  them: {
    status: "Reconnecting sound",
    message: "Reconnecting to the call’s sound…",
  },
  me: {
    status: "Reconnecting mic",
    message: "Reconnecting to your microphone…",
  },
} as const;

/** The status has said it all: it passes, or Nestor puts it right by itself. */
const PASSES: ReadonlySet<string> = new Set([
  "reconnecting",
  "quiet",
  "behind",
  "starting",
]);
export const saidByStatus = ({ state }: { state: string }) => PASSES.has(state);

/** Where the computer lets a side of the call in. */
export const PRIVACY_PAGE: Record<LiveSpeaker, LivePrivacyPage> = {
  me: "microphone",
  them: "screen",
};
/** What a Mac calls them, so they can be found in its settings. */
export const PRIVACY_NAMES: Record<LivePrivacyPage, string> = {
  microphone: "Microphone",
  accessibility: "Accessibility",
  screen: "Screen & System Audio Recording",
};
const MIC_BLOCKED = "This computer doesn’t let Nestor use your microphone.";
export function blockedMessage(
  access: LivePrivacyAccess | undefined,
  speaker: LiveSpeaker,
) {
  const name =
    access?.macApp === "Electron"
      ? "your terminal, editor or Electron"
      : "Nestor";
  if (speaker === "me")
    return access?.macApp === "Electron"
      ? "Allow microphone access for the app that launched Nestor or for Electron."
      : MIC_BLOCKED;
  return access?.screenRecording === "granted"
    ? `Screen recording is allowed. macOS reports system audio is blocked for ${name}. In Audio, you can select the call app instead of All apps.`
    : `macOS reports screen recording is blocked. Look for ${name} under ${PRIVACY_NAMES.screen}.`;
}
export const CAPTURE_FAILED: Record<LiveSpeaker, string> = {
  them: "Couldn’t start call audio. Check the call source in Audio and try again.",
  me: "Couldn’t open the microphone. Check the input in Audio and try again.",
};
const BOTH_KEPT_OUT =
  "Allow call audio and microphone access in System Settings.";
export const isRefused = (access: string | undefined) =>
  access === "denied" || access === "restricted";

type Hearing = Pick<LiveViewState, "settings"> & {
  [K in "sound" | "access"]?: LiveViewState[K] | undefined;
};

/** The computer's settings refuse this side. A browser tab doesn't need them. */
export function isKeptOut(view: Hearing, speaker: LiveSpeaker) {
  const { application } = view.settings.capture;
  const fromTab = speaker === "them" && application?.id === LIVE_TAB_AUDIO.id;
  return !fromTab && isRefused(view.access?.[PRIVACY_PAGE[speaker]]);
}

/** The source can say it was refused, or only stay silent while the computer's settings say so. */
function problemOf(view: Hearing, speaker: LiveSpeaker) {
  const { problem, heard = true } = view.sound?.[speaker] ?? {};
  const keptOut = isKeptOut(view, speaker);
  // The call's sound opens even when a Mac refuses it, so nothing else tells.
  const mute =
    speaker === "them" && !heard && view.settings.capture.systemAudio;
  if (problem ? problem.state === "unread" : !(keptOut && mute)) return problem;
  if (keptOut)
    return {
      state: "refused",
      message: blockedMessage(view.access, speaker),
    } as const;
  // A rejected capture request can also be a cancelled picker or an unavailable source.
  return problem?.state === "refused"
    ? ({ state: "lost", message: CAPTURE_FAILED[speaker] } as const)
    : problem;
}

/** Worst first: what is being put right by itself comes last. */
const DEAF: readonly LiveSoundProblem["state"][] = [
  "refused",
  "lost",
  "reconnecting",
];

/** Their words can't arrive, or can't be written down. */
const UNHEARD: ReadonlySet<string> = new Set(["refused", "lost", "unread"]);

/** What the others say arrives, as far as Nestor knows. */
export function hearsThem(view: LiveViewState) {
  if (view.session?.status !== "active" || !view.status.transcription.ready)
    return false;
  const state = problemOf(view, "them")?.state;
  return view.settings.capture.systemAudio && !UNHEARD.has(state ?? "");
}

/** What stops Nestor from hearing the call, the other side first. */
export function hearingProblem(view: Hearing) {
  const speakers = ["them", "me"] as const;
  const problems = {
    them: problemOf(view, "them"),
    me: problemOf(view, "me"),
  };
  const deaf = DEAF.flatMap((state) =>
    speakers.filter((who) => problems[who]?.state === state),
  );
  const [first] = deaf;
  if (first) {
    const { state, message } = problems[first]!;
    if (state === "reconnecting")
      // The computer's own reason goes with it.
      return { speaker: first, state, ...RECONNECTING[first], reason: message };
    const both = speakers.every((who) => problems[who]?.state === "refused");
    return {
      speaker: first,
      status:
        deaf.length > 1
          ? "Can’t hear anything"
          : first === "me"
            ? "Can’t hear you"
            : "Can’t hear the call",
      message: both ? BOTH_KEPT_OUT : message,
      state,
      both,
    };
  }
  const late = captionProblem(view.sound?.captions);
  if (late) return late;
  for (const [state, status] of Object.entries(HEARD_BUT)) {
    const speaker = speakers.find((who) => problems[who]?.state === state);
    if (speaker) return { speaker, status, ...problems[speaker]! };
  }
  return null;
}

/** A call that loses its speech model still keeps the sound for the next one. */
const deafStatus = ({ sound }: LiveViewState) =>
  sound?.captions?.state === "stopped" ? CAPTIONS.stopped : NOT_LISTENING;

/** Whether the call is heard, in two or three words. The same in every window. */
export function callStatus(view: LiveViewState): string {
  if (view.ending) return ENDING;
  if (view.session?.status === "paused") return "Paused";
  const { microphone, systemAudio } = view.settings.capture;
  if (!canListen(view)) return deafStatus(view);
  const problem = hearingProblem(view);
  if (problem) return problem.status;
  if (!systemAudio) return "Mic only";
  // Nobody knows yet whether the right sound was chosen.
  if (!view.sound?.them.heard) return HEARD_BUT.silent;
  return microphone ? "Listening" : "Call audio only";
}
