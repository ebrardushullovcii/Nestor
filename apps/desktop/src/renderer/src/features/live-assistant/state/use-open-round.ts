import { LiveInterviewKey } from "@nestor/contracts";
import { useEffect } from "react";
import { useSearchParams } from "react-router-dom";
import type { CallWorkspace } from "./use-call-workspace";

/**
 * What another window asked for, opened once: `?round=<job>:<event>` from a
 * clicked reminder, when the schedule has it, or `?settings` from the popup.
 */
export function useOpenRound({ nav, select }: CallWorkspace) {
  const { schedule, open } = nav;
  const [params, setParams] = useSearchParams();
  const round = params.get("round");
  const settings = params.has("settings");
  useEffect(() => {
    if (!settings && (!round || schedule.status === "loading")) return;
    if (settings) select("settings");
    const entry =
      round && schedule.entries.find((e) => LiveInterviewKey(e) === round);
    if (entry) open(entry);
    setParams(
      (next) => {
        next.delete("round");
        next.delete("settings");
        return next;
      },
      { replace: true },
    );
  }, [
    round,
    settings,
    select,
    schedule.status,
    schedule.entries,
    open,
    setParams,
  ]);
}
