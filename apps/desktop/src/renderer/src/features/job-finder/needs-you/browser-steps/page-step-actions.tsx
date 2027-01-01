import type { NeedsYouTriageItem } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { ArrowRight } from "lucide-react";
import type { NavigateFunction } from "react-router-dom";
import { CONFIRM_STEP_DONE_ACTION } from "../../shared/navigation/job-finder-browser-handoff-copy";
import { itemDetailsRoute } from "../../shared/triage-format";
import type { SiteCheck } from "../../shared/notices/work-through";

export function PageStepActions({
  onlyFailures,
  disabled,
  openPage,
  working,
  task,
  application,
  props,
  reportResult,
  sourceCheck,
  accessCheck,
  checkNow,
  navigate,
}: {
  onlyFailures: boolean;
  disabled: boolean;
  openPage: (inNestor?: boolean) => Promise<void>;
  working: "sent" | "check" | "open" | "unsent" | null;
  task: NeedsYouTriageItem["task"];
  application: NeedsYouTriageItem["applications"][number] | undefined;
  props: {
    openInNestor: boolean | null;
    item: NeedsYouTriageItem;
    busy: boolean;
    selected: boolean;
    onSelect: (on: boolean) => void;
    onPark: () => void;
    onSkip: () => void;
    onResolved: () => void;
  };
  reportResult: (sent: boolean) => Promise<void>;
  sourceCheck: SiteCheck | undefined;
  accessCheck: "queued" | "checking" | undefined;
  checkNow: () => Promise<void>;
  navigate: NavigateFunction;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2 pl-7">
      {!onlyFailures ? (
        <Button disabled={disabled} onClick={() => void openPage()} size="sm">
          {working === "open"
            ? "Opening…"
            : task.blockedUrl
              ? "Open in my browser"
              : "Open page"}
        </Button>
      ) : null}
      {onlyFailures ? null : task.blockedUrl ? (
        <>
          <Button
            disabled={disabled}
            onClick={() => void openPage(true)}
            size="sm"
            variant="soft"
          >
            Open in Nestor
          </Button>
          {application && props.item.waiting === 1 ? (
            <>
              <Button
                disabled={disabled}
                onClick={() => void reportResult(true)}
                size="sm"
                variant="soft"
              >
                {working === "sent" ? "Recording…" : "I sent it"}
              </Button>
              <Button
                disabled={disabled}
                onClick={() => void reportResult(false)}
                size="sm"
                variant="soft"
              >
                {working === "unsent" ? "Recording…" : "It didn’t go through"}
              </Button>
            </>
          ) : null}
        </>
      ) : (
        <Button
          disabled={disabled || sourceCheck === "checking" || !!accessCheck}
          onClick={() => void checkNow()}
          size="sm"
          variant="soft"
        >
          {accessCheck === "queued"
            ? "Check queued"
            : working === "check" || sourceCheck === "checking" || accessCheck
              ? "Checking…"
              : CONFIRM_STEP_DONE_ACTION}
        </Button>
      )}
      <Button
        disabled={disabled}
        onClick={props.onPark}
        size="sm"
        variant="ghost"
      >
        Park
      </Button>
      {/* A job site's sign-in is not an application to skip: Park it. */}
      {task.source ? null : (
        <Button
          disabled={disabled}
          onClick={props.onSkip}
          size="sm"
          variant="ghost"
        >
          Skip
        </Button>
      )}
      <Button
        onClick={() => void navigate(itemDetailsRoute(task.id))}
        size="sm"
        variant="ghost"
      >
        Details
        <ArrowRight />
      </Button>
    </div>
  );
}
