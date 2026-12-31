import {
  AiBehaviorPreferenceSchema,
  ApplicationCrmSettingsSchema,
  CoverLetterPreferenceSchema,
  ExternalBrowserPreferenceSchema,
  JobFinderSettingsSchema,
  PatchSettingsInputSchema,
  SettingsListsSchema,
  SettingsValuesSchema,
  SpeedCustomLimitsSchema,
  type ApplicationCrmStageDefinition,
  type JobFinderSettings,
  type PatchSettingsInput,
  type SettingsValues,
} from "@nestor/contracts";

import type { JobStore } from "../shared/store";
import {
  readApplyingPermissions,
  revokedGrants,
  withdrawRechecksRelyingOn,
} from "./applying-permissions";
import { notifySettings } from "./notices";
import { applySettingsResumeEffects } from "./profile-effects";
import {
  createProfileItems,
  createScalarValues,
  flatten,
  flattenCleared,
  flattenLists,
  inflate,
  patchLists,
  readLists,
} from "./profile-values";
import {
  defaultSettings,
  newProfileSettings,
  settingFields,
  SETTINGS_TABLE,
} from "./settings-fields";
import {
  readTrackerStages,
  removeTrackerStage,
  upsertTrackerStage,
} from "./tracker-stages";

const settingLists = Object.keys(SettingsListsSchema.shape);
const RESUME_SETTINGS = ["resumeApplicationMode", "resumeFormat", "fontPreset"];

/** A full settings record, with every group the input leaves out at its default. */
const completeSettings = (input: JobFinderSettings) =>
  JobFinderSettingsSchema.parse({
    ...defaultSettings(),
    ...Object.fromEntries(
      Object.entries(JobFinderSettingsSchema.parse(input)).filter(
        ([, value]) => value !== undefined,
      ),
    ),
    aiBehavior: AiBehaviorPreferenceSchema.parse(input.aiBehavior ?? {}),
    speedLimits: SpeedCustomLimitsSchema.parse(input.speedLimits ?? {}),
    externalBrowser: ExternalBrowserPreferenceSchema.parse(
      input.externalBrowser ?? {},
    ),
    coverLetter: CoverLetterPreferenceSchema.parse(input.coverLetter ?? {}),
    applicationCrm: ApplicationCrmSettingsSchema.parse(
      input.applicationCrm ?? {},
    ),
  });

export function createSettingsStore(store: JobStore) {
  const items = createProfileItems(store);
  const settings = createScalarValues(
    store,
    SETTINGS_TABLE,
    flatten(defaultSettings(), settingFields),
    flatten(newProfileSettings(), settingFields),
  );
  if (settings.created)
    store.transaction(() =>
      patchLists(
        items,
        "settings",
        flattenLists(newProfileSettings(), settingLists),
      ),
    );
  const lists = () =>
    SettingsListsSchema.parse(readLists(items, "settings", settingLists));
  const values = (): SettingsValues =>
    SettingsValuesSchema.parse({ fields: settings.read(), lists: lists() });
  const read = (): JobFinderSettings => {
    const data = inflate({ ...settings.read(), ...lists() });
    return JobFinderSettingsSchema.parse({
      ...data,
      applicationCrm: {
        ...(data.applicationCrm as Record<string, unknown>),
        customStages: readTrackerStages(store),
      },
    });
  };
  /** Runs one settings write, then what a changed setting means for resumes and open forms. */
  const save = (write: () => boolean): void => {
    const before = settings.read(RESUME_SETTINGS);
    const beforePermissions = readApplyingPermissions(store);
    const changed = write();
    read();
    if (!changed) return;
    applySettingsResumeEffects(store, before, settings.read(RESUME_SETTINGS));
    const afterPermissions = readApplyingPermissions(store);
    const permissionsChanged =
      JSON.stringify(beforePermissions) !== JSON.stringify(afterPermissions);
    if (permissionsChanged)
      withdrawRechecksRelyingOn(
        store,
        revokedGrants(beforePermissions, afterPermissions),
      );
    notifySettings(
      store,
      permissionsChanged ? { applyingPermissionsChanged: true } : undefined,
    );
  };
  return {
    created: settings.created,
    values,
    read,
    replace(input: JobFinderSettings): void {
      const next = completeSettings(input);
      const stages = next.applicationCrm?.customStages ?? [];
      store.transaction(() =>
        save(() => {
          let changed = settings.patch(flattenCleared(next, settingFields));
          changed =
            patchLists(items, "settings", flattenLists(next, settingLists)) ||
            changed;
          const ids = new Set(stages.map((stage) => stage.id));
          for (const stage of readTrackerStages(store))
            if (!ids.has(stage.id)) removeTrackerStage(store, stage.id);
          for (const stage of stages) upsertTrackerStage(store, stage);
          return changed;
        }),
      );
    },
    patch(input: PatchSettingsInput): SettingsValues {
      const patch = PatchSettingsInputSchema.parse(input);
      return store.transaction(() => {
        save(() => {
          const changed = settings.patch(patch.fields, patch.expected);
          return (
            patchLists(items, "settings", patch.lists, patch.expectedLists) ||
            changed
          );
        });
        return values();
      });
    },
    upsertStage: (input: ApplicationCrmStageDefinition) =>
      upsertTrackerStage(store, input),
    removeStage: (id: string) => removeTrackerStage(store, id),
  };
}
