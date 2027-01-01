import type { AssistantMessagePart } from "@nestor/contracts";
import { cn } from "@renderer/lib/cn";
import type { AssistantPartActions } from "./assistant-part-actions";

function recordsHeading(
  part: Extract<AssistantMessagePart, { type: "records" }>,
): string | null {
  // Saved messages may predate truthful per-row sending receipts.
  return part.kind === "applications" && part.title === "Sent"
    ? "Sending results"
    : part.title;
}

export function RecordsPart(props: {
  part: Extract<AssistantMessagePart, { type: "records" }>;
  actions: AssistantPartActions;
}) {
  const { part } = props;
  const heading = recordsHeading(part);
  return (
    <div className="grid gap-1" data-assistant-records={part.kind}>
      {heading ? (
        <span className="text-xs font-medium tracking-wide text-muted-foreground">
          {heading}
        </span>
      ) : null}
      <ul className="grid overflow-hidden rounded-(--radius-field) border border-(--control-border)">
        {part.rows.map((row, index) => (
          <li
            className={cn(index > 0 && "border-t border-(--control-border)")}
            key={row.id}
          >
            <button
              className="grid w-full gap-0.5 px-3 py-1.5 text-left outline-none hover:bg-secondary focus-visible:bg-secondary disabled:cursor-default"
              disabled={!row.route}
              onClick={() => row.route && props.actions.onOpenRoute(row.route)}
              type="button"
            >
              <span className="flex items-baseline justify-between gap-2">
                <span className="truncate text-(length:--text-small) font-medium text-foreground">
                  <span className="mr-1.5 text-muted-foreground">
                    {index + 1}.
                  </span>
                  {row.title}
                </span>
                {row.status ? (
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {row.status}
                  </span>
                ) : null}
              </span>
              {row.subtitle ? (
                <span className="truncate text-xs text-muted-foreground">
                  {row.subtitle}
                </span>
              ) : null}
            </button>
          </li>
        ))}
      </ul>
      {part.totalCount > part.rows.length ? (
        <span className="text-xs text-muted-foreground">
          Showing {part.rows.length} of {part.totalCount}.
        </span>
      ) : null}
    </div>
  );
}
