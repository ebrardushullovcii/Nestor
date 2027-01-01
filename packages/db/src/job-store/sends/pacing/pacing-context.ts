import type { StatementSync } from "node:sqlite";
import type { JobStore } from "../../shared/store";

export type PacingContext = {
  store: JobStore;
  sql: (query: string) => StatementSync;
  changed: (jobIds?: number[]) => void;
};
