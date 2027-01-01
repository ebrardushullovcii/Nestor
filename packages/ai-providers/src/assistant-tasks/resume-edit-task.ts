import { runAgentTask } from "@nestor/agent-runtime";
import {
  ResumeAssistantReplySchema,
  type AgentCapableJobFinderAiClient,
  type ResumeAssistantReply,
  type ReviseResumeDraftInput,
} from "../shared";
import { describeAggressiveResumeEditPolicy } from "../resume-grounding/listing-requested-skills";
import { compactOpenAiCompatibleUserPayload } from "../request-compaction/model-payload-compaction";
import { modelConversationKeys } from "../model-requests/model-request-identity";
import {
  jsonSafe,
  clientContextWindowTokens,
  createModelAdapter,
  zodIssues,
} from "./assistant-model-adapter";
import {
  createResumeEditToolState,
  readResumeEditTools,
} from "./resume-edit-context";
import { changeResumeTextTools } from "./resume-edit-text-tools";
import { changeResumeVisibilityTools } from "./resume-edit-visibility-tools";
import { reviewResumeEditTools } from "./resume-edit-review-tools";

export async function runResumeEditAgentTask(input: {
  client: AgentCapableJobFinderAiClient;
  request: ReviseResumeDraftInput;
}): Promise<ResumeAssistantReply> {
  const initialDraft: ResumeAssistantReply = {
    content:
      "I am reviewing the requested résumé change against the saved evidence.",
    patches: [],
  };
  const aggressive = input.request.tailoringStrength === "aggressive";
  const toolState = createResumeEditToolState();
  const { readableContext } = toolState;
  const systemPrompt = [
    "You are the Assistant inside the person's Resume Studio for one job. You edit this job's résumé draft through tools, not a final JSON response. Every change you make is a proposal the person accepts or rejects with one press.",
    "recentConversation holds the last turns of this thread, oldest first, with each proposal's changes and status (waiting_for_review, accepted, rejected). Read the new request against it: 'do it', 'yes', 'go ahead', 'the second one' or 'that' refer to what was just said or proposed. When the person agrees to changes you described in words, make those changes now. When they pick some of several changes, propose only those. Never answer a follow-up by asking what they meant when the conversation already says it.",
    "Prefer replace_resume_section_text for section prose, replace_resume_entry_summary for a role's summary line, update_resume_bullet for one bullet (top-level or in an entry), insert_resume_bullet to add a bullet or skill, move_resume_bullet to reorder bullets or skills, and set_resume_item_included to hide or show a bullet, a skill, or a whole entry such as a role. A second change to the same text replaces your first one; remove_resume_patch drops a change. Use add_resume_patch only when no dedicated tool fits. You cannot reorder whole entries, change dates, or switch templates.",
    aggressive
      ? (describeAggressiveResumeEditPolicy(input.request.tailoringStrength) ??
        "")
      : "This is a Light or Tailored resume: never state a fact, metric, employer, tool, or date that the saved evidence does not carry. Job-only wording is not candidate evidence. If part of a request asks for one, do the grounded part and say plainly in the response which part you did not do and why.",
    "The person's own statements in this conversation are evidence. Use them alongside the saved records and selected tailoring level. Resolve unsupported wording in your proposal and explain any part of the request you couldn't support. Never ask the person to certify individual lines.",
    "Use asOfDate and draftTimeline (including each role's status and datedSkillSpans) when checking durations and verb tense: separate whole-career experience from time in a specific role, task, or tool (never attach a whole-career year count to a tool named only in a narrower role span), use past tense for every bullet and summary in ended roles (status 'ended' / isCurrent false), preserve distinct prior achievements and hard numbers when tightening, keep methods technically coherent, and keep real metrics tied to the recorded action that produced them.",
    "validate_resume_draft returns facts about the proposed edits. Existing linesToConfirm are historical notes. They do not require a separate approval step.",
    "Only suggest changes you can make with these tools. When the person asks what you would change, make the changes as proposals instead of only describing them, unless no safe improvement exists; then say so plainly. Never tell the person to do something you could do yourself. For something you cannot do, say plainly that you cannot do it here and name the studio control that does it: dates are the Start date and End date fields on that role under Edit resume, Experience; the template is Change template; a role's position is its Move up and Move down buttons. Name templates by their label (currentTemplateLabel, availableTemplates), never by id.",
    "currentPageCount is how many pages the draft rendered to when last measured (null when unknown). measure_resume_pages renders the draft your changes would produce and returns the real page count: use it for any request about length or pages, before and after your changes. If the draft already fits, say so and change nothing. To make it shorter, hide the weakest bullets or trim wording; do not hide the person's only role.",
    "Keep the response short and plain: what you changed, and anything you did not do and why. Do not touch locked content.",
  ]
    .filter((line) => line.length > 0)
    .join(" ");
  const result = await runAgentTask({
    ...(input.request.signal ? { signal: input.request.signal } : {}),
    taskId: `resume_edit_${Date.now()}`,
    capability: "guided_resume_edits",
    systemPrompt,
    state: input.request,
    initialDraft,
    model: createModelAdapter(
      input.client,
      modelConversationKeys.resumeForJob(input.request.job),
      { stableSystem: systemPrompt },
    ),
    tools: [
      ...readResumeEditTools(toolState),
      ...changeResumeTextTools(toolState),
      ...changeResumeVisibilityTools(toolState),
      ...reviewResumeEditTools(input.request),
    ],
    validate: (draft) => {
      const parsed = ResumeAssistantReplySchema.safeParse(draft);
      return parsed.success ? [] : zodIssues(parsed.error);
    },
    buildContext: ({ state, draft, validationIssues }) =>
      compactOpenAiCompatibleUserPayload({
        operation: "reviseResumeDraft",
        modelContextWindowTokens: clientContextWindowTokens(input.client),
        systemPrompt: "Guided résumé edit tool task",
        userPayload: jsonSafe({
          ...readableContext(state),
          priorValidationIssues: state.validationIssues,
          currentProposal: draft,
          validationIssues,
        }),
      }),
  });

  return ResumeAssistantReplySchema.parse({
    ...result.draft,
    executionReceipt: result.receipt,
  });
}
