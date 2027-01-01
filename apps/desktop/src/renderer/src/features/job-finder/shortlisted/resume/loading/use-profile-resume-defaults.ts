import { writesResumesOnShortlist, type ResumeLevel } from "@nestor/contracts";
import { useState } from "react";
import { useEffectWhileKeptRouteShown } from "../../../shared/layout/kept-route-visibility";

/** Until a job has its own level, show the preference the writer will use.
 * Both Apply and rewrite_resume resolve it again in the service. */
export function useProfileResumeDefaults(enabled: boolean) {
  const [defaults, setDefaults] = useState<{
    level: ResumeLevel | null;
    writeOnShortlist: boolean | null;
  }>({ level: null, writeOnShortlist: null });
  useEffectWhileKeptRouteShown(() => {
    if (!enabled) return;
    let revision = 0;
    const refresh = async () => {
      const read = ++revision;
      try {
        const [settings, goals] = await Promise.all([
          window.nestor.jobs.run("get_settings", {}),
          window.nestor.jobs.run("get_profile_goals", {}),
        ]);
        if (read !== revision) return;
        const level: ResumeLevel | null =
          settings?.resumeApplicationMode === "original_resume"
            ? "original"
            : goals?.tailoringMode === "conservative"
              ? "light"
              : goals?.tailoringMode === "aggressive"
                ? "aggressive"
                : goals?.tailoringMode === "balanced"
                  ? "tailored"
                  : null;
        setDefaults({
          level,
          writeOnShortlist: settings
            ? writesResumesOnShortlist(settings)
            : null,
        });
      } catch {
        if (read === revision)
          setDefaults({ level: null, writeOnShortlist: null });
      }
    };
    void refresh();
    const off = window.nestor.jobs.onChange(({ cause }) => {
      if (cause === "settings" || cause === "profile") void refresh();
    });
    return () => {
      revision++;
      off();
    };
  }, [enabled]);
  return defaults;
}
