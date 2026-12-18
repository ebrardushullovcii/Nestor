import { ChevronDown, ChevronUp } from "lucide-react";
import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { cn } from "@renderer/lib/cn";

/**
 * One line of the resume pane's note strip: a label and the note, cut to one
 * line until the person asks for the rest. The whole note is always in the
 * page (read aloud, found by search); only its height changes. Above the
 * paper, seven lines of prose cost the resume a quarter of the pane.
 */
export function CompactNote(props: {
  label: string;
  text: string;
  /** What the note is, for the toggle's name ("the work eligibility note"). */
  subject: string;
  tone?: "neutral" | "warning";
  role?: "status";
  /** Test and styling hooks the note kept from its old paragraph. */
  dataAttributes?: Record<`data-${string}`, string>;
}) {
  const textId = useId();
  const textRef = useRef<HTMLSpanElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflowing, setOverflowing] = useState(false);
  useLayoutEffect(() => {
    const node = textRef.current;
    if (!node || expanded) return undefined;
    const measure = () => setOverflowing(node.scrollWidth > node.clientWidth + 1);
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [expanded, props.text]);

  return (
    <div
      className={cn(
        "flex min-w-0 flex-1 items-start gap-2 px-2.5 py-0.5 text-xs leading-5",
        props.tone === "warning"
          ? "bg-(--warning-surface) text-(--warning-text)"
          : "bg-(--surface-panel-shell)",
      )}
      data-compact-note
      data-compact-note-expanded={expanded ? "true" : "false"}
      role={props.role}
      {...props.dataAttributes}
    >
      <strong
        className={cn(
          "shrink-0 font-medium",
          props.tone === "warning" ? "text-(--warning-text)" : "text-foreground",
        )}
      >
        {props.label}
      </strong>
      <span
        className={cn(
          "min-w-0 flex-1",
          props.tone !== "warning" && "text-foreground-soft",
          expanded ? "whitespace-pre-line break-words" : "truncate",
        )}
        id={textId}
        ref={textRef}
        title={expanded ? undefined : props.text}
      >
        {props.text}
      </span>
      {overflowing || expanded ? (
        <button
          aria-controls={textId}
          aria-expanded={expanded}
          aria-label={
            expanded ? `Hide ${props.subject}` : `Show ${props.subject}`
          }
          className="inline-flex shrink-0 items-center gap-0.5 rounded-(--radius-small) px-1 text-xs font-medium text-foreground-soft outline-none hover:text-foreground focus-ring"
          onClick={() => setExpanded((open) => !open)}
          type="button"
        >
          {expanded ? "Hide" : "Show details"}
          {expanded ? (
            <ChevronUp aria-hidden className="size-3" />
          ) : (
            <ChevronDown aria-hidden className="size-3" />
          )}
        </button>
      ) : null}
    </div>
  );
}

/**
 * The quiet strip that holds the pane's notes on hairlines, one line each.
 * It draws nothing while none of its notes has anything to say. A wide pane
 * lays the notes two to a row (an odd last one takes the whole row), so five
 * notices at once cost the paper three 24px lines, not five, and none is
 * squeezed to a few words. The hairlines are the strip's own colour showing
 * through a 1px gap, so each note carries its own background.
 * Its dismiss buttons are 20px, as tall as the line's text and actions, so
 * a row stays 24px instead of growing to 28px around a 24px ×.
 */
export function CompactNoteStrip(props: { children: ReactNode }) {
  return (
    <div
      className="grid shrink-0 grid-cols-1 gap-px overflow-hidden rounded-(--radius-field) border border-(--surface-panel-border) bg-(--surface-panel-border) empty:hidden @2xl/resume:grid-cols-2 @2xl/resume:[&>*:last-child:nth-child(odd)]:col-span-2 [&_[data-resume-notice-dismiss]]:size-5"
      data-resume-note-strip
    >
      {props.children}
    </div>
  );
}
