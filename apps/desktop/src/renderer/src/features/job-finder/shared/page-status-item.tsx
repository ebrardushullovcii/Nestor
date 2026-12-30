import { Button } from "@renderer/components/ui/button";
import { TextLink } from "@renderer/components/ui/text-link";
import { cn } from "@renderer/lib/cn";
import { Link } from "react-router-dom";

export type PageStatusTone = "critical" | "warning" | "info";

export type PageStatusAction =
  | {
      readonly kind: "link";
      readonly label: string;
      /** A route in the app; the link leads to the screen that owns the detail. */
      readonly to: string;
    }
  | {
      readonly kind: "link";
      readonly label: string;
      readonly onClick: () => void;
    }
  | {
      /** A page-level action done right here, such as Resume activity. */
      readonly kind: "button";
      readonly label: string;
      readonly onClick: () => void;
      readonly disabled?: boolean;
      readonly pending?: boolean;
    };

export interface PageStatusItem {
  readonly id: string;
  readonly tone?: PageStatusTone;
  readonly text: string;
  readonly action?: PageStatusAction;
  /**
   * An id for the item's text on the line, so a control the condition
   * disables can name it with `aria-describedby`.
   */
  readonly textId?: string;
  /**
   * Called when the person hides the item, for a screen that remembers the
   * choice for longer than this visit.
   */
  readonly onHide?: () => void;
}

const TONE_DOT_CLASS: Record<PageStatusTone, string> = {
  critical: "bg-destructive",
  warning: "bg-(--warning-text)",
  info: "bg-(--info-text)",
};

/** The flex gap between items, in px (`gap-x-3`). */
export function StatusAction(props: {
  action: PageStatusAction;
  asButton: boolean;
}) {
  const { action } = props;
  if (action.kind === "button" && props.asButton) {
    return (
      <Button
        className="shrink-0"
        disabled={action.disabled ?? false}
        onClick={action.onClick}
        pending={action.pending ?? false}
        size="xs"
        type="button"
        variant="outline"
      >
        {action.label}
      </Button>
    );
  }
  if ("to" in action) {
    return (
      <TextLink asChild className="shrink-0">
        <Link to={action.to}>{action.label}</Link>
      </TextLink>
    );
  }
  return (
    <TextLink
      className="shrink-0"
      disabled={action.kind === "button" ? (action.disabled ?? false) : false}
      onClick={action.onClick}
    >
      {action.label}
    </TextLink>
  );
}

export function StatusDot({ tone }: { tone: PageStatusTone | undefined }) {
  if (!tone) return null;
  return (
    <span
      aria-hidden="true"
      className={cn("size-2 shrink-0 rounded-full", TONE_DOT_CLASS[tone])}
      data-page-status-dot={tone}
    />
  );
}
