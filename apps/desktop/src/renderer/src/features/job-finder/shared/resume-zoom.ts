import { useEffect, useLayoutEffect, useRef, useState } from "react";

/** A letter page at 96 px per inch, the size the renderer lays out. */
export const PAGE_WIDTH = 816;
export const PAGE_HEIGHT = 1056;
/**
 * The warm desk around the paper: enough to read as a sheet on a desk, and
 * no more, so the paper takes the pane's width and height.
 */
export const DESK_PADDING = 12;
const ZOOM_STEPS: readonly number[] = [
  0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2,
];
export const MIN_ZOOM = 0.5;
export const MAX_ZOOM = 2;
/**
 * The smallest scale the page opens at: body text stays about 9 px or
 * more. Where fit width would draw it smaller (a narrow pane, the assistant
 * docked), the page opens at this step and scrolls sideways instead.
 */
const READABLE_ZOOM = 0.75;

/** "fit" follows the pane's width; a number is a fixed scale. */
type ResumeZoom = "fit" | number;

/** The scale one step in from `scale`, or the same scale at either end. */
export function stepZoom(scale: number, direction: 1 | -1): number {
  if (direction === 1)
    return ZOOM_STEPS.find((step) => step > scale + 0.001) ?? MAX_ZOOM;
  return (
    [...ZOOM_STEPS].reverse().find((step) => step < scale - 0.001) ?? MIN_ZOOM
  );
}

/** The width-filling scale for a desk of `deskWidth` pixels (its padding included). */
function fitWidthScale(deskWidth: number, minimum = MIN_ZOOM): number {
  return Math.min(
    MAX_ZOOM,
    Math.max(minimum, (deskWidth - DESK_PADDING * 2) / PAGE_WIDTH),
  );
}

/**
 * The scale a page opens at on a desk of `deskWidth`: the person's own
 * choice, or fit width, or the readable step where fit width would be too
 * small to read. The list screens give the paper the width it needs
 * (Shortlisted narrows its list or reads in a sheet), so fit width is the
 * usual answer; the readable step is the fallback for a desk nobody could
 * widen.
 */
function openingZoom(deskWidth: number): ResumeZoom {
  const fit = fitWidthScale(deskWidth);
  const fallback = fit < READABLE_ZOOM - 0.001 ? READABLE_ZOOM : "fit";
  if (chosenZoom === null || chosenZoom === "fit")
    return chosenZoom ?? fallback;
  // A scale chosen on a wider desk would cut every line here: the person
  // zoomed on purpose for that desk, not this one, so this page opens at the
  // widest scale whose lines are whole. Their choice stays remembered for
  // the next desk that fits it.
  return chosenZoom <= fit + 0.001 ? chosenZoom : fallback;
}

/**
 * The desk's width (its padding included) and the page's scale on it: the
 * same for the skeleton while a page is written and for the page that
 * replaces it, so the paper lands where its skeleton was, at the same size.
 * Read before the first paint, so the page never draws once at 100% first.
 */
export function useDesk(fitOnOpen = false) {
  const deskRef = useRef<HTMLDivElement>(null);
  const [deskWidth, setDeskWidth] = useState<number | null>(null);
  // Decided from the measured desk (below), never taken as it was: a scale
  // remembered from a wider desk would crop this one.
  const [zoom, setZoomState] = useState<ResumeZoom | null>(null);
  useLayoutEffect(() => {
    const node = deskRef.current;
    if (!node) return undefined;
    // A hidden desk (a sheet not open yet) measures nothing; the page is
    // sized when it is first seen.
    const read = (contentWidth: number) => {
      if (contentWidth > 0) setDeskWidth(contentWidth + DESK_PADDING * 2);
    };
    read(node.clientWidth - DESK_PADDING * 2);
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) read(entry.contentRect.width);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  // The opening scale is decided once, from the first measured width; the
  // person's own choice is never overridden afterwards.
  const opening =
    fitOnOpen || deskWidth === null ? "fit" : openingZoom(deskWidth);
  const current: ResumeZoom = zoom ?? opening;
  useEffect(() => {
    if (zoom === null && deskWidth !== null) setZoomState(opening);
  }, [zoom, deskWidth, opening]);
  const setZoom = (next: ResumeZoom) => {
    chosenZoom = next;
    setZoomState(next);
  };
  // A sent record can be much narrower than the Shortlisted reading pane.
  const fit =
    deskWidth === null ? 1 : fitWidthScale(deskWidth, fitOnOpen ? 0 : MIN_ZOOM);
  return {
    deskRef,
    zoom: current,
    setZoom,
    fit,
    scale: current === "fit" ? fit : current,
  };
}

/**
 * The zoom the person last chose (a preset, − or +, or a key) this session.
 * Every page opens at it, the next resume and the skeleton while one is
 * written included, so reading the next job never resets their choice.
 */
let chosenZoom: ResumeZoom | null = null;
