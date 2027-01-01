import { type JobRow } from "@nestor/contracts";
import { useEffect, useRef } from "react";
import type { useSourceView } from "../results/use-find-preferences";
import type { useFindResults } from "../results/use-find-results";
import type { useFindScreenWidth } from "../use-find-screen-width";
import type { useFindSelection } from "../results/use-find-selection";
import type { useFindViewport } from "../results/use-find-viewport";

export function useAutoOpenedJob(input: {
  scope: ReturnType<typeof useSourceView>;
  selection: ReturnType<typeof useFindSelection>;
  width: ReturnType<typeof useFindScreenWidth>;
  results: ReturnType<typeof useFindResults>;
  viewport: ReturnType<typeof useFindViewport>;
}) {
  const { review } = input.scope;
  const { activeId, setActiveId, openFirst, setOpenFirst } = input.selection;
  const { screen } = input.width;
  const { list } = input.results;
  const { autoOpenedId, personPicked, listAtTop, previousReview } =
    input.viewport;

  // Commit the first rows with their active job. Waiting for a passive
  // effect painted “Pick a job” and only requested details on a second
  // commit. A review change can still be showing the outgoing rows.
  if (openFirst && !list.loading) {
    setOpenFirst(false);
    const first = list.rows[0]?.id ?? null;
    autoOpenedId.current = first;
    personPicked.current = false;
    if (first !== activeId) setActiveId(first);
  } else if (openFirst && list.holdExpired && activeId !== null) {
    // A slow read lets the held rows go: the open job goes with them.
    setActiveId(null);
  } else if (
    activeId === null &&
    !list.loading &&
    previousReview.current === review &&
    list.rows[0]
  ) {
    autoOpenedId.current = list.rows[0].id;
    personPicked.current = false;
    setActiveId(list.rows[0].id);
  } else if (shouldFollowFirstJob(input)) {
    const first = list.rows[0]!;
    autoOpenedId.current = first.id;
    setActiveId(first.id);
  }
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;
  // A press or key on a row or in the details means the person is working
  // with the open job: it no longer follows the list's first row.
  useEffect(() => {
    const root = screen.current;
    if (!root) return undefined;
    const onPersonInput = (event: Event) => {
      const target = event.target;
      if (
        target instanceof Element &&
        target.closest("[data-list-row-id], [data-detail-sheet-panel]")
      )
        personPicked.current = true;
    };
    const onScroll = (event: Event) => {
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        target.hasAttribute("data-list-scroll-region")
      )
        listAtTop.current = target.scrollTop < 8;
    };
    root.addEventListener("pointerdown", onPersonInput, true);
    root.addEventListener("keydown", onPersonInput, true);
    root.addEventListener("scroll", onScroll, true);
    return () => {
      root.removeEventListener("pointerdown", onPersonInput, true);
      root.removeEventListener("keydown", onPersonInput, true);
      root.removeEventListener("scroll", onScroll, true);
    };
  }, []);
  return { activeIdRef };
}

export function useTrackMissingJob(input: {
  scope: ReturnType<typeof useSourceView>;
  selection: ReturnType<typeof useFindSelection>;
  results: ReturnType<typeof useFindResults>;
  viewport: ReturnType<typeof useFindViewport>;
}) {
  const { stage, review } = input.scope;
  const { activeId, setActiveId } = input.selection;
  const { list } = input.results;
  const { previousReview } = input.viewport;

  // When the open job leaves this tab from outside the screen (the Assistant
  // moved it, or another window did), the one after it opens, or nothing when
  // the tab is empty, as a move on this screen does. A linked job that isn't
  // among the loaded rows stays open.
  const shownRows = useRef<readonly JobRow[]>([]);
  const verifyingActiveId = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const activeCheckStateRef = useRef({ activeId, stage, rows: list.rows });
  activeCheckStateRef.current = { activeId, stage, rows: list.rows };
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      verifyingActiveId.current = null;
    };
  }, []);
  useEffect(() => {
    // The outgoing page can still be rendered when this effect runs. Let
    // the incoming page choose its own first row, even if no row was open.
    if (previousReview.current !== review) {
      previousReview.current = review;
      shownRows.current = [];
      verifyingActiveId.current = null;
      return;
    }
    const before = shownRows.current;
    // Rows held from the previous filter are not this list's: its first
    // rows choose their own open job (`openFirst`).
    shownRows.current = list.loading ? [] : list.rows;
    if (list.loading || activeId === null || before === list.rows) return;
    const at = before.findIndex((row) => row.id === activeId);
    if (at < 0 && !review) return;
    if (list.rows.some((row) => row.id === activeId)) {
      if (verifyingActiveId.current === activeId) {
        verifyingActiveId.current = null;
      }
      return;
    }
    const still = new Set(list.rows.map((row) => row.id));
    const next =
      before.slice(at + 1).find((row) => still.has(row.id)) ??
      list.rows[Math.min(at, list.rows.length - 1)];
    if (list.nextCursor === null && (review || list.rows.length === 0)) {
      verifyingActiveId.current = null;
      setActiveId(next?.id ?? null);
      return;
    }
    // When more rows exist past the loaded prefix (or a live Search/Fit
    // refresh re-sorted rows above the open job), verify the job actually
    // left this tab before replacing `activeId`.
    if (verifyingActiveId.current === activeId) return;
    const checkId = activeId;
    const checkStage = stage;
    const fallbackId = next?.id ?? null;
    verifyingActiveId.current = checkId;
    void window.nestor.jobs
      .run("get_job", { id: checkId })
      .then((job) => {
        if (verifyingActiveId.current === checkId) {
          verifyingActiveId.current = null;
        }
        if (!mountedRef.current) return;
        const current = activeCheckStateRef.current;
        if (current.activeId !== checkId || current.stage !== checkStage)
          return;
        if (job && job.stage === checkStage) return;
        if (current.rows.some((row) => row.id === checkId)) return;
        const nextRow =
          (fallbackId !== null
            ? current.rows.find((row) => row.id === fallbackId)
            : undefined) ??
          current.rows[Math.max(0, Math.min(at, current.rows.length - 1))];
        setActiveId((id) => (id === checkId ? (nextRow?.id ?? null) : id));
      })
      .catch(() => {
        if (verifyingActiveId.current === checkId) {
          verifyingActiveId.current = null;
        }
      });
  }, [activeId, list.loading, list.nextCursor, list.rows, review, stage]);
}

function shouldFollowFirstJob(input: Parameters<typeof useAutoOpenedJob>[0]) {
  const { review } = input.scope;
  const { list } = input.results;
  const { activeId, selection } = input.selection;
  const { visibility, autoOpenedId, personPicked, listAtTop, previousReview } =
    input.viewport;
  return (
    // The first job opened by itself (nobody picked it) stays the first
    // row while a search or fit check re-sorts the list under a list still
    // scrolled to its top. Otherwise the details showed a job that had
    // sunk out of view, with no highlighted row on screen.
    activeId !== null &&
    activeId === autoOpenedId.current &&
    !personPicked.current &&
    listAtTop.current &&
    !list.loading &&
    !list.stale &&
    previousReview.current === review &&
    selection.ids.size === 0 &&
    !selection.all &&
    list.rows[0] &&
    list.rows[0].id !== activeId &&
    !visibility.isHidden()
  );
}
