import type { LiveCallNeed, LiveOverview } from "@nestor/contracts";
import { ChevronRight } from "lucide-react";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@renderer/components/ui/item";
import { callDay } from "../review/call-day";
import type { JobNavigation } from "../sidebar/job-list";

const NEEDS: Record<LiveCallNeed, string> = {
  "cut-off": "Cut off before it ended",
  summary: "No summary yet",
  "follow-up": "No follow-up email yet",
};

/** Recent calls with something left to do; each row opens where it is done. */
export function CallAttention(props: {
  calls: LiveOverview["attention"];
  nav: JobNavigation;
}) {
  if (!props.calls.length) return null;
  const calls = props.calls.map(({ call }) => call);
  return (
    <section aria-labelledby="after-your-calls" className="grid min-w-0 gap-2">
      <h2 id="after-your-calls" className="text-sm leading-5 font-semibold">
        After your calls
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
                <ItemTitle
                  title={[call.job?.company, call.title]
                    .filter(Boolean)
                    .join(" · ")}
                  className="line-clamp-2 whitespace-normal [overflow-wrap:anywhere]"
                >
                  {call.job ? call.job.company + " · " : ""}
                  {call.title}
                </ItemTitle>
                <ItemDescription>
                  {[callDay(call, calls), NEEDS[need]]
                    .filter(Boolean)
                    .join(" · ")}
                </ItemDescription>
              </ItemContent>
              <span className="shrink-0 text-(length:--text-small) font-medium text-primary">
                Open call
              </span>
              <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
            </button>
          </Item>
        ))}
      </div>
    </section>
  );
}
