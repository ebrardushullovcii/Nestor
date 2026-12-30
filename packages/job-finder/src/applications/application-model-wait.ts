import {
  withModelRequestWait,
  type ModelRequestWait,
} from "@nestor/ai-providers";
import type { ApplicationStore } from "@nestor/db/applications";

export function createApplicationModelWait({
  applications,
}: {
  applications: ApplicationStore;
}) {
  /**
   * Shows what Apply's AI request is waiting on while it fills in a form,
   * and nothing once the model answers, the run ends or it is stopped.
   */
  const observeModelWait = async <T>(
    row: { id: number; attempt: number },
    work: () => Promise<T>,
  ): Promise<T> => {
    let ended = false;
    const report = (wait: ModelRequestWait | null) => {
      try {
        applications.setModelWait(row.id, row.attempt, wait);
      } catch {
        // A status line cannot change the run.
      }
    };
    try {
      return await withModelRequestWait((wait) => {
        if (!ended) report(wait);
      }, work);
    } finally {
      ended = true;
      report(null);
    }
  };
  return { observeModelWait };
}
