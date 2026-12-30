import type { AssistantMessagePart } from "@nestor/contracts";
import { Disclosure } from "@renderer/components/ui/disclosure";
import { cn } from "@renderer/lib/cn";
import { Check, CircleAlert, ListChecks } from "lucide-react";

export function ActivityPart(props: {
  part: Extract<AssistantMessagePart, { type: "activity" }>;
}) {
  const entries = props.part.entries;
  if (entries.length === 0) return null;
  const failed = entries.filter((entry) => entry.outcome !== "done").length;
  return (
    // One quiet line until opened: "Did 3 things · 1 did not go through".
    <Disclosure
      className="text-xs text-muted-foreground"
      contentClassName="pt-1"
      data-assistant-activity-log
      summary={`Did ${entries.length} ${entries.length === 1 ? "thing" : "things"}${
        failed > 0 ? ` · ${failed} did not go through` : ""
      }`}
      summaryClassName="h-5 gap-1 px-0 text-xs font-normal text-muted-foreground hover:bg-transparent [&>svg]:size-3"
    >
      <ol className="grid gap-0.5 pl-4">
        {entries.map((entry, index) => (
          <li className="flex gap-1.5" key={`${entry.toolName}_${index}`}>
            {entry.outcome === "done" ? (
              <Check aria-hidden="true" className="mt-0.5 size-3 shrink-0" />
            ) : (
              <CircleAlert
                aria-hidden="true"
                className="mt-0.5 size-3 shrink-0"
              />
            )}
            <span>
              {entry.label}
              {entry.outcome !== "done" && entry.detail
                ? `: ${entry.detail}`
                : ""}
            </span>
          </li>
        ))}
      </ol>
    </Disclosure>
  );
}

export function PlanPart(props: {
  part: Extract<AssistantMessagePart, { type: "plan" }>;
}) {
  return (
    <div className="grid gap-1" data-assistant-plan={props.part.planId}>
      <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <ListChecks aria-hidden="true" className="size-3.5" />
        {props.part.title}
      </span>
      <ol className="grid gap-0.5 pl-5 text-xs">
        {props.part.steps.map((step) => (
          <li
            className={cn(
              "list-decimal",
              step.status === "done"
                ? "text-muted-foreground line-through"
                : "text-foreground",
            )}
            key={step.id}
          >
            {step.label}
            {step.status !== "done" && step.status !== "pending" ? (
              <span className="ml-1 text-muted-foreground">
                ({step.status})
              </span>
            ) : null}
          </li>
        ))}
      </ol>
    </div>
  );
}
