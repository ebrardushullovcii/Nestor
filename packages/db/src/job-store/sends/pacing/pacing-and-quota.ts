import { employerPacing } from "./employer-pacing";
import { siteQuotaRecord } from "./site-quota-record";
import { siteQuotaReads } from "./site-quota-reads";
import { siteQuotaPauses } from "./site-quota-pauses";
import { MAX_SITE_QUOTA_COOLDOWN_HOURS } from "@nestor/contracts";
import type { StatementSync } from "node:sqlite";
import type { JobStore } from "../../shared/store";

export { MAX_SITE_QUOTA_COOLDOWN_HOURS };
export function createPacingAndQuotaMethods(
  store: JobStore,
  sql: (query: string) => StatementSync,
  changed: (jobIds?: number[]) => void,
) {
  const context = { store, sql, changed };
  return {
    ...employerPacing(context),
    ...siteQuotaRecord(context),
    ...siteQuotaReads(context),
    ...siteQuotaPauses(context),
  };
}
