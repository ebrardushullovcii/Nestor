import type { ScheduleEventItem } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { Popover } from "@renderer/components/ui/popover";
import { cn } from "@renderer/lib/cn";
import { MoreHorizontal } from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { isTrackedRoundKind } from "../application-detail/event-outcome";
import { useBoundedFloatingSurface } from "../shared/bounded-floating-surface";
import { useJobFinderOverlayOwnership } from "../shared/job-finder-overlay-ownership";
import { isImeComposingEvent } from "../shared/job-finder-shortcuts";
import type { ScheduleRowActions } from "./schedule-row-actions";

const MENU_WIDTH_PX = 224;
const MENU_ITEM_CLASS =
  "flex h-8 w-full items-center gap-2 rounded-(--radius-small) px-2 text-left text-(length:--text-small) text-foreground outline-none hover:bg-accent focus-visible:bg-accent";

export function ScheduleRowMenu(
  props: ScheduleRowActions & {
    item: ScheduleEventItem;
    done: boolean;
    label: string;
  },
) {
  const menu = useScheduleRowMenu();
  const { open, menuId, close, setOpen, triggerRef, placement, menuRef } = menu;
  const choose = (run: () => void, restoreFocus = false) => {
    close(restoreFocus);
    run();
  };
  const { item } = props;
  return (
    <>
      <Button
        aria-controls={open ? menuId : undefined}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={`More for ${props.label}`}
        data-schedule-row-menu
        onClick={() => (open ? close(false) : setOpen(true))}
        ref={triggerRef}
        size="icon-sm"
        title="More"
        type="button"
        variant="ghost"
      >
        <MoreHorizontal aria-hidden />
      </Button>
      {placement ? (
        <Popover
          className="grid gap-0.5 p-1"
          id={menuId}
          label={`Actions for ${props.label}`}
          onKeyDown={(event) => {
            if (isImeComposingEvent(event)) return;
            if (event.key === "Tab") {
              close(false);
              return;
            }
            if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
            const items = [
              ...event.currentTarget.querySelectorAll<HTMLButtonElement>(
                "button:not(:disabled)",
              ),
            ];
            if (items.length === 0) return;
            event.preventDefault();
            const index = items.indexOf(
              document.activeElement as HTMLButtonElement,
            );
            const step = event.key === "ArrowDown" ? 1 : -1;
            items[(index + step + items.length) % items.length]?.focus();
          }}
          open={open}
          placement={{
            left: placement.left,
            maxHeight: placement.maxHeight,
            top: placement.top,
            width: placement.width,
          }}
          ref={menuRef}
          role="menu"
        >
          {isTrackedRoundKind(item.event.kind) ? (
            <button
              className={MENU_ITEM_CLASS}
              onClick={() => choose(() => props.onUpdateStatus(item))}
              role="menuitem"
              type="button"
            >
              Update status &amp; notes…
            </button>
          ) : null}
          <button
            className={MENU_ITEM_CLASS}
            onClick={() =>
              choose(() => props.onToggleDone(item, !props.done), true)
            }
            role="menuitem"
            type="button"
          >
            {props.done
              ? "Mark open"
              : item.event.kind === "assessment"
                ? "Mark submitted"
                : item.event.kind === "interview"
                  ? "Mark completed"
                  : "Mark done"}
          </button>
          <button
            className={MENU_ITEM_CLASS}
            onClick={() => choose(() => props.onReschedule(item))}
            role="menuitem"
            type="button"
          >
            Reschedule…
          </button>
          <button
            className={MENU_ITEM_CLASS}
            onClick={() => choose(() => props.onDownloadIcs(item), true)}
            role="menuitem"
            type="button"
          >
            Add to calendar (.ics)
          </button>
          <button
            className={MENU_ITEM_CLASS}
            onClick={() => choose(() => props.onEdit(item))}
            role="menuitem"
            type="button"
          >
            Edit…
          </button>
          <button
            className={MENU_ITEM_CLASS}
            onClick={() => choose(() => props.onOpen(item))}
            role="menuitem"
            type="button"
          >
            Open application
          </button>
          <div
            aria-hidden="true"
            className="my-2 border-t border-(--surface-panel-border)"
          />
          <button
            className={cn(MENU_ITEM_CLASS, "text-destructive")}
            onClick={() => choose(() => props.onDelete(item))}
            role="menuitem"
            type="button"
          >
            Delete
          </button>
        </Popover>
      ) : null}
    </>
  );
}

function useScheduleRowMenu() {
  const menuId = useId();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const close = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  }, []);
  const { isTopmost } = useJobFinderOverlayOwnership({
    active: open,
    close: () => close(true),
  });
  const placement = useBoundedFloatingSurface({
    alignment: "end",
    open,
    preferredWidth: MENU_WIDTH_PX,
    triggerRef,
  });

  useEffect(() => {
    if (!open) return undefined;
    const onPointer = (event: PointerEvent) => {
      const target = event.target;
      if (
        target instanceof Node &&
        !triggerRef.current?.contains(target) &&
        !menuRef.current?.contains(target)
      )
        close(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isImeComposingEvent(event)) return;
      if (event.key !== "Escape" || !isTopmost()) return;
      event.preventDefault();
      event.stopPropagation();
      close(true);
    };
    document.addEventListener("pointerdown", onPointer);
    // Capture, ahead of the detail sheet's own Escape.
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [close, isTopmost, open]);

  const mounted = open && placement !== null;
  useLayoutEffect(() => {
    if (!mounted) return;
    menuRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
  }, [mounted]);

  return { open, menuId, close, setOpen, triggerRef, placement, menuRef };
}
