import { runAgentTask } from "@nestor/agent-runtime";
import {
  ProfileCopilotReplySchema,
  type ProfileCopilotReply,
} from "@nestor/contracts";
import {
  type AgentCapableJobFinderAiClient,
  type ReviseCandidateProfileInput,
  describeProfileAssistantBehavior,
  PROFILE_RESUME_APPROACH_VOCABULARY,
} from "../shared";
import { compactOpenAiCompatibleUserPayload } from "../request-compaction/model-payload-compaction";
import { modelConversationKeys } from "../model-requests/model-request-identity";
import {
  jsonSafe,
  clientContextWindowTokens,
  createModelAdapter,
  zodIssues,
} from "./assistant-model-adapter";
import { withFormattedProofBank } from "./resume-writer-outline";
import {
  createProfileCopilotToolState,
  readProfileCopilotTools,
} from "./profile-copilot-operations";
import { changeProfileIdentityTools } from "./profile-copilot-identity-tools";
import { changeProfilePreferencesTools } from "./profile-copilot-preference-tools";
import { reviewProfileCopilotTools } from "./profile-copilot-review-tools";

export async function runProfileCopilotAgentTask(input: {
  client: AgentCapableJobFinderAiClient;
  request: ReviseCandidateProfileInput;
}): Promise<ProfileCopilotReply> {
  const initialDraft: ProfileCopilotReply = {
    content: "I need to inspect the saved profile before proposing a change.",
    patchGroups: [],
  };
  const toolState = createProfileCopilotToolState(input.request);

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
      ...readProfileCopilotTools(),
      ...changeProfileIdentityTools(toolState),
      ...changeProfilePreferencesTools(toolState),
      ...reviewProfileCopilotTools(toolState),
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
