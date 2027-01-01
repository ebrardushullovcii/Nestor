import { onEntriesNotAttempted } from "../timing/apply-clock";
import type {
  AgentLoopToolContext,
  AgentLoopToolOutcome,
} from "@nestor/agent-runtime";
import { describeView } from "../observing/describe-view";
import type { ApplyRun } from "../run/apply-run";
import type { DeferredFillRecord } from "../run/run-records";
import type { ApplyProposal } from "../types";
import type { parseFillFields } from "../tools/fill-fields-tool";
import type { ApplyFormObservation } from "../../page/page-types";

type FillFieldsRequest = Extract<
  ReturnType<typeof parseFillFields>,
  { ok: true }
>;

/** An answer that was written but whose value is read back later, with the next page read. */
export type PendingFill = DeferredFillRecord & {
  entryNumber: number;
  lineIndex: number;
  plannedRef?: string;
};

/** Everything one fill_fields call remembers while its entries run. */
export class FillBatch {
  readonly steps: ApplyProposal[];
  /** What the model reads back, one line per entry. */
  readonly lines: string[] = [];
  /** 1-based entries that failed; trailing Continue and finish wait on them. */
  readonly failedEntries: number[] = [];
  readonly plannedPage: ApplyFormObservation | null;
  readonly plannedRefs: Set<string>;
  readonly pendingFills: PendingFill[] = [];
  readonly pendingRefs = new Set<string>();
  pageFresh: boolean;

  constructor(
    readonly run: ApplyRun,
    readonly request: FillFieldsRequest,
    readonly callId: string,
    readonly context: AgentLoopToolContext,
  ) {
    this.steps = [
      ...request.fields,
      ...(request.thenContinue
        ? [{ tool: "click" as const, ref: request.thenContinue }]
        : []),
    ];
    this.plannedPage = run.page;
    this.plannedRefs = pageRefs(run.page);
    this.pageFresh = run.pageObservationFresh;
  }
}

/** Every handle on a page that an entry can name. */
export function pageRefs(observation: ApplyFormObservation | null) {
  return new Set(
    observation
      ? [
          ...observation.controls,
          ...observation.actions,
          ...observation.links,
          ...observation.clickables,
        ].map((entry) => entry.ref)
      : [],
  );
}

export function markEntryFailed(batch: FillBatch, entry: number) {
  if (!batch.failedEntries.includes(entry)) batch.failedEntries.push(entry);
}

export function nameEntries(entries: readonly number[]) {
  return entries.length === 1
    ? `entry ${entries[0]}`
    : `entries ${entries.slice(0, -1).join(", ")} and ${entries.at(-1)}`;
}

export function finishNotHonored(batch: FillBatch, why: string) {
  return batch.request.finishWhenReady
    ? [`finishWhenReady not honored: ${why}`]
    : [];
}

export function entriesNotAttempted(
  batch: FillBatch,
  from: number,
  reason: string,
) {
  const skipped = batch.steps
    .slice(from)
    .map(
      (entry, index) =>
        `${from + index + 1}. ${entry.tool}${"ref" in entry ? ` ${entry.ref}` : ""}: not attempted (${reason}).`,
    );
  onEntriesNotAttempted(batch.run.timingRecord, skipped.length);
  return skipped;
}

/** The entry lines so far, with the page as it is now. */
export function describeBatch({ run, lines }: FillBatch) {
  return `${lines.join("\n")}\n\n${run.page ? describeView(run, run.page) : "Page unavailable."}`;
}

export function failBatch(
  batch: FillBatch,
  progress: boolean,
): AgentLoopToolOutcome {
  return {
    kind: "ok",
    status: "failed",
    content: describeBatch(batch),
    progress,
  };
}
