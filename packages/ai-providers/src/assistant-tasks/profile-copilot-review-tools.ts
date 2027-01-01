import type { AgentTaskTool } from "@nestor/agent-runtime";
import {
  ProfileCopilotReplySchema,
  type ProfileCopilotReply,
} from "@nestor/contracts";
import type { ReviseCandidateProfileInput } from "../shared";
import { jsonObject, zodIssues } from "./assistant-model-adapter";
import { EmptyInputSchema } from "./resume-task-inputs";
import type { ProfileCopilotToolState } from "./profile-copilot-operations";

export function reviewProfileCopilotTools(
  state: ProfileCopilotToolState,
): AgentTaskTool<ReviseCandidateProfileInput, ProfileCopilotReply, unknown>[] {
  const { ProposeOperationsInputSchema, createRuntimeOwnedPatchGroup } = state;
  return [
    {
      name: "propose_profile_operations",
      description:
        "Universal profile proposal path: submit one or more schema-valid profile patch operations of any kind (scalar or list field replacements, record upserts or removals, review resolutions) and the runtime wraps them into a single review-only patch group, assigning the id, needs_review apply mode, and timestamp itself.",
      inputSchema: ProposeOperationsInputSchema,
      parameters: jsonObject(
        {
          summary: { type: "string" },
          operations: {
            type: "array",
            minItems: 1,
            items: { type: "object", additionalProperties: true },
            description:
              "Each entry carries an operation discriminator (for example replace_identity_fields, upsert_experience_record, reorder_education_records, remove_link_record, remove_profile_list_entries, resolve_review_items, set_resume_approach) plus its payload: value, record, recordId, orderedRecordIds, field with values, or reviewItemIds with resolutionStatus. set_resume_approach takes value original_resume, conservative, balanced or aggressive. To reorder education, pass every existing education id exactly once in orderedRecordIds. To take one skill, saved location, or target role out of a list, use remove_profile_list_entries with the field and the exact entries to remove; never resend the whole list to drop one item, and never remove an entry the person did not name.",
          },
        },
        ["summary", "operations"],
      ),
      permission: "draft_write",
      execute(toolInput, context) {
        const parsed = ProposeOperationsInputSchema.parse(toolInput);
        return {
          draft: {
            ...context.draft,
            patchGroups: [
              ...context.draft.patchGroups,
              createRuntimeOwnedPatchGroup(
                context.draft,
                parsed.summary,
                parsed.operations,
              ),
            ],
          },
          summary: parsed.summary,
          progressMade: true,
        };
      },
    },
    {
      name: "validate_profile_draft",
      description:
        "Validate the complete temporary profile proposal and return exact repair errors.",
      inputSchema: EmptyInputSchema,
      parameters: jsonObject({}),
      permission: "read",
      execute(_toolInput, context) {
        const parsed = ProfileCopilotReplySchema.safeParse(context.draft);
        return {
          summary: parsed.success
            ? "Profile proposal is valid"
            : "Profile proposal needs repair",
          validationIssues: parsed.success ? [] : zodIssues(parsed.error),
          progressMade: false,
        };
      },
    },
    {
      name: "finish_task",
      description: "Finish only after the profile proposal validates.",
      inputSchema: EmptyInputSchema,
      parameters: jsonObject({}),
      permission: "read",
      execute() {
        return { summary: "Finish requested", finish: true };
      },
    },
  ];
}
