import { z } from "zod";
import {
  AnswerNeedsYouInputSchema,
  AnswerNeedsYouResultSchema,
  ApplicationTargetSchema,
  NeedsYouCountsSchema,
  NeedsYouTaskSchema,
  NeedsYouDetailsSchema,
  NeedsYouListQuerySchema,
  NeedsYouPageSchema,
  SaveNeedsYouDraftInputSchema,
  SaveNeedsYouDraftResultSchema,
  SavedFormAnswerSchema,
  SavedFormAnswersQuerySchema,
  SavedFormAnswersPageSchema,
  SaveFormAnswerInputSchema,
  ForgetFormAnswersInputSchema,
  CreateFormAnswerInputSchema,
  SavedFormAnswerKeySchema,
  UpsertSavedFormAnswerInputSchema,
} from "./applications";
import { IsoDateTimeSchema } from "./base";

export const SavedFormAnswerChangeSchema = z.object({
  id: z.number().int().positive(),
  prompt: z.string(),
  before: z.string().nullable(),
  after: z.string().nullable(),
});

const AnswerChangeSchema = z.object({
  undoId: z.number().int().positive().nullable(),
  undoCount: z.number().int().nonnegative(),
  answerChanges: z.array(SavedFormAnswerChangeSchema),
});

export const NeedsYouSelectionQuerySchema = z
  .object({
    tab: z.enum(["tasks", "saved"]),
    ids: z.array(z.number().int().positive()).max(2000),
    text: z.string().trim().max(200).default(""),
    kind: NeedsYouListQuerySchema.shape.kind,
    employer: z.string().trim().max(200).default(""),
  })
  .strict();
export type NeedsYouSelectionQuery = z.input<
  typeof NeedsYouSelectionQuerySchema
>;

/** One live role and the exact question it is waiting for. Draft text stays
 * in its editor. Several fields can share a question on the same form. */
export const WaitingQuestionSchema = z.object({
  taskId: z.number().int().positive(),
  openedAt: NeedsYouTaskSchema.shape.openedAt,
  applicationId: z.number().int().positive(),
  attempt: z.number().int().positive(),
  jobId: z.number().int().positive(),
  company: z.string(),
  title: z.string(),
  location: z.string(),
  prompt: z.string(),
  fieldPrompts: z.array(z.string()),
  input: NeedsYouTaskSchema.shape.input,
  options: NeedsYouTaskSchema.shape.options,
  scope: NeedsYouTaskSchema.shape.scope,
  askReason: NeedsYouTaskSchema.shape.askReason,
  hasDraft: z.boolean(),
});
export type WaitingQuestion = z.infer<typeof WaitingQuestionSchema>;

export function waitingQuestionKey(
  question: Pick<WaitingQuestion, "taskId" | "applicationId">,
) {
  return `${question.taskId}/${question.applicationId}`;
}

/** The person approves the role and form they actually saw. A subsequent
 * attempt, edited wording, or a new draft needs a fresh view. */
export function sameWaitingQuestion(
  shown: WaitingQuestion,
  current: WaitingQuestion,
) {
  return (
    JSON.stringify(WaitingQuestionSchema.parse(shown)) ===
    JSON.stringify(WaitingQuestionSchema.parse(current))
  );
}

/**
 * Who later forms may reuse an answer kept to one employer for:
 * `employer`, every role at that employer; `role`, only the roles it was
 * given for; `withdrawn`, nobody (the record stays).
 */
export const EmployerAnswerUseSchema = z.enum([
  "employer",
  "role",
  "withdrawn",
]);
export type EmployerAnswerUse = z.infer<typeof EmployerAnswerUseSchema>;

/**
 * An answer the person gave for one employer or role. `originalAnswer` is
 * what was given and used on the forms then; `answer` is what later forms
 * are told. Never a global or site answer.
 */
export const EmployerAnswerSchema = z.object({
  taskId: z.number().int().positive(),
  employer: z.string(),
  /** The roles it was given for, with when each was sent (null: not sent). */
  roles: z.array(
    z.object({
      applicationId: z.number().int().positive(),
      jobId: z.number().int().positive(),
      title: z.string(),
      sentAt: IsoDateTimeSchema.nullable(),
      /**
       * What this role's form record shows Apply entered from this answer,
       * when its run named the answer as the source. Null: not recorded.
       */
      recordedAnswer: z.string().nullable().default(null),
    }),
  ),
  /**
   * Other roles whose form record names this answer as the source of what
   * Apply entered: the role, what it entered and when it was sent (null:
   * not sent). Uses Apply did not record this way are not listed.
   */
  laterRoles: z
    .array(
      z.object({
        applicationId: z.number().int().positive(),
        jobId: z.number().int().positive(),
        title: z.string(),
        company: z.string(),
        answer: z.string(),
        sentAt: IsoDateTimeSchema.nullable(),
      }),
    )
    .default([]),
  /**
   * The person's changes in order: the answer and use later forms had from
   * then on. Changes made before this was kept show only as editedAt.
   */
  changes: z
    .array(
      z.object({
        at: IsoDateTimeSchema,
        answer: z.string(),
        use: z.enum(["employer", "role", "withdrawn"]),
      }),
    )
    .default([]),
  prompt: z.string(),
  input: NeedsYouTaskSchema.shape.input,
  options: z.array(z.string()),
  siteOrigin: z.string(),
  country: z.string(),
  answer: z.string(),
  originalAnswer: z.string(),
  answeredAt: IsoDateTimeSchema,
  use: EmployerAnswerUseSchema,
  originalUse: z.enum(["employer", "role"]),
  /** When the person last corrected, narrowed, widened or withdrew it. */
  editedAt: IsoDateTimeSchema.nullable(),
});
export type EmployerAnswer = z.infer<typeof EmployerAnswerSchema>;

/**
 * Read and correct answers kept to one employer or role. The same commands
 * serve the Needs you screens and the assistant.
 */
export const EMPLOYER_ANSWER_COMMANDS = {
  list_employer_answers: {
    effect: "read",
    description:
      "Answers kept to one employer or role, newest first: the roles they were given for, other roles whose form record names them as the source, what each role was sent, the person's changes, and how later forms may reuse them (withdrawn answers are reused by no form).",
    input: z
      .object({
        text: z.string().trim().max(200).default(""),
        /** Only this employer's answers (its name as Needs you shows it). */
        employer: z.string().trim().max(200).default(""),
      })
      .strict(),
    output: z.object({ rows: z.array(EmployerAnswerSchema) }),
  },
  change_employer_answer: {
    effect: "local_write",
    description:
      "Correct an answer kept to one employer or role for later forms, change who reuses it, or withdraw it. The answer already used and every sent application keep their record.",
    input: z
      .object({
        taskId: z.number().int().positive(),
        answer: z.string().trim().min(1).max(20000).optional(),
        use: EmployerAnswerUseSchema.optional(),
      })
      .strict()
      .refine(
        (value) => value.answer !== undefined || value.use !== undefined,
        {
          message: "Give a corrected answer or who may reuse it.",
        },
      ),
    output: z.object({
      undoId: z.number().int().positive().nullable(),
      changed: z.boolean(),
    }),
  },
} as const;

export const NEEDS_YOU_COMMANDS = {
  validate_needs_you_selection: {
    effect: "read",
    description:
      "Checks supplied task or saved-answer IDs against the complete store, independent of loaded pages. Returns existing IDs and those matching the current filters; it never changes selection or answers.",
    input: NeedsYouSelectionQuerySchema,
    output: z
      .object({
        existingIds: z.array(z.number().int().positive()),
        matchingIds: z.array(z.number().int().positive()),
      })
      .strict(),
  },
  application_needs: {
    effect: "read",
    description:
      "The current questions and browser steps for one exact application work id.",
    input: ApplicationTargetSchema,
    output: z.array(NeedsYouTaskSchema),
  },
  read_need_questions: {
    effect: "read",
    description:
      "Read open written questions with exact taskId, applicationId, jobId, employer, options, scope and form wording. Omit taskIds for all active questions. Parked steps, closed roles, uploads and browser actions stay out. hasDraft means the person has work in progress. Use these pairs in suggest_need_answers for review.",
    input: z
      .object({ taskIds: z.array(z.number().int().positive()).optional() })
      .strict(),
    output: z.array(WaitingQuestionSchema),
  },
  list_needs_you: {
    effect: "read",
    description:
      "Questions and browser steps by kind or text, oldest first. See counts.siteProfileSteps for job site setup.",
    input: NeedsYouListQuerySchema,
    output: NeedsYouPageSchema,
  },
  needs_you_counts: {
    effect: "read",
    description:
      "Card, application, parked and saved counts, task totals by kind and job site setup steps.",
    input: z.object({}).strict(),
    output: NeedsYouCountsSchema,
  },
  get_need: {
    effect: "read",
    description:
      "One open task, its related applications, and the person's draft answer.",
    input: ApplicationTargetSchema,
    output: NeedsYouDetailsSchema.nullable(),
  },
  save_need_draft: {
    effect: "local_write",
    description:
      "Save the person's draft in their editor when explicitly requested. Pass its last revision. To offer answers for review without changing the editor, use suggest_need_answers.",
    input: SaveNeedsYouDraftInputSchema,
    output: SaveNeedsYouDraftResultSchema,
  },
  answer_need: {
    effect: "local_write",
    description:
      "Save the person's answer and continue the applications it unblocks. For one employer or role, use answerScope employer and pass the exact waiting applicationIds from get_need. A multi_choice question takes a JSON array of its chosen options. Remember it only when the person asks. For reuse on every site set remember true and answerScope global. The question's hiring country still applies. Omit answerScope for site-only reuse. Job-specific or unresolved work permission stays with the waiting applications.",
    input: AnswerNeedsYouInputSchema,
    output: AnswerNeedsYouResultSchema.merge(AnswerChangeSchema).extend({
      applyStartError: z.string().optional(),
    }),
  },
  open_need: {
    effect: "local_write",
    description:
      "Open the application handoff. A blocked posting opens in the person's browser by default. Pass browser: nestor to see the application in Nestor. Source tickets open their own site.",
    input: ApplicationTargetSchema.extend({
      browser: z.literal("nestor").optional(),
    }),
    output: z.boolean(),
  },
  check_need: {
    effect: "local_write",
    description:
      "Ask Apply to check the exact application page after a browser step. A queued check can still be running while the item stays open. Use retry_need for a job site.",
    input: ApplicationTargetSchema,
    output: z.boolean(),
  },
  retry_need: {
    effect: "external",
    description:
      "Retry a site's Needs you sign-in item after the person finishes in the browser. The item stays until that site is actually readable. Use check_need for application browser steps.",
    input: ApplicationTargetSchema,
    output: z.boolean(),
  },
  list_form_answers: {
    effect: "read",
    description:
      "One page of remembered form answers. These are managed only in Needs you.",
    input: SavedFormAnswersQuerySchema,
    output: SavedFormAnswersPageSchema,
  },
  get_form_answer: {
    effect: "read",
    description:
      "One remembered form answer, including its full text and scope.",
    input: ApplicationTargetSchema,
    output: SavedFormAnswerSchema.nullable(),
  },
  get_form_answer_by_key: {
    effect: "read",
    description:
      "Read a saved answer by its stable key and optional country/site scope.",
    input: SavedFormAnswerKeySchema,
    output: SavedFormAnswerSchema.nullable(),
  },
  upsert_form_answer: {
    effect: "local_write",
    description:
      "Save the person's reusable answer by stable key, including its kind, proof references and optional scope. All answer text lives in Needs you.",
    input: UpsertSavedFormAnswerInputSchema,
    output: SavedFormAnswerSchema.merge(AnswerChangeSchema),
  },
  save_form_answer: {
    effect: "local_write",
    description:
      "Update the person's remembered answer, preserving the question and its scope.",
    input: SaveFormAnswerInputSchema,
    output: z.object({ saved: z.boolean() }).merge(AnswerChangeSchema),
  },
  create_form_answer: {
    effect: "local_write",
    description:
      "Save a question and the person's answer in Needs you before a form asks. Numeric answers are reused as facts even when another form uses a text field.",
    input: CreateFormAnswerInputSchema,
    output: SavedFormAnswerSchema.merge(AnswerChangeSchema),
  },
  forget_form_answers: {
    effect: "local_write",
    description:
      "Forget selected remembered answers. Previously submitted applications keep their receipts.",
    input: ForgetFormAnswersInputSchema,
    output: z
      .object({ forgotten: z.number().int().nonnegative() })
      .merge(AnswerChangeSchema),
  },
  // Answers the person kept to one employer or role (not in
  // list_form_answers): the same commands as the Needs you screens.
  ...EMPLOYER_ANSWER_COMMANDS,
  undo_employer_answer_change: {
    effect: "local_write",
    description:
      "Undo one change_employer_answer, keeping later edits. It restores what later forms are told; sent applications are unchanged either way.",
    input: z.object({ undoId: z.number().int().positive() }).strict(),
    output: z.object({
      changed: z.number().int().nonnegative(),
      skipped: z.number().int().nonnegative(),
    }),
  },
  undo_form_answer_change: {
    effect: "local_write",
    description:
      "Undo one saved-answer change, keeping later edits. This restores memory for future forms; it cannot retract answers already used or submitted.",
    input: z.object({ undoId: z.number().int().positive() }).strict(),
    output: z.object({
      changed: z.number().int().nonnegative(),
      skipped: z.number().int().nonnegative(),
    }),
  },
} as const;
export type NeedsYouCommandName = keyof typeof NEEDS_YOU_COMMANDS;
export type NeedsYouCommandInput<K extends NeedsYouCommandName> = z.input<
  (typeof NEEDS_YOU_COMMANDS)[K]["input"]
>;
export type NeedsYouCommandOutput<K extends NeedsYouCommandName> =
  NeedsYouCommandOutputs[K];
export {
  NEEDS_YOU_AI_ACCOUNT_CHANNEL,
  NEEDS_YOU_RUN_CHANNEL,
} from "./ipc-channels";

/**
 * The AI account behind Nestor's model calls refuses them: out of credit
 * (`funding`), key not accepted (`authentication`) or no access to the model
 * (`permission`). Only the account holder can fix it, so it is a Needs you
 * step, carrying the service's own words and link when it gave them. It
 * resolves by itself when a later call goes through.
 */
export const AiAccountNeedSchema = z.object({
  /** Stable for one endpoint and key; never the key itself. */
  id: z.string().min(1).max(64),
  /** The AI service's origin. */
  provider: z.string(),
  reason: z.enum(["funding", "authentication", "permission"]),
  /**
   * `person`: their own key, a Needs you step. `nestor`: Nestor's bundled
   * key; nothing for the person to do, the app says its AI is paused.
   */
  owner: z.enum(["person", "nestor"]),
  providerMessage: z.string().nullable(),
  actionUrl: z.string().url().nullable(),
  since: z.string(),
});
export type AiAccountNeed = z.infer<typeof AiAccountNeedSchema>;

export const AiAccountNeedRequestSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("list") }).strict(),
  /** Opens the service's own page for the step in the person's browser. */
  z.object({ action: z.literal("open"), id: z.string().min(1) }).strict(),
  /** The person says it is done: check again now instead of waiting. */
  z.object({ action: z.literal("check") }).strict(),
]);
export type AiAccountNeedRequest = z.infer<typeof AiAccountNeedRequestSchema>;
export type NeedsYouCommandOutputs = {
  [K in NeedsYouCommandName]: z.output<
    (typeof NEEDS_YOU_COMMANDS)[K]["output"]
  >;
};
