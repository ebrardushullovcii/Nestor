import { JobChangeSchema, changesApplicationStatus } from "@nestor/contracts";
import {
  createApplicationStore,
  type ApplicationStore,
} from "@nestor/db/applications";
import { BrowserWindow } from "electron";

import { getJobStore } from "../../job-store";
import type { EmbeddedBrowser } from "../../browser/embedded-browser";
import { createSourceHandoffs } from "../discovery/source-handoffs";

const stores = new WeakMap<ReturnType<typeof getJobStore>, ApplicationStore>();
const sourceHandoffs = new WeakMap<
  ReturnType<typeof getJobStore>,
  ReturnType<typeof createSourceHandoffs>
>();

/** Discovery and open_need share ownership even when either starts first. */
export function getSourceHandoffs(browser: EmbeddedBrowser) {
  const jobs = getJobStore();
  let handoffs = sourceHandoffs.get(jobs);
  if (!handoffs) {
    const applications = getApplicationStore();
    handoffs = createSourceHandoffs({
      browser,
      task: (id) => applications.needsYou.details(id)?.task ?? null,
    });
    const { reconcile } = handoffs;
    jobs.onChange(({ cause }) => {
      if (cause === "application" || cause === "sites") reconcile();
    });
    sourceHandoffs.set(jobs, handoffs);
  }
  return handoffs;
}

export function getApplicationStore(): ApplicationStore {
  const jobs = getJobStore();
  let applications = stores.get(jobs);
  if (!applications) {
    applications = createApplicationStore(jobs);
    stores.set(jobs, applications);
    jobs.onChange((change) => {
      // An open application pane reads again on everything that can change
      // where an application stands (the one policy every such screen
      // uses): a resume that failed to write, an archive, a job moved out
      // of Shortlisted. Without it the pane kept the status it opened with.
      if (
        !changesApplicationStatus(change) &&
        !change.stages.some(
          (stage) => stage === "resume" || stage === "applied",
        )
      )
        return;
      // Checked here, since the preload passes it through.
      const checked = JobChangeSchema.safeParse(change);
      if (!checked.success) return;
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.webContents.isDestroyed()) {
          window.webContents.send(
            "job-finder:applications-changed",
            checked.data,
          );
        }
      }
    });
  }
  return applications;
}
