import type { LiveSpeaker } from "@nestor/contracts";
import type { LiveViewState } from "../state/apply-live-event";

/** The states in which speech is being heard. */
export const LISTENING: ReadonlySet<string> = new Set([
  "Listening",
  "Mic only",
  "Call audio only",
]);

/** What stops Nestor from hearing the call, the other side first. */
export function hearingProblem(
  sound: LiveViewState["sound"],
  lanes: LiveViewState["lanes"] | undefined,
) {
  const speakers = ["them", "me"] as const;
  const at = (speaker: LiveSpeaker) => sound?.[speaker].problem;
  const deaf = speakers.filter((who) => at(who) && at(who)?.state !== "silent");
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
      reconnecting: at(first)!.state === "reconnecting",
    };
  const reconnecting = false;
  for (const speaker of speakers) {
    const lane = lanes?.[speaker];
    if (lane?.state === "error" && lane.detail)
      return {
        speaker,
        status: "Not transcribing",
        message: lane.detail,
        reconnecting,
      };
  }
  const quiet = at("them");
  return quiet
    ? {
        speaker: "them" as const,
        status: "No call sound",
        message: quiet.message,
        reconnecting,
      }
    : null;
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
