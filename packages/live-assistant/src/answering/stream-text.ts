import {
  LIVE_NO_ANSWER_MARKER,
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
    read: () => LiveTurn;
    write: (turn: LiveTurn) => void;
  },
) {
  return (text: string, restart: boolean) => {
    if (signal.aborted) return;
    const current = state.read();
    if (restart) {
      const turn = { ...current, answer: "" };
      state.write(turn);
      services.emit({ type: "turn", turn });
      return;
    }
    state.write({
      ...current,
      answer: current.answer + text,
      firstTokenMs: current.firstTokenMs ?? services.clock() - state.started,
    });
    services.emit({ type: "turn-delta", turnId: current.id, text });
  };
}

/** A finished answer; the model's "no answer needed" reply becomes a short skipped turn. */
export function answered(turn: LiveTurn, answer: string): LiveTurn {
  const text = answer.trim();
  if (!text.startsWith(LIVE_NO_ANSWER_MARKER))
    return { ...turn, answer, status: "done" };
  const reason = text.slice(LIVE_NO_ANSWER_MARKER.length).trim();
  return { ...turn, answer: reason, status: "skipped" };
}

/** A turn that ended without an answer: cancelled keeps its partial text. */
export function settled(
  turn: LiveTurn,
  error: unknown,
  cancelled: boolean,
): LiveTurn {
  if (cancelled) return { ...turn, status: "cancelled" };
  const message = error instanceof Error ? error.message : String(error);
  return { ...turn, status: "failed", error: message };
}
