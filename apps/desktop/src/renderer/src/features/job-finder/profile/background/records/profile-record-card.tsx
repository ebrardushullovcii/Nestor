import { useEffect, useId, useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { ProfileStatusText } from "../../workspace/profile-status-text";
import { cn } from "@renderer/lib/cn";

interface ProfileRecordCardProps {
  children: ReactNode;
  className?: string;
  id?: string;
  // Only applied on mount. Later changes never collapse an open card; pass
  // forceOpenSignal to open an existing card explicitly (for example right
  // after appending it).
  defaultOpen?: boolean;
  forceOpenSignal?: string | null;
  summary?: string;
  title: string;
  statusLabel?: string | undefined;
}

export function ProfileRecordCard({
  children,
  className,
  id,
  defaultOpen = false,
  forceOpenSignal = null,
  summary,
  title,
  statusLabel,
}: ProfileRecordCardProps) {
  const titleId = useId();
  const [isOpen, setIsOpen] = useState(defaultOpen);
  // A closed card's fields are mounted the first time it opens, not before:
  // Work history and Background drew every role's full editor up front
  // (about 1,500 nodes) behind collapsed cards nobody had opened. Values live
  // in the form, so an unopened card loses nothing.
  const [hasOpened, setHasOpened] = useState(defaultOpen);
  const detailSummary = summary?.trim() || "Review and edit this entry.";

  useEffect(() => {
    if (forceOpenSignal) {
      setIsOpen(true);
      setHasOpened(true);
    }
  }, [forceOpenSignal]);

  return (
    <details
      id={id}
      aria-labelledby={titleId}
      className={cn(
        "group min-w-0 border-b border-(--border-subtle) pb-3 last:border-b-0 last:pb-0 [&_summary::-webkit-details-marker]:hidden",
        className,
      )}
      onToggle={(event) => {
        const open = event.currentTarget.open;
        setIsOpen(open);
        if (open) setHasOpened(true);
      }}
      open={isOpen}
    >
      {/* The shared disclosure's summary: a leading chevron on the title's
          first line that turns a quarter on open, the same focus ring and
          hover, the whole row the target. */}
      <summary
        className="-mx-2 flex cursor-pointer list-none items-start gap-2 rounded-(--radius-button) px-2 py-2 outline-none select-none hover:bg-accent/50 focus-ring"
        data-slot="disclosure-summary"
        // Mount the fields on the press itself, before the toggle event, so
        // the opened card paints with its fields in the same frame.
        onClick={() => setHasOpened(true)}
      >
        <ChevronRight
          aria-hidden="true"
          className="mt-1 size-4 shrink-0 text-foreground-soft opacity-75 transition-transform duration-(--duration-base) ease-(--ease-standard) [details[open]>summary>&]:rotate-90"
        />
        <span className="grid min-w-0 gap-1">
          <span
            id={titleId}
            className="text-base font-semibold text-(--text-headline)"
          >
            {title}
          </span>
          {statusLabel ? (
            <ProfileStatusText tone="warning">{statusLabel}</ProfileStatusText>
          ) : null}
          <span className="text-(length:--text-description) leading-5 text-foreground-muted">
            {detailSummary}
          </span>
        </span>
      </summary>

      <div className="mt-3 grid gap-4 [&_button[role]:focus]:outline-2 [&_button[role]:focus]:outline-offset-2 [&_button[role]:focus]:outline-ring">
        {isOpen || hasOpened ? children : null}
      </div>
    </details>
  );
}
