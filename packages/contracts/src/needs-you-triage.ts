import { z } from "zod";
import { NeedsYouAnswerScopeSchema, NeedsYouTaskSchema } from "./applications";
import { IsoDateTimeSchema } from "./base";
import { ProfileAnswerTargetSchema } from "./profile";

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

export const NeedsYouTriageItemSchema = z.object({
  task: NeedsYouTaskSchema,
  bucket: NeedsYouBucketSchema,
  /** Applications whose current attempt waits on this item. */
  waiting: z.number().int().nonnegative(),
  /** Employers waiting, most applications first. */
  companies: z.array(z.string()),
  /** Every waiting posting is closed, or nothing live waits on it. */
  closed: z.boolean(),
  /** A CAPTCHA, or a site that refused Nestor's browser. */
  antiBot: z.boolean(),
});
export type NeedsYouTriageItem = z.infer<typeof NeedsYouTriageItemSchema>;

export const NeedsYouAnswerGroupSchema = z.object({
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
  /** What the scope pill starts on. */
  suggestedScope: NeedsYouAnswerScopeSchema,
  profileTarget: ProfileAnswerTargetSchema.optional(),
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

export const NeedsYouTriageSchema = z.object({
  answerOnce: z.array(NeedsYouAnswerGroupSchema),
  onPage: z.array(NeedsYouPageGroupSchema),
  writeUpload: z.array(NeedsYouTriageItemSchema),
  parked: z.array(NeedsYouTriageItemSchema),
  /** Open items, parked ones included. */
  total: z.number().int().nonnegative(),
});
export type NeedsYouTriage = z.infer<typeof NeedsYouTriageSchema>;

const TaskIdsSchema = z.array(z.number().int().positive()).min(1).max(2000);
const UndoSchema = z.object({ undoId: z.number().int().positive().nullable() });

export const NEEDS_YOU_TRIAGE_COMMANDS = {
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
      "Answer a group of open questions at once. A global answer is saved for every site (and the Profile field, when named) and continues every open item linked to the same fact.",
    input: z
      .object({
        taskIds: TaskIdsSchema,
        answer: z.string().trim().min(1).max(20000),
        answerScope: NeedsYouAnswerScopeSchema,
        /**
         * The Profile field a global answer fills. null: saved answers only.
         * Omitted: the field the model named, else a standing fact.
         */
        profileTarget: ProfileAnswerTargetSchema.nullable().optional(),
      })
      .strict(),
    output: UndoSchema.extend({
      resolved: z.number().int().nonnegative(),
      queued: z.number().int().nonnegative(),
      /** Items the answer does not fit (another site's options); still open. */
      leftOpen: z.array(z.number().int().positive()),
      savedToProfile: z.boolean(),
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
      queued: z.number().int().nonnegative(),
    }),
  },
  undo_needs_you_bulk: {
    effect: "local_write",
    description:
      "Undo one workbench action, keeping anything changed since then.",
    input: z.object({ undoId: z.number().int().positive() }).strict(),
    output: z.object({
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
