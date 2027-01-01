import type { AgentTaskToolContext } from "@nestor/agent-runtime";
import type { AgentTaskValidationIssue } from "@nestor/contracts";
import { z } from "zod";
import {
  ResumeProposalValidationError,
  ResumeRevisionSchema,
  type AgentCapableJobFinderAiClient,
  type CreateResumeDraftInput,
} from "../shared";
import { completeTailoredResumeDraft } from "../resume-response/resume-draft-completion";
import { parseEvidenceLinkedText } from "../resume-grounding/resume-evidence-text";
import { zodIssues } from "./assistant-model-adapter";

export type ResumeWriterInput = {
  client: AgentCapableJobFinderAiClient;
  request: CreateResumeDraftInput;
  substantivePrompt: string;
};

export function createResumeWriterRenderState(input: ResumeWriterInput) {
  // The template the person chose in Settings is an instruction to the
  // writer, not a suggestion; it can switch only when the person asks.
  const personTemplateId =
    input.request.selectedTemplateId ?? input.request.settings.resumeTemplateId;
  let selectedTemplateId = personTemplateId;
  let hasComposedProposal = false;
  let hasRenderedPreview = false;
  type ToolResult = {
    draft?: Record<string, unknown>;
    value?: unknown;
    summary: string;
    progressMade?: boolean;
    validationIssues?: readonly AgentTaskValidationIssue[];
    finish?: boolean;
  };
  let overflowRenders = 0;
  type RenderedPreview = Awaited<
    ReturnType<NonNullable<typeof input.request.renderPreview>>
  >;
  let lastRenderedPreview: RenderedPreview | null = null;
  let lastRenderResult: ToolResult | null = null;
  let proposalValidationIssues: AgentTaskValidationIssue[] = [];
  let currentLanguageFields = input.request.languageFields;
  let lastComposedProposal:
    | {
        toolCallId: string;
        proposal: Record<string, unknown>;
      }
    | undefined;
  let lastRenderedProposal: Record<string, unknown> | null = null;

  const rejectInvalidProposal = (
    error: ResumeProposalValidationError | z.ZodError,
  ): ToolResult => {
    hasRenderedPreview = false;
    lastRenderedPreview = null;
    proposalValidationIssues =
      error instanceof ResumeProposalValidationError
        ? [...error.issues]
        : zodIssues(error).map((issue) => ({
            ...issue,
            path: ["proposal", ...issue.path],
          }));
    if (
      error instanceof ResumeProposalValidationError &&
      error.languageFields
    ) {
      currentLanguageFields = [...error.languageFields];
    }
    return {
      summary: "The writing proposal needs repair before it can be rendered",
      validationIssues: proposalValidationIssues,
      value: {
        validationIssues: proposalValidationIssues,
        nextAction: input.request.currentResume
          ? "Correct the reported field or shape and resubmit the requested edits against currentResume. Use edit_current_resume for targeted changes."
          : "Call compose_resume_proposal again with the complete corrected proposal. For translations, use each current ID at most once and omit unchanged translations. Preserve the candidate's facts and citations.",
      },
      progressMade: false,
    };
  };

  /** Renders a proposal and checks it; a clean render finishes the task. */
  const renderAndCheck = async (
    proposal: Record<string, unknown>,
    state: CreateResumeDraftInput,
    signal: AbortSignal | undefined,
  ): Promise<ToolResult> => {
    try {
      const hasText = (value: unknown) =>
        Boolean(parseEvidenceLinkedText(value)?.text.trim());
      const hasEntries = (value: unknown) =>
        Array.isArray(value) &&
        value.some((entry: unknown) => {
          if (!entry || typeof entry !== "object" || Array.isArray(entry))
            return false;
          const fields = entry as Record<string, unknown>;
          return (
            hasText(fields.summary) ||
            hasText(fields.outcome) ||
            (Array.isArray(fields.bullets) && fields.bullets.some(hasText))
          );
        });
      const revision =
        state.currentResume && "edits" in proposal
          ? ResumeRevisionSchema.parse(proposal)
          : null;
      if (revision && state.currentResume) {
        const available = new Set(state.currentResume.editableFieldIds);
        const issues = revision.edits.flatMap(({ fieldId }, index) =>
          available.has(fieldId)
            ? []
            : [
                {
                  code: "resume_field_unknown",
                  message: `Unknown resume field '${fieldId}'. Use an ID from currentResume.editableFieldIds.`,
                  path: ["edits", index, "fieldId"],
                },
              ],
        );
        if (issues.length)
          return rejectInvalidProposal(
            new ResumeProposalValidationError("Unknown resume field.", issues),
          );
      }
      if (
        !revision &&
        !hasText(proposal.summary) &&
        !hasEntries(proposal.experienceEntries) &&
        !hasEntries(proposal.projectEntries) &&
        !(
          Array.isArray(proposal.experienceHighlights) &&
          proposal.experienceHighlights.some(hasText)
        )
      ) {
        return rejectInvalidProposal(
          new ResumeProposalValidationError(
            "The writer returned no resume prose. Return a complete summary or accomplishment proposal; if saved wording already fits, return that wording explicitly. No fallback resume was created.",
            [
              {
                code: "resume_prose_required",
                message:
                  "Return the summary or accomplishments the resume should show.",
                path: ["proposal"],
              },
            ],
          ),
        );
      }
      const preview = completeTailoredResumeDraft(proposal, state);
      const rendered = await Promise.resolve(
        state.renderPreview
          ? state.renderPreview({
              draft: preview,
              templateId: selectedTemplateId,
              ...(signal ? { signal } : {}),
            })
          : null,
      );
      hasRenderedPreview = true;
      lastRenderedPreview = rendered;
      proposalValidationIssues = [];
      if (rendered?.languageFields)
        currentLanguageFields = [...rendered.languageFields];
      lastRenderedProposal = structuredClone(proposal);
      const pageCount = rendered?.pageCount ?? null;
      const targetPageCount =
        rendered?.targetPageCount ?? input.request.targetPageCount ?? null;
      // Length is the writer's to decide. Over the page target, the page
      // count goes back to it as a fact, and it tightens its own text or
      // keeps this draft with finish_task; nothing is cut by our code.
      if (
        pageCount !== null &&
        targetPageCount !== null &&
        pageCount > targetPageCount
      ) {
        const overflowRetries = overflowRenders++;
        const fill = rendered?.lastPageFillRatio;
        const lines = rendered?.lastPageLineCount;
        const over =
          typeof fill === "number"
            ? ` It runs about ${Math.max(1, Math.round((pageCount - targetPageCount - 1 + fill) * 100))}% of a page over: page ${pageCount} is ${Math.round(fill * 100)}% full${typeof lines === "number" ? ` and holds ${lines} line${lines === 1 ? "" : "s"} of text` : ""}.`
            : "";
        const repeated =
          overflowRetries >= 2
            ? ` The resume still overflows after ${overflowRetries} length retries. Make a larger cut than you made in the previous revisions so it fits on this attempt.`
            : "";
        return {
          summary: revision
            ? `The edited draft rendered to ${pageCount} pages against a target of ${targetPageCount}.${over} Use edit_current_resume with the complete set of requested edits against the original currentResume to tighten those fields, or finish_task to keep this render. Preserve the scope of the request, keep whole-career tenure separate from role-dated skills (careerTimeline.datedSkillSpans and currentResumeTimeline), keep ended roles in past tense, preserve distinct prior achievements and hard numbers, and keep evidenceRefs, jobRef, inferred, and assumption accurate to the revised wording (including on headline).`
            : `Your proposal was applied. The task state's workingProposalRef points to that compose_resume_proposal call, and lastCheck describes its render. It rendered to ${pageCount} pages; the target is ${targetPageCount}.${over} Page-break grouping can move a whole bottom block, such as Education or a role, onto an extra page even when that page looks nearly empty. Starting from the applied proposal, make one decisive cut that frees comfortably more space than the reported overflow and leaves room for the whole block on the target pages. Shorten wordy phrasing, redundant role summaries, and repetition or secondary filler before dropping distinct recorded prior achievements (including non-quantified deliverables and earlier-role accomplishments) or hard numbers; keep separate achievements in separate concise bullets rather than fusing unrelated achievements into multi-sentence blocks. Keep the decisive qualifications, strongest results and their context. When tightening, never collapse a role-dated skill or tool (careerTimeline.datedSkillSpans) into a whole-career years clause, never switch ended roles (status "ended" / isCurrent false) to present tense, and never attach a recorded metric to a newly proposed tool or framework. Preserve natural sentences, keep headline (with its evidenceRefs, jobRef, inferred, and assumption when changed or refined), and keep evidenceRefs, jobRef, inferred, and assumption accurate to the final tightened wording on every retained line and proposed skill (never strip citations or assumptions or leave stale assumptions when shortening).${repeated} Call compose_resume_proposal again with the complete revision, or call finish_task to keep this one if further cuts would remove essential accomplishments.`,
          value: {
            selectedTemplateId,
            pageCount,
            targetPageCount,
            ...(typeof fill === "number" ? { lastPageFillRatio: fill } : {}),
            ...(typeof lines === "number" ? { lastPageLineCount: lines } : {}),
          },
          progressMade: false,
        };
      }
      return {
        summary: "Resume rendered",
        value: { selectedTemplateId, pageCount },
        progressMade: false,
        finish: true,
      };
    } catch (error) {
      if (
        error instanceof ResumeProposalValidationError ||
        error instanceof z.ZodError
      ) {
        return rejectInvalidProposal(error);
      }
      throw error;
    }
  };

  const selectTemplate = (
    templateId: string,
    state: CreateResumeDraftInput,
  ): boolean => {
    if (state.templateSelectionLocked) return false;
    const template = state.availableTemplates?.find(
      (candidate) => candidate.id === templateId,
    );
    if (!template || template.applyEligible === false) {
      throw new Error(
        `Template '${templateId}' is unavailable or not eligible for application use.`,
      );
    }
    const changed = selectedTemplateId !== templateId;
    selectedTemplateId = templateId;
    if (changed) {
      hasRenderedPreview = false;
      lastRenderedPreview = null;
      lastRenderResult = null;
    }
    return changed;
  };
  const submitProposal = async (
    proposal: Record<string, unknown>,
    context: AgentTaskToolContext<
      CreateResumeDraftInput,
      Record<string, unknown>
    >,
  ) => {
    hasComposedProposal = true;
    const sourceProposal = structuredClone(proposal);
    const rendered = await renderAndCheck(
      proposal,
      context.state,
      context.signal,
    );
    lastRenderResult = rendered;
    lastComposedProposal = {
      toolCallId: context.toolCallId,
      proposal: sourceProposal,
    };
    const nextDraft = rendered.draft ?? proposal;
    return {
      ...rendered,
      draft: nextDraft,
      progressMade: JSON.stringify(context.draft) !== JSON.stringify(nextDraft),
    };
  };
  return {
    personTemplateId,
    get selectedTemplateId() {
      return selectedTemplateId;
    },
    get hasComposedProposal() {
      return hasComposedProposal;
    },
    get hasRenderedPreview() {
      return hasRenderedPreview;
    },
    get lastRenderedPreview() {
      return lastRenderedPreview;
    },
    get lastRenderResult() {
      return lastRenderResult;
    },
    set lastRenderResult(value: ToolResult | null) {
      lastRenderResult = value;
    },
    get proposalValidationIssues() {
      return proposalValidationIssues;
    },
    get currentLanguageFields() {
      return currentLanguageFields;
    },
    get lastComposedProposal() {
      return lastComposedProposal;
    },
    get lastRenderedProposal() {
      return lastRenderedProposal;
    },
    renderAndCheck,
    selectTemplate,
    submitProposal,
  };
}

export type ResumeWriterRenderState = ReturnType<
  typeof createResumeWriterRenderState
>;
