import type { ApplicationRow } from "@nestor/contracts";

export type UncertainSendProps = {
  compact?: boolean;
  rows: readonly ApplicationRow[];
  answered: ReadonlySet<number>;
  onSettled: (id: number) => void;
  onRefresh: () => void;
};
