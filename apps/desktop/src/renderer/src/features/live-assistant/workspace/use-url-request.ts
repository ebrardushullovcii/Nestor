import {
  LiveInterviewKey,
  LiveSettingsSectionSchema,
  type LiveSettingsSection,
} from "@nestor/contracts";
import { useEffect } from "react";
import { useSearchParams } from "react-router-dom";
import type { CallWorkspace } from "./use-call-workspace";

/**
 * What another window asked for, opened once: `?round=<job>:<event>` from a
 * clicked reminder, when the schedule has it, or `?settings=<page>` from the popup.
 */
export function useUrlRequest(
  { nav }: CallWorkspace,
  openSettings: (section: LiveSettingsSection) => void,
) {
  const { schedule, open } = nav;
  const [params, setParams] = useSearchParams();
  const round = params.get("round");
  const settings = params.get("settings");
  useEffect(() => {
    if (!settings && (!round || schedule.status === "loading")) return;
    if (settings)
      openSettings(
        LiveSettingsSectionSchema.catch("questions").parse(settings),
      );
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
    openSettings,
    schedule.status,
    schedule.entries,
    open,
    setParams,
  ]);
}
