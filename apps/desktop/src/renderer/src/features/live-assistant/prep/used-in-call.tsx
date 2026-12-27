import type { LiveSources } from "@nestor/contracts";
import { useEffect, type ComponentType } from "react";
import { Problem, useAttempt } from "../shared/attempt";
import { useLiveValue } from "../state/live-store";
import { SourceChips, type ChipProps } from "./source-chips";

/** In the running call, from the next answer on. */
function useRunning() {
  const context = useLiveValue((view) => view.answerContext);
  const linked = !!useLiveValue((view) => view.session?.job);
  const { attempt, problem } = useAttempt();
  // They may have added a CV or a project since; an empty change only looks again.
  useEffect(() => {
    const look = () =>
      void window.nestor.liveAssistant.setSources({}).catch(() => undefined);
    look();
    window.addEventListener("focus", look);
    return () => window.removeEventListener("focus", look);
  }, []);
  if (!context) return null;
  const change = (patch: Partial<LiveSources>) =>
    void attempt(() => window.nestor.liveAssistant.setSources(patch));
  return {
    problem,
    chips: { value: context, facts: context.facts, linked, change },
  };
}

/** What the running call uses; `Chips` adds what only the main window has. */
export function UsedInCall({
  Chips = SourceChips,
}: {
  Chips?: ComponentType<ChipProps>;
}) {
  const running = useRunning();
  if (!running) return null;
  return (
    <>
      <Chips {...running.chips} />
      <Problem text={running.problem} />
    </>
  );
}
