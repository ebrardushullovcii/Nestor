import { useRef, useState, type ReactNode } from "react";

import { Button } from "@renderer/components/ui/button";
import { cn } from "@renderer/lib/utils";

/** One notice inside the screen's single status bar. */
export type NoticeRow = {
  key: string;
  /** Lower leads: 0 a check that could not run, 1 new updates, 2 information. */
  priority: number;
  icon: ReactNode;
  message: ReactNode;
  messageTitle?: string | undefined;
  actions?: ReactNode;
  dismiss?: ReactNode;
  attrs?: Record<`data-${string}`, string | boolean | undefined>;
};

// 6px above and below every divider between rows (S3), and the 24px xs
// controls stay vertically centred in each row.
const ROW_CLASS =
  "flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 px-3 py-1.5";

/**
 * At most one calm status bar per region (C3): the highest-priority notice
 * leads, the rest fold behind a "+N more" toggle that expands them inline.
 * Every notice keeps all of its own actions and its dismiss control.
 */
export function NoticeStack(props: {
  rows: readonly NoticeRow[];
  /**
   * Keep the bar mounted and animate it open and closed; its negative top
   * margin takes back the parent's `gap-1` while it is closed.
   */
  animate?: boolean;
  className?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const previous = useRef<readonly NoticeRow[]>([]);
  const visible = props.rows.length > 0;
  if (visible) previous.current = props.rows;
  const rows = [...(visible ? props.rows : previous.current)].sort(
    (a, b) => a.priority - b.priority,
  );
  const hidden = rows.length - 1;
  const shown = expanded ? rows : rows.slice(0, 1);

  const bar =
    rows.length > 0 ? (
      <div
        className={cn(
          "min-w-0 rounded-(--radius-field) border border-(--surface-panel-border) bg-card text-xs text-foreground-soft",
          props.animate ? "mt-1" : null,
          props.animate ? null : props.className,
        )}
        data-notice-stack
        data-notice-count={rows.length}
      >
        {shown.map((row, index) => (
          <div
            className={cn(
              ROW_CLASS,
              index > 0 ? "border-t border-(--surface-panel-border)" : null,
            )}
            key={row.key}
            role="status"
            {...row.attrs}
          >
            {row.icon}
            <p
              className="min-w-0 flex-1 break-words text-foreground"
              title={row.messageTitle}
            >
              {row.message}
            </p>
            {row.actions}
            {index === 0 && hidden > 0 ? (
              <Button
                aria-expanded={expanded}
                onClick={() => setExpanded((open) => !open)}
                size="xs"
                type="button"
                variant="ghost"
              >
                {expanded ? "Show less" : `+${hidden} more`}
              </Button>
            ) : null}
            {row.dismiss}
          </div>
        ))}
      </div>
    ) : null;

  if (!props.animate) return visible ? bar : null;
  return (
    <div
      aria-hidden={!visible}
      className={cn(
        "-mt-1 grid min-w-0 transition-[grid-template-rows,opacity] duration-(--duration-base) ease-(--ease-standard) motion-reduce:transition-none",
        visible ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
        props.className,
      )}
      inert={!visible}
    >
      <div className="min-h-0 overflow-clip">{bar}</div>
    </div>
  );
}
