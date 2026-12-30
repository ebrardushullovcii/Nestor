import { HintTip } from "@renderer/components/ui/tooltip";
import { ChevronDown, MailCheck } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { cn } from "@renderer/lib/cn";
import type { ReplyTrackingProps } from "./reply-tracking-props";

export function ReplyTrackingTrigger({
  warning,
  props,
  name,
  hasAttention,
  setOpen,
}: {
  warning: string | null;
  props: ReplyTrackingProps;
  name: string;
  hasAttention: boolean;
  setOpen: (next: boolean) => void;
}) {
  return (
    <HintTip
      content={
        warning ??
        (props.review
          ? name
          : hasAttention
            ? "Review email updates and manage automatic reply checks"
            : "Manage automatic reply checks and review changes")
      }
    >
      <Button
        aria-haspopup="dialog"
        aria-label={name}
        size={props.review ? "xs" : props.adjacent ? "icon-sm" : "toolbar"}
        variant="outline"
        onClick={() => setOpen(true)}
        className={props.adjacent ? "-ml-px rounded-l-none" : undefined}
      >
        {props.review ? (
          name
        ) : props.adjacent ? (
          <ChevronDown aria-hidden />
        ) : (
          <>
            <MailCheck aria-hidden />
            Reply tracking
          </>
        )}
        {warning || hasAttention ? (
          <span
            aria-hidden
            className={cn(
              "pointer-events-none absolute -top-1 -right-1 size-2 rounded-full ring-2 ring-background",
              warning ? "bg-(--warning-text)" : "bg-primary-fill",
            )}
          />
        ) : null}
      </Button>
    </HintTip>
  );
}
