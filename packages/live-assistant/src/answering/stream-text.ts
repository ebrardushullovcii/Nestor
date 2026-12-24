import { plainFailure } from "../plain-failure";
import { readVerdict } from "./answer-verdict";
import {
  LIVE_TECHNICAL_INTERVIEWS,
  type LiveTurn,
  type LiveSession,
} from "@nestor/contracts";
import type { LiveServices } from "../live-services";
import type { AnswerAsk } from "./answer-pipeline";

export function answerTask(
  ask: Pick<AnswerAsk, "images">,
  session: LiveSession,
) {
  return ask.images.length
    ? "vision"
    : LIVE_TECHNICAL_INTERVIEWS.includes(session.interview ?? "general")
      ? "technical"
      : "chat";
}
export function streamText(
  services: LiveServices,
  signal: AbortSignal,
  state: {
    started: number;
    visible: () => boolean;
    read: () => LiveTurn;
    write: (turn: LiveTurn) => void;
  },
) {
  return (text: string, restart: boolean) => {
    if (signal.aborted) return;
    const current = state.read();
    if (restart) {
      const turn = { ...current, answer: "", quiet: false };
      state.write(turn);
      if (state.visible()) services.emit({ type: "turn", turn });
      return;
    }
    state.write({
      ...current,
      answer: current.answer + text,
      firstTokenMs: current.firstTokenMs ?? services.clock() - state.started,
    });
    if (state.visible())
      services.emit({ type: "turn-delta", turnId: current.id, text });
  };
}

/** A finished answer; the model's "no answer needed" reply becomes a short skipped turn. */
export function answered(turn: LiveTurn, answer: string): LiveTurn {
  const text = answer.trim();
  const verdict = readVerdict(text);
  if (verdict === "ignore" || verdict === "wait" || verdict === "look") {
    const reason = text.slice(text.indexOf(":") + 1).trim();
    return { ...turn, answer: reason, status: "skipped" };
  }
  return { ...turn, answer, status: "done" };
}

/** A turn that ended without an answer: cancelled keeps its partial text, but never half a marker. */
export function settled(
  turn: LiveTurn,
  error: unknown,
  cancelled: boolean,
): LiveTurn {
  if (cancelled) {
    const answer = readVerdict(turn.answer) === "answer" ? turn.answer : "";
    return { ...turn, answer, status: "cancelled" };
  }
  return { ...turn, status: "failed", error: plainFailure(error) };
}
