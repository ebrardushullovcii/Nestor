import type { AgentTaskTool } from "@nestor/agent-runtime";
import {
  ProfileCopilotPatchGroupSchema,
  ProfileCopilotPatchOperationSchema,
  ProfileCompensationPreferencePatchFieldsSchema,
  ProfileCoreListPatchFieldsSchema,
  ProfileIdentityPatchFieldsSchema,
  ProfileProfessionalSummaryPatchFieldsSchema,
  ProfileSearchPreferencesPatchFieldsSchema,
  ProfileWorkEligibilityPatchFieldsSchema,
  type ProfileCopilotPatchGroup,
  type ProfileCopilotPatchOperation,
  type ProfileCopilotReply,
} from "@nestor/contracts";
import { z } from "zod";
import type { ReviseCandidateProfileInput } from "../shared";
import { jsonObject } from "./assistant-model-adapter";
import {
  findBulletsOnTwoCards,
  withFormattedProofBank,
} from "./resume-writer-outline";
import { ContentInputSchema, EmptyInputSchema } from "./resume-task-inputs";

function profileOperationInputSchema<T extends z.ZodTypeAny>(fields: T) {
  return z.object({
    summary: z.string().trim().min(1),
    fields,
  });
}

export const IdentityFieldsInputSchema = profileOperationInputSchema(
  ProfileIdentityPatchFieldsSchema,
);

export const ProfessionalSummaryFieldsInputSchema = profileOperationInputSchema(
  ProfileProfessionalSummaryPatchFieldsSchema,
);

export const ProfileListFieldsInputSchema = profileOperationInputSchema(
  ProfileCoreListPatchFieldsSchema,
);

export const SearchPreferenceFieldsInputSchema = profileOperationInputSchema(
  ProfileSearchPreferencesPatchFieldsSchema,
);

export const CompensationFieldsInputSchema = profileOperationInputSchema(
  ProfileCompensationPreferencePatchFieldsSchema,
);

export const WorkEligibilityFieldsInputSchema = profileOperationInputSchema(
  ProfileWorkEligibilityPatchFieldsSchema,
);

export const ResumeApproachInputSchema = z.object({
  summary: z.string().trim().min(1),
  approach: z.enum([
    "original_resume",
    "conservative",
    "balanced",
    "aggressive",
  ]),
});

const ProfileOperationsInputSchema = z
  .object({
    summary: z.string().trim().min(1),
    operations: z.array(ProfileCopilotPatchOperationSchema).min(1),
  })
  .superRefine((value, context) => {
    for (const [index, operation] of value.operations.entries()) {
      let hasCreationIdentity = true;
      switch (operation.operation) {
        case "upsert_experience_record":
          // A new role needs both: an update sent without its card id and
          // with only a title used to become a second, employer-less card
          // (splitting "Acme" left the old card untouched and a stray
          // "Backend Engineer" beside it).
          hasCreationIdentity = Boolean(
            operation.record.title && operation.record.companyName,
          );
          break;
        case "upsert_education_record":
          hasCreationIdentity = Boolean(
            operation.record.schoolName || operation.record.degree,
          );
          break;
        case "upsert_certification_record":
          hasCreationIdentity = Boolean(operation.record.name);
          break;
        case "upsert_link_record":
          hasCreationIdentity = Boolean(
            operation.record.label || operation.record.url,
          );
          break;
        default:
          continue;
      }
      if (operation.record.id === null && !hasCreationIdentity) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["operations", index, "record", "id"],
          message:
            operation.operation === "upsert_experience_record"
              ? "An update to an existing work-history card must include that card's id from read_profile_context. A new work-history card must include both companyName and title (use 'Self-employed' when the person worked for themselves)."
              : "An update to an existing card must include that card's id. A new card must include identifying details.",
        });
      }
    }
  });

export function createProfileCopilotToolState(
  request: ReviseCandidateProfileInput,
) {
  const createRuntimeOwnedPatchGroup = (
    draft: ProfileCopilotReply,
    summary: string,
    operations: readonly ProfileCopilotPatchOperation[],
  ): ProfileCopilotPatchGroup => {
    const takenIds = new Set(draft.patchGroups.map((group) => group.id));
    let index = draft.patchGroups.length + 1;
    while (takenIds.has(`profile_proposal_${index}`)) index += 1;
    return ProfileCopilotPatchGroupSchema.parse({
      id: `profile_proposal_${index}`,
      summary,
      applyMode: "needs_review",
      operations: [...operations],
      createdAt: new Date().toISOString(),
    });
  };
  // A proposal that would leave a bullet on an existing card and copy it to a
  // new one is refused before it reaches the draft, with the card to update.
  const ProposeOperationsInputSchema = ProfileOperationsInputSchema.superRefine(
    (value, context) => {
      for (const issue of findBulletsOnTwoCards(request.profile, [
        {
          id: "proposal_check",
          summary: value.summary,
          applyMode: "needs_review",
          operations: value.operations,
          createdAt: new Date(0).toISOString(),
        },
      ])) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: issue.path.slice(2),
          message: issue.message,
        });
      }
    },
  );
  const addOperation = (
    draft: ProfileCopilotReply,
    summary: string,
    operation: ProfileCopilotPatchOperation,
  ): ProfileCopilotReply => ({
    ...draft,
    patchGroups: [
      ...draft.patchGroups,
      createRuntimeOwnedPatchGroup(draft, summary, [operation]),
    ],
  });
  return {
    addOperation,
    ProposeOperationsInputSchema,
    createRuntimeOwnedPatchGroup,
  };
}

export type ProfileCopilotToolState = ReturnType<
  typeof createProfileCopilotToolState
>;

export function readProfileCopilotTools(): AgentTaskTool<
  ReviseCandidateProfileInput,
  ProfileCopilotReply,
  unknown
>[] {
  return [
    {
      name: "read_profile_context",
      description:
        "Read the saved profile, preferences, context, and review items for this task.",
      inputSchema: EmptyInputSchema,
      parameters: jsonObject({}),
      permission: "read",
      parallelSafe: true,
      execute(_toolInput, context) {
        return {
          summary: "Saved profile context",
          value: {
            ...context.state,
            profile: withFormattedProofBank(context.state.profile),
          },
          progressMade: false,
        };
      },
    },
    {
      name: "set_response_content",
      description: "Set the concise grounded response shown to the user.",
      inputSchema: ContentInputSchema,
      parameters: jsonObject({ content: { type: "string" } }, ["content"]),
      permission: "draft_write",
      execute(toolInput, context) {
        const parsed = ContentInputSchema.parse(toolInput);
        return {
          draft: { ...context.draft, content: parsed.content },
          summary: "Response content updated",
          progressMade: context.draft.content !== parsed.content,
        };
      },
    },
  ];
}
