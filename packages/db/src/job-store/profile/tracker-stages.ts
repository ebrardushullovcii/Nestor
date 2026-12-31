import {
  ApplicationCrmStageDefinitionSchema,
  type ApplicationCrmStageDefinition,
} from "@nestor/contracts";

import type { JobStore } from "../shared/store";
import { notifySettings } from "./notices";

export const TRACKER_STAGES_SCHEMA = `
 CREATE TABLE IF NOT EXISTS profile_tracker_stages(id TEXT PRIMARY KEY,label TEXT NOT NULL,base_stage TEXT NOT NULL,color TEXT NOT NULL,position INTEGER NOT NULL,is_terminal INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS profile_tracker_stages_position ON profile_tracker_stages(position,id);
 `;

export function readTrackerStages(
  store: JobStore,
): ApplicationCrmStageDefinition[] {
  const rows = store
    .sql(
      "SELECT id,label,base_stage AS baseStage,color,position,is_terminal AS isTerminal FROM profile_tracker_stages ORDER BY position,id",
    )
    .all() as (Omit<ApplicationCrmStageDefinition, "isTerminal"> & {
    isTerminal: number;
  })[];
  return rows.map((row) => ({ ...row, isTerminal: Boolean(row.isTerminal) }));
}

export function upsertTrackerStage(
  store: JobStore,
  input: ApplicationCrmStageDefinition,
): void {
  const row = ApplicationCrmStageDefinitionSchema.parse(input);
  store.transaction(() => {
    const result = store
      .sql(
        `INSERT INTO profile_tracker_stages(id,label,base_stage,color,position,is_terminal) VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET label=excluded.label,base_stage=excluded.base_stage,color=excluded.color,position=excluded.position,is_terminal=excluded.is_terminal WHERE label<>excluded.label OR base_stage<>excluded.base_stage OR color<>excluded.color OR position<>excluded.position OR is_terminal<>excluded.is_terminal`,
      )
      .run(
        row.id,
        row.label,
        row.baseStage,
        row.color,
        row.position,
        Number(row.isTerminal),
      );
    if (result.changes) notifySettings(store);
  });
}

export function removeTrackerStage(store: JobStore, id: string): boolean {
  return store.transaction(() => {
    const removed = Boolean(
      store.sql("DELETE FROM profile_tracker_stages WHERE id=?").run(id)
        .changes,
    );
    if (removed) notifySettings(store);
    return removed;
  });
}
