import {
  ProfileCopilotMessageSchema,
  ProfileRevisionSchema,
  type ProfileCopilotMessage,
  type ProfileRevision,
} from "@nestor/contracts";

import { profileDataDirectory } from "../documents/profile-folder";
import { rebaseProfileRevisionJson } from "../documents/rebase-profile-rows";
import { notifyProfileActivity } from "../profile/notices";
import type { JobStore } from "../shared/store";

export const PROFILE_MESSAGES_SCHEMA = `
CREATE TABLE IF NOT EXISTS profile_messages(id TEXT PRIMARY KEY,created_at TEXT NOT NULL,role TEXT NOT NULL,value TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS profile_messages_created ON profile_messages(created_at,id);
CREATE TABLE IF NOT EXISTS profile_history(id TEXT PRIMARY KEY,created_at TEXT NOT NULL,sequence INTEGER NOT NULL,trigger TEXT NOT NULL,value TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS profile_history_created ON profile_history(created_at DESC,id);
`;

/** The Profile chat's messages, and the profile as it was before each change. */
export function createProfileMessages(store: JobStore) {
  const dataDir = profileDataDirectory(store);
  const messages = (): ProfileCopilotMessage[] =>
    store
      .sql("SELECT value FROM profile_messages ORDER BY created_at,id")
      .all()
      .map((row) =>
        ProfileCopilotMessageSchema.parse(JSON.parse(String(row.value))),
      );
  const history = (): ProfileRevision[] =>
    store
      .sql("SELECT value FROM profile_history ORDER BY created_at DESC,id")
      .all()
      .map((row) =>
        ProfileRevisionSchema.parse(
          JSON.parse(rebaseProfileRevisionJson(String(row.value), dataDir)),
        ),
      );
  const writeMessage = (input: ProfileCopilotMessage) => {
    const row = ProfileCopilotMessageSchema.parse(input);
    if (
      store
        .sql(
          `INSERT INTO profile_messages(id,created_at,role,value) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET created_at=excluded.created_at,role=excluded.role,value=excluded.value WHERE value<>excluded.value`,
        )
        .run(row.id, row.createdAt, row.role, JSON.stringify(row)).changes
    )
      notifyProfileActivity(store);
  };
  const writeHistory = (input: ProfileRevision) => {
    const row = ProfileRevisionSchema.parse(input);
    if (
      store
        .sql(
          `INSERT INTO profile_history(id,created_at,sequence,trigger,value) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET created_at=excluded.created_at,sequence=excluded.sequence,trigger=excluded.trigger,value=excluded.value WHERE value<>excluded.value`,
        )
        .run(
          row.id,
          row.createdAt,
          row.sequence,
          row.trigger,
          JSON.stringify(row),
        ).changes
    )
      notifyProfileActivity(store);
  };
  return { messages, history, writeMessage, writeHistory };
}
