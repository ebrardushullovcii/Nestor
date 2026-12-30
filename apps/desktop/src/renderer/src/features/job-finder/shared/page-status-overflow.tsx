import { Button } from "@renderer/components/ui/button";
import { Popover } from "@renderer/components/ui/popover";
import { cn } from "@renderer/lib/cn";
import { isImeComposingEvent } from "./job-finder-shortcuts";
import {
  StatusAction,
  StatusDot,
  type PageStatusItem,
} from "./page-status-item";
import type { usePageStatusOverflow } from "./use-page-status-overflow";

export function PageStatusOverflow({
  overflow,
  overflowCount,
  shownItems,
  buttonItemId,
  hideItem,
}: {
  overflow: ReturnType<typeof usePageStatusOverflow>;
  overflowCount: number;
  shownItems: PageStatusItem[];
  buttonItemId: string | null;
  hideItem: (id: string) => void;
}) {
  const { placement, popoverRef, isPopoverOpen, closePopover } = overflow;
  return placement && overflowCount > 0 ? (
    <Popover
      className="grid gap-1 p-2"
      data-page-status-popover
      label="Everything on this page's status line"
      open={isPopoverOpen}
      onKeyDown={(event) => {
        if (event.key !== "Tab" || isImeComposingEvent(event)) return;
        const controls = Array.from(
          event.currentTarget.querySelectorAll<HTMLElement>(
            "button:not(:disabled), a[href]",
          ),
        );
        const edge = event.shiftKey ? controls[0] : controls.at(-1);
        if (document.activeElement === edge) {
          event.preventDefault();
          closePopover(true);
        }
      }}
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
        {shownItems.map((item) => (
          <li
            className="flex items-start gap-2 rounded-(--radius-small) px-2 py-1.5 text-(length:--text-small) leading-5"
            key={item.id}
          >
            <span className="mt-1.5 flex size-2 shrink-0">
              <StatusDot tone={item.tone} />
            </span>
            <span className="grid min-w-0 flex-1 gap-1">
              <span
                className={cn(
                  "text-foreground-soft",
                  item.tone === "critical" && "text-foreground",
                )}
              >
                {item.text}
              </span>
              {item.action ? (
                <span>
                  <StatusAction
                    action={item.action}
                    asButton={item.id === buttonItemId}
                  />
                </span>
              ) : null}
            </span>
            <Button
              aria-label={`Hide for now: ${item.text}`}
              className="shrink-0"
              onClick={() => hideItem(item.id)}
              size="xs"
              type="button"
              variant="ghost"
            >
              Hide
            </Button>
          </li>
        ))}
      </ul>
    </Popover>
  ) : null;
}
