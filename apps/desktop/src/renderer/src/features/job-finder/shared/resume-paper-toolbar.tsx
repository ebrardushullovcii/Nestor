import { Button } from "@renderer/components/ui/button";
import {
  SegmentedControl,
  type SegmentedControlOption,
} from "@renderer/components/ui/segmented-control";
import { Minus, Moon, Plus } from "lucide-react";
import { type ReactNode } from "react";
import type { useDesk } from "./resume-zoom";
import { cn } from "@renderer/lib/cn";
import { MAX_ZOOM, MIN_ZOOM, stepZoom } from "./resume-zoom";

const ZOOM_PRESETS: readonly SegmentedControlOption<"fit" | "actual">[] = [
  {
    value: "fit",
    label: "Fit width",
    title: "Fit the page to the pane's width (0)",
  },
  { value: "actual", label: "Actual size", title: "Actual size, 100% (1)" },
];
/** Keys that scroll the page; they stay with the page, never the list. */

export function ResumePaperToolbar({
  pagination,
  desk,
  lighting,
  note,
  floating = false,
}: {
  pagination: { pageText: string; percent: string };
  desk: Pick<ReturnType<typeof useDesk>, "zoom" | "setZoom" | "scale">;
  lighting: { dimPaper: boolean; toggleDimPaper: () => void };
  note: ReactNode;
  /** Over the paper's corner instead of a row above it. */
  floating?: boolean;
}) {
  const { pageText, percent } = pagination;
  const { zoom, setZoom, scale } = desk;
  const { dimPaper, toggleDimPaper } = lighting;
  const presets = (
    <SegmentedControl
      label="Zoom preset"
      onValueChange={(value) => setZoom(value === "fit" ? "fit" : 1)}
      options={ZOOM_PRESETS}
      size="xs"
      value={zoom === "fit" ? "fit" : zoom === 1 ? "actual" : "custom"}
    />
  );
  const zoomBy = (direction: 1 | -1) => setZoom(stepZoom(scale, direction));
  return (
    <div
      aria-label="Resume zoom"
      className={cn(
        "flex min-h-6 flex-wrap items-center gap-2 border-(--surface-panel-border) bg-(--surface-panel) px-2 py-1",
        floating
          ? "absolute right-3 bottom-3 left-auto z-10 max-w-[calc(100%-1.5rem)] rounded-(--radius-field) border shadow-md"
          : "border-b",
      )}
      title={floating ? pageText : undefined}
      role="toolbar"
    >
      <span
        className={cn(
          "text-xs tabular-nums text-foreground-soft",
          floating && "sr-only",
        )}
        data-resume-page-count
      >
        {pageText}
      </span>
      {note ? (
        <span
          className={cn(
            "min-w-0 flex-1 truncate text-xs text-foreground-soft",
            floating && "sr-only",
          )}
        >
          {note}
        </span>
      ) : null}
      <div
        className={cn(
          "ml-auto flex items-center gap-1",
          floating && "flex-wrap",
        )}
      >
        {floating ? null : presets}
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
        {floating ? presets : null}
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
  );
}
