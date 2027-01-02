import type { AgentTaskTool } from "@nestor/agent-runtime";
import { ResumeRevisionSchema, type CreateResumeDraftInput } from "../shared";
import { jsonObject } from "./assistant-model-adapter";
import {
  resumeProseParameters,
  resumeEntryProseParameters,
  ResumeGenerationProposalInputSchema,
} from "./resume-task-inputs";
import type {
  ResumeWriterInput,
  ResumeWriterRenderState,
} from "./resume-writer-rendering";

export function composeResumeWriterTools(
  input: ResumeWriterInput,
  renderState: ResumeWriterRenderState,
): AgentTaskTool<CreateResumeDraftInput, Record<string, unknown>, unknown>[] {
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
      return renderState.submitProposal(
        ResumeRevisionSchema.parse(toolInput),
        context,
      );
    },
  };
  return [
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
                      "Write a crisp, authentic 2–3 sentence career overview tailored to this role (who the candidate is, core stack/domains, and how they deliver), in complete natural sentences with real verbs in the candidate's voice. Open with the person's title and years (such as ‘Senior nurse with 8 years in…’), then the strongest result they delivered for work like this. Attach a length of time only to what lasted that long: a duty taken on partway through a role, such as leading a team, counts from its own date and not from the role's start. A result, scale or qualification can make the case immediately. Never write verbless telegraphic noun fragments (such as 'Sub-second rendering and measured usability gains for a remote global team.') or vague metric teasers trying to dodge repeating bullet numbers. Never use third-person singular '-s' verbs ('Builds', 'Ships', 'Uses', 'Integrates', 'Speeds') — even when the saved Profile summary contains a third-person verb like 'ships', convert it to clean implied-first-person or natural active resume prose. When omitting 'I', keep grammatical subjects intact (never write broken pronoun-stripped clauses such as 'systems originally helped build' or 'originally helped to build'; write 'systems co-built earlier' or 'systems built in an earlier role'). Never leak internal prompt or review words ('recorded', 'proposed', 'evidenced', 'profile record', 'assumption') into any public resume text (never write 'applying recorded AWS...' or 'extending recorded Azure...'). If you open with years of experience, check careerTimeline.roleSpans and careerTimeline.datedSkillSpans so a whole-career total (profile:yearsExperience) is never attached directly to a narrower role title, duty, or tool from only part of the timeline (even when condensing to one sentence). Keep real metrics and scale figures tied strictly to the recorded actions/stack that produced them, state each spoken language unambiguously with its own proficiency level, and account in assumption for any target-role title, domain framing, or duration stretch beyond recorded Profile facts. Let the bullets add detail without repeating the opening.",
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
                              "Use profileRecordId. Lead with the strongest relevant accomplishment. Keep separate actions in separate concise bullets when they address different problems. For every ended role (careerTimeline.roleSpans status 'ended' / isCurrent false / has endDate), write every bullet and role summary in past tense throughout (never present tense). Keep each employer's tools, achievements, and citations scoped to that exact profileRecordId. An omitted summary can leave saved prose visible, so make the role summary and bullets complement each other. Write every bullet with its articles and possessives (‘on the senior role’, ‘with the team’, never ‘on senior role’, ‘with team’).",
                            properties: {
                              summary: {
                                description:
                                  "Give only the remit that no bullet of this role states. Omit it when the bullets already say it. For personal notes, rebuild the sentence around the action. When the employer appears more than once, keep each summary in its own period. Describe what the person does now in the current role. Describe original development in the earlier position. End the current summary at the work or product itself. For example, ‘Train staff and resolve production incidents on the order processing platform.’",
                              },
                            },
                          }
                        : field === "projectEntries"
                          ? {
                              description:
                                "Use profileRecordId. A project prints its summary, then its outcome, then its bullets. Any of the three you omit keeps its saved text and still prints beside what you send. Leave a project out of projectEntries only when its saved summary and outcome read well together, with no fact in both and no 'I' or 'my'. To hide one, send hidden: true. Otherwise send its summary as one sentence saying what it is and its stack, its outcome as the result or launch status, and only bullets that add something neither of them says. Each fact, number and tool appears once in the project.",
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
          renderState.selectTemplate(parsed.templateId, context.state);
        return renderState.submitProposal(parsed.proposal, context);
      },
    },
  ];
}
