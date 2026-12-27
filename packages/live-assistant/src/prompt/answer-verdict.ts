import { LIVE_NO_ANSWER_MARKER } from "@nestor/contracts";

/** What the model made of something it heard, in the first words of its reply. */
export type Verdict = "answer" | "ignore" | "wait" | "look" | "failed";

export const WAIT_MARKER = "UNFINISHED:";
export const LOOK_MARKER = "NEEDS_SCREEN:";
const markers = [
  [LIVE_NO_ANSWER_MARKER, "ignore"],
  [WAIT_MARKER, "wait"],
  [LOOK_MARKER, "look"],
] as const;

/** Undefined while the first words could still become a marker. */
export function readVerdict(answer: string): Verdict | undefined {
  const text = answer.trimStart();
  if (!text) return;
  for (const [marker, verdict] of markers) {
    if (text.startsWith(marker)) return verdict;
    if (marker.startsWith(text)) return;
  }
  return "answer";
}
