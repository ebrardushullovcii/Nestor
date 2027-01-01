import { Check, CircleStop, RotateCcw, Sparkles, X } from "lucide-react";
import type { MenuAction } from "../../shared/tools/action-menu";
import type { ApplyActionBusy } from "./application-action-types";

export function applicationMenuActions(options: {
  canRefill: boolean | undefined;
  canReopen: boolean;
  canSettle: boolean;
  canReportOwnSend: boolean;
  canRetry: boolean;
  canStop: boolean;
  retryLeads: boolean;
  unconfirmed: boolean;
  busy: ApplyActionBusy;
  stopLabel: string;
  refill: () => Promise<void>;
  reopen: () => Promise<void>;
  settle: (sent: boolean) => Promise<void>;
  retry: () => Promise<void>;
  act: (kind: "stop") => Promise<void>;
}): MenuAction[] {
  const disabled = options.busy !== null;
  const actions: MenuAction[] = [];
  if (options.canRefill)
    actions.push({
      label: "Refill for review",
      icon: Sparkles,
      disabled,
      title:
        "Did the form open blank? Ask Nestor to use AI to fill it again with the answers and files from your last attempt. You can review it before sending.",
      onSelect: () => void options.refill(),
    });
  // An unconfirmed send shows these two beside "Check site" instead.
  if (options.canSettle && !options.unconfirmed) {
    if (!options.canReportOwnSend)
      actions.push({
        label: "It went through",
        icon: Check,
        disabled,
        title: "Record that you verified the application went through.",
        onSelect: () => void options.settle(true),
      });
    actions.push({
      label: "It didn’t go through",
      icon: X,
      disabled,
      title: "Record that you verified the application did not go through.",
      onSelect: () => void options.settle(false),
    });
    if (options.canRetry && !options.retryLeads)
      actions.push({
        label: "Apply again",
        icon: RotateCcw,
        disabled,
        title: "Start a new application attempt.",
        onSelect: () => void options.retry(),
      });
  }
  if (options.canReopen)
    actions.push({
      label: "Reopen for checking",
      icon: RotateCcw,
      disabled,
      title:
        "Reopens this for checking without sending again. The earlier record stays in Send history.",
      onSelect: () => void options.reopen(),
    });
  if (options.canStop)
    actions.push({
      label: options.stopLabel,
      icon: CircleStop,
      disabled,
      title: "Stop the current work on this application.",
      destructive: true,
      onSelect: () => void options.act("stop"),
    });
  return actions.map((action) => ({ ...action, restoreFocus: true }));
}
