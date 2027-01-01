import type { AgentTaskTool } from "@nestor/agent-runtime";
import {
  ResumeDraftPatchSchema,
  type ResumeDraftPatch,
} from "@nestor/contracts";
import type { ResumeAssistantReply, ReviseResumeDraftInput } from "../shared";
import { buildDraftTimelineFacts } from "../resume-grounding/draft-timeline";
import { jsonObject, jsonSafe } from "./assistant-model-adapter";
import { ContentInputSchema, EmptyInputSchema } from "./resume-task-inputs";

function nextResumeEditPatchId(patches: readonly ResumeDraftPatch[]): string {
  const highest = patches.reduce((max, patch) => {
    const match = /^resume_patch_(\d+)$/u.exec(patch.id);
    return match ? Math.max(max, Number(match[1])) : max;
  }, 0);
  return `resume_patch_${highest + 1}`;
}

/**
 * A second change to the same text replaces the first instead of stacking on
 * it: that is how the model repairs a flagged wording, and two patches on one
 * line would otherwise both be shown and the first one blamed.
 */
export function withResumeEditPatch(
  patches: readonly ResumeDraftPatch[],
  patch: ResumeDraftPatch,
): ResumeDraftPatch[] {
  const replaceable = new Set([
    "replace_section_text",
    "replace_entry_summary",
    "update_bullet",
    "toggle_include",
    "move_bullet",
  ]);
  const kept = replaceable.has(patch.operation)
    ? patches.filter(
        (existing) =>
          !(
            existing.operation === patch.operation &&
            existing.targetSectionId === patch.targetSectionId &&
            (existing.targetEntryId ?? null) ===
              (patch.targetEntryId ?? null) &&
            (existing.targetBulletId ?? null) === (patch.targetBulletId ?? null)
          ),
      )
    : [...patches];
  return [...kept, patch];
}

export function createResumeEditToolState() {
  const readableContext = (state: ReviseResumeDraftInput) => {
    const asOfDate = new Date().toISOString().slice(0, 10);
    return {
      asOfDate,
      draftTimeline: buildDraftTimelineFacts(state.draft.sections, asOfDate),
      request: state.request,
      recentConversation: state.recentConversation ?? [],
      linesToConfirm: state.linesToConfirm ?? null,
      draft: state.draft,
      job: state.job,
      // The level by the name the person sees in the app.
      resumeLevel:
        state.tailoringStrength === "aggressive"
          ? "Aggressive"
          : state.tailoringStrength === "balanced"
            ? "Tailored"
            : state.tailoringStrength === "conservative"
              ? "Light"
              : null,
      currentPageCount: state.currentPageCount ?? null,
      availableTemplates: state.availableTemplates ?? [],
      currentTemplateId: state.draft.templateId,
      // The name the studio shows; the model called "classic_ats" "Classic
      // ATS" while the studio said "Chronology Classic".
      currentTemplateLabel:
        (state.availableTemplates ?? []).find(
          (template) => template.id === state.draft.templateId,
        )?.label ?? null,
      validationIssues: state.validationIssues ?? [],
      researchContext: state.researchContext ?? null,
    };
  };
  const addPatch = (
    context: { draft: ResumeAssistantReply; state: ReviseResumeDraftInput },
    fields: Partial<ResumeDraftPatch> &
      Pick<ResumeDraftPatch, "operation" | "targetSectionId">,
    summary: string,
  ) => {
    const patch = ResumeDraftPatchSchema.parse({
      id: nextResumeEditPatchId(context.draft.patches),
      draftId: context.state.draft.id,
      appliedAt: new Date().toISOString(),
      origin: "assistant",
      ...fields,
    });
    return {
      draft: {
        ...context.draft,
        patches: withResumeEditPatch(context.draft.patches, patch),
      },
      summary: `${summary} (${patch.id})`,
      progressMade: true,
    };
  };
  return { readableContext, addPatch };
}

export type ResumeEditToolState = ReturnType<typeof createResumeEditToolState>;

export function readResumeEditTools(
  state: ResumeEditToolState,
): AgentTaskTool<ReviseResumeDraftInput, ResumeAssistantReply, unknown>[] {
  const { readableContext } = state;
  return [
    {
      name: "read_resume_context",
      description:
        "Read the request, the recent conversation, the résumé draft with its ids, the job, the resume level, the page count, and research context.",
      inputSchema: EmptyInputSchema,
      parameters: jsonObject({}),
      permission: "read",
      parallelSafe: true,
      execute(_toolInput, context) {
        return {
          summary: "Résumé context",
          value: jsonSafe(readableContext(context.state)),
        };
      },
    },
    {
      name: "set_response_content",
      description:
        "Set the short reply shown to the person: what you changed, and anything you did not do and why.",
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
