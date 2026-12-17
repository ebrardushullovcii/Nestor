import {
  LIVE_STATE_LIMITS,
  LiveMarkPartSchema,
  type LiveMarkPart,
} from "@nestor/contracts";
import type { LiveServices } from "../live-services";
import type { SessionController } from "../session/session-controller";
import { questionParts } from "./question-parts";

// Share ticks across the live windows. Keep only indices and turn IDs.
// They do not belong in a prompt, an export or the next call.
export function partTracker(
  services: LiveServices,
  session: SessionController,
) {
  const checked = new Map<string, number[]>();
  const snapshot = () => Object.fromEntries(checked);
  return {
    snapshot,
    clear: () => checked.clear(),
    mark(input: LiveMarkPart) {
      const {
        sessionId,
        turnId,
        part,
        checked: done,
      } = LiveMarkPartSchema.parse(input);
      if (session.current()?.id !== sessionId)
        throw new Error("This call ended.");
      const turn = services.store.interviews.turn(sessionId, turnId);
      if (!turn || !questionParts(turn.question)[part])
        throw new Error("Question part unavailable.");
      const next = new Set(checked.get(turnId));
      if (done) next.add(part);
      else next.delete(part);
      checked.delete(turnId);
      if (next.size) checked.set(turnId, [...next]);
      if (checked.size > LIVE_STATE_LIMITS.turns)
        checked.delete(checked.keys().next().value!);
      services.emit({ type: "checklists", sessionId, checklists: snapshot() });
    },
  };
}
