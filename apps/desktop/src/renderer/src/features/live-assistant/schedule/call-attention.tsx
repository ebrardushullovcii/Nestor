import type { LiveCallNeed, LiveOverview } from "@nestor/contracts";
import { ChevronRight } from "lucide-react";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@renderer/components/ui/item";
import type { JobNavigation } from "../shell/job-list";
import { dateLabel } from "./schedule";

const NEEDS: Record<LiveCallNeed, { state: string; action: string }> = {
  "cut-off": { state: "Cut off before it ended", action: "Open" },
  summary: { state: "No summary yet", action: "Write summary" },
  "follow-up": { state: "No follow-up email yet", action: "Write follow-up" },
};

/** Recent calls with something left to do; each row opens where it is done. */
export function CallAttention(props: {
  calls: LiveOverview["attention"];
  nav: JobNavigation;
}) {
  if (!props.calls.length) return null;
  return (
    <section aria-labelledby="calls-to-finish" className="grid min-w-0 gap-2">
      <h2 id="calls-to-finish" className="text-sm leading-5 font-semibold">
        Calls to finish
      </h2>
      <div className="surface-panel-shell grid min-w-0 overflow-hidden rounded-(--radius-panel) border border-(--surface-panel-border)">
        {props.calls.map(({ call, need }) => (
          <Item
            asChild
            key={call.id}
            variant="list"
            className="min-h-14 gap-x-3 border-(--surface-panel-border)/60 px-3.5 py-2.5"
          >
            <button type="button" onClick={() => props.nav.review(call)}>
              <ItemContent>
                <ItemTitle>
                  {call.job ? call.job.company + " · " : ""}
                  {call.title}
                </ItemTitle>
                <ItemDescription>
                  {dateLabel(call.startedAt) + " · " + NEEDS[need].state}
                </ItemDescription>
              </ItemContent>
              <span className="shrink-0 text-(length:--text-small) font-medium text-primary">
                {NEEDS[need].action}
              </span>
              <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
            </button>
          </Item>
        ))}
      </div>
    </section>
  );
}
