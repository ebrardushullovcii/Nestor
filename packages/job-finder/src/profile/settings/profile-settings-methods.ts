import {
  AiBehaviorPreferenceSchema,
  AppearanceThemeSchema,
  CoverLetterPreferenceSchema,
  EMPTY_SPEED_CUSTOM_LIMITS,
  ExternalBrowserPreferenceSchema,
  JobFinderSettingsSchema,
  SpeedCustomLimitsSchema,
  UpdateAiBehaviorInputSchema,
  UpdateApplicationDefaultsInputSchema,
  UpdateWorkspaceBehaviorInputSchema,
  type AppearanceTheme,
  type JobFinderSettings,
  type JobSearchPreferences,
  type UpdateAiBehaviorInput,
  type UpdateApplicationDefaultsInput,
  type UpdateWorkspaceBehaviorInput,
} from "@nestor/contracts";

import type { ProfileContext } from "../../shared/profile-context";

import {
  normalizeJobFinderSettings,
  normalizeSearchPreferences,
} from "../../shared/search-preferences";

export function createProfileSettingsMethods(
  ctx: ProfileContext,
  persistSearchPreferences: (
    searchPreferences: JobSearchPreferences,
    ownsAiBehaviorFields: boolean,
  ) => Promise<void>,
) {
  const { repository } = ctx;
  async function commitApplicationDefaultFields(
    fields: Partial<JobFinderSettings>,
  ): Promise<void> {
    const templates = ctx.documentManager.listResumeTemplates();
    await repository.commitSettingsUpdate((current) =>
      normalizeJobFinderSettings({ ...current, ...fields }, templates),
    );
  }

  async function saveSettings(settings: JobFinderSettings): Promise<void> {
    const templates = ctx.documentManager.listResumeTemplates();
    const next = normalizeJobFinderSettings(settings, templates);
    await repository.commitSettingsUpdate((latest) => ({
      ...next,
      applicationAutomationMode:
        settings.applicationAutomationMode ??
        latest.applicationAutomationMode ??
        "confirm_before_submit",
      salaryDisclosure:
        settings.salaryDisclosure ??
        latest.salaryDisclosure ??
        "pause_for_user",
    }));
  }

  const methods = {
    saveSettings,
    async updateApplicationDefaults(
      input: UpdateApplicationDefaultsInput,
    ): Promise<void> {
      const parsed = UpdateApplicationDefaultsInputSchema.parse(input);
      await commitApplicationDefaultFields(
        Object.fromEntries(
          Object.entries({
            resumeApplicationMode: parsed.resumeApplicationMode,
            resumeTemplateId: parsed.resumeTemplateId,
            fontPreset: parsed.fontPreset,
            coverLetter: parsed.coverLetter,
            applicationAutomationMode: parsed.applicationAutomationMode,
            salaryDisclosure: parsed.salaryDisclosure,
            convertSalaryCurrency: parsed.convertSalaryCurrency,
          }).filter(([, value]) => value !== undefined),
        ),
      );
    },
    async updateAiBehavior(input: UpdateAiBehaviorInput): Promise<void> {
      const patch = UpdateAiBehaviorInputSchema.parse(input);
      const saved = await repository.getSettings();
      const current = AiBehaviorPreferenceSchema.parse(saved.aiBehavior ?? {});
      // Explicit fields merge over the saved ones: an omitted declaration
      // list is never permission to restore approvals the person withdrew.
      const aiBehavior =
        patch.aiBehavior === undefined
          ? undefined
          : AiBehaviorPreferenceSchema.parse({
              profileAssistant: {
                ...current.profileAssistant,
                ...patch.aiBehavior.profileAssistant,
              },
              jobSearch: {
                ...current.jobSearch,
                ...patch.aiBehavior.jobSearch,
              },
              applying: { ...current.applying, ...patch.aiBehavior.applying },
              browserPermissions: {
                ...current.browserPermissions,
                ...patch.aiBehavior.browserPermissions,
              },
            });
      const coverLetter =
        patch.coverLetter === undefined
          ? undefined
          : CoverLetterPreferenceSchema.parse({
              ...saved.coverLetter,
              ...patch.coverLetter,
            });
      const approach = patch.resumeApproach;
      await commitApplicationDefaultFields({
        ...(aiBehavior ? { aiBehavior } : {}),
        ...(coverLetter ? { coverLetter } : {}),
        ...(approach === undefined
          ? {}
          : {
              resumeApplicationMode:
                approach === "original_resume"
                  ? ("original_resume" as const)
                  : ("tailored_per_job" as const),
            }),
      });
      const tailoringMode =
        approach !== undefined && approach !== "original_resume"
          ? approach
          : undefined;
      const searchSelectivity = aiBehavior?.jobSearch.selectivity;
      if (tailoringMode === undefined && searchSelectivity === undefined)
        return;
      const preferences = normalizeSearchPreferences(
        await repository.getSearchPreferences(),
      );
      if (
        (tailoringMode ?? preferences.tailoringMode) ===
          preferences.tailoringMode &&
        (searchSelectivity ?? preferences.searchSelectivity) ===
          preferences.searchSelectivity
      )
        return;
      await persistSearchPreferences(
        {
          ...preferences,
          ...(tailoringMode !== undefined ? { tailoringMode } : {}),
          ...(searchSelectivity !== undefined ? { searchSelectivity } : {}),
        },
        true,
      );
    },
  };
  return { methods, commitApplicationDefaultFields };
}

export function createWorkspaceBehaviorMethods(
  repository: ProfileContext["repository"],
) {
  return {
    async updateWorkspaceBehavior(
      input: UpdateWorkspaceBehaviorInput,
    ): Promise<void> {
      const parsed = UpdateWorkspaceBehaviorInputSchema.parse(input);
      await repository.commitSettingsUpdate((current) => {
        const next: Record<string, unknown> = { ...current };
        if (parsed.collapseSideMenuWithAssistant !== undefined) {
          next.collapseSideMenuWithAssistant =
            parsed.collapseSideMenuWithAssistant;
        }
        if (parsed.writeResumesOnShortlist !== undefined) {
          next.writeResumesOnShortlist = parsed.writeResumesOnShortlist;
        }
        if (parsed.showInMenuBar !== undefined) {
          next.showInMenuBar = parsed.showInMenuBar;
        }
        if (parsed.showInDock !== undefined)
          next.showInDock = parsed.showInDock;
        if (parsed.speedLevel !== undefined) {
          next.speedLevel = parsed.speedLevel;
          // Choosing a preset clears any prior custom overrides unless custom
          // limits were explicitly supplied in the same update.
          if (parsed.speedLimits === undefined) {
            next.speedLimits = { ...EMPTY_SPEED_CUSTOM_LIMITS };
          }
        }
        if (parsed.speedLimits === null) {
          next.speedLimits = { ...EMPTY_SPEED_CUSTOM_LIMITS };
        } else if (parsed.speedLimits !== undefined) {
          const existing = SpeedCustomLimitsSchema.parse(
            current.speedLimits ?? {},
          );
          next.speedLimits = SpeedCustomLimitsSchema.parse({
            ...existing,
            ...parsed.speedLimits,
          });
        }
        if (parsed.externalBrowser !== undefined) {
          const existing = ExternalBrowserPreferenceSchema.parse(
            current.externalBrowser ?? {},
          );
          next.externalBrowser = ExternalBrowserPreferenceSchema.parse({
            ...existing,
            ...parsed.externalBrowser,
          });
        }
        return JobFinderSettingsSchema.parse(next);
      });
    },
    async updateAppearanceTheme(theme: AppearanceTheme): Promise<void> {
      const parsed = AppearanceThemeSchema.parse(theme);
      await repository.commitSettingsUpdate((current) => ({
        ...current,
        appearanceTheme: parsed,
      }));
    },
  };
}
