import {
  type ReplyCheckPossibleMatch,
  type TrackerReplyChange,
  type TrackerReplySource,
} from "@nestor/contracts";

export type SettledMatch = {
  match: ReplyCheckPossibleMatch;
  action: "assigned" | "dismissed" | "already_settled";
  role?: { jobId: number; company: string; title: string };
  alreadyMatched?: boolean;
  undoId: number | null;
  minHeight?: number;
  seenRemoved?: boolean;
};

export type PossibleMatchEntry =
  | { kind: "active"; match: ReplyCheckPossibleMatch }
  | ({ kind: "settled" } & SettledMatch);

export type SettledChange = {
  change: TrackerReplyChange;
  outcome: "undone" | "kept_later" | "already_undone";
  skipped: number;
  minHeight?: number;
};

export type ChangeEntry =
  | { kind: "active"; change: TrackerReplyChange }
  | ({ kind: "settled" } & SettledChange);

export function changeKey(
  change: Pick<TrackerReplyChange, "undoId" | "jobId">,
): string {
  return `${change.undoId}-${change.jobId}`;
}

export type ChangeScope = "all" | TrackerReplySource;
