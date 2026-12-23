import type { LiveAssistantSettings } from "@nestor/contracts";

type OwnSpeech = LiveAssistantSettings["ownSpeech"];

/** Whether live answers get what the person says themselves in this kind of call. */
export function sendsOwnSpeech(own: OwnSpeech, interview: boolean) {
  if (typeof own !== "object") return own;
  return interview ? own.interviews : own.general;
}

/** Unclear questions are always checked, except where someone had that off and wasn't told yet. */
export const checksUnclear = (own: OwnSpeech) =>
  typeof own !== "object" || own.checkUnclear;
