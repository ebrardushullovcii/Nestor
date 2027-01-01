import type { useToast } from "@renderer/components/ui/toast";
import type { ShortlistQueue } from "./list/use-shortlist-queue";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { describeError } from "./resume/notices/resume-command-error";
import { useAssistantListView } from "../lists/use-assistant-list-view";
import { savedJobHref } from "../shared/navigation/job-finder-route-hrefs";
import { useEffectWhileKeptRouteShown } from "../shared/layout/kept-route-visibility";

export function useShortlistRouteTargets(
  queue: ShortlistQueue,
  hasTargetedRoute: boolean,
  showToast: ReturnType<typeof useToast>["showToast"],
) {
  const { searchParams, navigationKey } = queue.route;
  const { text, setText, setCompanyFilter, setShortlistStatus } = queue.filters;
  const { list, setSelection, setLinkedRow } = queue.rows;
  const { setSheetOpen } = queue.layout;
  const { tab, tabs, setTab } = queue.stages;

  // Arriving with nothing to review while approved jobs wait opens Approved,
  // where the jobs are. A link, a tab or an Assistant view chooses for itself.
  const [arriving, setArriving] = useState(false);
  const choosesTab =
    hasTargetedRoute ||
    searchParams.has("jobId") ||
    searchParams.has("job") ||
    searchParams.has("jobs");
  useEffectWhileKeptRouteShown(() => {
    if (!choosesTab) setArriving(true);
  }, [choosesTab, navigationKey]);
  useEffect(() => {
    if (!arriving || list.loading) return;
    setArriving(false);
    if (
      tab === "shortlisted" &&
      text === "" &&
      list.counts.shortlisted === 0 &&
      list.counts.resume > 0
    )
      setTab("resume");
  }, [arriving, list.loading, list.counts, tab, text]);

  // A job asked for by link (`?jobId=`) stays open in its own tab.
  const linkedJob = Number(
    searchParams.get("jobId") ?? searchParams.get("job") ?? "",
  );
  const navigate = useNavigate();
  const handledLinkedJobKey = useRef<string | null>(null);
  useEffectWhileKeptRouteShown(() => {
    if (!Number.isSafeInteger(linkedJob) || linkedJob <= 0) return;
    const requestKey = `${navigationKey}:${linkedJob}`;
    if (handledLinkedJobKey.current === requestKey) return;
    handledLinkedJobKey.current = requestKey;
    let live = true;
    let settled = false;
    void window.nestor.jobs
      .run("get_job", { id: linkedJob })
      .then((job) => {
        if (!live) return;
        settled = true;
        if (!job) {
          showToast({
            title: "That saved job is no longer available.",
            tone: "warning",
          });
          return;
        }
        if (job.stage !== "shortlisted" && job.stage !== "resume") {
          void navigate(savedJobHref(job.id, job.stage), { replace: true });
          return;
        }
        setLinkedRow({ id: job.id, stage: job.stage });
        setShortlistStatus(undefined);
        // A kept-alive employer filter must never hide the linked job.
        setCompanyFilter(null);
        tabs[job.stage].setActiveId(job.id);
        setTab(job.stage);
        setText("");
        setSheetOpen(true);
      })
      .catch((error: unknown) => {
        if (live) {
          settled = true;
          showToast({ title: describeError(error), tone: "warning" });
        }
      });
    return () => {
      live = false;
      if (!settled && handledLinkedJobKey.current === requestKey) {
        handledLinkedJobKey.current = null;
      }
    };
  }, [linkedJob, navigationKey, navigate, setSheetOpen, showToast]);

  useAssistantListView(searchParams.get("jobs"), {
    requestId: navigationKey,
    setSelection,
    current: { stage: tab, text },
    applyView(view) {
      const nextTab = view.stage ?? tab;
      if (nextTab !== "shortlisted" && nextTab !== "resume") return false;
      const changed =
        nextTab !== tab || (view.text !== undefined && view.text !== text);
      setTab(nextTab);
      setShortlistStatus(undefined);
      if (view.text !== undefined) setText(view.text);
      return changed;
    },
  });

  return { navigate };
}
