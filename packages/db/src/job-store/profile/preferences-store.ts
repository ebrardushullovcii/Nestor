import { applySettingsResumeEffects } from "./profile-effects";
import {
  GoalFieldsSchema,
  GoalListsSchema,
  PatchGoalsInputSchema,
  GoalValuesSchema,
  SettingsFieldsSchema,
  SettingsListsSchema,
  PatchSettingsInputSchema,
  SettingsValuesSchema,
  JobSearchPreferencesSchema,
  JobFinderSettingsSchema,
  AiBehaviorPreferenceSchema,
  ApplicationAttestationKindSchema,
  CoverLetterPreferenceSchema,
  ApplicationCrmSettingsSchema,
  ApplicationCrmStageDefinitionSchema,
  ExternalBrowserPreferenceSchema,
  SpeedCustomLimitsSchema,
  defaultPreApprovedDeclarations,
  convertsSalaryCurrency,
  type ApplicationAttestationKind,
  type ApplicationSalaryDisclosureRule,
  type JobSearchPreferences,
  type JobFinderSettings,
  type PatchGoalsInput,
  type PatchSettingsInput,
  type GoalValues,
  type SettingsValues,
  type ApplicationCrmStageDefinition,
  NEW_PROFILE_BROWSER_PERMISSIONS,
} from "@nestor/contracts";

import {
  createScalarValues,
  scalarSchema,
  flatten,
  flattenLists,
  inflate,
  createProfileItems,
  type ScalarTable,
} from "./profile-values";
import type { JobStore } from "../shared/store";

const goalFields = Object.keys(GoalFieldsSchema.shape),
  settingFields = Object.keys(SettingsFieldsSchema.shape);
const legacyPayFields = [
  "minimumSalaryUsd",
  "targetSalaryUsd",
  "salaryCurrency",
];
const payFields = goalFields.filter(
  (key) => key.startsWith("compensation.") || legacyPayFields.includes(key),
);
const GOALS_TABLE: ScalarTable = {
  name: "profile_goals",
  fields: goalFields,
  booleans: [],
  numbers: [
    "minimumSalaryUsd",
    "targetSalaryUsd",
    "compensation.minimum",
    "compensation.maximum",
    "weeklyHours.minimum",
    "weeklyHours.maximum",
  ],
  optional: goalFields.filter((key) => {
    const s =
      GoalFieldsSchema.shape[key as keyof typeof GoalFieldsSchema.shape];
    return s.isOptional() && !s.isNullable();
  }),
};
const SETTINGS_TABLE: ScalarTable = {
  name: "profile_settings",
  fields: settingFields,
  booleans: [
    "collapseSideMenuWithAssistant",
    "writeResumesOnShortlist",
    "showInMenuBar",
    "showInDock",
    "humanReviewRequired",
    "allowAutoSubmitOverride",
    "convertSalaryCurrency",
    "aiBehavior.jobSearch.remoteCountsAsAnyLocation",
    "aiBehavior.applying.representMe",
    "aiBehavior.applying.workHistoryComplete",
    "aiBehavior.browserPermissions.solveCaptchas",
    "aiBehavior.browserPermissions.signIn",
    "aiBehavior.browserPermissions.googleSignIn",
    "aiBehavior.browserPermissions.createAccounts",
    "applicationCrm.noResponseAutomation.enabled",
  ],
  numbers: [
    "speedLimits.searchPages",
    "speedLimits.applyAtOnce",
    "speedLimits.waitingPages",
    "aiBehavior.applying.maxApplicationsPerEmployerPerWeek",
    "applicationCrm.noResponseAutomation.afterDays",
  ],
  optional: settingFields.filter((key) => {
    const s =
      SettingsFieldsSchema.shape[
        key as keyof typeof SettingsFieldsSchema.shape
      ];
    return s.isOptional() && !s.isNullable();
  }),
};
export const PREFERENCES_SCHEMA = [
  scalarSchema(GOALS_TABLE),
  // DDL only: released columns stay in the database, outside the settings scalar map.
  scalarSchema({
    ...SETTINGS_TABLE,
    fields: [...settingFields, "keepSessionAlive", "discoveryOnly"],
    booleans: [...SETTINGS_TABLE.booleans, "keepSessionAlive", "discoveryOnly"],
  }),
  `
 CREATE TABLE IF NOT EXISTS profile_tracker_stages(id TEXT PRIMARY KEY,label TEXT NOT NULL,base_stage TEXT NOT NULL,color TEXT NOT NULL,position INTEGER NOT NULL,is_terminal INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS profile_tracker_stages_position ON profile_tracker_stages(position,id);
 `,
].join("\n");
const defaultGoals = () =>
  JobSearchPreferencesSchema.parse({
    workModes: [],
    minimumSalaryUsd: null,
    approvalMode: "review_before_submit",
    tailoringMode: "balanced",
  });
const defaultSettings = () =>
  JobFinderSettingsSchema.parse({
    resumeFormat: "pdf",
    resumeTemplateId: "classic_ats",
    fontPreset: "inter_requisite",
    appearanceTheme: "system",
    humanReviewRequired: true,
    allowAutoSubmitOverride: false,
    applicationAutomationMode: "confirm_before_submit",
    salaryDisclosure: "pause_for_user",
    resumeApplicationMode: "tailored_per_job",
    collapseSideMenuWithAssistant: true,
    writeResumesOnShortlist: true,
    speedLimits: SpeedCustomLimitsSchema.parse({}),
    externalBrowser: ExternalBrowserPreferenceSchema.parse({}),
    aiBehavior: AiBehaviorPreferenceSchema.parse({}),
    coverLetter: CoverLetterPreferenceSchema.parse({}),
    applicationCrm: ApplicationCrmSettingsSchema.parse({}),
  });
/**
 * What a new profile stores: full access, the owner's default. Pay
 * questions are answered from the person's saved facts and every browser
 * permission is on; Guided setup and Settings show each with a switch.
 * Legacy workspaces with unset browser-permission columns also default on
 * via `AiBehaviorBrowserPermissionsSchema` unless explicitly saved as off.
 */
const newProfileSettings = () =>
  JobFinderSettingsSchema.parse({
    ...defaultSettings(),
    salaryDisclosure: "answer_from_profile",
    aiBehavior: AiBehaviorPreferenceSchema.parse({
      applying: {
        representMe: false,
        workHistoryComplete: false,
        eligibilityConflictBehavior: "ask_once",
        preApprovedDeclarations: [...defaultPreApprovedDeclarations],
      },
      browserPermissions: NEW_PROFILE_BROWSER_PERMISSIONS,
    }),
  });
/** Read at startup without initializing an empty profile. */
export function readMacIcons(store: JobStore) {
  const row = store
    .sql(
      "SELECT show_in_menu_bar AS menu, show_in_dock AS dock FROM profile_settings WHERE id=1",
    )
    .get() as { menu: number | null; dock: number | null } | undefined;
  return { showInMenuBar: row?.menu !== 0, showInDock: row?.dock !== 0 };
}
export type ApplyingPermissionsFact = {
  representMe: boolean;
  /** Present only when on, so earlier snapshots compare unchanged. */
  workHistoryComplete?: true;
  preApprovedDeclarations: ApplicationAttestationKind[];
  salaryDisclosure: ApplicationSalaryDisclosureRule;
  /**
   * Convert saved pay into the currency a form asks for. Always read;
   * absent only in records of facts saved before it was, which read as on
   * (its default) through `withApplyingPermissionDefaults`.
   */
  convertSalaryCurrency?: boolean;
};

/**
 * A permissions record with the defaults of permissions it predates, so a
 * record saved before `convertSalaryCurrency` existed compares unchanged
 * with today's facts unless the person actually turned it off.
 */
export function withApplyingPermissionDefaults(permissions: unknown): unknown {
  if (
    !permissions ||
    typeof permissions !== "object" ||
    Array.isArray(permissions) ||
    "convertSalaryCurrency" in permissions
  )
    return permissions;
  return { ...permissions, convertSalaryCurrency: true };
}

/** What a permissions record allows, one name per grant. */
function permissionGrants(
  permissions: Partial<ApplyingPermissionsFact> | null,
): Set<string> | null {
  if (!permissions || typeof permissions !== "object") return null;
  return new Set([
    ...(permissions.representMe === true ? ["representMe"] : []),
    ...(permissions.workHistoryComplete === true
      ? ["workHistoryComplete"]
      : []),
    ...(permissions.salaryDisclosure === "answer_from_profile"
      ? ["salaryDisclosure:answer_from_profile"]
      : []),
    // Absent in records that predate it: on, its default.
    ...(permissions.convertSalaryCurrency !== false
      ? ["convertSalaryCurrency"]
      : []),
    ...(Array.isArray(permissions.preApprovedDeclarations)
      ? permissions.preApprovedDeclarations.map(
          (kind) => `declaration:${String(kind)}`,
        )
      : []),
  ]);
}

function storedGrants(json: string | null): Set<string> | null {
  if (json === null) return null;
  try {
    return permissionGrants(
      JSON.parse(json) as Partial<ApplyingPermissionsFact> | null,
    );
  } catch {
    return null;
  }
}

/**
 * Turning a permission off withdraws only the unstarted reopenings a review
 * made while that permission was newly on for the form: on in the facts the
 * review saw (`answer_recheck_revision`), off in the facts the form last
 * read (`facts_revision`). A reopening for any other change (a saved answer,
 * a Profile edit, another permission) keeps its place, and an answer the
 * person linked directly (`answer_recheck_revision IS NULL`) is never
 * touched. When either record is missing, the review cannot show it did not
 * rely on the permission, so the form goes back to the model. A withdrawn
 * form is reviewed again against every change it has not read yet.
 */
function withdrawRechecksRelyingOn(
  store: JobStore,
  revoked: ReadonlySet<string>,
): void {
  if (!revoked.size) return;
  const rows = store
    .sql(
      `SELECT a.id, r.permissions_json AS read_permissions,
              v.permissions_json AS reviewed_permissions
       FROM applications a
       LEFT JOIN application_facts_snapshot r ON r.revision = a.facts_revision
       LEFT JOIN application_facts_snapshot v ON v.revision = a.answer_recheck_revision
       WHERE a.answer_recheck_revision IS NOT NULL AND a.state = 'needs_you'`,
    )
    .all() as {
    id: number;
    read_permissions: string | null;
    reviewed_permissions: string | null;
  }[];
  const withdrawn = rows
    .filter((row) => {
      const read = storedGrants(row.read_permissions);
      const reviewed = storedGrants(row.reviewed_permissions);
      if (!read || !reviewed) return true;
      return [...revoked].some(
        (grant) => reviewed.has(grant) && !read.has(grant),
      );
    })
    .map((row) => row.id);
  if (!withdrawn.length) return;
  store
    .sql(
      `UPDATE applications
       SET answer_recheck_at = NULL,
           answer_recheck_revision = NULL,
           facts_triaged = CASE
             WHEN facts_triaged > facts_revision THEN facts_revision
             ELSE facts_triaged
           END
       WHERE id IN (SELECT value FROM json_each(?))
         AND answer_recheck_revision IS NOT NULL AND state = 'needs_you'`,
    )
    .run(JSON.stringify(withdrawn));
}

/** The grants `before` had that `after` no longer has. */
function revokedGrants(
  before: ApplyingPermissionsFact,
  after: ApplyingPermissionsFact,
): Set<string> {
  const kept = permissionGrants(after)!;
  return new Set(
    [...permissionGrants(before)!].filter((grant) => !kept.has(grant)),
  );
}

/**
 * Pure read of applying permissions that affect which open form questions
 * Apply can answer on its own, without mutating `profile_settings`.
 */
export function readApplyingPermissions(
  store: JobStore,
): ApplyingPermissionsFact {
  const row = store
    .sql(
      `SELECT ai_behavior_applying_represent_me AS representMe,
              ai_behavior_applying_work_history_complete AS workHistoryComplete,
              salary_disclosure AS salaryDisclosure,
              convert_salary_currency AS convertSalaryCurrency
       FROM profile_settings WHERE id=1`,
    )
    .get() as
    | {
        representMe: number | null;
        workHistoryComplete: number | null;
        salaryDisclosure: string | null;
        convertSalaryCurrency: number | null;
      }
    | undefined;
  if (!row) {
    return {
      representMe: false,
      preApprovedDeclarations: [...defaultPreApprovedDeclarations].sort(),
      salaryDisclosure: "answer_from_profile",
      convertSalaryCurrency: true,
    };
  }
  const items = (
    store
      .sql(
        `SELECT value FROM profile_items
         WHERE scope='settings' AND owner='1'
           AND field='aiBehavior.applying.preApprovedDeclarations'
         ORDER BY position, id`,
      )
      .all() as { value: string }[]
  )
    .map((entry) => ApplicationAttestationKindSchema.safeParse(entry.value))
    .filter((parsed) => parsed.success)
    .map((parsed) => parsed.data);
  return {
    representMe: Boolean(row.representMe),
    ...(row.workHistoryComplete ? { workHistoryComplete: true as const } : {}),
    preApprovedDeclarations: [...new Set(items)].sort(),
    salaryDisclosure:
      row.salaryDisclosure === "answer_from_profile"
        ? "answer_from_profile"
        : "pause_for_user",
    // NULL (unset, older files) is on, as `convertsSalaryCurrency` reads it.
    convertSalaryCurrency: convertsSalaryCurrency(
      row.convertSalaryCurrency === null
        ? null
        : { convertSalaryCurrency: Boolean(row.convertSalaryCurrency) },
    ),
  };
}

export function createPreferencesStore(store: JobStore) {
  const items = createProfileItems(store),
    goals = createScalarValues(
      store,
      GOALS_TABLE,
      flatten(defaultGoals(), goalFields),
    ),
    settings = createScalarValues(
      store,
      SETTINGS_TABLE,
      flatten(defaultSettings(), settingFields),
      flatten(newProfileSettings(), settingFields),
    );
  if (settings.created)
    store.transaction(() => {
      for (const [field, list] of Object.entries(
        flattenLists(
          newProfileSettings(),
          Object.keys(SettingsListsSchema.shape),
        ),
      ))
        items.patch("settings", "1", field, list);
    });
  const goalLists = () =>
    GoalListsSchema.parse(
      Object.fromEntries(
        Object.keys(GoalListsSchema.shape).map((field) => [
          field,
          items.values("goals", "1", field),
        ]),
      ),
    );
  const settingLists = () =>
    SettingsListsSchema.parse(
      Object.fromEntries(
        Object.keys(SettingsListsSchema.shape).map((field) => [
          field,
          items.values("settings", "1", field),
        ]),
      ),
    );
  const goalValues = (): GoalValues =>
    GoalValuesSchema.parse({ fields: goals.read(), lists: goalLists() });
  const settingValues = (): SettingsValues =>
    SettingsValuesSchema.parse({
      fields: settings.read(),
      lists: settingLists(),
    });
  const readGoals = (): JobSearchPreferences =>
    JobSearchPreferencesSchema.parse(
      inflate({ ...goals.read(), ...goalLists() }),
    );
  const stages = (): ApplicationCrmStageDefinition[] => {
    const rows = store
      .sql(
        "SELECT id,label,base_stage AS baseStage,color,position,is_terminal AS isTerminal FROM profile_tracker_stages ORDER BY position,id",
      )
      .all() as (Omit<ApplicationCrmStageDefinition, "isTerminal"> & {
      isTerminal: number;
    })[];
    return rows.map((row) => ({ ...row, isTerminal: Boolean(row.isTerminal) }));
  };
  const readSettings = (): JobFinderSettings => {
    const data = inflate({ ...settings.read(), ...settingLists() });
    return JobFinderSettingsSchema.parse({
      ...data,
      applicationCrm: {
        ...(data.applicationCrm as Record<string, unknown>),
        customStages: stages(),
      },
    });
  };
  return {
    goals: {
      created: goals.created,
      values: goalValues,
      read: readGoals,
      replace(input: JobSearchPreferences): void {
        const next = JobSearchPreferencesSchema.parse(input);
        store.transaction(() => {
          let changed = goals.patch(
            Object.fromEntries(
              Object.entries(flatten(next, goalFields)).map(([key, value]) => [
                key,
                value ?? null,
              ]),
            ),
          );
          for (const [field, values] of Object.entries(
            flattenLists(next, Object.keys(GoalListsSchema.shape)),
          ))
            changed = items.patch("goals", "1", field, values) || changed;
          readGoals();
          if (changed)
            store.notify({
              cause: "profile",
              stages: [],
              ids: [],
              searchId: null,
            });
        });
      },
      patch(input: PatchGoalsInput): GoalValues {
        const patch = PatchGoalsInputSchema.parse(input);
        return store.transaction(() => {
          // Older files and partial pay writes can have different values
          // in the legacy columns than the projection the editor read.
          // Compare against that same projection inside this transaction.
          const editsPay = payFields.some((key) =>
            Object.hasOwn(patch.fields, key),
          );
          if (editsPay) goals.patch(flatten(readGoals(), payFields));
          const changes = { ...patch.fields };
          if (
            changes["compensation.minimum"] === null ||
            changes["compensation.maximum"] === null ||
            changes["compensation.currency"] === null
          ) {
            // Without a structured amount or currency the compatibility
            // reader falls back to legacy pay. Don't revive a cleared range.
            changes.minimumSalaryUsd ??= null;
            changes.targetSalaryUsd ??= null;
            changes.salaryCurrency ??= null;
          }
          let changed = goals.patch(changes, patch.expected);
          for (const [field, value] of Object.entries(patch.lists))
            if (value !== undefined)
              changed =
                items.patch(
                  "goals",
                  "1",
                  field,
                  value,
                  patch.expectedLists?.[
                    field as keyof typeof patch.expectedLists
                  ],
                ) || changed;
          const saved = readGoals();
          if (editsPay) goals.patch(flatten(saved, legacyPayFields));
          if (changed)
            store.notify({
              cause: "profile",
              stages: [],
              ids: [],
              searchId: null,
            });
          return goalValues();
        });
      },
    },
    settings: {
      created: settings.created,
      values: settingValues,
      read: readSettings,
      replace(input: JobFinderSettings): void {
        const next = JobFinderSettingsSchema.parse({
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
          coverLetter: CoverLetterPreferenceSchema.parse(
            input.coverLetter ?? {},
          ),
          applicationCrm: ApplicationCrmSettingsSchema.parse(
            input.applicationCrm ?? {},
          ),
        });
        store.transaction(() => {
          const before = settings.read([
            "resumeApplicationMode",
            "resumeFormat",
            "fontPreset",
          ]);
          const beforePermissions = readApplyingPermissions(store);
          let changed = settings.patch(
            Object.fromEntries(
              Object.entries(flatten(next, settingFields)).map(
                ([key, value]) => [key, value ?? null],
              ),
            ),
          );
          for (const [field, values] of Object.entries(
            flattenLists(next, Object.keys(SettingsListsSchema.shape)),
          ))
            changed = items.patch("settings", "1", field, values) || changed;
          const ids = new Set(
            (next.applicationCrm?.customStages ?? []).map((stage) => stage.id),
          );
          for (const stage of stages())
            if (!ids.has(stage.id)) this.removeStage(stage.id);
          for (const stage of next.applicationCrm?.customStages ?? [])
            this.upsertStage(stage);
          readSettings();
          if (changed)
            applySettingsResumeEffects(
              store,
              before,
              settings.read([
                "resumeApplicationMode",
                "resumeFormat",
                "fontPreset",
              ]),
            );
          const afterPermissions = readApplyingPermissions(store);
          const permissionsChanged =
            changed &&
            JSON.stringify(beforePermissions) !==
              JSON.stringify(afterPermissions);
          if (permissionsChanged)
            withdrawRechecksRelyingOn(
              store,
              revokedGrants(beforePermissions, afterPermissions),
            );
          if (changed)
            store.notify(
              {
                cause: "settings",
                stages: [],
                ids: [],
                searchId: null,
              },
              permissionsChanged
                ? { applyingPermissionsChanged: true }
                : undefined,
            );
        });
      },
      patch(input: PatchSettingsInput): SettingsValues {
        const patch = PatchSettingsInputSchema.parse(input);
        return store.transaction(() => {
          const before = settings.read([
            "resumeApplicationMode",
            "resumeFormat",
            "fontPreset",
          ]);
          const beforePermissions = readApplyingPermissions(store);
          let changed = settings.patch(patch.fields, patch.expected);
          for (const [field, value] of Object.entries(patch.lists))
            if (value !== undefined)
              changed =
                items.patch(
                  "settings",
                  "1",
                  field,
                  value,
                  patch.expectedLists?.[
                    field as keyof typeof patch.expectedLists
                  ],
                ) || changed;
          readSettings();
          if (changed)
            applySettingsResumeEffects(
              store,
              before,
              settings.read([
                "resumeApplicationMode",
                "resumeFormat",
                "fontPreset",
              ]),
            );
          const afterPermissions = readApplyingPermissions(store);
          const permissionsChanged =
            changed &&
            JSON.stringify(beforePermissions) !==
              JSON.stringify(afterPermissions);
          if (permissionsChanged)
            withdrawRechecksRelyingOn(
              store,
              revokedGrants(beforePermissions, afterPermissions),
            );
          if (changed)
            store.notify(
              {
                cause: "settings",
                stages: [],
                ids: [],
                searchId: null,
              },
              permissionsChanged
                ? { applyingPermissionsChanged: true }
                : undefined,
            );
          return settingValues();
        });
      },
      upsertStage(input: ApplicationCrmStageDefinition): void {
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
          if (result.changes)
            store.notify({
              cause: "settings",
              stages: [],
              ids: [],
              searchId: null,
            });
        });
      },
      removeStage(id: string): boolean {
        return store.transaction(() => {
          const removed = Boolean(
            store.sql("DELETE FROM profile_tracker_stages WHERE id=?").run(id)
              .changes,
          );
          if (removed)
            store.notify({
              cause: "settings",
              stages: [],
              ids: [],
              searchId: null,
            });
          return removed;
        });
      },
    },
  };
}
export type PreferencesStore = ReturnType<typeof createPreferencesStore>;
