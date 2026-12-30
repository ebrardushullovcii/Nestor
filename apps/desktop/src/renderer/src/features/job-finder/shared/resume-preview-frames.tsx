import { cn } from "@renderer/lib/cn";
import type { RefObject } from "react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { measurePrintedPages } from "./measure-printed-pages";
import { PaperSkeletonLines } from "./resume-paper-skeleton";
import type { ResumePreviewTarget } from "./resume-preview-target";
import { previewTargetAt } from "./resume-preview-target";
import { PAGE_HEIGHT, PAGE_WIDTH } from "./resume-zoom";

/** What a loaded frame says about its paper. */
export interface MeasuredPaper {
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
export function PreviewFrames(props: {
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
              observeFramePaper(frame, html, latest);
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

function observeFramePaper(
  frame: HTMLIFrameElement,
  html: string,
  latest: RefObject<Parameters<typeof PreviewFrames>[0]>,
) {
  const doc = frame.contentDocument;
  const page = doc?.querySelector<HTMLElement>(".page") ?? doc?.body ?? null;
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
    if (FrameResizeObserver) new FrameResizeObserver(measure).observe(page);
  }
}
