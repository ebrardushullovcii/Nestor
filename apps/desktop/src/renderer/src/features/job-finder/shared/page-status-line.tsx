import { Button } from "@renderer/components/ui/button";
import { cn } from "@renderer/lib/cn";
import { X } from "lucide-react";
import { useEffect } from "react";
import {
  StatusAction,
  StatusDot,
  type PageStatusItem,
} from "./page-status-item";
import { PageStatusOverflow } from "./page-status-overflow";
import { usePageStatusFit } from "./use-page-status-fit";
import {
  usePageStatusItemDismissal,
  usePageStatusItems,
} from "./use-page-status-items";
import { usePageStatusOverflow } from "./use-page-status-overflow";

export function PageStatusLine(props: {
  className?: string;
  items: readonly PageStatusItem[];
}) {
  const items = usePageStatusItems(props.items);
  const { shownItems, buttonItemId } = items;
  const fit = usePageStatusFit(shownItems);
  const { lineRef, moreRef, fitCount } = fit;
  const overflow = usePageStatusOverflow(moreRef);
  const { isPopoverOpen, setPopoverOpen, closePopover } = overflow;
  const hideItem = usePageStatusItemDismissal(items, fit, overflow);
  useEffect(() => {
    if (shownItems.length === 0 && isPopoverOpen) setPopoverOpen(false);
  }, [isPopoverOpen, shownItems.length]);

  if (shownItems.length === 0) {
    return null;
  }

  const visibleCount = fitCount ?? shownItems.length;
  const visibleItems = shownItems.slice(0, visibleCount);
  const overflowCount = shownItems.length - visibleItems.length;

  return (
    <div
      aria-live="polite"
      className={cn(
        // Clipped sideways only, so focus rings above and below a control
        // stay visible.
        "mt-1.5 flex h-6 min-w-0 items-center gap-x-3 overflow-x-clip whitespace-nowrap text-(length:--text-small) leading-5 text-foreground-soft",
        props.className,
      )}
      data-page-header-status
      ref={lineRef}
      role="status"
      tabIndex={-1}
    >
      {visibleItems.map((item, index) => (
        <span
          className={cn(
            "group/status-item inline-flex min-w-0 items-center gap-1.5",
            // Every item is measured at its full width. Once the fit is known
            // only the first item may shrink; it truncates instead of the
            // line wrapping.
            index === 0 && fitCount !== null ? "shrink" : "shrink-0",
          )}
          data-page-status-item={item.id}
          data-tone={item.tone ?? "neutral"}
          key={item.id}
        >
          {index > 0 ? (
            <span aria-hidden="true" className="mr-1.5 text-foreground-muted">
              ·
            </span>
          ) : null}
          <StatusDot tone={item.tone} />
          <span
            className={cn(
              "min-w-0 truncate",
              item.tone === "critical" && "text-foreground",
            )}
            {...(item.textId ? { id: item.textId } : {})}
            title={item.text}
          >
            {item.text}
          </span>
          {item.action ? (
            <StatusAction
              action={item.action}
              asButton={item.id === buttonItemId}
            />
          ) : null}
          {/* Zero width until the item is hovered or the button has keyboard
              focus, so hiding an item costs no room on the line. */}
          <button
            aria-label={`Hide for now: ${item.text}`}
            className="-ml-1.5 inline-flex h-6 w-0 shrink-0 items-center justify-center overflow-hidden rounded-(--radius-small) text-foreground-muted opacity-0 outline-none hover:bg-secondary hover:text-foreground focus-visible:ml-0 focus-visible:w-6 focus-visible:opacity-100 focus-ring group-hover/status-item:ml-0 group-hover/status-item:w-6 group-hover/status-item:opacity-100"
            data-page-status-hide
            onClick={() => hideItem(item.id)}
            type="button"
          >
            <X aria-hidden="true" className="size-3" />
          </button>
        </span>
      ))}
      {overflowCount > 0 ? (
        <Button
          aria-expanded={isPopoverOpen}
          aria-haspopup="dialog"
          className="shrink-0"
          data-page-status-more
          onClick={() => {
            if (isPopoverOpen) closePopover(true);
            else setPopoverOpen(true);
          }}
          ref={moreRef}
          size="xs"
          type="button"
          variant="ghost"
        >
          +{overflowCount} more
        </Button>
      ) : null}

      <PageStatusOverflow
        overflow={overflow}
        overflowCount={overflowCount}
        shownItems={shownItems}
        buttonItemId={buttonItemId}
        hideItem={hideItem}
      />
    </div>
  );
}

export type { PageStatusAction, PageStatusItem } from "./page-status-item";
