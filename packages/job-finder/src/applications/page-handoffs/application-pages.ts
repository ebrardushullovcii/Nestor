import { applicationIdentity } from "../application-identity";
import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import type { ApplicationRow } from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import type { ApplicationServiceDeps } from "../admission/application-service-deps";

export function createApplicationPages({
  applications,
  waiting,
  browser,
  deps,
  watchClosely,
  onError,
}: {
  applications: ApplicationStore;
  waiting: Map<number, number>;
  browser: BrowserSessionRuntime;
  deps: ApplicationServiceDeps;
  watchClosely: (
    id: number,
  ) => Map<number, { next: number; closeUntil: number }>;
  onError: (error: unknown) => void;
}) {
  function current(row: ApplicationRow): boolean {
    const next = applications.getApplication(row.id);
    return (
      !!next &&
      next.attempt === row.attempt &&
      !["stopped", "failed", "closed", "submitted", "uncertain"].includes(
        next.state,
      )
    );
  }

  async function closePage(id: number, attempt: number): Promise<void> {
    waiting.delete(id);
    await browser.releaseApplicationPageBinding?.(
      "target_site",
      applicationIdentity(id, attempt).resultId,
    );
  }

  /**
   * Release the current attempt's binding and any live earlier attempt's
   * binding for this application (e.g. when a later attempt failed before
   * transferring the tab and the application is now stopped or submitted).
   */
  async function closeAllPages(id: number, maxAttempt: number): Promise<void> {
    await closePage(id, maxAttempt);
    if (maxAttempt <= 1 || !browser.hasApplicationPageBinding) return;
    for (let attempt = maxAttempt - 1; attempt >= 1; attempt -= 1) {
      const key = applicationIdentity(id, attempt).resultId;
      const live = await browser
        .hasApplicationPageBinding("target_site", key)
        .catch(() => false);
      if (live) {
        await browser
          .releaseApplicationPageBinding?.("target_site", key)
          .catch(() => undefined);
      }
    }
  }

  /**
   * Locate the live retained attempt binding for this application that has not
   * been superseded by newer non-failed work (e.g. when a later attempt failed
   * or crashed before transferring ownership of the retained tab).
   */
  async function findLiveRetainedAttempt(
    row: Pick<ApplicationRow, "id" | "attempt">,
    work: ReturnType<ApplicationStore["getWork"]>,
    maxAttempt = row.attempt,
  ): Promise<number | null> {
    if (maxAttempt < 1 || !browser.hasApplicationPageBinding) return null;
    for (let attempt = maxAttempt; attempt >= 1; attempt -= 1) {
      const live = await browser
        .hasApplicationPageBinding(
          "target_site",
          applicationIdentity(row.id, attempt).resultId,
        )
        .catch(() => false);
      if (!live) continue;
      const superseded =
        work !== null &&
        work.attempt > attempt &&
        !["failed", "unsupported"].includes(work.execution.state);
      return superseded ? null : attempt;
    }
    return null;
  }

  async function leaveForPerson(
    row: ApplicationRow,
    reason?: string,
  ): Promise<void> {
    if (!current(row)) return;
    applications.finishPreparation({
      id: row.id,
      attempt: row.attempt,
      state: "ready",
      ...(reason ? { error: reason } : {}),
    });
    if (reason || applications.getApplication(row.id)?.state === "submitting")
      applications.submissionRefused(
        row.id,
        row.attempt,
        reason ?? "The form is ready — review it and press Send.",
      );
    const state = applications.getApplication(row.id)?.state;
    // An open file item kept it in Needs you; the person's page stays watched.
    if (state === "needs_you") waiting.set(row.id, row.attempt);
    if (state !== "ready") return;
    const handoff = await browser.handApplicationPageToPerson?.(
      "target_site",
      applicationIdentity(row.id, row.attempt).resultId,
    );
    if (handoff && !handoff.ok) {
      applications.submissionRefused(row.id, row.attempt, handoff.error);
      return;
    }
    waiting.set(row.id, row.attempt);
  }

  async function showAccessPage(row: ApplicationRow): Promise<void> {
    const key = applicationIdentity(row.id, row.attempt).resultId;
    try {
      // Show the retained challenge itself. A missing page stays available
      // through Needs you's Open action; this never restores or navigates it.
      const shown = await browser.focusRetainedApplicationPage?.(
        "target_site",
        key,
      );
      if (!shown || !current(row)) return;
      const handoff = await browser.handApplicationPageToPerson?.(
        "target_site",
        key,
      );
      if (!current(row)) return;
      if (handoff && !handoff.ok) {
        applications.submissionRefused(row.id, row.attempt, handoff.error);
        return;
      }
      const task = applications.needsYou
        .accessForApplication(row.id)
        .find((item) => !item.blockedUrl);
      if (task)
        deps.presentAccessPage?.({ application: row, pageKey: key, task });
      watchClosely(row.id);
    } catch (error) {
      onError(error);
    }
  }

  function continueAccess(row: ApplicationRow) {
    if (row.state !== "needs_you") return;
    if (
      !applications.needsYou
        .accessForApplication(row.id)
        .some((task) => !task.blockedUrl)
    )
      return;
    watchClosely(row.id);
    applications.retryAccessForPerson(row.id, row.attempt);
  }
  return {
    current,
    closePage,
    closeAllPages,
    findLiveRetainedAttempt,
    leaveForPerson,
    showAccessPage,
    continueAccess,
  };
}
