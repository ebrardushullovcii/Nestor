import { openRecordLabel } from "../shared/tools/assistant-context-capture";
import { type TriageStage } from "@nestor/contracts";
import { useRef } from "react";
import { useAssistantListView } from "../lists/use-assistant-list-view";
import { useAssistantContextSource } from "../shared/tools/assistant-provider";
import { savedJobHref } from "../shared/navigation/job-finder-route-hrefs";
import { useEffectWhileKeptRouteShown } from "../shared/layout/kept-route-visibility";
import type {
  useFindFloor,
  useFindPreferences,
  useSourceView,
} from "./results/use-find-preferences";
import type { useFindResults } from "./results/use-find-results";
import type { useFindRoute } from "./use-find-route";
import { TABS } from "./use-find-route";
import type { useFindSelection } from "./results/use-find-selection";
import type { useFindViewport } from "./results/use-find-viewport";

export function describeFindError(error: unknown): string {
  return error instanceof Error
    ? error.message.replace(
        /^Error invoking remote method '[^']+': (Error: )?/u,
        "",
      )
    : "Something went wrong.";
}
export function useAssistantFindView(input: {
  route: ReturnType<typeof useFindRoute>;
  preferences: ReturnType<typeof useFindPreferences>;
  scope: ReturnType<typeof useSourceView>;
  fit: ReturnType<typeof useFindFloor>;
  selection: ReturnType<typeof useFindSelection>;
}) {
  const { searchParams, navigationKey } = input.route;
  const {
    setStage,
    setReview,
    sortByStage,
    setSortByStage,
    setNormalText,
    clearDates,
  } = input.preferences;
  const { scoped, stage, review, dateFiltered, text } = input.scope;
  const { floor, chooseFloor } = input.fit;
  const { setSelection } = input.selection;

  useAssistantListView(scoped ? null : searchParams.get("jobs"), {
    requestId: navigationKey,
    setSelection,
    current: { stage, text, minFit: floor, sort: sortByStage[stage] },
    applyView(view) {
      const nextStage = view.stage ?? stage;
      if (!TABS.includes(nextStage as TriageStage)) return false;
      const targetStage = nextStage as TriageStage;
      const changed =
        dateFiltered ||
        Boolean(review) ||
        targetStage !== stage ||
        (view.text !== undefined && view.text !== text) ||
        (view.minFit !== undefined && view.minFit !== floor);
      setReview(undefined);
      clearDates();
      setStage(targetStage);
      if (view.text !== undefined) setNormalText(view.text);
      if (view.minFit !== undefined) chooseFloor(view.minFit);
      if (view.sort)
        setSortByStage((current) => ({
          ...current,
          [targetStage]: view.sort!,
        }));
      return changed;
    },
  });
}

export function useLinkedFindJob(input: {
  route: ReturnType<typeof useFindRoute>;
  preferences: ReturnType<typeof useFindPreferences>;
  fit: ReturnType<typeof useFindFloor>;
  selection: ReturnType<typeof useFindSelection>;
  viewport: ReturnType<typeof useFindViewport>;
}) {
  const { navigate, showToast, navigationKey } = input.route;
  const { setStage, setReview, setNormalText, setCompanyFilter, clearDates } =
    input.preferences;
  const { setFloorChoice, normalFloor } = input.fit;
  const { setActiveId, setSheetOpen, linkedJob, setLinkedRow } =
    input.selection;
  const { personPicked } = input.viewport;

  // `?job=<id>` opens that job in its tab, so a link or the Assistant can
  // point at one job. Track each navigation key once so hiding and returning
  // to the same history entry never overrides a row picked since arrival,
  // while a fresh link to the same URL still applies. Every kept-alive filter
  // that could hide it (search text, review, dates and Latest search, an
  // employer, a fit floor above its score) is cleared on arrival.
  const handledLinkedJobKey = useRef<string | null>(null);
  const linkFloorRef = useRef(normalFloor);
  linkFloorRef.current = normalFloor;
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
        if (job.stage === "applied" || job.stage === "resume") {
          void navigate(savedJobHref(job.id, job.stage), { replace: true });
          return;
        }
        personPicked.current = true;
        setLinkedRow({ id: job.id, stage: job.stage });
        setReview(undefined);
        clearDates();
        setCompanyFilter(null);
        const linkFloor = linkFloorRef.current;
        if (
          job.stage === "found" &&
          linkFloor !== null &&
          (job.fitScore === null || job.fitScore < linkFloor)
        )
          setFloorChoice({ fitFloor: null, floorTouched: true });
        setActiveId(job.id);
        setSheetOpen(true);
        setStage(job.stage);
        setNormalText("");
      })
      .catch((error: unknown) => {
        if (live) {
          settled = true;
          showToast({ title: describeFindError(error), tone: "warning" });
        }
      });
    return () => {
      live = false;
      if (!settled && handledLinkedJobKey.current === requestKey) {
        handledLinkedJobKey.current = null;
      }
    };
  }, [linkedJob, navigationKey, clearDates, navigate, showToast]);
}

export function useAssistantFindContext(input: {
  scope: ReturnType<typeof useSourceView>;
  selection: ReturnType<typeof useFindSelection>;
  results: ReturnType<typeof useFindResults>;
}) {
  const { stage } = input.scope;
  const { selection, activeId } = input.selection;
  const { filter, list } = input.results;

  const latest = useRef({ list, selection, activeId, filter, stage });
  latest.current = { list, selection, activeId, filter, stage };
  useAssistantContextSource("find-jobs", () => {
    const { list, selection, activeId, filter } = latest.current;
    const open = list.rows.find((row) => row.id === activeId);
    return {
      screen: "discovery",
      focus:
        activeId === null
          ? null
          : {
              kind: "job",
              id: String(activeId),
              label: openRecordLabel(open),
            },
      list: {
        listKind: "jobs",
        selectedIds: selection.all ? [] : [...selection.ids].map(String),
        displayedIds: list.rows.map((row) => String(row.id)),
        filteredIds: [],
        totalFilteredCount: list.total,
        filterSummary: JSON.stringify({
          ...filter,
          allSelected: selection.all,
          except: selection.all ? [...selection.ids] : [],
        }),
        campaignId: null,
      },
    };
  });
  return { latest };
}
