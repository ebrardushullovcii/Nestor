import { z } from "zod";
import {
  NeedsYouAnswerScopeSchema,
  NeedsYouKindSchema,
  NeedsYouPriorDecisionSchema,
  NeedsYouTaskSchema,
  WorkbenchDraftSchema,
  type WorkbenchDraft,
} from "./applications";
import { IsoDateTimeSchema } from "./base";
import { ProfileAnswerTargetSchema } from "./profile";
import {
  EMPLOYER_ANSWER_COMMANDS,
  WaitingQuestionSchema,
} from "./needs-you-commands";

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

/**
 * A waiting application this item alone does not continue, and the other
 * open items it still waits on, so the person can tell what an answer
 * unblocks and what is left after it.
 */
export const NeedsYouAlsoWaitingSchema = z.object({
  applicationId: z.number().int().positive(),
  items: z
    .array(
      z.object({
        id: z.number().int().positive(),
        kind: NeedsYouKindSchema,
        prompt: z.string(),
      }),
    )
    .min(1),
});
export type NeedsYouAlsoWaiting = z.infer<typeof NeedsYouAlsoWaitingSchema>;

/** The recorded wording and choices of the fields sharing one card. */
const QuestionVersionSchema = z.object({
  prompt: z.string(),
  options: z.array(z.string()),
  applicationIds: z.array(z.number().int().positive()).min(1),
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
  versions: z.array(QuestionVersionSchema).optional(),
  /** Answers given earlier for one role only to this question, newest first. */
  priorDecisions: z.array(NeedsYouPriorDecisionSchema).optional(),
  /** Waiting applications that also wait on other open items. */
  alsoWaiting: z.array(NeedsYouAlsoWaitingSchema).optional(),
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
  /** Waiting forms that need to interpret the same fact in another format. */
  linkedRechecks: z.number().int().positive().optional(),
  /** Applications waiting on it, including ones also waiting on other items. */
  waiting: z.number().int().nonnegative(),
  companies: z.array(z.string()),
  applications: z.array(WaitingApplicationSchema),
  versions: z.array(QuestionVersionSchema).optional(),
  /** Answers given earlier for one role only to this question, newest first. */
  priorDecisions: z.array(NeedsYouPriorDecisionSchema).optional(),
  /** The waiting applications this answer alone does not continue, with what else each waits on. */
  alsoWaiting: z.array(NeedsYouAlsoWaitingSchema).optional(),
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
  /** The newest open member: the card is older backlog only when this is old too. */
  newestOpenedAt: IsoDateTimeSchema.optional(),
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
  /** Shared form text for navigation to manual review. No answer scope is implied. */
  relatedChoices: z.array(z.object({
    formText: z.string().min(1),
    /** One employer question with a reviewable list of roles, never an automatic answer. */
    sharedCard: z.literal(true).optional(),
    taskIds: z.array(z.number().int().positive()).min(2),
  })).optional(),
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
  preview_answer_reuse: {
    effect: "read",
    description:
      "Other waiting roles with open questions this answer currently fits.",
    input: z
      .object({
        taskIds: TaskIdsSchema,
        answer: z.string().trim().min(1).max(20000),
        answerScope: z.enum(["remember", "global"]),
      })
      .strict(),
    output: z.array(WaitingApplicationSchema),
  },
  answer_needs_you_group: {
    effect: "local_write",
    description:
      "Answer a group of open questions at once. Choose global only for reuse across sites within the question's country. Job-specific or unresolved work permission stays with the waiting applications. Name a Profile field only when the person requests it.",
    input: z
      .object({
        taskIds: TaskIdsSchema,
        answer: z.string().trim().min(1).max(20000),
        /** All items can answer just the displayed task or remember it in its original scope. */
        answerScope: NeedsYouAnswerScopeSchema.or(
          z.enum(["listed", "remember"]),
        ),
        /** The displayed question's last draft, including edits made just before Save. */
        draftRevision: z.number().int().nonnegative().optional(),
        /** Displayed roles for listed answers, or selected roles at one company for employer answers. */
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
      /** Roles whose question was actually resolved, including partial forms. */
      recipients: z.array(WaitingApplicationSchema).optional(),
      savedToProfile: z.boolean(),
    }),
  },
  answer_reviewed_questions: {
    effect: "local_write",
    description:
      "Use answers for exactly the reviewed roles. Save an answer for reuse only when the person chooses that in the single-application editor. One Undo covers both.",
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
                /** Explicit opt-in when saving a private role draft, never a suggestion. */
                saveForFuture: z.literal(true).optional(),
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
  decline_needs_you: {
    effect: "local_write",
    description:
      "The person chose not to answer these questions and asked not to be asked again. Their applications keep going: the choice is kept in Profile as a standing fact every later form reads, and the waiting forms continue without this answer.",
    input: z.object({ taskIds: TaskIdsSchema }).strict(),
    output: UndoSchema.extend({
      /** Questions closed, linked same-fact questions included. */
      declined: z.number().int().nonnegative(),
      queued: z.number().int().nonnegative(),
    }),
  },
  recheck_needs_you: {
    effect: "local_write",
    description:
      "Check these waiting items again with the person's current Profile and saved answers: a saved answer for the same question answers it now, and every other waiting form reads its facts again so its model can decide whether they already cover it.",
    input: z.object({ taskIds: TaskIdsSchema }).strict(),
    output: UndoSchema.extend({
      /** Questions a saved answer settled now. */
      resolved: z.number().int().nonnegative(),
      queued: z.number().int().nonnegative(),
      /** Waiting applications ready to read their facts again. */
      rechecking: z.number().int().nonnegative(),
      /** The request was saved, but the application still has another dependency. */
      waiting: z.number().int().nonnegative(),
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
  list_employer_answers: EMPLOYER_ANSWER_COMMANDS.list_employer_answers,
  change_employer_answer: EMPLOYER_ANSWER_COMMANDS.change_employer_answer,
  undo_needs_you_bulk: {
    effect: "local_write",
    description:
      "Undo one workbench action, keeping anything changed since then.",
    input: z.object({ undoId: z.number().int().positive() }).strict(),
    output: ApplyStartSchema.extend({
      changed: z.number().int().nonnegative(),
      skipped: z.number().int().nonnegative(),
      /** Distinct applications that started from this answer before Undo. */
      alreadyResumed: z.number().int().positive().optional(),
    }),
  },
} as const;
export type NeedsYouTriageCommandName = keyof typeof NEEDS_YOU_TRIAGE_COMMANDS;
export type NeedsYouTriageCommandInput<K extends NeedsYouTriageCommandName> =
  z.input<(typeof NEEDS_YOU_TRIAGE_COMMANDS)[K]["input"]>;
export type NeedsYouTriageCommandOutput<K extends NeedsYouTriageCommandName> =
  z.output<(typeof NEEDS_YOU_TRIAGE_COMMANDS)[K]["output"]>;
