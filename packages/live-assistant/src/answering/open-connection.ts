import type { LiveAnswerModel } from "@nestor/ai-providers";
import type { LiveModelTask } from "@nestor/contracts";
import type { LiveServices } from "../live-services";

/** The five providers tried kept a connection open for four minutes and more. */
const OPEN_MS = 120_000;

/**
 * Connects to the AI while they still speak, or while the picture is taken, so
 * their question doesn't wait for it. Nothing of the call is sent. If it fails,
 * the question itself says why.
 */
export function openConnection(
  { clock }: Pick<LiveServices, "clock">,
  model: (task: LiveModelTask) => LiveAnswerModel | null,
) {
  const opened = new Map<LiveModelTask, number>();
  return (task: LiveModelTask) => {
    if (clock() - (opened.get(task) ?? 0) < OPEN_MS) return;
    opened.set(task, clock());
    void model(task)?.reachable?.();
  };
}
