import type { ScheduleEventItem } from "@nestor/contracts";
import { ArrowUpRight, MoreHorizontal } from "lucide-react";
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
} from "react";

import { Button } from "@renderer/components/ui/button";
import { Popover } from "@renderer/components/ui/popover";
import { useBoundedFloatingSurface } from "@renderer/features/job-finder/components/bounded-floating-surface";
import { openUrlInJobFinderBrowser } from "@renderer/features/job-finder/components/open-outside-links";
import { useJobFinderOverlayOwnership } from "@renderer/features/job-finder/lib/job-finder-overlay-ownership";
import { isImeComposingEvent } from "@renderer/features/job-finder/lib/job-finder-shortcuts";
import { isTrackedRoundKind } from "@renderer/features/applications/event-outcome";
import { cn } from "@renderer/lib/cn";

import {
  isBehind,
  isScheduleKind,
  isWebUrl,
  KIND_DOT_CLASS,
  KIND_LABEL,
  rowCue,
  timeCell,
} from "./schedule-model";

export interface ScheduleRowActions {
  onOpen: (item: ScheduleEventItem) => void;
  onToggleDone: (item: ScheduleEventItem, done: boolean) => void;
  onUpdateStatus: (item: ScheduleEventItem) => void;
  onReschedule: (item: ScheduleEventItem) => void;
  onEdit: (item: ScheduleEventItem) => void;
  onDelete: (item: ScheduleEventItem) => void;
  onDownloadIcs: (item: ScheduleEventItem) => void;
}

/** Opens a meeting or submission link only when it is a web address. */
export function openScheduleLink(place: string | null): void {
  if (isWebUrl(place)) openUrlInJobFinderBrowser(place.trim());
}

/**
 * One entry: a fixed time column, the kind's dot, `Company · Event` over the
 * role and at most one quiet cue, at most one quiet action, and `⋯`. A click
 * anywhere but a control opens the application.
 */
export const ScheduleRow = memo(function ScheduleRow(
  props: ScheduleRowActions & {
    item: ScheduleEventItem;
    context: "day" | "section";
    now: Date;
    /** The one meeting starting within the hour (accented, filled Join). */
    imminent: boolean;
    /** Interview already held, still open: Log outcome. */
    awaiting: boolean;
    selected: boolean;
  },
) {
  const { item, now } = props;
  const event = item.event;
  const kind = isScheduleKind(event.kind) ? event.kind : "reminder";
  const time = timeCell(event, now, props.context);
  const cue = rowCue(item, now, props.imminent);
  const done = event.doneAt !== null;
  // A meeting that already ended is never joined: whatever section it is
  // shown in, an open interview past its hour asks for its outcome.
  const awaitingOutcome =
    props.awaiting || (!done && kind === "interview" && isBehind(event, now));
  const trimmedCompany = item.company.trim();
  const trimmedTitle = event.title.trim();
  const titleRepeatsCompany =
    trimmedCompany.length > 0 &&
    trimmedTitle.toLowerCase().startsWith(trimmedCompany.toLowerCase()) &&
    (trimmedTitle.length === trimmedCompany.length ||
      /^[\s:—–\-,·.]/u.test(trimmedTitle.slice(trimmedCompany.length)));
  const line1 = titleRepeatsCompany
    ? trimmedTitle
    : `${item.company} · ${event.title}`;
  const line2 = cue ? `${item.title} · ${cue.text}` : item.title;
  const link = isWebUrl(event.place) ? event.place : null;

  const action = done ? null : awaitingOutcome ? (
    <Button
      onClick={() => props.onUpdateStatus(item)}
      size="sm"
      type="button"
      variant="ghost"
    >
      Log outcome
    </Button>
  ) : link && kind === "interview" ? (
    <Button
      aria-label={`Join ${line1} (opens the meeting link)`}
      onClick={() => openScheduleLink(link)}
      size="sm"
      title={link}
      type="button"
      variant={props.imminent ? "primary" : "ghost"}
    >
      Join
      <ArrowUpRight aria-hidden />
    </Button>
  ) : link ? (
    <Button
      aria-label={`Open ${line1} (opens the link)`}
      onClick={() => openScheduleLink(link)}
      size="sm"
      title={link}
      type="button"
      variant="ghost"
    >
      Open
      <ArrowUpRight aria-hidden />
    </Button>
  ) : kind !== "interview" ? (
    <Button
      aria-label={`Mark ${line1} done`}
      onClick={() => props.onToggleDone(item, true)}
      size="sm"
      type="button"
      variant="ghost"
    >
      Mark done
    </Button>
  ) : null;

  const onRowClick = (clickEvent: MouseEvent<HTMLLIElement>) => {
    const target = clickEvent.target;
    // Controls (and the portalled menu, whose events bubble here) act alone.
    if (
      target instanceof Element &&
      target.closest("button, a, input, [role='menu']")
    )
      return;
    props.onOpen(item);
  };

  return (
    // The row's own button carries keyboard access; the wider click target
    // only repeats it for the pointer.
    <li
      className={cn(
        "flex min-h-14 min-w-0 cursor-pointer items-center gap-3 px-3.5 py-2.5 transition-colors duration-(--duration-fast) hover:bg-accent/70",
        props.selected && "bg-(--accent-tint) hover:bg-(--accent-tint)",
      )}
      data-schedule-event-id={event.id}
      data-schedule-kind={kind}
      data-schedule-row
      data-schedule-row-done={done || undefined}
      data-selected={props.selected || undefined}
      onClick={onRowClick}
    >
      <span className="grid w-24 shrink-0 tabular-nums" data-schedule-time>
        <span
          className={cn(
            "truncate text-(length:--text-small) leading-5",
            kind === "interview"
              ? "font-medium text-foreground"
              : "text-foreground-soft",
          )}
          title={
            time.secondary ? `${time.primary} ${time.secondary}` : time.primary
          }
        >
          {time.primary}
        </span>
        {time.secondary ? (
          <span className="truncate text-xs leading-4 text-foreground-soft">
            {time.secondary}
          </span>
        ) : null}
      </span>
      <span
        aria-hidden="true"
        className={cn("size-1.5 shrink-0 rounded-full", KIND_DOT_CLASS[kind])}
      />
      <div className="grid min-w-0 flex-1">
        <button
          aria-label={`${KIND_LABEL[kind]}: ${line1}. ${line2}. Open the application`}
          className="flex min-h-6 min-w-0 w-full items-center rounded-(--radius-small) text-left outline-none focus-ring"
          data-schedule-row-open
          onClick={() => props.onOpen(item)}
          type="button"
        >
          <span
            className={cn(
              "line-clamp-2 text-sm leading-5 font-medium break-words",
              done ? "text-foreground-soft" : "text-foreground",
            )}
            title={line1}
          >
            {line1}
          </span>
        </button>
        <span
          className="truncate text-(length:--text-small) leading-5 text-foreground-soft"
          title={line2}
        >
          {item.title}
          {cue ? (
            <>
              {" · "}
              <span
                className={cn(
                  cue.kind === "imminent" && "font-medium text-primary",
                )}
                data-schedule-cue={cue.kind}
              >
                {cue.text}
              </span>
            </>
          ) : null}
        </span>
      </div>
      {action ? <span className="shrink-0">{action}</span> : null}
      <ScheduleRowMenu {...props} done={done} label={line1} />
    </li>
  );
});

const MENU_WIDTH_PX = 224;
const MENU_ITEM_CLASS =
  "flex h-8 w-full items-center gap-2 rounded-(--radius-small) px-2 text-left text-(length:--text-small) text-foreground outline-none hover:bg-accent focus-visible:bg-accent";

function ScheduleRowMenu(
  props: ScheduleRowActions & {
    item: ScheduleEventItem;
    done: boolean;
    label: string;
  },
) {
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
