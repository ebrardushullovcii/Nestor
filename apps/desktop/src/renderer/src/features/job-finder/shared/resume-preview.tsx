import {
  getResumeEntryFieldTargetId,
  getResumePreviewTargetContext,
} from "@nestor/contracts";
import { Minus, Moon, Plus } from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";

import { Button } from "@renderer/components/ui/button";
import { cn } from "@renderer/lib/cn";
import { measurePrintedPages } from "./measure-printed-pages";
import {
  SegmentedControl,
  type SegmentedControlOption,
} from "@renderer/components/ui/segmented-control";

/** A letter page at 96 px per inch, the size the renderer lays out. */
export const PAGE_WIDTH = 816;
export const PAGE_HEIGHT = 1056;
/**
 * The warm desk around the paper: enough to read as a sheet on a desk, and
 * no more, so the paper takes the pane's width and height.
 */
const DESK_PADDING = 12;
const ZOOM_STEPS: readonly number[] = [
  0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2,
];
const MIN_ZOOM = 0.5;
const MAX_ZOOM = 2;
/**
 * The smallest scale the page opens at: body text stays about 9 px or
 * more. Where fit width would draw it smaller (a narrow pane, the assistant
 * docked), the page opens at this step and scrolls sideways instead.
 */
const READABLE_ZOOM = 0.75;

const ZOOM_PRESETS: readonly SegmentedControlOption<"fit" | "actual">[] = [
  {
    value: "fit",
    label: "Fit width",
    title: "Fit the page to the pane's width (0)",
  },
  { value: "actual", label: "Actual size", title: "Actual size, 100% (1)" },
];
/** Keys that scroll the page; they stay with the page, never the list. */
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

/**
 * A part of the rendered resume the person clicked: the field it draws
 * (`targetId`, as `data-resume-editor-target` names it in the editor), and
 * the section and entry it belongs to. A click on a whole section or entry
 * has no single field.
 */
export interface ResumePreviewTarget {
  targetId: string | null;
  sectionId: string | null;
  entryId: string | null;
}

const PREVIEW_TARGET_SELECTOR =
  "[data-resume-target-id], [data-resume-entry-id], [data-resume-section-id]";

/** The editable part under a click in the rendered resume, if any. */
export function previewTargetAt(
  node: EventTarget | null,
): ResumePreviewTarget | null {
  // The frame's nodes belong to its own window, so no `instanceof Element`.
  const element =
    node && typeof (node as Partial<Element>).closest === "function"
      ? (node as Element).closest<HTMLElement>(PREVIEW_TARGET_SELECTOR)
      : null;
  if (!element) return null;
  const targetId = element.dataset.resumeTargetId ?? null;
  const context = targetId ? getResumePreviewTargetContext(targetId) : null;
  const sectionId =
    element.dataset.resumeSectionId ?? context?.sectionId ?? null;
  const entryId = element.dataset.resumeEntryId ?? context?.entryId ?? null;
  // A whole entry opens on its title, the field that names it.
  return {
    targetId:
      targetId ??
      (sectionId && entryId
        ? getResumeEntryFieldTargetId(sectionId, entryId, "title")
        : null),
    sectionId,
    entryId,
  };
}

/** "fit" follows the pane's width; a number is a fixed scale. */
export type ResumeZoom = "fit" | number;

/** The scale one step in from `scale`, or the same scale at either end. */
export function stepZoom(scale: number, direction: 1 | -1): number {
  if (direction === 1)
    return ZOOM_STEPS.find((step) => step > scale + 0.001) ?? MAX_ZOOM;
  return (
    [...ZOOM_STEPS].reverse().find((step) => step < scale - 0.001) ?? MIN_ZOOM
  );
}

/** The width-filling scale for a desk of `deskWidth` pixels (its padding included). */
export function fitWidthScale(deskWidth: number, minimum = MIN_ZOOM): number {
  return Math.min(
    MAX_ZOOM,
    Math.max(minimum, (deskWidth - DESK_PADDING * 2) / PAGE_WIDTH),
  );
}

/**
 * The zoom the person last chose (a preset, − or +, or a key) this session.
 * Every page opens at it, the next resume and the skeleton while one is
 * written included, so reading the next job never resets their choice.
 */
let chosenZoom: ResumeZoom | null = null;

/** Forgets the person's zoom choice (tests). */
export function forgetResumeZoom(): void {
  chosenZoom = null;
}

/**
 * The scale a page opens at on a desk of `deskWidth`: the person's own
 * choice, or fit width, or the readable step where fit width would be too
 * small to read. The list screens give the paper the width it needs
 * (Shortlisted narrows its list or reads in a sheet), so fit width is the
 * usual answer; the readable step is the fallback for a desk nobody could
 * widen.
 */
export function openingZoom(deskWidth: number): ResumeZoom {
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
function useDesk(fitOnOpen = false) {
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
 * The paper on its desk with the reading controls above it. Fit width by
 * default (or the person's last zoom); 100% and zoom in or out by button or
 * by key while the page has focus (+, −, 0 for fit width, 1 for 100%). The
 * page itself is in the tab order, so arrow keys and Page Up/Down read it.
 * Given `onSelectTarget`, a click on any line opens that field to edit;
 * focus and keys still stay with the screen (⌘Enter still approves), and a
 * link in the resume never navigates the preview.
 */
const DIM_PAPER_KEY = "nestor.resume-preview.dim-paper";

function readDimPaper(): boolean {
  try {
    return window.localStorage.getItem(DIM_PAPER_KEY) === "true";
  } catch {
    return false;
  }
}

export function ResumePaper(
  props: ({
    html: string;
    stagedHtml?: string | null | undefined;
    onStagedReady?: ((html: string) => void) | undefined;
  } | { children: ReactNode }) & {
    pageCount: number | null;
    fitOnOpen?: boolean;
    /** What the page is, for the region's name ("Tailored resume"). */
    label?: string;
    /** A quiet note at the toolbar's start, after the page count. */
    note?: ReactNode;
    /** Click-to-edit: the part of the page the person clicked. */
    onSelectTarget?: ((target: ResumePreviewTarget) => void) | undefined;
    /** The field being edited, outlined on the page. */
    selectedTargetId?: string | null | undefined;
    /**
     * What the paper belongs to (a job). A new one starts at the top of
     * page 1; edits to the same one keep the reading place.
     */
    scrollKey?: string | number | undefined;
  },
) {
  const { deskRef, zoom, setZoom, scale } = useDesk(props.fitOnOpen);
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
  const note =
    props.note ??
    (props.onSelectTarget ? (
      <span data-resume-click-hint>Click any line to edit it</span>
    ) : null);
  // The page at the middle of the desk, for "Page 2 of 3".
  const [page, setPage] = useState(1);
  // Measured from each rendered iframe in a few ms without spawning a hidden
  // Chromium print window. Keyed per HTML string in a small bounded Map so
  // measuring an off-screen `stagedHtml` never clobbers the outgoing frame's
  // height during the atomic switch handoff.
  const [measuredByHtml, setMeasuredByHtml] = useState<
    ReadonlyMap<string, MeasuredPaper>
  >(() => new Map());
  const html = "html" in props ? props.html : null;
  const onMeasured = useCallback(
    (measuredHtml: string, measured: MeasuredPaper) => {
      setMeasuredByHtml((current) => {
        const known = current.get(measuredHtml);
        if (
          known?.pages === measured.pages &&
          known.height === measured.height
        )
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
  const pages = Math.max(1, props.pageCount ?? measured?.pages ?? 1);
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
  const scrollKey = props.scrollKey;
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

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-(--radius-panel) border border-(--surface-panel-border) bg-(--resume-preview-frame)">
      <div
        aria-label="Resume zoom"
        className="flex min-h-6 flex-wrap items-center gap-2 border-b border-(--surface-panel-border) bg-(--surface-panel) px-2 py-1"
        role="toolbar"
      >
        <span
          className="text-xs tabular-nums text-foreground-soft"
          data-resume-page-count
        >
          {pageText}
        </span>
        {note ? (
          <span className="min-w-0 flex-1 truncate text-xs text-foreground-soft">
            {note}
          </span>
        ) : null}
        <div className="ml-auto flex items-center gap-1">
          {/* One current figure: the two presets are the shared segmented
              choice, and the percentage beside − and + is the only number. */}
          <SegmentedControl
            label="Zoom preset"
            onValueChange={(value) => setZoom(value === "fit" ? "fit" : 1)}
            options={ZOOM_PRESETS}
            size="xs"
            value={zoom === "fit" ? "fit" : zoom === 1 ? "actual" : "custom"}
          />
          <Button
            aria-label="Zoom out"
            disabled={scale <= MIN_ZOOM + 0.001}
            onClick={() => zoomBy(-1)}
            size="icon-xs"
            title="Zoom out (−)"
            type="button"
            variant="ghost"
          >
            <Minus aria-hidden />
          </Button>
          <output
            aria-live="polite"
            className="w-11 text-center text-xs tabular-nums text-foreground-soft"
            data-resume-zoom={zoom === "fit" ? "fit" : String(zoom)}
          >
            {percent}
          </output>
          <Button
            aria-label="Zoom in"
            disabled={scale >= MAX_ZOOM - 0.001}
            onClick={() => zoomBy(1)}
            size="icon-xs"
            title="Zoom in (+)"
            type="button"
            variant="ghost"
          >
            <Plus aria-hidden />
          </Button>
          <Button
            aria-label={dimPaper ? "Brighten resume paper" : "Dim resume paper"}
            aria-pressed={dimPaper}
            className={dimPaper ? "bg-accent text-foreground" : undefined}
            data-resume-dim-toggle
            onClick={toggleDimPaper}
            size="icon-xs"
            title={
              dimPaper
                ? "Restore bright paper in dark mode"
                : "Soften paper glare in dark mode"
            }
            type="button"
            variant="ghost"
          >
            <Moon aria-hidden />
          </Button>
        </div>
      </div>
      <div
        aria-label={`${props.label ?? "Resume"}, ${pages === 1 ? "1 page" : `${pages} pages`}, ${percent}. Plus and minus zoom, 0 fits the width, 1 is actual size.`}
        className="min-h-0 flex-1 overflow-auto outline-none will-change-scroll focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
        data-resume-desk
        onKeyDown={onKeyDown}
        onScroll={onScroll}
        ref={deskRef}
        role="region"
        style={{ padding: `4px ${DESK_PADDING}px` }}
        tabIndex={0}
      >
        {/* Centred when it is smaller than the desk, scrolled when larger:
            the page never ends halfway down a blank well on one side. */}
        <div
          className="mx-auto overflow-hidden rounded-(--radius-small) bg-white transition-[filter] duration-(--duration-fast)"
          data-resume-job-id={
            props.scrollKey !== undefined ? String(props.scrollKey) : undefined
          }
          data-resume-paper
          data-resume-paper-dimmed={dimPaper ? "true" : undefined}
          style={{
            boxShadow: "var(--resume-preview-shell-shadow)",
            height: height * scale,
            width: PAGE_WIDTH * scale,
            transform: "translateZ(0)",
            ...(dimPaper ? { filter: "brightness(0.88) contrast(0.96)" } : {}),
          }}
        >
          {"html" in props ? (
            <PreviewFrames
              html={props.html}
              height={height}
              onMeasured={onMeasured}
              onPointerDownInside={() =>
                deskRef.current?.focus({ preventScroll: true })
              }
              onSelectTarget={props.onSelectTarget}
              onStagedReady={props.onStagedReady}
              scale={scale}
              selectedTargetId={props.selectedTargetId ?? null}
              stagedHtml={props.stagedHtml}
              title={props.label ?? "Resume preview"}
            />
          ) : (
            <div className="flex h-full flex-col">{props.children}</div>
          )}
        </div>
      </div>
    </div>
  );
}

/** What a loaded frame says about its paper. */
interface MeasuredPaper {
  /** Pages in the exported PDF. */
  pages: number;
  /** Height of the page on screen, in its own unscaled pixels. */
  height: number;
}

/** The page's height as laid out now; 0 while its frame is not shown. */
function laidOutHeight(page: HTMLElement): number {
  return Math.max(
    page.scrollHeight,
    Math.ceil(page.getBoundingClientRect().height),
  );
}

function printedPages(page: HTMLElement, height: number): number {
  if (page.classList.contains("page")) return measurePrintedPages(page);
  // 8px tolerance prevents tiny subpixel rounding on a full page from
  // spuriously reporting another one.
  return Math.max(1, Math.ceil((height - 8) / PAGE_HEIGHT));
}

// Replacing srcDoc navigates the frame and can briefly show a blank page.
// Keep the visible frame until its replacement loads, then promote that
// same DOM node without a second navigation or touching the scroll region.
// When `stagedHtml` is provided for a job switch, the incoming job's hidden
// iframe loads off-screen and calls `onStagedReady(html)` in the same batch
// as flipping `visible`, so the pane header, tier pill, CTAs and paper swap
// in one atomic frame with zero identity desync.
function PreviewFrames(props: {
  html: string;
  stagedHtml?: string | null | undefined;
  onStagedReady?: ((html: string) => void) | undefined;
  onMeasured?: ((html: string, measured: MeasuredPaper) => void) | undefined;
  height: number;
  scale: number;
  title: string;
  onSelectTarget?: ((target: ResumePreviewTarget) => void) | undefined;
  selectedTargetId: string | null;
  onPointerDownInside: () => void;
}) {
  const [visible, setVisible] = useState(props.html);
  // Keep the initial iframe behind quiet paper-skeleton lines until its first
  // `onLoad` plus two animation frames have run, guaranteeing Chromium has
  // rasterized and composited the tall 2-page `srcDoc` before revealing it.
  const [initialLoaded, setInitialLoaded] = useState(false);
  const pages: string[] = [visible];
  if (props.html !== visible) pages.push(props.html);
  if (
    props.stagedHtml &&
    props.stagedHtml !== visible &&
    props.stagedHtml !== props.html
  ) {
    pages.push(props.stagedHtml);
  }
  const frames = useRef(new Map<string, HTMLIFrameElement>());
  const pendingRafs = useRef(new Set<number>());
  // Read when an event arrives, so a frame's listeners, bound once at load,
  // always call the pane's current handlers.
  const latest = useRef(props);
  useLayoutEffect(() => {
    latest.current = props;
  });
  const initialLoadedRef = useRef(initialLoaded);
  initialLoadedRef.current = initialLoaded;
  const bound = useRef(new WeakSet<Document>());
  const clickable = Boolean(props.onSelectTarget);

  useEffect(() => {
    const rafs = pendingRafs.current;
    return () => {
      for (const id of rafs) cancelAnimationFrame(id);
      rafs.clear();
    };
  }, []);

  const afterFrames = useCallback((count: 1 | 2, fn: () => void) => {
    const schedule = (remaining: number) => {
      const id = requestAnimationFrame(() => {
        pendingRafs.current.delete(id);
        if (remaining > 1) schedule(remaining - 1);
        else fn();
      });
      pendingRafs.current.add(id);
    };
    schedule(count);
  }, []);

  const bind = useCallback((frame: HTMLIFrameElement) => {
    const doc = frame.contentDocument;
    if (!doc) return;
    markSelected(doc, latest.current.selectedTargetId);
    if (bound.current.has(doc)) return;
    bound.current.add(doc);
    doc.addEventListener("mousedown", (event) => {
      if (!latest.current.onSelectTarget) return;
      // Focus stays with the screen (its keys, ⌘Enter), never in the frame,
      // and a click never starts a text selection on the page.
      event.preventDefault();
      latest.current.onPointerDownInside();
    });
    doc.addEventListener("click", (event) => {
      // A link in the resume never navigates the preview.
      event.preventDefault();
      const select = latest.current.onSelectTarget;
      const target = select ? previewTargetAt(event.target) : null;
      if (select && target) {
        window.focus();
        select(target);
      }
    });
  }, []);

  useEffect(() => {
    for (const frame of frames.current.values()) {
      const doc = frame.contentDocument;
      if (doc) markSelected(doc, props.selectedTargetId);
    }
  }, [props.selectedTargetId, visible]);

  return (
    <div
      className="relative h-full w-full"
      data-resume-preview-clickable={clickable ? "true" : undefined}
    >
      {!initialLoaded ? (
        <div
          aria-hidden="true"
          className="resume-paper-skeleton absolute inset-0 z-10 overflow-hidden"
          data-resume-paper-skeleton
        >
          <div
            className="grid content-start gap-[3.5%] px-[9%] py-[8%]"
            style={{ height: PAGE_HEIGHT * props.scale }}
          >
            <PaperSkeletonLines />
          </div>
        </div>
      ) : null}
      {pages.map((html) => {
        const shown = initialLoaded && html === visible;
        return (
          <iframe
            key={html}
            aria-hidden={!shown}
            className={cn(
              "absolute left-0 top-0 origin-top-left border-0 bg-white",
              shown ? "z-10" : "z-0",
              (!shown || !clickable) && "pointer-events-none",
            )}
            onLoad={(event) => {
              const frame = event.currentTarget;
              bind(frame);
              const doc = frame.contentDocument;
              const page =
                doc?.querySelector<HTMLElement>(".page") ?? doc?.body ?? null;
              if (page) {
                let laidOut = 0;
                const measure = () => {
                  const height = laidOutHeight(page);
                  if (height === 0 || height === laidOut) return;
                  laidOut = height;
                  latest.current.onMeasured?.(html, {
                    height,
                    pages: printedPages(page, height),
                  });
                };
                measure();
                // A frame that loads behind the Changes tab has no height
                // until it is shown, and fonts can move the last lines after
                // load: measure again whenever the page is laid out
                // differently. The observer is the frame's own, so it goes
                // when the frame does.
                const FrameResizeObserver = doc?.defaultView?.ResizeObserver;
                if (FrameResizeObserver)
                  new FrameResizeObserver(measure).observe(page);
              }
              const framesToWait: 1 | 2 = initialLoadedRef.current ? 1 : 2;
              afterFrames(framesToWait, () => {
                if (html === latest.current.stagedHtml) {
                  setVisible(html);
                  setInitialLoaded(true);
                  latest.current.onStagedReady?.(html);
                } else if (html === latest.current.html) {
                  setVisible(html);
                  setInitialLoaded(true);
                }
              });
            }}
            ref={(node) => {
              if (node) frames.current.set(html, node);
              else frames.current.delete(html);
            }}
            srcDoc={withPaperBackdrop(html)}
            style={{
              height: props.height,
              transform: `scale(${props.scale})`,
              width: PAGE_WIDTH,
              visibility: "visible",
            }}
            tabIndex={-1}
            title={props.title}
          />
        );
      })}
    </div>
  );
}

/** Outlines the field being edited (the renderer styles `data-resume-selected`). */
function markSelected(doc: Document, targetId: string | null) {
  for (const node of doc.querySelectorAll<HTMLElement>(
    "[data-resume-selected]",
  ))
    node.removeAttribute("data-resume-selected");
  if (!targetId) return;
  for (const node of doc.querySelectorAll<HTMLElement>(
    "[data-resume-target-id]",
  ))
    if (node.dataset.resumeTargetId === targetId)
      node.setAttribute("data-resume-selected", "true");
}

/**
 * The renderer's preview document paints its own canvas (a cool blue-gray
 * fallback outside the app) and pads the page. On the desk the paper is the
 * only surface, so the canvas goes transparent and the page sits flush.
 */
function withPaperBackdrop(html: string): string {
  // The frame is the page's full height and never scrolls itself, so the
  // wheel over the paper scrolls the desk instead of stopping in the frame.
  const style =
    "<style>html,body.preview-body{background:transparent!important}html,body{overflow:hidden!important}.preview-shell{padding:0!important}.preview-body .page{box-shadow:none!important}</style>";
  return html.includes("</head>")
    ? html.replace("</head>", `${style}</head>`)
    : `${style}${html}`;
}

/**
 * The rendered resume on its desk, or its loading or failed state in the
 * same frame.
 */
export function ResumePreview(props: {
  preview: { html: string; pageCount: number | null } | null;
  stagedHtml?: string | null | undefined;
  onStagedReady?: ((html: string) => void) | undefined;
  error: string | null;
  /** Draws the preview again after it failed. */
  onRetry?: () => void;
  label?: string;
  /** Click-to-edit: the part of the page the person clicked. */
  onSelectTarget?: ((target: ResumePreviewTarget) => void) | undefined;
  /** The field being edited, outlined on the page. */
  selectedTargetId?: string | null | undefined;
  /** What the paper belongs to: a new one opens at the top of page 1. */
  scrollKey?: string | number | undefined;
}) {
  if (props.preview)
    return (
      <ResumePaper
        html={props.preview.html}
        onSelectTarget={props.onSelectTarget}
        onStagedReady={props.onStagedReady}
        pageCount={props.preview.pageCount}
        scrollKey={props.scrollKey}
        selectedTargetId={props.selectedTargetId}
        stagedHtml={props.stagedHtml}
        {...(props.label ? { label: props.label } : {})}
      />
    );
  if (!props.error) return <ResumePaperSkeleton label="Drawing the preview…" />;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto rounded-(--radius-panel) border border-(--surface-panel-border) bg-(--resume-preview-frame) p-6">
      {props.error ? (
        <div
          className="grid justify-items-center gap-3 p-6 text-center text-sm text-foreground-soft"
          data-resume-preview-error
          role="alert"
        >
          <p>{props.error}</p>
          {props.onRetry ? (
            <Button
              onClick={props.onRetry}
              size="toolbar"
              type="button"
              variant="outline"
            >
              Try again
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

const PAPER_LINES: readonly (readonly [string, string])[] = [
  ["h-2.5", "w-11/12"],
  ["h-2.5", "w-full"],
  ["h-2.5", "w-4/5"],
  ["h-2.5", "w-10/12"],
];

function PaperSkeletonLines() {
  return (
    <>
      <div className="grid justify-items-center gap-3">
        <span className="skeleton block h-5 w-2/5" />
        <span className="skeleton block h-2.5 w-3/5" />
      </div>
      {[0, 1, 2].map((section) => (
        <div className="grid gap-2" key={section}>
          <span className="skeleton block h-3 w-1/4" />
          {PAPER_LINES.map(([height, width], index) => (
            <span
              className={`skeleton block ${height} ${width}`}
              key={index}
            />
          ))}
        </div>
      ))}
    </>
  );
}

/**
 * A blank page while a resume is written, rewritten or drawn, with what is
 * happening said above it ("Rewriting the Light resume…"). It is laid out exactly like
 * the loaded page: the same toolbar bar, the same desk padding, and the paper
 * at the scale the page will open at (the person's zoom, or fit width), from
 * the same top-centre origin, so the page that arrives lands where this was.
 */
export function ResumePaperSkeleton(props: { label: string }) {
  const { deskRef, scale } = useDesk();
  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-(--radius-panel) border border-(--surface-panel-border) bg-(--resume-preview-frame)"
      data-resume-writing
    >
      <div className="flex min-h-8 items-center gap-2 border-b border-(--surface-panel-border) bg-(--surface-panel) px-2 py-0.5">
        <p
          className="flex items-center gap-2 text-xs text-foreground-soft"
          role="status"
        >
          <span className="relative inline-flex h-1.5 w-6 shrink-0 overflow-hidden rounded-full bg-(--surface-progress-track)">
            <span className="progress-indeterminate absolute inset-y-0 left-0 w-2/5 rounded-full bg-primary-fill" />
          </span>
          {props.label}
        </p>
      </div>
      <div
        className="min-h-0 flex-1 overflow-auto"
        data-resume-desk
        ref={deskRef}
        style={{ padding: `4px ${DESK_PADDING}px` }}
      >
        <div
          aria-hidden="true"
          className="resume-paper-skeleton mx-auto grid content-start gap-[3.5%] overflow-hidden rounded-(--radius-small) px-[9%] py-[8%]"
          data-resume-paper-skeleton
          style={{
            boxShadow: "var(--resume-preview-shell-shadow)",
            height: PAGE_HEIGHT * scale,
            width: PAGE_WIDTH * scale,
          }}
        >
          <PaperSkeletonLines />
        </div>
      </div>
    </div>
  );
}
