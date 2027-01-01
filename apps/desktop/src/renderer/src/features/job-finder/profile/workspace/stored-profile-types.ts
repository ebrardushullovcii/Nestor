import type { ProfileRecord, ProfileRecordCollection } from "@nestor/contracts";
import type { useStoredProfile } from "./use-stored-profile";

export type StoredProfile = ReturnType<typeof useStoredProfile>;

export type SavedProfileRecords = {
  upsert: ProfileRecord[];
  remove: { collection: ProfileRecordCollection; id: string }[];
};
