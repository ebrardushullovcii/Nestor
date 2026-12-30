import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  FILTER_CHIP_ACTIVE_CLASS,
  FILTER_CHIP_CLASS,
  FILTER_CHIP_XS_CLASS,
} from "@renderer/components/ui/chip";
import { ChevronDown, Columns3 } from "lucide-react";

import { Button } from "@renderer/components/ui/button";
import { Checkbox } from "@renderer/components/ui/checkbox";
import {
  Popover,
  type PopoverPlacement,
} from "@renderer/components/ui/popover";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import { useEffectWhileKeptRouteShown } from "../shared/kept-route-visibility";
import { cn } from "@renderer/lib/cn";
import {
  type Prefs,
  ALL_COLUMNS,
  COLUMN_LABEL,
  type Density,
} from "./application-view-preferences";

/**
 * The secondary filters (follow-ups, replies, Rejected, Quiet, Archived, tags,
 * saved views) behind one compact button, so the pipeline stages keep one row
 * above the list. The button shows how many of them are on.
 */
export function ApplicationFiltersMenu(props: {
  activeCount: number;
  children: ReactNode;
  toolbar?: boolean;
}) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const [placement, setPlacement] = useState<PopoverPlacement | null>(null);
  const open = placement !== null;

  useEffectWhileKeptRouteShown(() => () => setPlacement(null), []);

  useEffect(() => {
    if (!open) return undefined;
    const onDismiss = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent) {
        if (event.key === "Escape") {
          setPlacement(null);
          buttonRef.current?.focus();
        }
        return;
      }
      const target = event.target as Node;
      if (
        !surfaceRef.current?.contains(target) &&
        !buttonRef.current?.contains(target)
      ) {
        setPlacement(null);
      }
    };
    window.addEventListener("mousedown", onDismiss);
    window.addEventListener("keydown", onDismiss);
    return () => {
      window.removeEventListener("mousedown", onDismiss);
      window.removeEventListener("keydown", onDismiss);
    };
  }, [open]);

  return (
    <>
      <button
        aria-expanded={open}
        aria-haspopup="dialog"
        className={cn(
          props.toolbar ? FILTER_CHIP_CLASS : FILTER_CHIP_XS_CLASS,
          props.activeCount > 0 && FILTER_CHIP_ACTIVE_CLASS,
        )}
        data-application-filters-menu
        onClick={() => {
          if (open) {
            setPlacement(null);
            return;
          }
          const rect = buttonRef.current?.getBoundingClientRect();
          if (!rect) return;
          const width = 320;
          setPlacement({
            top: rect.bottom + 6,
            left: Math.max(
              8,
              Math.min(rect.left, window.innerWidth - width - 8),
            ),
            width,
            maxHeight: Math.max(200, window.innerHeight - rect.bottom - 16),
          });
        }}
        ref={buttonRef}
        title="More filters: follow-ups, replies, Rejected, Quiet, Archived, tags and saved views"
        type="button"
      >
        Filters
        {props.activeCount > 0 ? (
          <span className="tabular-nums">· {props.activeCount}</span>
        ) : null}
        <ChevronDown aria-hidden className="size-3" />
      </button>
      <Popover
        className="grid gap-2 p-3"
        label="More filters"
        open={open}
        placement={placement ?? { top: 0, left: 0 }}
        ref={surfaceRef}
      >
        {props.children}
      </Popover>
    </>
  );
}

/** Which columns the list shows and how tightly (portalled, away from Select). */
export function ViewOptions(props: {
  prefs: Prefs;
  setPrefs: (update: (prefs: Prefs) => Prefs) => void;
}) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const [placement, setPlacement] = useState<PopoverPlacement | null>(null);
  const open = placement !== null;

  useEffectWhileKeptRouteShown(() => () => setPlacement(null), []);

  useEffect(() => {
    if (!open) return undefined;
    const onDismiss = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent) {
        if (event.key === "Escape") {
          setPlacement(null);
          buttonRef.current?.focus();
        }
        return;
      }
      const target = event.target as Node;
      if (
        !surfaceRef.current?.contains(target) &&
        !buttonRef.current?.contains(target)
      ) {
        setPlacement(null);
      }
    };
    window.addEventListener("mousedown", onDismiss);
    window.addEventListener("keydown", onDismiss);
    return () => {
      window.removeEventListener("mousedown", onDismiss);
      window.removeEventListener("keydown", onDismiss);
    };
  }, [open]);

  return (
    <>
      <Button
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => {
          if (open) {
            setPlacement(null);
            return;
          }
          const rect = buttonRef.current?.getBoundingClientRect();
          if (!rect) return;
          const width = 208;
          // Anchor to the Columns button's right edge so it opens leftward over
          // the search input and never overlaps Select on the far right.
          const left = Math.max(
            8,
            Math.min(rect.right - width, window.innerWidth - width - 8),
          );
          setPlacement({
            top: rect.bottom + 6,
            left,
            width,
            maxHeight: Math.max(200, window.innerHeight - rect.bottom - 16),
          });
        }}
        ref={buttonRef}
        size="toolbar"
        type="button"
        variant="ghost"
      >
        <Columns3 aria-hidden />
        Columns
      </Button>
      <Popover
        className="grid gap-2 p-3"
        label="Columns and density"
        open={open}
        placement={placement ?? { top: 0, left: 0 }}
        ref={surfaceRef}
      >
        {ALL_COLUMNS.map((column) => (
          <label className="flex items-center gap-2 text-sm" key={column}>
            <Checkbox
              checked={props.prefs.columns.includes(column)}
              onCheckedChange={(checked) =>
                props.setPrefs((prefs) => ({
                  ...prefs,
                  columns: checked
                    ? ALL_COLUMNS.filter(
                        (c) => c === column || prefs.columns.includes(c),
                      )
                    : prefs.columns.filter((c) => c !== column),
                }))
              }
            />
            {COLUMN_LABEL[column]}
          </label>
        ))}
        <SegmentedControl<Density>
          label="Density"
          onValueChange={(density) =>
            props.setPrefs((prefs) => ({ ...prefs, density }))
          }
          options={[
            { value: "compact", label: "Compact" },
            { value: "comfortable", label: "Roomy" },
          ]}
          value={props.prefs.density}
        />
      </Popover>
    </>
  );
}
