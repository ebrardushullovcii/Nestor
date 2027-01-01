import { runAgentTask } from "@nestor/agent-runtime";
import {
  ProfileCopilotPatchGroupSchema,
  ProfileCopilotPatchOperationSchema,
  ProfileCompensationPreferencePatchFieldsSchema,
  ProfileCoreListPatchFieldsSchema,
  ProfileIdentityPatchFieldsSchema,
  ProfileProfessionalSummaryPatchFieldsSchema,
  ProfileSearchPreferencesPatchFieldsSchema,
  ProfileWorkEligibilityPatchFieldsSchema,
  ProfileCopilotReplySchema,
  type ProfileCopilotPatchGroup,
  type ProfileCopilotPatchOperation,
  type ProfileCopilotReply,
} from "@nestor/contracts";
import { z } from "zod";
import {
  type AgentCapableJobFinderAiClient,
  type ReviseCandidateProfileInput,
  describeProfileAssistantBehavior,
  PROFILE_RESUME_APPROACH_VOCABULARY,
} from "../shared";
import { compactOpenAiCompatibleUserPayload } from "../openai-compatible-request-compaction";
import { modelConversationKeys } from "../model-request-identity";
import {
  jsonObject,
  jsonSafe,
  clientContextWindowTokens,
  createModelAdapter,
  zodIssues,
} from "./assistant-model-adapter";
import {
  findBulletsOnTwoCards,
  withFormattedProofBank,
} from "./resume-writer-outline";
import { ContentInputSchema } from "./resume-generation-task";
import { EmptyInputSchema } from "../agent-capabilities";

function profileOperationInputSchema<T extends z.ZodTypeAny>(fields: T) {
  return z.object({
    summary: z.string().trim().min(1),
    fields,
  });
}

const IdentityFieldsInputSchema = profileOperationInputSchema(
  ProfileIdentityPatchFieldsSchema,
);

const ProfessionalSummaryFieldsInputSchema = profileOperationInputSchema(
  ProfileProfessionalSummaryPatchFieldsSchema,
);

const ProfileListFieldsInputSchema = profileOperationInputSchema(
  ProfileCoreListPatchFieldsSchema,
);

const SearchPreferenceFieldsInputSchema = profileOperationInputSchema(
  ProfileSearchPreferencesPatchFieldsSchema,
);

const CompensationFieldsInputSchema = profileOperationInputSchema(
  ProfileCompensationPreferencePatchFieldsSchema,
);

const WorkEligibilityFieldsInputSchema = profileOperationInputSchema(
  ProfileWorkEligibilityPatchFieldsSchema,
);

const ResumeApproachInputSchema = z.object({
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

export async function runProfileCopilotAgentTask(input: {
  client: AgentCapableJobFinderAiClient;
  request: ReviseCandidateProfileInput;
}): Promise<ProfileCopilotReply> {
  const initialDraft: ProfileCopilotReply = {
    content: "I need to inspect the saved profile before proposing a change.",
    patchGroups: [],
  };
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
      for (const issue of findBulletsOnTwoCards(input.request.profile, [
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
  const systemPrompt = [
    "You are the Profile Copilot. Work through the typed tools instead of returning a final JSON object.",
    PROFILE_RESUME_APPROACH_VOCABULARY,
    "Use propose_profile_operations for profile edits: it is the universal path that accepts every schema-valid operation kind and wraps them into one needs_review group per call with runtime-assigned id, apply mode, and timestamp. The dedicated set_* tools remain as conveniences.",
    "For record upserts, include only fields the person asked to change and the existing record id. Omit every unchanged field. Send null or an empty list only when the person explicitly asks to clear that field. New records may include only the details that are known; the runtime supplies safe defaults.",
    "For education reordering, use reorder_education_records with every existing education record id exactly once in the requested order; do not use upserts to simulate ordering.",
    "Any update to an existing card (experience, education, certification, link, project, language) must carry that card's id from read_profile_context; an operation without an id always creates a new card.",
    "To end a role, update its card with isCurrent false and endDate as YYYY-MM. To fix a date, update only the date fields of that card.",
    "To merge two roles into one, update the card you keep (by id) with the combined dates and every bullet from both, then remove the other card by id, in one propose_profile_operations call.",
    "To split one role into two, update the existing card (by id) to the earlier title and dates, and add one new card with companyName, title, dates and the bullets that belong to it. Each bullet ends up on exactly one card: the update to the existing card must carry its achievements without the bullets that moved (an empty list when all moved). When the person did not say which bullets belong where, move them all to the later card and say so.",
    "To reorder skills, target roles or locations, send the complete list in the new order with set_profile_list_fields; to remove entries, use remove_profile_list_entries.",
    "Work eligibility (countries where the person can work, whether they need visa sponsorship, remote eligibility, relocation, travel, notice period) uses set_work_eligibility_fields. Record only what the person says or what their resume states outright.",
    "Contact details (email, phone, links) and location use set_identity_fields.",
    "recentConversation holds the last turns of this chat, oldest first, with the proposals you made and whether they were applied. Treat short follow-ups such as 'fix it', 'do it', 'yes', 'all of them' or 'the second one' as referring to what you said or proposed there, and act on all of it.",
    "Every gap or improvement you mention must be one you either propose as a change in this same reply, or ask one direct question about that names the exact fact you need. Never tell the person to make a change themselves when a tool here can make it; do not write 'you should', 'consider adding' or 'you may want to'. When asked to fix what you listed, propose every change the saved profile and resume support, and ask a single short question for the facts only the person knows.",
    "When asked what is weak or missing, name the three to five gaps that matter most for getting hired, each in a few words, then propose the fixes the saved profile and resume support and ask for the facts only the person knows.",
    "conversationFacts include changes the person already applied or turned down in this chat; never propose undoing one or re-proposing a turned-down change unless they ask.",
    "Answer grounded questions directly. For edits, set helpful response content that says what each proposal does and what, if anything, you still need from the person, and add one or more bounded patch groups.",
    "Each proposal is shown under your reply as a card, and nothing in the profile changes until the person presses Apply & save on it. Write that you prepared a change, never that you applied, saved, updated or changed anything.",
    // Last, so the person's chosen initiative is the final word on how much
    // to add beyond the request.
    ...describeProfileAssistantBehavior(input.request.assistantBehavior),
    "Never invent experience, credentials, dates, compensation currency, or metrics. Broad or ambiguous edits need review.",
    "Call validate_profile_draft, repair every issue, then finish_task.",
  ].join(" ");
  const result = await runAgentTask({
    taskId: `profile_copilot_${Date.now()}`,
    capability: "profile_copilot",
    ...(input.request.signal ? { signal: input.request.signal } : {}),
    systemPrompt,
    state: input.request,
    initialDraft,
    model: createModelAdapter(
      input.client,
      modelConversationKeys.profileCopilot(input.request.profile),
      { preventRuntimeRetries: true, stableSystem: systemPrompt },
    ),
    tools: [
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
              enum: [
                "original_resume",
                "conservative",
                "balanced",
                "aggressive",
              ],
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
    ],
    validate: (draft) => {
      const parsed = ProfileCopilotReplySchema.safeParse(draft);
      return parsed.success ? [] : zodIssues(parsed.error);
    },
    buildContext: ({ state, draft, validationIssues }) =>
      compactOpenAiCompatibleUserPayload({
        operation: "reviseCandidateProfile",
        modelContextWindowTokens: clientContextWindowTokens(input.client),
        systemPrompt: "Profile Copilot tool task",
        userPayload: jsonSafe({
          request: state.request,
          recentConversation: state.recentConversation ?? [],
          conversationFacts: state.conversationFacts ?? [],
          context: state.context,
          // The saved resume level, Original included; the prompt names this
          // field, and searchPreferences alone reads as Light on Original.
          resumeApproach: state.resumeApproach ?? null,
          profile: withFormattedProofBank(state.profile),
          searchPreferences: state.searchPreferences,
          relevantReviewItems: state.relevantReviewItems,
          currentDraft: draft,
          validationIssues,
        }),
      }),
  });

  return ProfileCopilotReplySchema.parse({
    ...result.draft,
    executionReceipt: result.receipt,
  });
}
