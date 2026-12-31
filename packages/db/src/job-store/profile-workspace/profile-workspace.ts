import { createProfileImportStore } from "./profile-import-store";
import { CandidateProfileSchema } from "@nestor/contracts";
import type { JobFinderRepository } from "../../repository-types";
import {
  applyProfileCopilotMessagePatchFlags,
  findProfileCopilotMessageByPatchGroup,
} from "../../profile-copilot-message-flags";
import { createProfileStore } from "../profile/profile-store";
import { createPreferencesStore } from "../profile/preferences-store";

import type { JobStore } from "../shared/store";
import { rebaseProfileHistoryPaths } from "../documents/rebase-profile-rows";
import {
  createProfileMessages,
  PROFILE_MESSAGES_SCHEMA,
} from "./profile-messages";
import {
  PROFILE_SETUP_SCHEMA,
  readProfileSetupState,
  writeProfileSetupState,
} from "./profile-setup";

export const PROFILE_WORKFLOW_SCHEMA = [
  PROFILE_SETUP_SCHEMA,
  PROFILE_MESSAGES_SCHEMA,
].join("\n");
type ProfileMethods = Pick<
  JobFinderRepository,
  | "getProfile"
  | "readProfileProjection"
  | "getProfileWithRevision"
  | "saveProfile"
  | "commitProfileUpdate"
  | "getSearchPreferences"
  | "readSearchPreferencesProjection"
  | "saveSearchPreferences"
  | "saveProfileAndSearchPreferences"
  | "getSettings"
  | "saveSettings"
  | "commitSettingsUpdate"
  | "getProfileSetupState"
  | "saveProfileSetupState"
  | "commitProfileCopilotState"
  | "commitProfileCopilotPatchFlagUpdate"
  | "listProfileCopilotMessages"
  | "upsertProfileCopilotMessage"
  | "listProfileRevisions"
  | "upsertProfileRevision"
>;
/** Profile workflows share the same transaction as the fields they edit. */
export function createProfileWorkspace(store: JobStore) {
  const profile = createProfileStore(store),
    preferences = createPreferencesStore(store);
  rebaseProfileHistoryPaths(store);
  const imports = createProfileImportStore(store, profile, preferences);
  const revision = () => {
    if (!store.db.isOpen) throw new Error("The workspace changed or closed.");
    return Number(
      store.sql("SELECT version FROM profile_revision WHERE id=1").get()!
        .version,
    );
  };
  const current = () => CandidateProfileSchema.parse(profile.read());
  const { messages, history, writeMessage, writeHistory } =
    createProfileMessages(store);
  const setup = () => readProfileSetupState(store);
  const writeSetup = (input: unknown) => writeProfileSetupState(store, input);
  const methods: ProfileMethods = {
    getProfile: () => Promise.resolve().then(() => current()),
    readProfileProjection: () => Promise.resolve().then(() => current()),
    getProfileWithRevision: () =>
      Promise.resolve().then(() => ({
        profile: current(),
        revision: revision(),
      })),
    saveProfile: (input) =>
      Promise.resolve().then(() => profile.replace(input)),
    commitProfileUpdate: (update, options) =>
      Promise.resolve().then(() =>
        store.transaction(() => {
          if (
            options?.expectedRevision !== undefined &&
            options.expectedRevision !== revision()
          )
            return {
              status: "stale" as const,
              profile: current(),
              revision: revision(),
            };
          profile.replace(update(current()));
          return {
            status: "applied" as const,
            profile: current(),
            revision: revision(),
          };
        }),
      ),
    getSearchPreferences: () =>
      Promise.resolve().then(() => preferences.goals.read()),
    readSearchPreferencesProjection: () =>
      Promise.resolve().then(() => preferences.goals.read()),
    saveSearchPreferences: (input) =>
      Promise.resolve().then(() => preferences.goals.replace(input)),
    saveProfileAndSearchPreferences: (input, goals) =>
      Promise.resolve().then(() =>
        store.transaction(() => {
          profile.replace(input);
          preferences.goals.replace(goals);
        }),
      ),
    getSettings: () =>
      Promise.resolve().then(() => preferences.settings.read()),
    saveSettings: (input) =>
      Promise.resolve().then(() => preferences.settings.replace(input)),
    commitSettingsUpdate: (update) =>
      Promise.resolve().then(() =>
        store.transaction(() => {
          preferences.settings.replace(update(preferences.settings.read()));
          return preferences.settings.read();
        }),
      ),
    getProfileSetupState: () => Promise.resolve().then(() => setup()),
    saveProfileSetupState: (input) =>
      Promise.resolve().then(() => store.transaction(() => writeSetup(input))),
    listProfileCopilotMessages: () => Promise.resolve().then(() => messages()),
    upsertProfileCopilotMessage: (input) =>
      Promise.resolve().then(() =>
        store.transaction(() => writeMessage(input)),
      ),
    listProfileRevisions: () => Promise.resolve().then(() => history()),
    upsertProfileRevision: (input) =>
      Promise.resolve().then(() =>
        store.transaction(() => writeHistory(input)),
      ),
    commitProfileCopilotState: (input) =>
      Promise.resolve().then(() =>
        store.transaction(() => {
          if (
            input.expectedProfileRevision !== undefined &&
            input.expectedProfileRevision !== revision()
          )
            return {
              status: "stale" as const,
              profile: current(),
              revision: revision(),
            };
          // Parse all incoming workflow data before changing any rows; SQLite rolls back any failure.
          profile.replace(input.profile);
          preferences.goals.replace(input.searchPreferences);
          writeSetup(input.profileSetupState);
          for (const row of input.messages ?? []) writeMessage(row);
          for (const row of input.revisions ?? []) writeHistory(row);
          for (const row of applyProfileCopilotMessagePatchFlags(
            messages(),
            input.messagePatchFlags ?? [],
          ))
            writeMessage(row);
          return {
            status: "applied" as const,
            profile: current(),
            revision: revision(),
          };
        }),
      ),
    commitProfileCopilotPatchFlagUpdate: (input) =>
      Promise.resolve().then(() =>
        store.transaction(() => {
          const rows = messages(),
            index = findProfileCopilotMessageByPatchGroup(rows, input);
          if (index < 0) return false;
          for (const row of applyProfileCopilotMessagePatchFlags(rows, [
            { ...input, messageId: rows[index]!.id },
          ]))
            writeMessage(row);
          return true;
        }),
      ),
  };
  return {
    profile,
    preferences,
    writeSetup,
    methods: { ...methods, ...imports.methods },
  };
}

/** The saved profile and the revision a change to it is checked against. */
export function readProfileWithRevision(store: JobStore) {
  return store.transaction(() => ({
    profile: CandidateProfileSchema.parse(createProfileStore(store).read()),
    revision: Number(
      store.sql("SELECT version FROM profile_revision WHERE id=1").get()!
        .version,
    ),
  }));
}
