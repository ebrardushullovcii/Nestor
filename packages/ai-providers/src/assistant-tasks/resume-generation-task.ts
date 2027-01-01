import { runAgentTask } from "@nestor/agent-runtime";

import {
  TailoredResumeDraftSchema,
  type AgentCapableJobFinderAiClient,
  type CreateResumeDraftInput,
  type TailoredResumeDraft,
} from "../shared";
import { completeTailoredResumeDraft } from "../openai-compatible-shared";

import { modelConversationKeys } from "../model-request-identity";
import { createModelAdapter } from "./assistant-model-adapter";

import { createResumeWriterRenderState } from "./resume-writer-rendering";
import { createResumeWriterModelContext } from "./resume-writer-model-context";
import { composeResumeWriterTools } from "./resume-writer-compose-tools";
import { reviewResumeWriterTools } from "./resume-writer-review-tools";

/**
 * The writer owns the content. The same proposal call measures the layout
 * and finishes when it fits. On overflow the writer can revise or keep it.
 */
export async function runResumeGenerationAgentTask(input: {
  client: AgentCapableJobFinderAiClient;
  request: CreateResumeDraftInput;
  substantivePrompt: string;
}): Promise<TailoredResumeDraft> {
  const renderState = createResumeWriterRenderState(input);
  const { sharedResumeContext, stableLeadEnd, buildContext } =
    createResumeWriterModelContext(input, renderState);

  const systemPrompt = [
    input.substantivePrompt,
    "baseResumeEvidenceRef and candidateProfile.baseResume.textContentEvidenceRef point to groundingEvidence item IDs. Read that item's complete text as the referenced resume source. The evidence IDs and selected base resume are unchanged; a distinct profile base resume is included separately. A languageFields entry that has evidenceRef instead of text has exactly the text of that groundingEvidence item. candidateProfile lists the saved records by id; their wording is in groundingEvidence.",
    ...(input.request.currentResume
      ? [
          "Use edit_current_resume for requests about individual fields or limited wording, including a summary-only rewrite. The saved draft already contains the other sections. Do not compose them again. Section text uses <section.id>:text, entry summaries use <entry.id>:summary, bullets use their IDs, and the headline uses headline. Copy exact IDs from currentResume.editableFieldIds. Submit all requested changes together. Use compose_resume_proposal for a full rewrite. Both tools render immediately.",
        ]
      : [
          "Everything you need is in the task payload. Write the complete proposal in one compose_resume_proposal call; do not call any other tool first.",
          "Return the summary or accomplishments the resume should show. Keep finished resume lines verbatim when they already fit. Rewrite personal notes into action sentences even for an earlier or secondary job. A job can consist of its heading alone. Check summaryEvidenceRef, achievementCount, scopes and other evidence for that record. When only title, employer and dates are known, retain that heading by omitting the prose for that role. Never fill the space with a restatement of the title. The proposal as a whole needs actual writing.",
        ]),
    "For full composition: Make the first compose_resume_proposal fit targetPageCount on the first render without needing a second rewrite pass. For two pages, aim to fill about 78–82% of the combined printable height (lengthBudget.firstDraftTargetLines body-line equivalents) so natural wrapping and keep-together page breaks land comfortably inside page 2 instead of spilling onto page 3. Use templateLayout's printable dimensions, approximateCharsPerBodyLine, approximateWordsPerBodyLine, estimatedFixedChromeLines, line heights, gaps, and keep-together blocks to budget rendered height before writing. Subtract templateLayout.estimatedFixedChromeLines (header, contacts, section/entry headings, padding, and page-break grouping) plus wrapped skills, education, credentials, and any retained projects or role summaries BEFORE allocating bullet lines. Every unrewritten project renders all of its saved lines, so explicitly shorten or mark lower-priority projects hidden:true when they would push past targetPageCount. The retained source counts are before wrapping, so divide each bullet's characters by templateLayout.approximateCharsPerBodyLine (counting a 25+ word bullet as 2–3 rendered lines) and charge the gaps between bullets. Count replacements once.",
    "For full drafts, use lengthBudget.targetSummaryWords (2–4 rendered lines) and lengthBudget.targetBulletWords (1–2 rendered lines) to estimate wrapping. The counts are layout estimates. Give the most relevant work room for distinct bullets, even if that means fewer elsewhere. Never pad the opening or pack separate achievements into a sentence to meet a word target. Keep skills around lengthBudget.approximateMaxSkills to estimate wrapping. Trim repeated duties, secondary detail and lower-priority skills first. Preserve decisive qualifications, the most relevant results and their exact figures. Follow the selected mode's coverage instructions.",
    "compose_resume_proposal renders the resume and ends the task when the render fits targetPageCount; when it runs longer you get the page count back to tighten the proposal yourself. The render measures layout. You are responsible for checking your wording against the cited facts and the selected mode's permissions before composing. Preserve those citations, jobRef links, inferred flags and assumption notes (including on structured novel skills in coreSkills/additionalSkills) when tightening. Never invent missing candidate facts, dates, or chronology. In every mode, use the candidate's stated facts and the selected level's permissions directly. Keep any permitted inferences linked to their sources with inferred:true and a brief assumption note so the person can review them in one pass before approving. Resolve unsupported wording yourself before composing. Never add line-by-line confirmation prompts or ask for permission inside the resume prose.",
    "templateSelection.personTemplateId is the resume template the person chose in Settings › Resumes. Treat it as their instruction: render with it, so every application they send uses the look they picked. Pass a different templateId to compose_resume_proposal only when the person asks for another template, and only when templateSelection.selectionLocked is false; fitting the page target is done by tightening the text, not by switching templates.",
    "Translation targets start with languageFields. Apply jobLanguageFieldChanges for this posting, including its headline target, then apply the latest languageFieldChanges on revision. Each upsert replaces or adds entries by ID and removedIds removes entries. Apply each revision's changes to the opening job fields, keeping every ID it leaves unchanged.",
    "On revision, workingProposalRef names the applied writing tool call by tool call ID. Read its proposal argument from the recorded assistant call and apply any workingProposalChanges (set replaces whole top-level fields and removedKeys deletes them).",
    "The runtime preserves identity, chronology, selected strategy, and the final typed resume shape. Your job is to do the actual job-targeted writing within the mode-specific instructions above.",
  ].join(" ");
  const result = await runAgentTask({
    taskId: `resume_generation_${Date.now()}`,
    capability: "resume_generation",
    systemPrompt,
    state: input.request,
    initialDraft: {} as Record<string, unknown>,
    model: createModelAdapter(
      input.client,
      modelConversationKeys.resumeWriting(input.request.profile),
      {
        preventRuntimeRetries: true,
        reasoningTask: "resume_writer",
        stableSystem: systemPrompt,
        stableLead: JSON.stringify(sharedResumeContext).slice(0, -1),
        stableLeadEnd,
        warmOpeningPrefix: input.request.bypassPrefixWarm !== true,
        contentToToolCalls(content) {
          try {
            const proposal = JSON.parse(content) as unknown;
            if (
              !proposal ||
              typeof proposal !== "object" ||
              Array.isArray(proposal)
            )
              return null;
            return [
              {
                id: `resume_proposal_${Date.now()}`,
                type: "function",
                function: {
                  ...(input.request.currentResume && "edits" in proposal
                    ? {
                        name: "edit_current_resume",
                        arguments: JSON.stringify(proposal),
                      }
                    : {
                        name: "compose_resume_proposal",
                        arguments: JSON.stringify({ proposal }),
                      }),
                },
              },
            ];
          } catch {
            return null;
          }
        },
      },
    ),
    tools: [
      ...composeResumeWriterTools(input, renderState),
      ...reviewResumeWriterTools(renderState),
    ],
    validate: () => [
      ...renderState.proposalValidationIssues,
      ...(!renderState.hasComposedProposal
        ? [
            {
              code: "resume_proposal_required",
              message: "Compose a resume proposal before finishing.",
              path: ["proposal"],
            },
          ]
        : []),
      ...(renderState.hasComposedProposal && !renderState.hasRenderedPreview
        ? [
            {
              code: "resume_preview_required",
              message:
                "The current proposal has not rendered cleanly yet; call compose_resume_proposal with the corrected proposal.",
              path: ["preview"],
            },
          ]
        : []),
    ],
    buildContext: buildContext,
    ...(input.request.signal ? { signal: input.request.signal } : {}),
    // A proposal that fits still finishes immediately. Earlier proposals stay
    // in the history as the writer sent them: replaced by a placeholder note,
    // the writer concluded its proposals were never sent and kept resending
    // the same length instead of cutting from the applied proposal.
  });

  // When a run ends while adjusting layout, preserve its most recent
  // successful render. A cancellation or provider error still propagates.
  const checkedProposal = renderState.lastRenderedProposal as Record<
    string,
    unknown
  > | null;
  if (
    result.receipt.stopReason !== "completed" &&
    checkedProposal &&
    ["cost_budget", "no_progress", "emergency_ceiling"].includes(
      result.receipt.stopReason,
    )
  ) {
    return TailoredResumeDraftSchema.parse({
      ...completeTailoredResumeDraft(checkedProposal, input.request),
      recommendedTemplateId: renderState.selectedTemplateId,
    });
  }

  if (result.receipt.stopReason !== "completed") {
    console.warn(
      "[AI Provider] Resume writer stopped",
      JSON.stringify({
        reason: result.receipt.stopReason,
        providerCalls: result.receipt.providerCalls,
        elapsedMs: result.receipt.durationMs,
        slowestTools: [...result.receipt.toolReceipts]
          .sort((a, b) => b.durationMs - a.durationMs)
          .slice(0, 3)
          .map(({ toolName, durationMs, outcome }) => ({
            toolName,
            durationMs,
            outcome,
          })),
      }),
    );
    throw new Error(
      `Resume generation agent stopped before completing (${result.receipt.stopReason}).`,
    );
  }

  return TailoredResumeDraftSchema.parse({
    ...completeTailoredResumeDraft(result.draft, input.request),
    recommendedTemplateId: renderState.selectedTemplateId,
  });
}
