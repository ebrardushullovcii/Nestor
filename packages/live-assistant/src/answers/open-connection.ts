import type { LiveAnswerModel } from "@nestor/ai-providers";
import type { LiveModelTask } from "@nestor/contracts";
import type { LiveServices } from "../ports";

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
  // Tasks can share a connection. Switching providers replaces the probe,
  // even when the task name stays the same.
  const opened = new WeakMap<
    NonNullable<LiveAnswerModel["reachable"]>,
    number
  >();
  return (task: LiveModelTask) => {
    const probe = model(task)?.reachable;
    if (!probe) return;
    const now = clock();
    if (now < (opened.get(probe) ?? 0)) return;
    opened.set(probe, now + OPEN_MS);
    void probe();
  };
}
