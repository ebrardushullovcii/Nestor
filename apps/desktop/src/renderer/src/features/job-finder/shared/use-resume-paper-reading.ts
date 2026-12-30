import {
  useCallback,
  useLayoutEffect,
  useState,
  type KeyboardEvent,
} from "react";
import type { MeasuredPaper } from "./resume-preview-frames";
import type { useDesk } from "./resume-zoom";
import { DESK_PADDING, PAGE_HEIGHT, stepZoom } from "./resume-zoom";

const READING_KEYS = new Set([
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "PageUp",
  "PageDown",
  "Home",
  "End",
  " ",
]);

const DIM_PAPER_KEY = "nestor.resume-preview.dim-paper";

function readDimPaper(): boolean {
  try {
    return window.localStorage.getItem(DIM_PAPER_KEY) === "true";
  } catch {
    return false;
  }
}

export function useResumePaperLighting() {
  const [dimPaper, setDimPaper] = useState(readDimPaper);
  const toggleDimPaper = () => {
    setDimPaper((current) => {
      const next = !current;
      try {
        window.localStorage.setItem(DIM_PAPER_KEY, String(next));
      } catch {
        /* ignore storage errors */
      }
      return next;
    });
  };

  return { dimPaper, toggleDimPaper };
}

export function useResumePaperReading(
  desk: ReturnType<typeof useDesk>,
  html: string | null,
  pageCount: number | null,
  scrollKey: string | number | undefined,
) {
  const { deskRef, scale, setZoom } = desk;
  // The page at the middle of the desk, for "Page 2 of 3".
  const [page, setPage] = useState(1);
  // Measured from each rendered iframe in a few ms without spawning a hidden
  // Chromium print window. Keyed per HTML string in a small bounded Map so
  // measuring an off-screen `stagedHtml` never clobbers the outgoing frame's
  // height during the atomic switch handoff.
  const [measuredByHtml, setMeasuredByHtml] = useState<
    ReadonlyMap<string, MeasuredPaper>
  >(() => new Map());
  const onMeasured = useCallback(
    (measuredHtml: string, measured: MeasuredPaper) => {
      setMeasuredByHtml((current) => {
        const known = current.get(measuredHtml);
        if (known?.pages === measured.pages && known.height === measured.height)
          return current;
        const next = new Map(current);
        next.delete(measuredHtml);
        next.set(measuredHtml, measured);
        while (next.size > 24) {
          const oldest = next.keys().next().value;
          if (oldest === undefined) break;
          next.delete(oldest);
        }
        return next;
      });
    },
    [],
  );

  const measured = html !== null ? measuredByHtml.get(html) : undefined;
  const pages = Math.max(1, pageCount ?? measured?.pages ?? 1);
  // One sheet as tall as its pages, and never shorter than what is on it: the
  // screen spaces lines a little wider than print does.
  const height = Math.max(PAGE_HEIGHT * pages, measured?.height ?? 0);
  const percent = `${Math.round(scale * 100)}%`;
  const readPage = () => {
    const node = deskRef.current;
    if (!node || pages === 1) return 1;
    const middle = node.scrollTop + node.clientHeight / 2 - DESK_PADDING;
    return Math.min(
      pages,
      Math.max(1, Math.floor(middle / (PAGE_HEIGHT * scale)) + 1),
    );
  };
  const onScroll = () => setPage(readPage());
  // Another job's paper starts at the top, and the indicator says page 1 in
  // the same frame: never "Page 2 of 2" left over above page 1.
  useLayoutEffect(() => {
    const node = deskRef.current;
    if (node && node.scrollTop !== 0) node.scrollTop = 0;
    setPage(1);
  }, [scrollKey, deskRef]);
  // A new page, page count or zoom can move the paper under the desk (a
  // shorter page clamps the scroll) before any scroll event says so: read
  // the page again before paint.
  useLayoutEffect(() => {
    // readPage reads only these and the desk node.
    setPage(readPage());
  }, [html, pages, scale]);
  const pageText =
    pages === 1
      ? "1 page"
      : `Page ${Math.min(page, pages).toLocaleString()} of ${pages.toLocaleString()}`;

  const zoomBy = (direction: 1 | -1) => setZoom(stepZoom(scale, direction));
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    // The browser scrolls the focused page; the list's J/K and arrow keys
    // (listening on the window) never hear these, so reading never switches
    // the job.
    if (READING_KEYS.has(event.key)) {
      event.stopPropagation();
      return;
    }
    if (event.key === "+" || event.key === "=") zoomBy(1);
    else if (event.key === "-" || event.key === "_") zoomBy(-1);
    else if (event.key === "0") setZoom("fit");
    else if (event.key === "1") setZoom(1);
    else return;
    event.preventDefault();
  };

  return { pages, height, percent, pageText, onKeyDown, onScroll, onMeasured };
}
