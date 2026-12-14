import { z } from "zod";
import {
  NeedsYouAnswerScopeSchema,
  NeedsYouTaskSchema,
  WorkbenchDraftSchema,
  type WorkbenchDraft,
} from "./applications";
import { IsoDateTimeSchema } from "./base";
import { ProfileAnswerTargetSchema } from "./profile";
import { WaitingQuestionSchema } from "./needs-you-commands";

export { NEEDS_YOU_TRIAGE_CHANNEL } from "./ipc-channels";

/**
 * Where an open item lands in the Needs you workbench. Read from the item's
 * own structure (its kind, input, scope and links), never from its wording.
 * - `answer_once`: a reusable personal or form fact; one answer can continue
 *   every application that asks it.
 * - `on_page`: a step on a site (CAPTCHA, sign-in, verification, a handoff).
 * - `write_upload`: an employer-specific answer or a document upload.
 */
export const NeedsYouBucketSchema = z.enum([
  "answer_once",
  "on_page",
  "write_upload",
]);
export type NeedsYouBucket = z.infer<typeof NeedsYouBucketSchema>;

const WaitingApplicationSchema = z.object({
  id: z.number().int().positive(),
  jobId: z.number().int().positive(),
  company: z.string(),
  title: z.string(),
  location: z.string(),
});

export const NeedsYouTriageItemSchema = z.object({
  task: NeedsYouTaskSchema,
  draft: WorkbenchDraftSchema.optional(),
  bucket: NeedsYouBucketSchema,
  /** Applications whose current attempt waits on this item. */
  waiting: z.number().int().nonnegative(),
  /** Employers waiting, most applications first. */
  companies: z.array(z.string()),
  applications: z.array(WaitingApplicationSchema),
  /** Every waiting posting is closed, or nothing live waits on it. */
  closed: z.boolean(),
  /** A CAPTCHA, or a site that refused Nestor's browser. */
  antiBot: z.boolean(),
  /** State of the check for this step, even if its browser tab has closed. */
  accessCheck: z.enum(["queued", "checking"]).optional(),
  /** A question every waiting form will read again with newer answers. */
  rechecking: z.literal(true).optional(),
  /** A check failed inside Apply. It is not a request to repeat the page step. */
  failedChecks: z
    .array(
      z.object({
        id: z.number().int().positive(),
        jobId: z.number().int().positive(),
        reason: z.string().nullable(),
      }),
    )
    .optional(),
});
export type NeedsYouTriageItem = z.infer<typeof NeedsYouTriageItemSchema>;

export const NeedsYouAnswerGroupSchema = z.object({
  draft: WorkbenchDraftSchema.optional(),
  /** Stable while the same items stay open. */
  key: z.string().min(1),
  taskIds: z.array(z.number().int().positive()).min(1),
  /** The oldest item: its wording, input and options are the card's. */
  lead: NeedsYouTaskSchema,
  /** Applications that continue once this is answered (nothing else open). */
  unlocks: z.number().int().nonnegative(),
  /** Applications waiting on it, including ones also waiting on other items. */
  waiting: z.number().int().nonnegative(),
  companies: z.array(z.string()),
  applications: z.array(WaitingApplicationSchema),
  /** What the scope pill starts on. */
  suggestedScope: NeedsYouAnswerScopeSchema,
  /**
   * With the employer scope, the roles it starts on: the waiting roles at the
   * employer whose form asked first. Other employers are chosen by the person.
   */
  suggestedApplicationIds: z.array(z.number().int().positive()).optional(),
  profileTarget: ProfileAnswerTargetSchema.optional(),
  /**
   * Every waiting form will read the person's newer answers again before
   * this needs them: its model decides whether those answers cover it.
   */
  rechecking: z.literal(true).optional(),
  closed: z.boolean(),
  oldestOpenedAt: IsoDateTimeSchema,
});
export type NeedsYouAnswerGroup = z.infer<typeof NeedsYouAnswerGroupSchema>;

export const NeedsYouPageGroupSchema = z.object({
  key: z.string().min(1),
  /** The employer, or the job site for a search sign-in. */
  label: z.string(),
  /** Applications at this employer held up by these steps. */
  waiting: z.number().int().nonnegative(),
  items: z.array(NeedsYouTriageItemSchema).min(1),
});
export type NeedsYouPageGroup = z.infer<typeof NeedsYouPageGroupSchema>;

const AnswerProgressSchema = z.array(
  WaitingApplicationSchema.omit({ location: true }).extend({
    progressId: z.number().int().positive(),
    /** The actual worker claim. Queuing or a later manual retry is insufficient. */
    startedAttempt: z.number().int().positive().nullable(),
  }),
);

export const NeedsYouTriageSchema = z.object({
  answerProgress: AnswerProgressSchema.optional(),
  answerOnce: z.array(NeedsYouAnswerGroupSchema),
  onPage: z.array(NeedsYouPageGroupSchema),
  writeUpload: z.array(NeedsYouTriageItemSchema),
  parked: z.array(NeedsYouTriageItemSchema),
  /** Open items, parked ones included. */
  total: z.number().int().nonnegative(),
});
export type NeedsYouTriage = z.infer<typeof NeedsYouTriageSchema>;

/** A single-role editor must never display or consume a broader draft. */
export function isRoleAnswerDraft(
  draft: WorkbenchDraft,
  row: { applicationId: number; taskId: number },
): boolean {
  const target = draft.workbench;
  return (
    !draft.remember &&
    target?.profileTarget === null &&
    target.applicationIds.length === 1 &&
    target.applicationIds[0] === row.applicationId &&
    (!target.taskIds ||
      (target.taskIds.length === 1 && target.taskIds[0] === row.taskId))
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
    }),
  ),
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

const TaskIdsSchema = z.array(z.number().int().positive()).min(1).max(2000);
const ApplyStartSchema = z.object({
  /** The local change committed, but the application runner could not start. */
  applyStartError: z.string().optional(),
});
const UndoSchema = ApplyStartSchema.extend({
  undoId: z.number().int().positive().nullable(),
});

export const NEEDS_YOU_TRIAGE_COMMANDS = {
  answer_progress: {
    effect: "read",
    description: "Read the applications that continued after an answer.",
    input: z.object({}).strict(),
    output: AnswerProgressSchema,
  },
  dismiss_answer_progress: {
    effect: "local_write",
    description:
      "Dismiss the displayed progress rows without changing any application.",
    input: z
      .object({ progressIds: z.array(z.number().int().positive()).min(1) })
      .strict(),
    output: z.object({ dismissed: z.number().int().nonnegative() }),
  },
  needs_you_triage: {
    effect: "read",
    description:
      "Every open Needs you item sorted into Answer once, Do on a page and Write or upload, reusable questions grouped with the applications each answer continues.",
    input: z.object({}).strict(),
    output: NeedsYouTriageSchema,
  },
  answer_needs_you_group: {
    effect: "local_write",
    description:
      "Answer a group of open questions at once. Choose global only for reuse across sites within the question's country. Job-specific or unresolved work permission stays with the waiting applications. Name a Profile field only when the person requests it.",
    input: z
      .object({
        taskIds: TaskIdsSchema,
        answer: z.string().trim().min(1).max(20000),
        answerScope: NeedsYouAnswerScopeSchema,
        /** The displayed question's last draft, including edits made just before Save. */
        draftRevision: z.number().int().nonnegative().optional(),
        /** Exact waiting roles at one company for an employer-only answer. */
        applicationIds: z.array(z.number().int().positive()).min(1).optional(),
        /**
         * The Profile field a global answer fills. null: saved answers only.
         * Omitted uses the suggested field or a standing fact for general
         * answers. Eligibility stays in dated saved answers by default.
         */
        profileTarget: ProfileAnswerTargetSchema.nullable().optional(),
      })
      .strict(),
    output: UndoSchema.extend({
      resolved: z.number().int().nonnegative(),
      queued: z.number().int().nonnegative(),
      /**
       * Waiting applications that will read the answers again (a global
       * answer reaches every waiting form; a scoped one only the chosen roles).
       */
      rechecking: z.number().int().nonnegative(),
      /** Items the answer does not fit (another site's options); still open. */
      leftOpen: z.array(z.number().int().positive()),
      savedToProfile: z.boolean(),
    }),
  },
  answer_reviewed_questions: {
    effect: "local_write",
    description:
      "Use the answers selected by the person for exactly the roles they reviewed. One Undo, with no writes to Profile or saved answers.",
    input: z
      .object({
        answers: z
          .array(
            z
              .object({
                question: WaitingQuestionSchema,
                answer: z.string().trim().min(1).max(20000),
                /** Set only by the person's single-application draft editor. */
                draftRevision: z.number().int().positive().optional(),
                /** Additional roles explicitly selected for this answer at Save. */
                alsoFor: z.array(WaitingQuestionSchema).optional(),
              })
              .strict(),
          )
          .min(1),
      })
      .strict(),
    output: UndoSchema.extend({
      saved: z.array(z.string()),
      changed: z.array(z.string()),
      queued: z.number().int().nonnegative(),
    }),
  },
  skip_needs_you: {
    effect: "local_write",
    description:
      "Skip the applications waiting on these items. Their items close, and the employer no longer holds up its other jobs.",
    input: z.object({ taskIds: TaskIdsSchema }).strict(),
    output: UndoSchema.extend({
      skipped: z.number().int().nonnegative(),
      closedItems: z.number().int().nonnegative(),
      /**
       * Applications left as they are: a run is working on them, a send
       * waits for its proof, or the posting closed (Archive closed settles it).
       */
      kept: z.number().int().nonnegative(),
    }),
  },
  park_needs_you: {
    effect: "local_write",
    description:
      "Set items aside for later (or bring them back). A parked item keeps its applications waiting but never holds up other jobs at the employer.",
    input: z.object({ taskIds: TaskIdsSchema, parked: z.boolean() }).strict(),
    output: UndoSchema.extend({ changed: z.number().int().nonnegative() }),
  },
  archive_closed_needs_you: {
    effect: "local_write",
    description:
      "Close the items whose postings are all closed. Omit taskIds to sweep every closed one.",
    input: z.object({ taskIds: TaskIdsSchema.optional() }).strict(),
    output: UndoSchema.extend({ archived: z.number().int().nonnegative() }),
  },
  promote_form_answers: {
    effect: "local_write",
    description:
      "Use site-scoped saved answers on every site, and continue the open items they answer.",
    input: z.object({ ids: TaskIdsSchema }).strict(),
    output: UndoSchema.extend({
      promoted: z.number().int().nonnegative(),
      rechecking: z.number().int().nonnegative(),
      queued: z.number().int().nonnegative(),
    }),
  },
  list_employer_answers: {
    effect: "read",
    description:
      "Answers kept to one employer or role, newest first, with the roles they were given for and how later forms may reuse them.",
    input: z.object({ text: z.string().trim().max(200).default("") }).strict(),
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
    output: UndoSchema.extend({ changed: z.boolean() }),
  },
  undo_needs_you_bulk: {
    effect: "local_write",
    description:
      "Undo one workbench action, keeping anything changed since then.",
    input: z.object({ undoId: z.number().int().positive() }).strict(),
    output: ApplyStartSchema.extend({
      changed: z.number().int().nonnegative(),
      skipped: z.number().int().nonnegative(),
    }),
  },
} as const;
export type NeedsYouTriageCommandName = keyof typeof NEEDS_YOU_TRIAGE_COMMANDS;
export type NeedsYouTriageCommandInput<K extends NeedsYouTriageCommandName> =
  z.input<(typeof NEEDS_YOU_TRIAGE_COMMANDS)[K]["input"]>;
export type NeedsYouTriageCommandOutput<K extends NeedsYouTriageCommandName> =
  z.output<(typeof NEEDS_YOU_TRIAGE_COMMANDS)[K]["output"]>;
