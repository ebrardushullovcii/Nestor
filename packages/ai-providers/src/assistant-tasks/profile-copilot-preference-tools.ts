import type { AgentTaskTool } from "@nestor/agent-runtime";
import type { ProfileCopilotReply } from "@nestor/contracts";
import type { ReviseCandidateProfileInput } from "../shared";
import { jsonObject } from "./assistant-model-adapter";
import {
  SearchPreferenceFieldsInputSchema,
  CompensationFieldsInputSchema,
  WorkEligibilityFieldsInputSchema,
  ResumeApproachInputSchema,
  type ProfileCopilotToolState,
} from "./profile-copilot-operations";

export function changeProfilePreferencesTools(
  state: ProfileCopilotToolState,
): AgentTaskTool<ReviseCandidateProfileInput, ProfileCopilotReply, unknown>[] {
  const { addOperation } = state;
  return [
    {
      name: "set_search_preferences",
      description:
        "Propose bounded search-preference changes such as targetRoles, locations, workModes, employmentTypes, or seniorityLevels. For the resume level (Original, Light, Tailored or Aggressive) use set_resume_approach instead.",
      inputSchema: SearchPreferenceFieldsInputSchema,
      parameters: jsonObject(
        {
          summary: { type: "string" },
          fields: { type: "object", additionalProperties: true },
        },
        ["summary", "fields"],
      ),
      permission: "draft_write",
      execute(toolInput, context) {
        const parsed = SearchPreferenceFieldsInputSchema.parse(toolInput);
        return {
          draft: addOperation(context.draft, parsed.summary, {
            operation: "replace_search_preferences_fields",
            value: parsed.fields,
          }),
          summary: parsed.summary,
          progressMade: true,
        };
      },
    },
    {
      name: "set_resume_approach",
      description:
        "Propose the resume level for jobs shortlisted from now on, the same choice as Settings > AI behavior > Resumes: original_resume (Original, the imported file sent unchanged), conservative (Light), balanced (Tailored) or aggressive (Aggressive).",
      inputSchema: ResumeApproachInputSchema,
      parameters: jsonObject(
        {
          summary: { type: "string" },
          approach: {
            type: "string",
            enum: ["original_resume", "conservative", "balanced", "aggressive"],
          },
        },
        ["summary", "approach"],
      ),
      permission: "draft_write",
      execute(toolInput, context) {
        const parsed = ResumeApproachInputSchema.parse(toolInput);
        return {
          draft: addOperation(context.draft, parsed.summary, {
            operation: "set_resume_approach",
            value: parsed.approach,
          }),
          summary: parsed.summary,
          progressMade: true,
        };
      },
    },
    {
      name: "set_compensation_preferences",
      description:
        "Propose compensation fields. Preserve minimum and target ranges separately, use interval hour/day/week/month/year, and never guess currency.",
      inputSchema: CompensationFieldsInputSchema,
      parameters: jsonObject(
        {
          summary: { type: "string" },
          fields: { type: "object", additionalProperties: true },
        },
        ["summary", "fields"],
      ),
      permission: "draft_write",
      execute(toolInput, context) {
        const parsed = CompensationFieldsInputSchema.parse(toolInput);
        return {
          draft: addOperation(context.draft, parsed.summary, {
            operation: "replace_compensation_preferences_fields",
            value: parsed.fields,
          }),
          summary: parsed.summary,
          progressMade: true,
        };
      },
    },
    {
      name: "set_work_eligibility_fields",
      description:
        "Propose work-eligibility facts: authorizedWorkCountries (array of countries or regions such as European Union), requiresVisaSponsorship (boolean), remoteEligible, willingToRelocate, willingToTravel (booleans), preferredRelocationRegions (array), noticePeriodDays (number), availableStartDate, securityClearance, workAuthorizationInOwnWords (the person's own statement of where and how they may work, such as remote from home without sponsorship but sponsorship needed to work inside another country; keep their words). Only facts the person stated or their resume states outright. A permit limited to study, training or an internship is not authorization to work in that country.",
      inputSchema: WorkEligibilityFieldsInputSchema,
      parameters: jsonObject(
        {
          summary: { type: "string" },
          fields: { type: "object", additionalProperties: true },
        },
        ["summary", "fields"],
      ),
      permission: "draft_write",
      execute(toolInput, context) {
        const parsed = WorkEligibilityFieldsInputSchema.parse(toolInput);
        return {
          draft: addOperation(context.draft, parsed.summary, {
            operation: "replace_work_eligibility_fields",
            value: parsed.fields,
          }),
          summary: parsed.summary,
          progressMade: true,
        };
      },
    },
  ];
}
