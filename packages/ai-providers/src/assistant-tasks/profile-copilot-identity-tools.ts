import type { AgentTaskTool } from "@nestor/agent-runtime";
import type { ProfileCopilotReply } from "@nestor/contracts";
import type { ReviseCandidateProfileInput } from "../shared";
import { jsonObject } from "./assistant-model-adapter";
import {
  IdentityFieldsInputSchema,
  ProfessionalSummaryFieldsInputSchema,
  ProfileListFieldsInputSchema,
  type ProfileCopilotToolState,
} from "./profile-copilot-operations";

export function changeProfileIdentityTools(
  state: ProfileCopilotToolState,
): AgentTaskTool<ReviseCandidateProfileInput, ProfileCopilotReply, unknown>[] {
  const { addOperation } = state;
  return [
    {
      name: "set_identity_fields",
      description:
        "Propose bounded identity changes such as headline, location, portfolio, GitHub, or website fields. Use set_professional_summary_fields for the professional summary shown in Basics. Supply only fields the user requested or evidence supports; proposal metadata is added automatically.",
      inputSchema: IdentityFieldsInputSchema,
      parameters: jsonObject(
        {
          summary: { type: "string" },
          fields: {
            type: "object",
            additionalProperties: true,
            description:
              "Supported examples: headline, currentLocation, streetAddress, postalCode, dateOfBirth (YYYY-MM-DD), citizenshipCountries (array, passport country first), phone, backupPhone, githubUrl, portfolioUrl, personalWebsiteUrl, yearsExperience. For the professional summary shown in Basics, use set_professional_summary_fields with fullSummary.",
          },
        },
        ["summary", "fields"],
      ),
      permission: "draft_write",
      execute(toolInput, context) {
        const parsed = IdentityFieldsInputSchema.parse(toolInput);
        return {
          draft: addOperation(context.draft, parsed.summary, {
            operation: "replace_identity_fields",
            value: parsed.fields,
          }),
          summary: parsed.summary,
          progressMade: true,
        };
      },
    },
    {
      name: "set_professional_summary_fields",
      description:
        "Propose bounded professional-summary fields such as shortValueProposition, fullSummary, strengths, or careerThemes. The editable Professional summary field in Basics is fullSummary.",
      inputSchema: ProfessionalSummaryFieldsInputSchema,
      parameters: jsonObject(
        {
          summary: { type: "string" },
          fields: { type: "object", additionalProperties: true },
        },
        ["summary", "fields"],
      ),
      permission: "draft_write",
      execute(toolInput, context) {
        const parsed = ProfessionalSummaryFieldsInputSchema.parse(toolInput);
        return {
          draft: addOperation(context.draft, parsed.summary, {
            operation: "replace_professional_summary_fields",
            value: parsed.fields,
          }),
          summary: parsed.summary,
          progressMade: true,
        };
      },
    },
    {
      name: "set_profile_list_fields",
      description:
        "Propose complete replacements for profile targetRoles, locations, or skills arrays.",
      inputSchema: ProfileListFieldsInputSchema,
      parameters: jsonObject(
        {
          summary: { type: "string" },
          fields: {
            type: "object",
            additionalProperties: false,
            properties: {
              targetRoles: { type: "array", items: { type: "string" } },
              locations: { type: "array", items: { type: "string" } },
              skills: { type: "array", items: { type: "string" } },
            },
          },
        },
        ["summary", "fields"],
      ),
      permission: "draft_write",
      execute(toolInput, context) {
        const parsed = ProfileListFieldsInputSchema.parse(toolInput);
        return {
          draft: addOperation(context.draft, parsed.summary, {
            operation: "replace_profile_list_fields",
            value: parsed.fields,
          }),
          summary: parsed.summary,
          progressMade: true,
        };
      },
    },
  ];
}
