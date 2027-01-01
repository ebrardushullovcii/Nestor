import type { AgentTaskTool } from "@nestor/agent-runtime";
import { z } from "zod";
import type { CreateResumeDraftInput } from "../shared";
import { jsonObject } from "./assistant-model-adapter";
import { EmptyInputSchema } from "./resume-task-inputs";
import type { ResumeWriterRenderState } from "./resume-writer-rendering";

export function reviewResumeWriterTools(
  renderState: ResumeWriterRenderState,
): AgentTaskTool<CreateResumeDraftInput, Record<string, unknown>, unknown>[] {
  return [
    {
      name: "render_resume_preview",
      description:
        "Render and check the current proposal again. compose_resume_proposal already does this, so call it only after select_resume_template changed the template.",
      inputSchema: EmptyInputSchema,
      parameters: jsonObject({}),
      permission: "read",
      async execute(_toolInput, context) {
        if (renderState.hasRenderedPreview && renderState.lastRenderResult)
          return renderState.lastRenderResult;
        if (!renderState.hasComposedProposal) {
          return {
            summary: "Nothing to render yet; call compose_resume_proposal",
            progressMade: false,
          };
        }
        renderState.lastRenderResult = await renderState.renderAndCheck(
          context.draft,
          context.state,
          context.signal,
        );
        return renderState.lastRenderResult;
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
            value: { selectedTemplateId: renderState.selectedTemplateId },
            progressMade: false,
          };
        }
        const changed = renderState.selectTemplate(templateId, context.state);
        return {
          summary: `Resume template selected: ${templateId}`,
          value: { selectedTemplateId: renderState.selectedTemplateId },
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
  ];
}
