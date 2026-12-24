import type { LiveSources } from "@nestor/contracts";
import { useEffect, type ComponentProps, type ComponentType } from "react";
import { Problem, useAttempt } from "../shell/attempt";
import { useLiveValue } from "../state/live-store";
import { SourceChips } from "./source-chips";

/** In the running call, from the next answer on. */
function useRunning() {
  const context = useLiveValue((view) => view.answerContext);
  const linked = !!useLiveValue((view) => view.session?.job);
  const { attempt, problem } = useAttempt();
  const missing = context?.facts.cv === null;
  // They may have added a CV since; an empty change only looks again.
  useEffect(() => {
    if (!missing) return;
    const look = () =>
      void window.nestor.liveAssistant.setSources({}).catch(() => undefined);
    look();
    window.addEventListener("focus", look);
    return () => window.removeEventListener("focus", look);
  }, [missing]);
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
  Chips?: ComponentType<Omit<ComponentProps<typeof SourceChips>, "examples">>;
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
