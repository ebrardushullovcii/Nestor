import { type ReactNode, useEffect, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";

import { Button } from "@renderer/components/ui/button";
import {
  Popover,
  type PopoverPlacement,
} from "@renderer/components/ui/popover";
import { useEffectWhileKeptRouteShown } from "../shared/kept-route-visibility";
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
      <Button
        aria-expanded={open}
        aria-haspopup="dialog"
        size={props.toolbar ? "toolbar" : "xs"}
        variant={props.activeCount > 0 ? "soft" : "ghost"}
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
          <span className="tabular-nums">{props.activeCount}</span>
        ) : null}
        <ChevronDown aria-hidden className="size-3" />
      </Button>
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
