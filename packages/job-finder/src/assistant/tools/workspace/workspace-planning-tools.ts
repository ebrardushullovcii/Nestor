import type { AssistantTaskPlan } from "@nestor/contracts";
import { AssistantTaskPlanStepSchema } from "@nestor/contracts";
import { z } from "zod";
import { defineTool, json } from "../../turns/tool-kit";
import { NonEmptyStringSchema } from "@nestor/contracts";
export const Id = NonEmptyStringSchema.max(200);

const PlanInput = z.object({
  title: z.string().trim().min(1).max(200),
  steps: z
    .array(
      z.object({
        id: z.string().trim().min(1).max(60).optional(),
        label: z.string().trim().min(1).max(300),
        status: AssistantTaskPlanStepSchema.shape.status.optional(),
        dependsOn: z.array(z.string().max(60)).max(10).optional(),
        note: z.string().max(600).optional(),
      }),
    )
    .min(1)
    .max(20),
});

export const updatePlanTool = defineTool({
  name: "update_plan",
  group: "workspace",
  description:
    "Keeps a checklist for multi-part work (several steps, or steps that wait on a background run). Send the whole list each time with each step's status: pending, running, waiting, done, failed, skipped. Steps that wait on a search or an application batch continue automatically when that run ends. Not needed for one-step requests.",
  parameters: json.object(
    {
      title: json.string(),
      steps: json.array(
        json.object(
          {
            id: json.string("Stable id, such as 'search' or 'shortlist'."),
            label: json.string(),
            status: json.enumOf([
              "pending",
              "running",
              "waiting",
              "done",
              "failed",
              "skipped",
            ]),
            dependsOn: json.ids(),
            note: json.string(),
          },
          ["label"],
        ),
      ),
    },
    ["title", "steps"],
  ),
  input: PlanInput,
  label: () => "Updating the checklist",
  effect: "local_write",
  async execute(input, { session }) {
    const existing = await session.plans.active();
    const now = session.now();
    const steps = input.steps.map((step, index) => {
      const id = step.id ?? `step_${index + 1}`;
      const previous = existing?.steps.find((candidate) => candidate.id === id);
      return AssistantTaskPlanStepSchema.parse({
        id,
        label: step.label,
        status: step.status ?? previous?.status ?? "pending",
        dependsOn: step.dependsOn ?? previous?.dependsOn ?? [],
        operationId: previous?.operationId ?? null,
        run: previous?.run ?? null,
        note: step.note ?? previous?.note ?? null,
      });
    });
    const allFinished = steps.every((step) =>
      ["done", "failed", "skipped", "cancelled"].includes(step.status),
    );
    const plan: AssistantTaskPlan = {
      id: existing?.id ?? session.createId("assistant_plan"),
      conversationId: session.conversationId,
      title: input.title,
      steps,
      grantId: existing?.grantId ?? null,
      sourceMessageId:
        existing?.sourceMessageId ?? session.sourceMessage?.id ?? null,
      status: allFinished ? "completed" : "active",
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    await session.plans.save(plan);
    return {
      summary: `Checklist "${plan.title}": ${steps.filter((step) => step.status === "done").length} of ${steps.length} done.`,
      data: {
        planId: plan.id,
        steps: steps.map(({ id, status }) => ({ id, status })),
      },
    };
  },
});

const AskPersonItemSchema = z.object({
  question: z.string().trim().min(1),
  options: z.array(z.string().trim().min(1)).max(6).default([]),
  needsYouRequestId: Id.optional(),
});

export const askPersonTool = defineTool({
  name: "ask_person",
  group: "workspace",
  description:
    "Ask the person for a decision or fact only they can supply, with short options and optional needsYouRequestId. Pass `questions` when several waiting roles each need an inline card. Pauses the turn until reply.",
  parameters: json.object({
    question: json.string(),
    options: json.array(json.string(), "Up to 6 choices."),
    needsYouRequestId: json.string("Needs you request id."),
    questions: json.array(
      json.object(
        {
          question: json.string(),
          options: json.array(json.string()),
          needsYouRequestId: json.string(),
        },
        ["question"],
      ),
      "Multiple cards (up to 8).",
    ),
  }),
  input: z
    .object({
      question: z.string().trim().min(1).optional(),
      options: z.array(z.string().trim().min(1)).max(6).default([]),
      needsYouRequestId: Id.optional(),
      questions: z.array(AskPersonItemSchema).max(8).optional(),
    })
    .superRefine((value, ctx) => {
      if (
        !value.question &&
        (!value.questions || value.questions.length === 0)
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["question"],
          message: "Provide a question or at least one item in questions.",
        });
      }
    }),
  label: () => "Asking you a question",
  effect: "read",
  async execute(input, { session }) {
    const rawItems = [
      ...(input.question
        ? [
            {
              question: input.question,
              options: input.options,
              needsYouRequestId: input.needsYouRequestId,
            },
          ]
        : []),
      ...(input.questions ?? []),
    ];
    const seen = new Set<string>();
    const items = rawItems.filter((item) => {
      const reqId = item.needsYouRequestId?.trim();
      const key = reqId
        ? `req:${reqId}`
        : `prompt:${item.question.replace(/\s+/gu, " ").trim().toLowerCase()}|${JSON.stringify(item.options)}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const questionIds: string[] = [];
    for (const item of items) {
      const id = await session.askQuestion(
        item.question,
        item.options,
        item.needsYouRequestId ?? null,
      );
      if (!questionIds.includes(id)) questionIds.push(id);
    }
    return {
      summary:
        questionIds.length > 1
          ? `${questionIds.length} questions are shown to the person; wait for their answer.`
          : "The question is shown to the person; wait for their answer.",
      data: { questionId: questionIds[0], questionIds },
      endTurn: { reason: "waiting_for_person" },
    };
  },
});
