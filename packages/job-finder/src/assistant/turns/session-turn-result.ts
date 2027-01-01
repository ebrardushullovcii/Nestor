import { type SessionHostContext } from "../session-state/session-host-state";
import type { runConversationTurn } from "@nestor/agent-runtime";

type TurnResult = Awaited<ReturnType<typeof runConversationTurn>>;
type TurnUsage = NonNullable<
  Parameters<SessionHostContext["finishTurn"]>[1]["usage"]
>;
type TurnOutcome = Parameters<SessionHostContext["finishTurn"]>[1];

export function replyTurnOptions(
  result: TurnResult,
  usage: TurnUsage,
): TurnOutcome {
  const waiting =
    result.ending === "stopped" && result.stop?.reason === "waiting_for_person";
  const text =
    result.reply?.trim() ||
    (waiting
      ? ""
      : result.ending === "stopped"
        ? (result.stop?.reason ?? "")
        : "Done.");
  return {
    status: waiting ? "waiting_for_person" : "completed",
    error: null,
    usage,
    replyParts: text ? [{ type: "text", text }] : [],
  };
}

export function stoppedTurnOptions(usage: TurnUsage): TurnOutcome {
  return {
    status: "stopped",
    error: null,
    usage,
    replyParts: [
      {
        type: "notice",
        kind: "stopped",
        text: "Stopped. Anything already saved stays saved.",
      },
    ],
  };
}

export function unfinishedTurnOptions(
  result: TurnResult,
  usage: TurnUsage,
): TurnOutcome {
  return {
    status: "completed",
    error: null,
    usage,
    replyParts: [
      {
        type: "notice",
        kind: "error",
        text:
          result.ending === "timed_out"
            ? "This took too long and was stopped. What was done is kept; ask again to carry on."
            : "This ran into the safety limit on steps and was stopped. What was done is kept; ask again to carry on.",
      },
    ],
  };
}

export function failedTurnOptions(
  error: unknown,
  overflow: boolean,
): TurnOutcome {
  return {
    status: "failed",
    error: overflow
      ? (error as Error).message
      : "The assistant stopped unexpectedly.",
    replyParts: [
      {
        type: "notice",
        kind: "error",
        text: overflow
          ? (error as Error).message
          : "The assistant stopped unexpectedly. Your message is kept; send it again.",
      },
    ],
  };
}
