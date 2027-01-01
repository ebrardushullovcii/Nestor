import { cn } from "@renderer/lib/cn";
import { Button } from "@renderer/components/ui/button";
import { type ReactNode } from "react";
import { ResumePaperSkeleton } from "./resume-paper-skeleton";
import { ResumePaperToolbar } from "./resume-paper-toolbar";
import { PreviewFrames } from "./resume-preview-frames";
import type { ResumePreviewTarget } from "./resume-preview-target";
import { DESK_PADDING, PAGE_WIDTH, useDesk } from "./resume-zoom";
import {
  useResumePaperLighting,
  useResumePaperReading,
} from "./use-resume-paper-reading";

/**
 * The paper on its desk with the reading controls above it. Fit width by
 * default (or the person's last zoom); 100% and zoom in or out by button or
 * by key while the page has focus (+, −, 0 for fit width, 1 for 100%). The
 * page itself is in the tab order, so arrow keys and Page Up/Down read it.
 * Given `onSelectTarget`, a click on any line opens that field to edit;
 * focus and keys still stay with the screen (⌘Enter still approves), and a
 * link in the resume never navigates the preview.
 */
export function ResumePaper(
  props: (
    | {
        html: string;
        stagedHtml?: string | null | undefined;
        onStagedReady?: ((html: string) => void) | undefined;
      }
    | { children: ReactNode }
  ) & {
    pageCount: number | null;
    fitOnOpen?: boolean;
    /** What the page is, for the region's name ("Tailored resume"). */
    label?: string;
    /** A quiet note at the toolbar's start, after the page count. */
    note?: ReactNode;
    floating?: boolean;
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
  const desk = useDesk(props.fitOnOpen);
  const { deskRef, scale } = desk;
  const lighting = useResumePaperLighting();
  const { dimPaper } = lighting;
  const reading = useResumePaperReading(
    desk,
    "html" in props ? props.html : null,
    props.pageCount,
    props.scrollKey,
  );
  const { pages, height, percent, onScroll, onKeyDown, onMeasured } = reading;
  const note =
    props.note ??
    (props.onSelectTarget ? (
      <span data-resume-click-hint>Click any line to edit it</span>
    ) : null);
  return (
    <div
      className={cn(
        "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-(--radius-panel) border border-(--surface-panel-border) bg-(--resume-preview-frame)",
        props.floating && "relative",
      )}
    >
      {!props.floating ? (
        <ResumePaperToolbar
          desk={desk}
          lighting={lighting}
          note={note}
          pagination={reading}
        />
      ) : null}
      <div
        aria-label={`${props.label ?? "Resume"}, ${pages === 1 ? "1 page" : `${pages} pages`}, ${percent}. Plus and minus zoom, 0 fits the width, 1 is actual size.`}
        className="min-h-0 flex-1 overflow-auto outline-none will-change-scroll focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
        data-resume-desk
        onKeyDown={onKeyDown}
        onScroll={onScroll}
        ref={deskRef}
        role="region"
        style={{
          padding: `4px ${DESK_PADDING}px ${props.floating ? 52 : 4}px`,
        }}
        title={
          props.floating && props.onSelectTarget
            ? "Click any line to edit it"
            : undefined
        }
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
      {props.floating ? (
        <ResumePaperToolbar
          desk={desk}
          lighting={lighting}
          note={note}
          pagination={reading}
          floating
        />
      ) : null}
    </div>
  );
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
  floating?: boolean;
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
        floating={props.floating ?? false}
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
              variant="soft"
            >
              Try again
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export { ResumePaperSkeleton } from "./resume-paper-skeleton";
export type { ResumePreviewTarget } from "./resume-preview-target";
export { PAGE_HEIGHT, PAGE_WIDTH } from "./resume-zoom";
