import { ProfileSetupStateSchema } from "@nestor/contracts";

import { notifyProfile } from "../profile/notices";
import type { JobStore } from "../shared/store";

export const PROFILE_SETUP_SCHEMA = `
CREATE TABLE IF NOT EXISTS profile_setup(id INTEGER PRIMARY KEY CHECK(id=1),status TEXT NOT NULL,current_step TEXT NOT NULL,completed_at TEXT,last_resumed_at TEXT,reviewed_steps TEXT);
CREATE TABLE IF NOT EXISTS profile_setup_reviews(id TEXT PRIMARY KEY,position INTEGER NOT NULL,status TEXT NOT NULL,critical INTEGER NOT NULL,section TEXT NOT NULL,value TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS profile_setup_reviews_status ON profile_setup_reviews(status,critical,position);
`;

export function readProfileSetupState(store: JobStore) {
  const row = store.sql("SELECT * FROM profile_setup WHERE id=1").get();
  return ProfileSetupStateSchema.parse(
    row
      ? {
          status: row.status,
          currentStep: row.current_step,
          completedAt: row.completed_at,
          lastResumedAt: row.last_resumed_at,
          ...(row.reviewed_steps
            ? {
                reviewedSteps: JSON.parse(
                  String(row.reviewed_steps),
                ) as unknown,
              }
            : {}),
          reviewItems: store
            .sql("SELECT value FROM profile_setup_reviews ORDER BY position,id")
            .all()
            .map((item) => JSON.parse(String(item.value)) as unknown),
        }
      : {},
  );
}

export function writeProfileSetupState(store: JobStore, input: unknown): void {
  const next = ProfileSetupStateSchema.parse(input);
  const count = store
    .sql(
      `INSERT INTO profile_setup(id,status,current_step,completed_at,last_resumed_at,reviewed_steps) VALUES(1,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET status=excluded.status,current_step=excluded.current_step,completed_at=excluded.completed_at,last_resumed_at=excluded.last_resumed_at,reviewed_steps=excluded.reviewed_steps
      WHERE status IS NOT excluded.status OR current_step IS NOT excluded.current_step OR completed_at IS NOT excluded.completed_at OR last_resumed_at IS NOT excluded.last_resumed_at OR reviewed_steps IS NOT excluded.reviewed_steps`,
    )
    .run(
      next.status,
      next.currentStep,
      next.completedAt,
      next.lastResumedAt,
      next.reviewedSteps ? JSON.stringify(next.reviewedSteps) : null,
    ).changes;
  let touched = Boolean(count);
  const ids = new Set(next.reviewItems.map((item) => item.id));
  for (const row of store.sql("SELECT id FROM profile_setup_reviews").all())
    if (!ids.has(String(row.id))) {
      store
        .sql("DELETE FROM profile_setup_reviews WHERE id=?")
        .run(String(row.id));
      touched = true;
    }
  for (const [position, item] of next.reviewItems.entries()) {
    touched =
      Boolean(
        store
          .sql(
            `INSERT INTO profile_setup_reviews(id,position,status,critical,section,value) VALUES(?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET position=excluded.position,status=excluded.status,critical=excluded.critical,section=excluded.section,value=excluded.value WHERE value<>excluded.value OR position<>excluded.position`,
          )
          .run(
            item.id,
            position,
            item.status,
            Number(item.severity === "critical"),
            item.step,
            JSON.stringify(item),
          ).changes,
      ) || touched;
  }
  if (touched) notifyProfile(store, { profileSetupOnly: true });
}
