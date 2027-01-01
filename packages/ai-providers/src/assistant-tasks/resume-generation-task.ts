import { isDeepStrictEqual } from "node:util";
import {
  runAgentTask,
  type AgentTaskTool,
  type AgentTaskToolContext,
} from "@nestor/agent-runtime";
import {
  withoutLegacyApprovalSettings,
  ResumeDraftPatchSchema,
  type AgentTaskValidationIssue,
} from "@nestor/contracts";
import { z } from "zod";
import {
  ResumeProposalValidationError,
  ResumeRevisionSchema,
  TailoredResumeDraftSchema,
  type AgentCapableJobFinderAiClient,
  type CreateResumeDraftInput,
  type TailoredResumeDraft,
} from "../shared";
import { completeTailoredResumeDraft } from "../openai-compatible-shared";
import { buildResumeTemplateLayoutFacts } from "../resume-writer-layout";
import {
  buildGroundedResumeRewriteModelPayload,
  parseEvidenceLinkedText,
} from "../resume-generation-grounding";
import { compactOpenAiCompatibleUserPayload } from "../openai-compatible-request-compaction";
import { modelConversationKeys } from "../model-request-identity";
import {
  jsonObject,
  jsonSafe,
  canonicalizeStableJson,
  clientContextWindowTokens,
  createModelAdapter,
  zodIssues,
} from "./assistant-model-adapter";
import {
  buildWriterProfileOutline,
  resumeLengthBudget,
  referenceLanguageFields,
  referenceLanguageFieldChanges,
} from "./resume-writer-outline";
import { EmptyInputSchema } from "../agent-capabilities";

/** The same non-empty prose shapes that parseEvidenceLinkedText reads. */
const resumeProseParameters = {
  anyOf: [
    { type: "string", minLength: 1, pattern: "\\S" },
    {
      type: "object",
      additionalProperties: true,
      required: ["text"],
      properties: {
        text: { type: "string", minLength: 1, pattern: "\\S" },
        evidenceRefs: {
          type: "array",
          description:
            "Exact groundingEvidence.items IDs backing this line, including experience:<id>:role and profile:yearsExperience for any duration or timeline basis.",
          items: { type: "string", minLength: 1, pattern: "\\S" },
        },
        jobRef: {
          type: "string",
          description:
            "Specific targetJob priority addressed (responsibilities:0, minimumQualifications:0, preferredQualifications:0, keySkills:0, description, or summary).",
        },
        inferred: {
          type: "boolean",
          description:
            "Set true when this line proposes anything beyond explicitly recorded Profile facts (such as an adjacent skill, responsibility, or proposed duration).",
        },
        assumption: {
          type: "string",
          description:
            "When inferred is true, state BOTH the exact changed/added claim and the specific recorded Profile fact or dated role timeline supporting it.",
        },
      },
    },
  ],
};

const resumeEntryProseParameters = {
  type: "object",
  additionalProperties: true,
  anyOf: [
    ...["summary", "outcome"].map((field) => ({
      required: [field],
      properties: { [field]: resumeProseParameters },
    })),
    {
      required: ["bullets"],
      properties: {
        bullets: { type: "array", items: {}, contains: resumeProseParameters },
      },
    },
  ],
};

export const ContentInputSchema = z.object({ content: z.string().trim().min(1) });

export const ResumePatchInputSchema = z.object({ patch: ResumeDraftPatchSchema });

export const ResumeSectionTextInputSchema = z.object({
  sectionId: z.string().trim().min(1),
  newText: z.string().trim().min(1),
});

export const ResumeBulletTextInputSchema = z.object({
  sectionId: z.string().trim().min(1),
  entryId: z.string().trim().min(1).nullish(),
  bulletId: z.string().trim().min(1),
  newText: z.string().trim().min(1),
});

export const ResumeBulletIncludedInputSchema = z.object({
  sectionId: z.string().trim().min(1),
  bulletId: z.string().trim().min(1),
  included: z.boolean(),
});

const ResumeGenerationProposalInputSchema = z.object({
  proposal: z.preprocess(
    (value: unknown) => {
      if (typeof value !== "string") return value;
      // Some providers serialize this nested object as JSON inside a string.
      // They can also repeat its closing brace. Accept only a complete object,
      // then run the same grounding checks; never remove fields or invent text.
      let encoded = value.trim();
      if (!encoded.startsWith("{")) return value;
      for (;;) {
        try {
          return JSON.parse(encoded) as unknown;
        } catch {
          if (!encoded.endsWith("}")) return value;
          encoded = encoded.slice(0, -1).trimEnd();
        }
      }
    },
    z.record(z.string(), z.unknown()),
  ),
  templateId: z.string().trim().min(1).optional(),
  reasonForRevision: z.string().trim().min(1).optional(),
});

/**
 * The writer owns the content. The same proposal call measures the layout
 * and finishes when it fits. On overflow the writer can revise or keep it.
 */
export async function runResumeGenerationAgentTask(input: {
  client: AgentCapableJobFinderAiClient;
  request: CreateResumeDraftInput;
  substantivePrompt: string;
}): Promise<TailoredResumeDraft> {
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

  const { baseResumeText, ...groundedResumePayload } =
    buildGroundedResumeRewriteModelPayload(input.request);
  const profileResumeText = input.request.profile.baseResume.textContent;
  // Keep the complete selected source once, under its canonical evidence ID.
  // The request used by completion and grounding stays unchanged. A different
  // profile base is separate evidence and must keep its own complete text.
  const candidateProfile = buildWriterProfileOutline(
    input.request.profile,
    baseResumeText !== undefined && baseResumeText === profileResumeText
      ? { textContentEvidenceRef: "baseResume:text" }
      : { textContent: profileResumeText },
  );
  const searchPreferences = input.request.searchPreferences;
  // Send the current listing once. Browser navigation/fetch diagnostics and
  // the search source catalog are operational state, not resume evidence.
  // Candidate facts and listing prose are kept intact, including long fields.
  const job = input.request.job;
  const {
    groundingEvidence: groundedEvidence,
    careerTimeline,
    targetJob: groundedTargetJob,
    targetLanguage,
    languageFields,
    ...jobSpecificPayload
  } = groundedResumePayload;
  // What is the same for every job comes first: the candidate's evidence,
  // profile, goals and settings. Canonicalizing nested object keys keeps the
  // opening prefix byte-identical across jobs regardless of caller key order.
  const sharedResumeContext = canonicalizeStableJson(
    jsonSafe({
      groundingEvidence: {
        ...groundedEvidence,
        items: groundedEvidence.items.map((item) =>
          item.id === "baseResume:text" && baseResumeText !== undefined
            ? { ...item, text: baseResumeText }
            : item,
        ),
      },
      careerTimeline,
      ...(baseResumeText === undefined
        ? {}
        : { baseResumeEvidenceRef: "baseResume:text" }),
      candidateProfile,
      searchPreferences: withoutLegacyApprovalSettings(searchPreferences),
      settings: {
        resumeFormat: input.request.settings.resumeFormat,
        fontPreset: input.request.settings.fontPreset,
      },
    }),
  ) as Record<string, unknown>;
  const jobResumeContext = {
    resumeHeadline:
      input.request.resumeHeadline ?? input.request.profile.headline,
    ...jobSpecificPayload,
    targetJob: {
      ...groundedTargetJob,
      source: job.source,
      sourceJobId: job.sourceJobId,
      canonicalUrl: job.canonicalUrl,
      applicationUrl: job.applicationUrl,
      location: job.location,
      workMode: job.workMode,
      postedAt: job.postedAt,
      postedAtText: job.postedAtText,
      salaryText: job.salaryText,
      normalizedCompensation: job.normalizedCompensation,
      detailQuality: job.detailQuality,
      description: job.description,
      seniority: job.seniority,
      employmentType: job.employmentType,
      department: job.department,
      team: job.team,
      employerWebsiteUrl: job.employerWebsiteUrl,
      employerDomain: job.employerDomain,
      screeningHints: job.screeningHints,
      benefits: job.benefits,
    },
  };
  const templateOptions = (input.request.availableTemplates ?? [])
    .filter((template) => template.applyEligible !== false)
    .map((template) => ({ id: template.id, label: template.label }));
  const resumePresentation = () =>
    canonicalizeStableJson({
      ...(targetLanguage === undefined ? {} : { targetLanguage }),
      targetPageCount: input.request.targetPageCount ?? 2,
      lengthBudget: resumeLengthBudget({
        targetPageCount: input.request.targetPageCount ?? 2,
        density: input.request.availableTemplates?.find(
          (template) => template.id === selectedTemplateId,
        )?.density,
      }),
      templateSelection: {
        personTemplateId,
        selectedTemplateId,
        selectionLocked: input.request.templateSelectionLocked === true,
        availableTemplates: templateOptions,
      },
    }) as Record<string, unknown>;
  const openingEvidence = (
    sharedResumeContext.groundingEvidence as {
      items: readonly { id: string; text: string }[];
    }
  ).items;
  const profileLanguageFields = (
    input.request.profileLanguageFields ?? languageFields
  )?.filter((field) => field.id !== "headline");
  const openingLanguageFields = referenceLanguageFields(
    profileLanguageFields,
    openingEvidence,
  );
  const jobLanguageFieldChanges = referenceLanguageFieldChanges(
    profileLanguageFields,
    languageFields,
    openingEvidence,
  );
  // Callers without a profile snapshot may supply job-specific literals.
  const openingReferences = openingLanguageFields?.filter(
    (field) => "evidenceRef" in field,
  );
  const stableLanguageSuffix = input.request.profileLanguageFields
    ? JSON.stringify(openingLanguageFields)
    : openingReferences?.length
      ? JSON.stringify(openingReferences).slice(0, -1)
      : null;
  const stableLeadEnd =
    `,${JSON.stringify(resumePresentation()).slice(1, -1)}` +
    (stableLanguageSuffix ? `,"languageFields":${stableLanguageSuffix}` : "");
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
  const revisionTool: AgentTaskTool<
    CreateResumeDraftInput,
    Record<string, unknown>,
    unknown
  > = {
    name: "edit_current_resume",
    description:
      "Edit only the requested fields of the existing resume in one call. The saved draft is the starting point on every call. All other wording, skills, visibility and layout stay intact. Editable IDs include empty fields and hidden rows. Filling a field leaves its row's visibility unchanged. Renders the result immediately.",
    inputSchema: ResumeRevisionSchema,
    parameters: jsonObject(
      {
        edits: {
          type: "array",
          minItems: 1,
          items: jsonObject(
            {
              fieldId: {
                type: "string",
                minLength: 1,
                pattern: "\\S",
                description:
                  "An exact currentResume.editableFieldIds value. Use section_summary:text for the opening summary, headline for the header, a bullet ID for a bullet, or <entry.id>:summary for role prose. <entry.id>:dateRange changes the printed range only.",
              },
              text: {
                type: "string",
                minLength: 1,
                pattern: "\\S",
                description:
                  "Complete replacement wording for this field only.",
              },
              evidenceRefs: {
                type: "array",
                description:
                  "Candidate evidence IDs from groundingEvidence.items for this wording, including experience:<id>:role and profile:yearsExperience for any duration or timeline claim. Cite the supporting facts again when revising a line.",
                items: { type: "string", minLength: 1, pattern: "\\S" },
              },
              jobRef: {
                type: "string",
                minLength: 1,
                pattern: "\\S",
                description:
                  "The listing source this change addresses, such as description, responsibilities:0 or minimumQualifications:1. Indices start at zero.",
              },
              inferred: {
                type: "boolean",
                description:
                  "Set true when this revised wording still proposes anything beyond explicitly recorded Profile facts (including a proposed target-role headline); set false if this edit removed all proposed assumptions or returned a line or headline to recorded Profile facts.",
              },
              assumption: {
                type: "string",
                minLength: 1,
                pattern: "\\S",
                description:
                  "When inferred is true, state BOTH the exact changed/added claim in this revised wording (never leaving a stale note from earlier wording) and the specific recorded Profile fact or dated role timeline supporting it so the person can review it in one pass.",
              },
            },
            ["fieldId", "text"],
          ),
        },
      },
      ["edits"],
    ),
    permission: "draft_write",
    execute(toolInput, context) {
      return submitProposal(ResumeRevisionSchema.parse(toolInput), context);
    },
  };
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
      ...(input.request.currentResume ? [revisionTool] : []),
      {
        name: "compose_resume_proposal",
        description:
          "Send the complete sparse job-targeted resume proposal (the exact shape described in the task instructions). The proposal is rendered and checked in the same call, which finishes the task when the render fits targetPageCount and otherwise returns its page count.",
        inputSchema: ResumeGenerationProposalInputSchema,
        parameters: jsonObject(
          {
            proposal: {
              type: "object",
              additionalProperties: true,
              anyOf: [
                {
                  required: ["summary"],
                  properties: {
                    headline: {
                      ...resumeProseParameters,
                      description:
                        "Optional headline displayed under the candidate's name. Omit to keep resumeHeadline, or supply text plus evidenceRefs, jobRef, inferred, and assumption whenever you refine the headline or adopt target-role title or industry/domain framing beyond the candidate's recorded Profile headline or background.",
                    },
                    summary: {
                      ...resumeProseParameters,
                      description:
                        "Write a crisp, authentic 2–3 sentence career overview tailored to this role (who the candidate is, core stack/domains, and how they deliver), in complete natural sentences with real verbs in the candidate's voice. Lead with their strongest evidence for this job. A result, scale or qualification can make the case immediately. Never write verbless telegraphic noun fragments (such as 'Sub-second rendering and measured usability gains for a remote global team.') or vague metric teasers trying to dodge repeating bullet numbers. Never use third-person singular '-s' verbs ('Builds', 'Ships', 'Uses', 'Integrates', 'Speeds') — even when the saved Profile summary contains a third-person verb like 'ships', convert it to clean implied-first-person or natural active resume prose. When omitting 'I', keep grammatical subjects intact (never write broken pronoun-stripped clauses such as 'systems originally helped build' or 'originally helped to build'; write 'systems co-built earlier' or 'systems built in an earlier role'). Never leak internal prompt or review words ('recorded', 'proposed', 'evidenced', 'profile record', 'assumption') into any public resume text (never write 'applying recorded AWS...' or 'extending recorded Azure...'). If you open with years of experience, check careerTimeline.roleSpans and careerTimeline.datedSkillSpans so a whole-career total (profile:yearsExperience) is never attached directly to a narrower role title, duty, or tool from only part of the timeline (even when condensing to one sentence). Keep real metrics and scale figures tied strictly to the recorded actions/stack that produced them, state each spoken language unambiguously with its own proficiency level, and account in assumption for any target-role title, domain framing, or duration stretch beyond recorded Profile facts. Let the bullets add detail without repeating the opening.",
                    },
                  },
                },
                ...[
                  "experienceEntries",
                  "projectEntries",
                  "experienceHighlights",
                ].map((field) => ({
                  required: [field],
                  properties: {
                    [field]: {
                      type: "array",
                      items:
                        field === "experienceEntries"
                          ? {
                              description:
                                "Use profileRecordId. Lead with the strongest relevant accomplishment. Keep separate actions in separate concise bullets when they address different problems. For every ended role (careerTimeline.roleSpans status 'ended' / isCurrent false / has endDate), write every bullet and role summary in past tense throughout (never present tense). Keep each employer's tools, achievements, and citations scoped to that exact profileRecordId. An omitted summary can leave saved prose visible, so make the role summary and bullets complement each other.",
                              properties: {
                                summary: {
                                  description:
                                    "Describe the remit of this appointment. For personal notes, rebuild the sentence around the action. When the employer appears more than once, keep each summary in its own period. Describe what the person does now in the current role. Describe original development in the earlier position. End the current summary at the work or product itself. For example, ‘Train staff and resolve production incidents on the order processing platform.’",
                                },
                              },
                            }
                          : {},
                      contains:
                        field === "experienceHighlights"
                          ? resumeProseParameters
                          : resumeEntryProseParameters,
                    },
                  },
                })),
              ],
              description:
                "Sparse optional headline, summary, experienceEntries, projectEntries, optional coreSkills/additionalSkills (strings for recorded skills or evidence-linked objects for evidenced/proposed skills), and optional languagePresentation from the task instructions. Include non-empty summary or accomplishment prose; return saved wording explicitly when it already fits.",
            },
            templateId: {
              type: "string",
              description:
                "Optional. Omit it to keep templateSelection.personTemplateId, the person's chosen template. Pass one of templateSelection.availableTemplates only when the person asked for another template and the selection is not locked.",
            },
          },
          ["proposal"],
        ),
        permission: "draft_write",
        async execute(toolInput, context) {
          const parsed = ResumeGenerationProposalInputSchema.parse(toolInput);
          if (parsed.templateId)
            selectTemplate(parsed.templateId, context.state);
          return submitProposal(parsed.proposal, context);
        },
      },
      {
        name: "render_resume_preview",
        description:
          "Render and check the current proposal again. compose_resume_proposal already does this, so call it only after select_resume_template changed the template.",
        inputSchema: EmptyInputSchema,
        parameters: jsonObject({}),
        permission: "read",
        async execute(_toolInput, context) {
          if (hasRenderedPreview && lastRenderResult) return lastRenderResult;
          if (!hasComposedProposal) {
            return {
              summary: "Nothing to render yet; call compose_resume_proposal",
              progressMade: false,
            };
          }
          lastRenderResult = await renderAndCheck(
            context.draft,
            context.state,
            context.signal,
          );
          return lastRenderResult;
        },
      },
      {
        name: "select_resume_template",
        description:
          "Switch to another eligible template when the person asked for one; templateSelection.personTemplateId is the template they chose and stays in use otherwise. compose_resume_proposal also accepts templateId, which saves a call.",
        inputSchema: z.object({ templateId: z.string().trim().min(1) }),
        parameters: jsonObject({ templateId: { type: "string" } }, [
          "templateId",
        ]),
        permission: "draft_write",
        execute(toolInput, context) {
          const templateId = z
            .object({ templateId: z.string().trim().min(1) })
            .parse(toolInput).templateId;
          if (context.state.templateSelectionLocked) {
            return {
              summary: "Explicit template choice preserved",
              value: { selectedTemplateId },
              progressMade: false,
            };
          }
          const changed = selectTemplate(templateId, context.state);
          return {
            summary: `Resume template selected: ${templateId}`,
            value: { selectedTemplateId },
            progressMade: changed,
          };
        },
      },
      {
        name: "finish_task",
        description:
          "Keep the last composed proposal and finish. compose_resume_proposal finishes on its own when the render fits targetPageCount; call this to keep a longer render as it is.",
        inputSchema: EmptyInputSchema,
        parameters: jsonObject({}),
        permission: "read",
        execute() {
          return { summary: "Resume generation finished", finish: true };
        },
      },
    ],
    validate: () => [
      ...proposalValidationIssues,
      ...(!hasComposedProposal
        ? [
            {
              code: "resume_proposal_required",
              message: "Compose a resume proposal before finishing.",
              path: ["proposal"],
            },
          ]
        : []),
      ...(hasComposedProposal && !hasRenderedPreview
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
    buildContext: ({ draft, validationIssues }) => {
      const fieldChanges = referenceLanguageFieldChanges(
        languageFields,
        currentLanguageFields,
        openingEvidence,
      );
      const sourceProposal = lastComposedProposal?.proposal;
      const proposalChanges =
        sourceProposal && draft !== sourceProposal
          ? {
              set: Object.fromEntries(
                Object.entries(draft).filter(
                  ([key, value]) =>
                    !Object.hasOwn(sourceProposal, key) ||
                    !isDeepStrictEqual(value, sourceProposal[key]),
                ),
              ),
              removedKeys: Object.keys(sourceProposal).filter(
                (key) => !Object.hasOwn(draft, key),
              ),
            }
          : undefined;
      return compactOpenAiCompatibleUserPayload({
        operation: "createResumeDraft",
        modelContextWindowTokens: clientContextWindowTokens(input.client),
        systemPrompt: input.substantivePrompt,
        preserveFullPayload: true,
        userPayload: jsonSafe({
          ...sharedResumeContext,
          ...resumePresentation(),
          ...(openingLanguageFields
            ? { languageFields: openingLanguageFields }
            : {}),
          ...jobResumeContext,
          ...(jobLanguageFieldChanges && { jobLanguageFieldChanges }),
          templateLayout: buildResumeTemplateLayoutFacts(
            selectedTemplateId,
            input.request.layoutSource,
          ),
          ...(lastComposedProposal && {
            workingProposalRef: lastComposedProposal.toolCallId,
          }),
          ...(proposalChanges &&
          (Object.keys(proposalChanges.set).length ||
            proposalChanges.removedKeys.length)
            ? { workingProposalChanges: proposalChanges }
            : {}),
          ...(fieldChanges && { languageFieldChanges: fieldChanges }),
          ...(hasComposedProposal
            ? {
                lastCheck: {
                  renderedCleanly: hasRenderedPreview,
                  warnings: lastRenderedPreview?.warnings ?? [],
                  pageCount: lastRenderedPreview?.pageCount ?? null,
                  lastPageFillRatio:
                    lastRenderedPreview?.lastPageFillRatio ?? null,
                  lastPageLineCount:
                    lastRenderedPreview?.lastPageLineCount ?? null,
                  validationIssues,
                },
              }
            : {}),
        }),
      });
    },
    ...(input.request.signal ? { signal: input.request.signal } : {}),
    // A proposal that fits still finishes immediately. Earlier proposals stay
    // in the history as the writer sent them: replaced by a placeholder note,
    // the writer concluded its proposals were never sent and kept resending
    // the same length instead of cutting from the applied proposal.
  });

  // When a run ends while adjusting layout, preserve its most recent
  // successful render. A cancellation or provider error still propagates.
  const checkedProposal = lastRenderedProposal as Record<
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
      recommendedTemplateId: selectedTemplateId,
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
    recommendedTemplateId: selectedTemplateId,
  });
}
