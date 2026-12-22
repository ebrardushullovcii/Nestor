import type { LiveCaptionDelay, LiveSpeaker } from "@nestor/contracts";
import type { LiveViewState } from "../state/apply-live-event";

/** The states in which speech is being heard. */
export const LISTENING: ReadonlySet<string> = new Set([
  "Listening",
  "Mic only",
  "Call audio only",
]);

/** Nothing is wrong, only silent: said without an alarm. */
const QUIET: ReadonlySet<string> = new Set([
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

const SILENCE = {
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

function laneProblem(lanes: LiveViewState["lanes"] | undefined) {
  const lane = [lanes?.them, lanes?.me].find((l) => l?.state === "error");
  return lane?.detail
    ? {
        speaker: lane.speaker,
        status: "Not transcribing",
        message: lane.detail,
        state: "lost" as const,
      }
    : null;
}

/** What stops Nestor from hearing the call, the other side first. */
export function hearingProblem(
  sound: LiveViewState["sound"],
  lanes: LiveViewState["lanes"] | undefined,
) {
  const speakers = ["them", "me"] as const;
  const at = (speaker: LiveSpeaker) => sound?.[speaker].problem;
  const deaf = speakers.filter((who) =>
    ["lost", "reconnecting"].includes(at(who)?.state ?? ""),
  );
  const [first] = deaf;
  if (first)
    return {
      speaker: first,
      status:
        deaf.length > 1
          ? "Can’t hear anything"
          : first === "me"
            ? "Can’t hear you"
            : "Can’t hear the call",
      message: at(first)!.message,
      state: at(first)!.state,
    };
  const unread = captionProblem(sound?.captions) ?? laneProblem(lanes);
  if (unread) return unread;
  for (const speaker of ["me", "them"] as const) {
    const quiet = at(speaker);
    if (quiet && quiet.state in SILENCE)
      return {
        speaker,
        status: SILENCE[quiet.state as keyof typeof SILENCE],
        message: quiet.message,
        state: quiet.state,
      };
  }
  return null;
}

/** Whether the call is heard, in two or three words. The same in every window. */
export function callStatus(view: LiveViewState): string {
  if (view.session?.status === "paused") return "Paused";
  const { microphone, systemAudio } = view.settings.capture;
  if (!view.status.transcription.ready || !(microphone || systemAudio))
    return "Audio off";
  const problem = hearingProblem(view.sound, view.lanes);
  if (problem) return problem.status;
  if (!systemAudio) return "Mic only";
  return microphone ? "Listening" : "Call audio only";
}
