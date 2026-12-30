import { type TrackerStatus } from "@nestor/contracts";
import { HintTip } from "@renderer/components/ui/tooltip";
import { cn } from "@renderer/lib/cn";
import { formatHomePercent } from "./home-percent";

/** Where recently sent applications stand, in pipeline order. */
const STANDING: readonly {
  label: string;
  statuses: readonly TrackerStatus[];
  /** The bar and its legend share one mark per row. */
  breakdown?: (recent: Record<TrackerStatus, number>) => string;
  fill: string;
  /** A quiet fill below 3:1 on the card keeps a visible shape by its edge. */
  edge?: string;
}[] = [
  // Every row counts sends from the last 30 days, so this one is named
  // apart from the all-time Applied counts beside it.
  {
    label: "Applied, no answer yet",
    statuses: ["applied"],
    fill: "var(--chart-waiting)",
  },
  // Still at Heard back: answered, with no assessment, interview or
  // decision yet (an answer that moved on is counted in its later row).
  {
    label: "Heard back, next step open",
    statuses: ["replied"],
    fill: "var(--chart-heard-back)",
  },
  {
    label: "Assessment or interview",
    statuses: ["assessment", "interview"],
    fill: "var(--chart-assessment)",
    breakdown: ({ assessment, interview }) =>
      `${assessment.toLocaleString()} ${assessment === 1 ? "assessment" : "assessments"} · ${interview.toLocaleString()} ${interview === 1 ? "interview" : "interviews"}`,
  },
  { label: "Offer", statuses: ["offer"], fill: "var(--chart-offer)" },
  {
    label: "Rejected",
    statuses: ["rejected"],
    fill: "var(--chart-closed)",
    edge: "var(--chart-closed-edge)",
  },
  {
    label: "Withdrawn or no reply",
    statuses: ["withdrawn", "no_reply"],
    fill: "repeating-linear-gradient(135deg, var(--chart-closed) 0 2px, var(--chart-closed-edge) 2px 3.5px)",
    edge: "var(--chart-closed-edge)",
  },
];

/**
 * One part-to-whole bar: the applications sent in the last 30 days by where
 * each stands now, with a legend that is also the table of counts.
 */
export function StandingBar(props: { recent: Record<TrackerStatus, number> }) {
  const groups = STANDING.map((group) => {
    const count = group.statuses.reduce(
      (sum, status) => sum + props.recent[status],
      0,
    );
    return { ...group, count, hint: group.breakdown?.(props.recent) };
  });
  const total = groups.reduce((sum, group) => sum + group.count, 0);

  return (
    <figure className="grid min-w-0 content-start gap-3">
      <figcaption className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <span className="text-sm font-semibold text-(--text-headline)">
          Application pipeline
        </span>
        <span className="text-xs text-foreground-soft">
          {total.toLocaleString()} sent in the last 30 days
        </span>
      </figcaption>
      {total === 0 ? (
        <p className="text-sm text-foreground-soft">
          No applications recorded as sent in the last 30 days.
        </p>
      ) : (
        <>
          {groups.filter((group) => group.count > 0).length === 1 ? (
            // One stage holds everything: not a solid slab of one colour,
            // but an outlined bar that says so in words.
            <SingleStandingBar
              group={groups.find((group) => group.count > 0) ?? groups[0]!}
              total={total}
            />
          ) : (
            <div aria-hidden className="flex h-3 min-w-0 gap-0.5">
              {groups
                .filter((group) => group.count > 0)
                .map((group, index, shown) => (
                  <HintTip
                    key={group.label}
                    content={
                      group.hint ??
                      `${group.label}: ${group.count.toLocaleString()}`
                    }
                  >
                    <div
                      className={cn(
                        "min-w-1",
                        index === 0 && "rounded-l-xs",
                        index === shown.length - 1 && "rounded-r-xs",
                      )}
                      style={{
                        flexGrow: group.count,
                        background: group.fill,
                        ...(group.edge
                          ? { boxShadow: `inset 0 0 0 1px ${group.edge}` }
                          : {}),
                      }}
                    />
                  </HintTip>
                ))}
            </div>
          )}
          <table className="w-full text-sm">
            <caption className="sr-only">
              Applications sent in the last 30 days by where they stand now
            </caption>
            <tbody>
              {groups.map((group) => (
                <tr
                  className="border-t border-(--surface-panel-border) first:border-t-0"
                  key={group.label}
                >
                  <th
                    className="py-1 text-left font-normal text-(--text-headline)"
                    scope="row"
                  >
                    <HintTip content={group.hint}>
                      <span
                        className="flex items-center gap-2 rounded-(--radius-small) focus-ring"
                        tabIndex={group.hint ? 0 : undefined}
                      >
                        <span
                          aria-hidden
                          className="size-3 shrink-0 rounded-full"
                          style={{
                            background: group.fill,
                            ...(group.edge
                              ? { boxShadow: `inset 0 0 0 1px ${group.edge}` }
                              : {}),
                          }}
                        />
                        {group.label}
                      </span>
                    </HintTip>
                  </th>
                  <td className="py-1 text-right font-semibold tabular-nums text-(--text-headline)">
                    {group.count.toLocaleString()}
                  </td>
                  <td className="w-14 py-1 text-right tabular-nums text-foreground-muted">
                    {formatHomePercent(group.count, total)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </figure>
  );
}

function SingleStandingBar(props: {
  group: {
    label: string;
    fill: string;
    edge?: string;
    hint: string | undefined;
  };
  total: number;
}) {
  const { group } = props;
  // A hatched mark (withdrawn) uses its edge colour.
  const solid =
    group.fill.includes("gradient(") && group.edge ? group.edge : group.fill;
  return (
    <HintTip content={group.hint}>
      <div
        className="flex h-3 min-w-0 items-center gap-2 rounded-xs px-2 text-xs text-(--text-headline)"
        data-standing-single
        style={{
          background: `color-mix(in srgb, ${solid} 16%, transparent)`,
          boxShadow: `inset 0 0 0 1px ${group.edge ?? solid}`,
        }}
      >
        <span
          aria-hidden
          className="size-2 shrink-0 rounded-full"
          style={{ background: group.fill }}
        />
        {props.total === 1
          ? `${group.label}: the 1 sent`
          : `${group.label}: all ${props.total.toLocaleString()}`}
      </div>
    </HintTip>
  );
}
