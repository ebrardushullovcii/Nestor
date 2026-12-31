import type { CandidateWorkEligibility } from "@nestor/contracts";

import type { JobStore } from "../shared/store";
import { notifyProfile } from "./notices";

type WorkPermissions = NonNullable<
  CandidateWorkEligibility["limitedWorkPermissions"]
>;

export const WORK_PERMISSIONS_SCHEMA = `
 CREATE TABLE IF NOT EXISTS profile_work_permissions(country TEXT NOT NULL,conditions TEXT NOT NULL,requires_future_sponsorship INTEGER,position INTEGER NOT NULL,PRIMARY KEY(country,conditions));
 CREATE INDEX IF NOT EXISTS profile_work_permissions_country ON profile_work_permissions(country,position);
 `;

/** Countries where the person may work only under stated conditions. */
export function readWorkPermissions(store: JobStore): WorkPermissions {
  const rows = store
    .sql(
      "SELECT country,conditions,requires_future_sponsorship AS future FROM profile_work_permissions ORDER BY position,country,conditions",
    )
    .all() as {
    country: string;
    conditions: string;
    future: number | null;
  }[];
  return rows.map((row) => ({
    country: row.country,
    conditions: row.conditions,
    requiresFutureSponsorship: row.future === null ? null : Boolean(row.future),
  }));
}

export function saveWorkPermissions(
  store: JobStore,
  input: WorkPermissions,
): void {
  store.transaction(() => {
    const current = readWorkPermissions(store),
      key = (item: { country: string; conditions: string }) =>
        JSON.stringify([item.country, item.conditions]),
      next = new Set(input.map(key));
    let changed = false;
    for (const item of current)
      if (!next.has(key(item))) {
        store
          .sql(
            "DELETE FROM profile_work_permissions WHERE country=? AND conditions=?",
          )
          .run(item.country, item.conditions);
        changed = true;
      }
    for (const [position, item] of input.entries()) {
      const result = store
        .sql(
          `INSERT INTO profile_work_permissions(country,conditions,requires_future_sponsorship,position) VALUES (?,?,?,?) ON CONFLICT(country,conditions) DO UPDATE SET requires_future_sponsorship=excluded.requires_future_sponsorship,position=excluded.position WHERE requires_future_sponsorship IS NOT excluded.requires_future_sponsorship OR position<>excluded.position`,
        )
        .run(
          item.country,
          item.conditions,
          item.requiresFutureSponsorship === null
            ? null
            : Number(item.requiresFutureSponsorship),
          position,
        );
      changed = Boolean(result.changes) || changed;
    }
    if (changed) notifyProfile(store);
  });
}
