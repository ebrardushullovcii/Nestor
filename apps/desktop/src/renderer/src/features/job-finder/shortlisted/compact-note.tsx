import type { RefObject } from "react";
import { ChevronDown } from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { Popover } from "@renderer/components/ui/popover";
import { useBoundedFloatingSurface } from "../shared/bounded-floating-surface";
import { useJobFinderOverlayOwnership } from "../shared/job-finder-overlay-ownership";
import { isImeComposingEvent } from "../shared/job-finder-shortcuts";
import { cn } from "@renderer/lib/cn";

type NoteTone = "neutral" | "warning" | "critical";

/**
 * Every line of the note strip sits on the pane's own calm surface in
 * ordinary ink. Tone is a 6px dot before the label, never a fill: five amber
 * rows of amber text read as one alarm and hid which line needed the person.
 */
const NOTE_ROW_CLASS =
  "flex min-w-0 flex-1 gap-2 bg-(--surface-panel-shell) px-2.5 py-1 text-xs leading-5 text-foreground-soft";

const STRIP_CLASS =
  "grid shrink-0 grid-cols-1 gap-px overflow-hidden rounded-(--radius-field) border border-(--surface-panel-border) bg-(--surface-panel-border)";

const POPOVER_MIN_WIDTH_PX = 320;
const POPOVER_MAX_WIDTH_PX = 560;
const POPOVER_DESIRED_HEIGHT_PX = 320;

/**
 * The tone dot. Its wrapper is one line box tall (`h-lh`), so the dot sits on
 * the centre of the first line in a wrapped note without a pixel nudge.
 */
export function NoteDot(props: { tone: NoteTone }) {
  if (props.tone === "neutral") return null;
  return (
    <span
      aria-hidden="true"
      className="-mr-0.5 flex h-lh shrink-0 items-center"
    >
      <span
        className={cn(
          "size-1.5 rounded-full",
          props.tone === "critical" ? "bg-destructive" : "bg-(--warning-text)",
        )}
        data-note-dot={props.tone}
      />
    </span>
  );
}

export interface CompactNoteItem {
  id: string;
  label?: string | undefined;
  text: string;
  /** Optional accessible subject for the single-item "Show details" trigger. */
  subject?: string | undefined;
  tone?: NoteTone | undefined;
  role?: "status" | undefined;
  dataAttributes?: Record<`data-${string}`, string> | undefined;
  action?: ReactNode | undefined;
  dismiss?: ReactNode | undefined;
}

/**
 * The quiet strip that holds the pane's notes on hairlines. It is always one
 * line (<= 32px): the top-priority notice, its own action and a `Show
 * details` / `Details (+N)` trigger when the sentence is cut or more notices
 * wait. The trigger (or the cut sentence itself) opens an anchored popover
 * with every notice in full and every action, laid over the paper instead of
 * pushing it down.
 */
export function CompactNoteStrip(props: {
  items?: readonly CompactNoteItem[];
  children?: ReactNode;
}) {
  if (props.items !== undefined) {
    if (props.items.length === 0) return null;
    return <NoteStripLine items={props.items} />;
  }
  return (
    <div className={cn(STRIP_CLASS, "empty:hidden")} data-resume-note-strip>
      {props.children}
    </div>
  );
}

function NoteText(props: { item: CompactNoteItem }) {
  return (
    <>
      {props.item.label ? (
        <>
          <strong className="font-medium text-foreground">
            {props.item.label}
          </strong>{" "}
        </>
      ) : null}
      {props.item.text}
    </>
  );
}

function NoteStripLine(props: { items: readonly CompactNoteItem[] }) {
  const { items } = props;
  const [primary, ...rest] = items as [CompactNoteItem, ...CompactNoteItem[]];
  const {
    popoverId,
    stripRef,
    textRef,
    triggerRef,
    popoverRef,
    overflowing,
    open,
    expandable,
    closePopover,
    openPopover,
    placement,
  } = useNoteStripPopover({ primary, rest });
  const triggerLabel =
    rest.length > 0 ? `Details (+${rest.length})` : "Show details";
  const triggerName =
    rest.length > 0
      ? `Show all ${items.length} notices`
      : `Show ${primary.subject ?? "the full notice"}`;
  const fullPrimary = primary.label
    ? `${primary.label} ${primary.text}`
    : primary.text;

  return (
    <div
      className={STRIP_CLASS}
      data-resume-note-strip
      data-resume-note-strip-expanded={open ? "true" : "false"}
      ref={stripRef}
    >
      <div
        className={cn(NOTE_ROW_CLASS, "items-center")}
        data-compact-note
        data-compact-note-expanded={open ? "true" : "false"}
        data-note-tone={primary.tone ?? "neutral"}
        role={primary.role}
        {...primary.dataAttributes}
      >
        <NoteDot tone={primary.tone ?? "neutral"} />
        {/* The cut sentence opens the rest too; the trigger is the keyboard
            way in, so this span stays out of the Tab order. */}
        {/* The line never ends mid-word beside its own button ("Check the
            assumpt… [Show assumptions]"): when the whole sentence does not
            fit, its label (a complete phrase) stands alone and the rest
            waits behind Show details. An invisible copy of the whole
            sentence is what gets measured, so the choice never flips back
            and forth. */}
        <span
          className={cn(
            "relative min-w-0 flex-1",
            expandable && "cursor-pointer",
          )}
          onClick={() => {
            if (!expandable) return;
            if (open) closePopover(false);
            else openPopover();
          }}
          title={fullPrimary}
        >
          <span
            aria-hidden="true"
            className="invisible absolute inset-x-0 top-0 overflow-hidden whitespace-nowrap"
            ref={textRef}
          >
            <NoteText item={primary} />
          </span>
          <span className="block truncate">
            {overflowing && primary.label ? (
              <>
                <strong className="font-medium text-foreground">
                  {primary.label}
                </strong>
                <span className="sr-only"> {primary.text}</span>
              </>
            ) : (
              <NoteText item={primary} />
            )}
          </span>
        </span>
        {primary.action ? (
          <span className="inline-flex shrink-0 items-center gap-1">
            {primary.action}
          </span>
        ) : null}
        {expandable ? (
          <button
            aria-controls={open ? popoverId : undefined}
            aria-expanded={open}
            aria-haspopup="dialog"
            aria-label={triggerName}
            className="inline-flex h-6 shrink-0 items-center gap-0.5 rounded-(--radius-small) px-1.5 text-xs font-medium text-foreground-soft outline-none hover:bg-(--surface-fill-chip) hover:text-foreground focus-ring"
            data-resume-notes-toggle
            onClick={() => {
              if (open) closePopover(true);
              else openPopover();
            }}
            ref={triggerRef}
            title={
              rest.length > 0
                ? rest.map((item) => item.label || item.text).join(" · ")
                : undefined
            }
            type="button"
          >
            {triggerLabel}
            <ChevronDown aria-hidden className="size-3" />
          </button>
        ) : null}
        {primary.dismiss}
        {/* Non-interactive summaries keep the other notices announced to
            assistive tech and discoverable by notice hooks without putting
            hidden buttons into the Tab order. */}
        {rest.map((item) => (
          <span
            className="sr-only"
            key={item.id}
            role={item.role}
            {...item.dataAttributes}
          >
            {item.label ? `${item.label}: ${item.text}` : item.text}
          </span>
        ))}
      </div>
      {
        <ExpandedNoteStrip
          placement={placement}
          popoverId={popoverId}
          rest={rest}
          fullPrimary={fullPrimary}
          closePopover={closePopover}
          open={open}
          popoverRef={popoverRef}
          items={items}
        />
      }
    </div>
  );
}

function useNoteStripPopover({
  primary,
  rest,
}: {
  primary: CompactNoteItem;
  rest: CompactNoteItem[];
}) {
  const popoverId = useId();
  const stripRef = useRef<HTMLDivElement | null>(null);
  const textRef = useRef<HTMLSpanElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const [overflowing, setOverflowing] = useState(false);
  const [open, setOpen] = useState(false);
  const [popoverWidth, setPopoverWidth] = useState(POPOVER_MIN_WIDTH_PX);

  useLayoutEffect(() => {
    const node = textRef.current;
    if (!node) return undefined;
    const measure = () =>
      setOverflowing(node.scrollWidth > node.clientWidth + 1);
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [primary.text, primary.label]);

  const expandable = overflowing || rest.length > 0;
  const closePopover = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  }, []);
  const openPopover = useCallback(() => {
    const width = stripRef.current?.offsetWidth ?? POPOVER_MIN_WIDTH_PX;
    setPopoverWidth(
      Math.min(POPOVER_MAX_WIDTH_PX, Math.max(POPOVER_MIN_WIDTH_PX, width)),
    );
    setOpen(true);
  }, []);

  const { isTopmost } = useJobFinderOverlayOwnership({
    active: open,
    close: () => closePopover(true),
  });
  const placement = useBoundedFloatingSurface({
    alignment: "start",
    desiredHeight: POPOVER_DESIRED_HEIGHT_PX,
    open,
    preferredWidth: popoverWidth,
    triggerRef: stripRef,
  });

  // A notice dismissed from the popover can leave nothing more to show.
  useEffect(() => {
    if (open && !expandable) setOpen(false);
  }, [expandable, open]);

  useEffect(() => {
    if (!open) return undefined;
    const closeOnOutsidePress = (event: PointerEvent) => {
      const target = event.target;
      if (
        target instanceof Node &&
        !stripRef.current?.contains(target) &&
        !popoverRef.current?.contains(target)
      ) {
        closePopover(false);
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isImeComposingEvent(event)) return;
      if (event.key !== "Escape" || !isTopmost()) return;
      event.preventDefault();
      closePopover(true);
    };
    document.addEventListener("pointerdown", closeOnOutsidePress);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsidePress);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [closePopover, isTopmost, open]);

  const mounted = open && placement !== null;
  useLayoutEffect(() => {
    if (!mounted) return;
    popoverRef.current
      ?.querySelector<HTMLElement>("button:not(:disabled), a[href]")
      ?.focus();
  }, [mounted]);

  return {
    popoverId,
    stripRef,
    textRef,
    triggerRef,
    popoverRef,
    overflowing,
    open,
    expandable,
    closePopover,
    openPopover,
    placement,
  };
}

interface ExpandedNoteStripProps {
  placement: ReturnType<typeof useBoundedFloatingSurface>;
  popoverId: string;
  rest: CompactNoteItem[];
  fullPrimary: string;
  closePopover: (restoreFocus: boolean) => void;
  open: boolean;
  popoverRef: RefObject<HTMLDivElement | null>;
  items: readonly CompactNoteItem[];
}

function ExpandedNoteStrip({
  placement,
  popoverId,
  rest,
  fullPrimary,
  closePopover,
  open,
  popoverRef,
  items,
}: ExpandedNoteStripProps) {
  return placement ? (
    <Popover
      className="grid gap-1 p-1.5"
      data-resume-note-popover
      id={popoverId}
      label={rest.length > 0 ? "All notices for this resume" : fullPrimary}
      onKeyDown={(event) => {
        if (event.key !== "Tab" || isImeComposingEvent(event)) return;
        const controls = Array.from(
          event.currentTarget.querySelectorAll<HTMLElement>(
            "button:not(:disabled), a[href]",
          ),
        );
        const edge = event.shiftKey ? controls[0] : controls.at(-1);
        if (!edge || document.activeElement === edge) {
          event.preventDefault();
          closePopover(true);
        }
      }}
      open={open}
      placement={{
        left: placement.left,
        maxHeight: placement.maxHeight,
        top: placement.top,
        width: placement.width,
      }}
      ref={popoverRef}
      role="dialog"
    >
      <ul className="grid gap-1">
        {items.map((item) => (
          <li
            className="flex items-start gap-2 rounded-(--radius-small) px-2 py-1 text-xs leading-5 text-foreground-soft"
            data-note-tone={item.tone ?? "neutral"}
            key={item.id}
          >
            <NoteDot tone={item.tone ?? "neutral"} />
            <span className="grid min-w-0 flex-1 gap-1">
              <span className="whitespace-pre-line break-words">
                <NoteText item={item} />
              </span>
              {item.action ? (
                <span className="flex flex-wrap items-center gap-1">
                  {item.action}
                </span>
              ) : null}
            </span>
            {item.dismiss}
          </li>
        ))}
      </ul>
    </Popover>
  ) : null;
}
