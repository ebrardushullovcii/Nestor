import type { useToast } from "@renderer/components/ui/toast";
import type { ApplicationLaneStatus } from "@nestor/contracts";
import { useCallback, useEffect, useRef } from "react";
import { plural } from "../../lists";
import { applyFailureLine } from "../../shared/notices/apply-failure";
import { aiAccessStep } from "../../shared/notices/ai-access-wait";

export function useShortlistApplyNotices({
  dismissToast,
  showToast,
}: {
  dismissToast: ReturnType<typeof useToast>["dismissToast"];
  showToast: ReturnType<typeof useToast>["showToast"];
}) {
  // Jobs this screen just sent to Apply: if Apply fails one before it is
  // sent, the "Applying to…" toast is replaced by the failure, naming the
  // job, wherever the person is in the app.
  const applyWatch = useRef(new Set<number>());
  // What the Apply toast says now. A toast left under a newer one keeps its
  // time and shows again, so "Applying to…" or "will retry automatically"
  // must leave once it is no longer true (offline, Stop, picked up again).
  const applyNotice = useRef<"applying" | "offline" | "ai_access" | null>(null);
  // Jobs announced as waiting for AI access, watched until the wait ends.
  const announcedPause = useRef(new Set<number>());
  const showOfflineWait = useCallback(() => {
    const waiting = [...applyWatch.current].filter(
      (id) => !announcedPause.current.has(id),
    ).length;
    if (!waiting) {
      applyNotice.current = null;
      dismissToast("shortlisted-apply");
      return;
    }
    applyNotice.current = "offline";
    showToast({
      id: "shortlisted-apply",
      title: `${plural(waiting, "application")} waiting for a connection`,
      description: "Apply continues when you reconnect.",
      tone: "warning",
    });
  }, [dismissToast, showToast]);
  useEffect(() => {
    const offline = () => {
      if (applyNotice.current === "applying") showOfflineWait();
    };
    const online = () => {
      if (applyNotice.current !== "offline") return;
      applyNotice.current = null;
      dismissToast("shortlisted-apply");
    };
    window.addEventListener("offline", offline);
    window.addEventListener("online", online);
    return () => {
      window.removeEventListener("offline", offline);
      window.removeEventListener("online", online);
      if (applyNotice.current === "offline") dismissToast("shortlisted-apply");
    };
  }, [dismissToast, showOfflineWait]);
  useEffect(() => {
    // Absent where only resumes are bridged (some screen tests).
    const jobFinder = (window.nestor as Partial<typeof window.nestor>)
      .jobFinder;
    if (!jobFinder) return undefined;
    return jobFinder.onApplicationsChange((change) => {
      const watched = [...applyWatch.current].filter(
        (id) => change.ids === null || change.ids.includes(id),
      );
      if (watched.length === 0) return;
      const requests = [];
      // The read bridge takes at most 200 ids. A filtered Apply spans pages.
      for (let start = 0; start < watched.length; start += 200)
        requests.push(
          jobFinder.applicationsForJobs({
            jobIds: watched.slice(start, start + 200),
          }),
        );
      void Promise.all(requests)
        .then((pages) => pages.flat())
        .then((rows) => {
          const announced = announcedPause.current;
          const before = applyWatch.current.size;
          let waitEnded = false;
          for (const row of rows) {
            const { lane, reason } = row.status;
            const waiting = aiAccessStep(reason) !== null;
            if (waiting && announced.has(row.jobId)) continue;
            if (announced.delete(row.jobId)) waitEnded = true;
            // Still Apply's to pick up or carry on: waiting for its turn, its
            // resume or AI access, or being filled in.
            const resumable = applicationCanResume(lane, reason);
            if (!resumable) applyWatch.current.delete(row.jobId);
          }
          // A lost reply after Send needs a check, never an automatic retry.
          // Retire the old notice as soon as work leaves the resumable queue.
          if (before !== applyWatch.current.size) {
            if (applyNotice.current === "offline") showOfflineWait();
            else if (
              applyNotice.current === "applying" &&
              !applyWatch.current.size
            ) {
              applyNotice.current = null;
              dismissToast("shortlisted-apply");
            }
          }
          // Stopped, or picked up again: "Apply will retry automatically"
          // no longer holds, and must not show again from under a newer
          // toast ("Stop requested.").
          if (waitEnded && applyNotice.current === "ai_access") {
            applyNotice.current = null;
            dismissToast("shortlisted-apply");
          }
          const news = rows.filter((row) => !announced.has(row.jobId));
          const paused = news.filter(
            (row) => aiAccessStep(row.status.reason) !== null,
          );
          const couldNotApply = news.filter(
            ({ status }) =>
              status.reason === "failed" ||
              status.reason === "checked_not_sent",
          );
          const failed = [...paused, ...couldNotApply];
          const first = couldNotApply[0];
          if (!failed.length) return;
          if (paused.length) {
            for (const row of paused) announced.add(row.jobId);
            applyNotice.current = "ai_access";
            showToast({
              id: "shortlisted-apply",
              title: `${plural(paused.length, "application")} waiting for AI access`,
              description:
                paused.length === failed.length
                  ? "Apply will retry automatically. Open Applications to check access or stop Apply."
                  : `Apply will retry these automatically. Review ${plural(failed.length - paused.length, "other failure")} in Applications.`,
              tone: "warning",
            });
            return;
          }
          if (!first) return;
          applyNotice.current = null;
          showToast({
            id: "shortlisted-apply",
            title:
              failed.length === 1
                ? `Couldn’t apply to ${first.title}${first.company ? ` at ${first.company}` : ""}`
                : `Couldn’t apply to ${plural(failed.length, "job")}`,
            description:
              failed.length === 1
                ? `${applyFailureLine(first.error)} It’s marked in Shortlisted, with Try again.`
                : "Nothing was sent. They’re marked in Shortlisted, with Try again.",
            tone: "warning",
            duration: 15_000,
          });
        })
        .catch(() => undefined);
    });
  }, [dismissToast, showOfflineWait, showToast]);

  return { applyWatch, applyNotice };
}

function applicationCanResume(
  lane: ApplicationLaneStatus["lane"],
  reason: ApplicationLaneStatus["reason"],
) {
  return (
    lane === "working" &&
    reason !== "sending" &&
    reason !== "checking_send" &&
    reason !== "email_code"
  );
}
