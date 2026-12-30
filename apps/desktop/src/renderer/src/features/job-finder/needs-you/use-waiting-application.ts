import type { ApplicationDetails } from "@nestor/contracts";
import { useEffect, useState } from "react";

/**
 * The one application an item waits on, as Apply recorded it: what went on
 * the form and whether it was sent. Undefined while it loads, null when it
 * cannot be read (the line then says so rather than guessing).
 */
export function useWaitingApplication(
  application: { id: number; state: string } | null,
) {
  const [record, setRecord] = useState<ApplicationDetails | null | undefined>(
    undefined,
  );
  const id = application?.id ?? null;
  const state = application?.state ?? null;
  useEffect(() => {
    setRecord(undefined);
    if (id === null) return;
    let live = true;
    void Promise.resolve()
      .then(() => window.nestor.jobFinder.getApplicationDetails({ id }))
      .then((value) => {
        if (live) setRecord(value);
      })
      .catch(() => {
        if (live) setRecord(null);
      });
    return () => {
      live = false;
    };
  }, [id, state]);
  return record;
}
