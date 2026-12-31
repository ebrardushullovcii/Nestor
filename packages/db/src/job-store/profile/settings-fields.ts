import {
  AiBehaviorPreferenceSchema,
  ApplicationCrmSettingsSchema,
  CoverLetterPreferenceSchema,
  defaultPreApprovedDeclarations,
  ExternalBrowserPreferenceSchema,
  JobFinderSettingsSchema,
  NEW_PROFILE_BROWSER_PERMISSIONS,
  SettingsFieldsSchema,
  SpeedCustomLimitsSchema,
} from "@nestor/contracts";

import { scalarSchema, type ScalarTable } from "./profile-values";

export const settingFields = Object.keys(SettingsFieldsSchema.shape);
export const SETTINGS_TABLE: ScalarTable = {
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
// DDL only: released columns stay in the database, outside the settings scalar map.
export const SETTINGS_SCHEMA = scalarSchema({
  ...SETTINGS_TABLE,
  fields: [...settingFields, "keepSessionAlive", "discoveryOnly"],
  booleans: [...SETTINGS_TABLE.booleans, "keepSessionAlive", "discoveryOnly"],
});
export const defaultSettings = () =>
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
export const newProfileSettings = () =>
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
