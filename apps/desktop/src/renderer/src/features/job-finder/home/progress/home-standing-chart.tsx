import { type TrackerStatus } from "@nestor/contracts";
import { HintTip } from "@renderer/components/ui/tooltip";
import { formatHomePercent } from "./home-percent";

/** Where recently sent applications stand, in pipeline order. */
const STANDING: readonly {
  label: string;
  /** Beside its count under the bar: "10 in tests or interviews". */
  short: (count: number) => string;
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
    short: () => "waiting",
    statuses: ["applied"],
    fill: "var(--chart-waiting)",
  },
  // Still at Heard back: answered, with no assessment, interview or
  // decision yet (an answer that moved on is counted in its later row).
  {
    label: "Heard back, next step open",
    short: () => "heard back",
    statuses: ["replied"],
    fill: "var(--chart-heard-back)",
  },
  {
    label: "Assessment or interview",
    short: () => "in tests or interviews",
    statuses: ["assessment", "interview"],
    fill: "var(--chart-assessment)",
    breakdown: ({ assessment, interview }) =>
      `${assessment.toLocaleString()} ${assessment === 1 ? "assessment" : "assessments"} · ${interview.toLocaleString()} ${interview === 1 ? "interview" : "interviews"}`,
  },
  {
    label: "Offer",
    short: (count) => (count === 1 ? "offer" : "offers"),
    statuses: ["offer"],
    fill: "var(--chart-offer)",
  },
  {
    label: "Rejected",
    short: () => "rejected",
    statuses: ["rejected"],
    fill: "var(--chart-closed)",
    edge: "var(--chart-closed-edge)",
  },
  {
    label: "Withdrawn or no reply",
    short: () => "withdrawn or no reply",
    statuses: ["withdrawn", "no_reply"],
    fill: "repeating-linear-gradient(135deg, var(--chart-closed) 0 2px, var(--chart-closed-edge) 2px 3.5px)",
    edge: "var(--chart-closed-edge)",
  },
];

/**
 * One part-to-whole bar: the applications sent in the last 30 days by where
 * each stands now, with its counts under it. `shares` adds each one's share.
 */
export function StandingBar(props: {
  recent: Record<TrackerStatus, number>;
  shares: boolean;
}) {
  const groups = STANDING.map((group) => ({
    ...group,
    count: group.statuses.reduce(
      (sum, status) => sum + props.recent[status],
      0,
    ),
  }));
  const total = groups.reduce((sum, group) => sum + group.count, 0);
  const shown = groups
    .filter((group) => group.count > 0)
    .map((group) => ({
      ...group,
      share: formatHomePercent(group.count, total),
      hint: [
        `${group.label}: ${formatHomePercent(group.count, total)}`,
        group.breakdown?.(props.recent),
      ]
        .filter(Boolean)
        .join(" · "),
    }));

  return (
    <figure aria-label="Application pipeline" className="grid min-w-0 gap-2">
      <div aria-hidden className="flex h-2 min-w-0 gap-0.5">
        {shown.map((group) => (
          <HintTip content={group.hint} key={group.label}>
            <div
              className="min-w-1 first:rounded-l-xs last:rounded-r-xs"
              data-standing-single={shown.length === 1 ? "" : undefined}
              style={markStyle(group, shown.length === 1)}
            />
          </HintTip>
        ))}
      </div>
      <div
        aria-hidden
        className="flex min-w-0 flex-wrap gap-x-4 gap-y-1 text-xs tabular-nums text-foreground-soft"
      >
        {shown.map((group) => (
          <HintTip content={group.hint} key={group.label}>
            <span className="inline-flex items-center gap-1.5">
              <span
                className="size-1.5 shrink-0 rounded-full"
                style={markStyle(group, false)}
              />
              {group.count.toLocaleString()} {group.short(group.count)}
              {props.shares ? ` (${group.share})` : ""}
            </span>
          </HintTip>
        ))}
      </div>
      {/* In a div: a table ignores the 1px height of sr-only. */}
      <div className="sr-only">
        <table>
          <caption>
            Applications sent in the last 30 days by where they stand now
          </caption>
          <tbody>
            {groups.map((group) => (
              <tr key={group.label}>
                <th scope="row">{group.label}</th>
                <td>{group.count.toLocaleString()}</td>
                <td>{formatHomePercent(group.count, total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </figure>
  );
}

/**
 * A part of the bar, or its dot. One stage that holds everything is an
 * outlined bar, not a solid slab of one colour.
 */
function markStyle(
  group: { count: number; fill: string; edge?: string },
  outlined: boolean,
) {
  // A hatched mark (withdrawn) uses its edge colour.
  const solid =
    group.fill.includes("gradient(") && group.edge ? group.edge : group.fill;
  const edge = group.edge ?? (outlined ? solid : undefined);
  return {
    flexGrow: group.count,
    background: outlined
      ? `color-mix(in srgb, ${solid} 16%, transparent)`
      : group.fill,
    ...(edge ? { boxShadow: `inset 0 0 0 1px ${edge}` } : {}),
  };
}
