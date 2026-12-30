import {
  getResumeTemplateDeliveryLane,
  isResumeTemplateApplyEligible,
  JobFinderSettingsSchema,
  JobSearchPreferencesSchema,
  type JobFinderSettings,
  type JobSearchPreferences,
  type ResumeTemplateDefinition,
} from "@nestor/contracts";
import { markValidatedSearchPreferences } from "./validated-search-preferences";

/** Validate the small goal record; sites have their own row store. */
export function normalizeSearchPreferences(
  searchPreferences: JobSearchPreferences,
): JobSearchPreferences {
  return markValidatedSearchPreferences(
    JobSearchPreferencesSchema.parse(searchPreferences),
  );
}

export function normalizeJobFinderSettings(
  settings: JobFinderSettings,
  availableResumeTemplates: readonly ResumeTemplateDefinition[],
): JobFinderSettings {
  const isApplySafeTemplate = (template: ResumeTemplateDefinition) =>
    getResumeTemplateDeliveryLane(template) === "apply_safe" &&
    isResumeTemplateApplyEligible(template);
  const defaultApplySafeTemplate = availableResumeTemplates.find((template) =>
    isApplySafeTemplate(template),
  );
  const fallbackTemplateId = defaultApplySafeTemplate?.id ?? "classic_ats";
  const selectedTemplateAvailable = availableResumeTemplates.some(
    (template) =>
      template.id === settings.resumeTemplateId &&
      isApplySafeTemplate(template),
  );

  return JobFinderSettingsSchema.parse({
    ...settings,
    applicationAutomationMode:
      settings.applicationAutomationMode ?? "confirm_before_submit",
    resumeApplicationMode: settings.resumeApplicationMode ?? "tailored_per_job",
    resumeFormat: "pdf",
    resumeTemplateId: selectedTemplateAvailable
      ? settings.resumeTemplateId
      : fallbackTemplateId,
  });
}
