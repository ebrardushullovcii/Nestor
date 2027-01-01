import type { NeedsYouTriage } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { Disclosure } from "@renderer/components/ui/disclosure";
import { plainText } from "../../../shared/notices/handoff-text";
import { companiesLine, STEP_TITLE } from "../../../shared/triage-format";

export function ParkedNeedsItems({
  triage,
  busy,
  park,
  skip,
}: {
  triage: NeedsYouTriage;
  busy: boolean;
  park: (ids: readonly number[], parked: boolean) => Promise<boolean>;
  skip: (ids: readonly number[], card?: string) => Promise<boolean>;
}) {
  return (
    <Disclosure
      summary={`Parked ${triage.parked.length.toLocaleString()}`}
      contentClassName="grid gap-3 pt-3"
    >
      {triage.parked.map((item) => (
        <div
          className="flex flex-wrap items-center justify-between gap-3 surface-panel-shell rounded-(--radius-panel) border border-(--surface-panel-border) px-4 py-3"
          key={item.task.id}
        >
          <div className="grid min-w-0 gap-0.5">
            <span className="break-words text-sm">
              {plainText(item.task.prompt).trim() || STEP_TITLE[item.task.kind]}
            </span>
            {item.companies.length ? (
              <span className="text-(length:--text-small) text-foreground-muted">
                {companiesLine(item.companies)}
              </span>
            ) : null}
          </div>
          <div className="flex gap-2">
            <Button
              disabled={busy}
              onClick={() => void park([item.task.id], false)}
              size="sm"
              variant="ghost"
            >
              Unpark
            </Button>
            <Button
              disabled={busy}
              onClick={() => void skip([item.task.id])}
              size="sm"
              variant="ghost"
            >
              Skip
            </Button>
          </div>
        </div>
      ))}
    </Disclosure>
  );
}
