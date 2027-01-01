import type { DesktopBrowserAttention } from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import type { ApplicationServiceDeps } from "@nestor/job-finder/applications";
import type { EmbeddedBrowser } from "../../browser/embedded-browser";

/** Show the step on the retained form. A lost form gets a separate tab for
 * this task, never another application's tab at the same address. */
export function createApplicationHandoffs(
  browser: Pick<
    EmbeddedBrowser,
    | "retainedApplicationTab"
    | "setApplicationHandoff"
    | "claimApplicationHandoff"
    | "reopenParkedTab"
    | "closeParkedTab"
  >,
  store: Pick<ApplicationStore, "getApplication"> & {
    needsYou: Pick<ApplicationStore["needsYou"], "accessForApplication">;
  },
) {
  const tabs = new Map<
    string,
    {
      id: number;
      attempt: number;
      taskId: number;
      reopened: boolean;
    }
  >();
  function reconcile() {
    for (const [tabId, held] of tabs) {
      const row = store.getApplication(held.id);
      if (
        row &&
        ((row.attempt === held.attempt && row.state === "needs_you") ||
          (held.reopened &&
            (row.state === "queued" || row.state === "running"))) &&
        store.needsYou
          .accessForApplication(held.id)
          .some((task) => task.id === held.taskId)
      )
        continue;
      tabs.delete(tabId);
      if (held.reopened) browser.closeParkedTab(tabId);
      else browser.setApplicationHandoff(tabId, null);
    }
  }
  const present: NonNullable<ApplicationServiceDeps["presentAccessPage"]> = ({
    application,
    pageKey,
    task,
    reopenUrl,
  }) => {
    const attention: DesktopBrowserAttention = {
      kind: task.kind === "sign_in" ? "sign_in" : "challenge",
      handoff: { id: task.id, source: false, applicationId: application.id },
      title: [application.title, application.company]
        .filter(Boolean)
        .join(" · "),
      detail: task.prompt,
    };
    const tabId = reopenUrl
      ? browser.reopenParkedTab(
          reopenUrl,
          `application-handoff-${task.id}-${application.id}`,
          attention,
        )
      : browser.retainedApplicationTab(pageKey);
    if (!tabId) return;
    if (!reopenUrl) browser.setApplicationHandoff(tabId, attention);
    tabs.set(tabId, {
      id: application.id,
      attempt: application.attempt,
      taskId: task.id,
      reopened: !!reopenUrl,
    });
    reconcile();
  };
  const claimReopened: NonNullable<
    ApplicationServiceDeps["claimReopenedAccessPage"]
  > = async (application, taskId, owner) => {
    for (const [tabId, held] of tabs) {
      if (
        !held.reopened ||
        held.id !== application.id ||
        held.taskId !== taskId
      )
        continue;
      const live = store.getApplication(application.id);
      if (
        live?.state !== "running" ||
        live.attempt !== application.attempt ||
        !store.needsYou
          .accessForApplication(application.id)
          .some((task) => task.id === taskId)
      )
        return false;
      const claimed = await browser.claimApplicationHandoff(
        tabId,
        taskId,
        owner,
      );
      if (tabs.get(tabId) === held) tabs.delete(tabId);
      return claimed;
    }
    return false;
  };
  return { present, reconcile, claimReopened };
}
