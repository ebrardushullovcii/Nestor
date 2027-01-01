import { useEffect, useState } from "react";
import type { ResumeBaseProfile } from "../../changes/diff/resume-diff-types";

export function useResumeBaseProfile() {
  const [baseProfile, setBaseProfile] = useState<ResumeBaseProfile | null>(
    null,
  );
  useEffect(() => {
    let active = true;
    const jobsBridge = (
      window.nestor as Partial<typeof window.nestor> | undefined
    )?.jobs;
    if (!jobsBridge?.run) return undefined;
    void Promise.resolve(jobsBridge.run("get_profile", {}))
      .then((loaded) => {
        if (
          active &&
          loaded &&
          typeof loaded === "object" &&
          ("fields" in loaded || "experiences" in loaded)
        ) {
          setBaseProfile(loaded);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  return baseProfile;
}
