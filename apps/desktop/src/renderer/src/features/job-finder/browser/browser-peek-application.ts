import { useEffect, useRef, useState } from "react";
import type { DesktopBrowserState } from "@nestor/contracts";
import {
  applicationOutcome,
  checking,
  unavailable,
  type ApplicationNotice as Notice,
} from "../application-detail/handoff/application-outcome";
import { describeFailure } from "../shared/notices/describe-failure";

type Check = {
  tabId: string;
  taskId: number;
  applicationId: number;
  title: string;
  jobId?: number;
  failure?: Notice;
};

/** Apply takes the tab back before it finishes. Keep the original binding
 * across that gap, but never carry it over to a replacement handoff. */
export function useBrowserApplicationCheck(state: DesktopBrowserState) {
  const [checks, setChecks] = useState<Check[]>([]);
  const { activeTabId, attention, tabs } = state;
  const handoff = attention?.handoff;
  const bound = !!handoff;
  const pending = useRef(new Map<string, Check>());
  const active = checks.find((item) => item.tabId === activeTabId);
  const replaced =
    !!active &&
    !!attention &&
    (handoff?.source ||
      handoff?.id !== active.taskId ||
      handoff.applicationId !== active.applicationId);
  const check = replaced ? undefined : active;

  useEffect(() => {
    const removed = checks.filter(
      (item) =>
        (replaced && item === active) ||
        !tabs.some((tab) => tab.id === item.tabId),
    );
    if (!removed.length) return;
    for (const item of removed) pending.current.delete(item.tabId);
    setChecks((items) => items.filter((item) => !removed.includes(item)));
  }, [active, checks, replaced, tabs]);

  const result = useApplicationCheckOutcome(check, bound, state.presentation);

  async function start(resume: () => Promise<boolean>) {
    if (!activeTabId || !attention || !handoff?.applicationId || handoff.source)
      return;
    const { applicationId, id: taskId } = handoff;
    const request: Check = {
      tabId: activeTabId,
      applicationId,
      taskId,
      title: attention.title,
    };
    pending.current.set(activeTabId, request);
    setChecks((items) => [
      ...items.filter((item) => item.tabId !== activeTabId),
      request,
    ]);
    const finish = (update: Pick<Check, "failure" | "jobId">) =>
      setChecks((items) =>
        items.map((item) => (item === request ? { ...item, ...update } : item)),
      );
    try {
      const tasks = window.nestor.needsYou;
      const need = await tasks.run("get_need", { id: taskId });
      if (pending.current.get(activeTabId) !== request) return;
      const row = need?.applications.find((app) => app.id === applicationId);
      if (!row) {
        finish({
          failure: {
            text: "This step is no longer waiting. Check Applications.",
          },
        });
        return;
      }
      if (state.automationPaused && !(await resume())) {
        finish({
          failure: { text: "Nestor couldn’t resume. Try again.", retry: true },
        });
        return;
      }
      if (pending.current.get(activeTabId) !== request) return;
      // check_need reports whether the task closed, not what Apply did.
      await tasks.run("check_need", { id: taskId });
      finish({ jobId: row.jobId });
    } catch (error) {
      finish({
        failure: {
          retry: true,
          text: describeFailure(error, {
            unknownSentence: "Couldn’t check right now. Try again.",
          }).userMessage,
        },
      });
    } finally {
      if (pending.current.get(activeTabId) === request)
        pending.current.delete(activeTabId);
    }
  }

  const notice =
    check?.failure ??
    (result && result.check === check ? result.notice : checking);
  return {
    start,
    current: check ? { ...check, ...notice } : null,
    dismiss: () => setChecks((items) => items.filter((item) => item !== check)),
  };
}

function useApplicationCheckOutcome(
  check: Check | undefined,
  bound: boolean,
  presentation: DesktopBrowserState["presentation"],
) {
  const [result, setResult] = useState<{ check: Check; notice: Notice }>();
  useEffect(() => {
    setResult(undefined);
    if (!check?.jobId || presentation === "minimized") return;
    const { jobId, applicationId, taskId } = check;
    let latest = 0;
    const refresh = async () => {
      const read = ++latest;
      let notice = unavailable;
      try {
        const rows = await window.nestor.jobFinder.applicationsForJobs({
          jobIds: [jobId],
        });
        const row = rows.find(
          (item) => item.id === applicationId && item.jobId === jobId,
        );
        if (row) notice = applicationOutcome(row);
        if (row?.status.lane === "needs_you" && read === latest) {
          const need = await window.nestor.needsYou.run("get_need", {
            id: taskId,
          });
          if (need?.applications.some((item) => item.id === applicationId)) {
            if (need.checkPending) notice = checking;
            else if (bound)
              notice = {
                text: "Finish the step on this page, then check again.",
                retry: true,
              };
          } else if (read === latest) {
            // The browser step was completed. Any new question belongs to
            // this exact application, even when the employer has other jobs.
            const open = await window.nestor.needsYou.run("application_needs", {
              id: applicationId,
            });
            const next = open.find(
              (item) => item.id !== taskId && !item.parkedAt,
            );
            if (next) {
              notice = {
                text:
                  next.kind === "question"
                    ? "Your answer is needed to continue."
                    : "Another step is waiting in Needs you.",
                next: {
                  id: next.id,
                  action:
                    next.kind !== "question"
                      ? "View next step"
                      : next.input === "file"
                        ? "View file request"
                        : "Answer question",
                },
              };
            }
          }
        }
      } catch {
        notice = unavailable;
      }
      if (read === latest) setResult({ check, notice });
    };
    const unsubscribe = window.nestor.jobFinder.onApplicationsChange(
      ({ ids }) => {
        if (ids === null || ids.includes(jobId)) void refresh();
      },
    );
    void refresh();
    return () => {
      latest++;
      unsubscribe();
    };
  }, [check, bound, presentation]);

  return result;
}
