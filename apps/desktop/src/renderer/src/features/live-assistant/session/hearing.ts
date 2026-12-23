import type { LiveCaptionDelay, LiveSpeaker } from "@nestor/contracts";
import type { LiveViewState } from "../state/apply-live-event";

/** The states in which speech is being heard. */
const LISTENING: ReadonlySet<string> = new Set([
  "Listening",
  "Mic only",
  "Call audio only",
]);

const ENDING = "Saving the call";
/** After End, in every window, until the call is saved. */
export const ENDING_NOTE = "Writing down the last words, then saving the call.";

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
  unread: "Not transcribing",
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
  them: "Reconnecting to the call’s sound…",
  me: "Reconnecting to your microphone…",
} as const;

/** What stops Nestor from hearing the call, the other side first. */
export function hearingProblem(sound: LiveViewState["sound"]) {
  const speakers = ["them", "me"] as const;
  const at = (speaker: LiveSpeaker) => sound?.[speaker].problem;
  const deaf = speakers.filter((who) =>
    ["lost", "reconnecting"].includes(at(who)?.state ?? ""),
  );
  const [first] = deaf;
  if (first) {
    const { state, message } = at(first)!;
    const trying = state === "reconnecting";
    return {
      speaker: first,
      status:
        deaf.length > 1
          ? "Can’t hear anything"
          : first === "me"
            ? "Can’t hear you"
            : "Can’t hear the call",
      message: trying ? RECONNECTING[first] : message,
      /** The computer's reason, while Nestor puts it right by itself. */
      reason: trying ? message : undefined,
      state,
    };
  }
  const late = captionProblem(sound?.captions);
  if (late) return late;
  for (const [state, status] of Object.entries(HEARD_BUT)) {
    const speaker = speakers.find((who) => at(who)?.state === state);
    if (speaker) return { speaker, status, ...at(speaker)! };
  }
  return null;
}

/** Whether the call is heard, in two or three words. The same in every window. */
export function callStatus(view: LiveViewState): string {
  if (view.ending) return ENDING;
  if (view.session?.status === "paused") return "Paused";
  const { microphone, systemAudio } = view.settings.capture;
  if (!view.status.transcription.ready || !(microphone || systemAudio))
    return "Audio off";
  const problem = hearingProblem(view.sound);
  if (problem) return problem.status;
  if (!systemAudio) return "Mic only";
  // Nobody knows yet whether the right sound was chosen.
  if (!view.sound?.them.heard) return HEARD_BUT.silent;
  return microphone ? "Listening" : "Call audio only";
}
