import { LiveInterviewKey } from "@nestor/contracts";
import { useEffect } from "react";
import { useSearchParams } from "react-router-dom";
import type { CallWorkspace } from "./use-call-workspace";

/** A clicked interview reminder arrives as `?round=<job>:<event>`; open it once the schedule has it. */
export function useOpenRound({ schedule, open }: CallWorkspace["nav"]) {
  const [params, setParams] = useSearchParams();
  const round = params.get("round");
  useEffect(() => {
    if (!round || schedule.status === "loading") return;
    const entry = schedule.entries.find((e) => LiveInterviewKey(e) === round);
    if (entry) open(entry);
    setParams(
      (next) => {
        next.delete("round");
        return next;
      },
      { replace: true },
    );
  }, [round, schedule.status, schedule.entries, open, setParams]);
}
