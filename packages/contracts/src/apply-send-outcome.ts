import { z } from "zod";

/**
 * An explicit account-wide or site-wide application quota refusal observed on
 * an employer/platform site (e.g. a weekly application cap across roles).
 */
export const ApplySiteQuotaReachedSchema = z
  .object({
    origin: z.string().trim().min(1),
    quote: z.string().trim().min(1),
    scope: z.enum(["account", "site"]).default("account"),
    resetHint: z.string().trim().min(1).nullable().optional(),
    cooldownHours: z.number().int().min(1).max(336).nullable().optional(),
  })
  .strict();
export type ApplySiteQuotaReached = z.infer<typeof ApplySiteQuotaReachedSchema>;

/** Persisted site-level application quota cooldown for an origin. */
export const SiteQuotaCooldownSchema = z
  .object({
    origin: z.string().trim().min(1),
    quote: z.string().trim().min(1),
    scope: z.enum(["account", "site"]),
    resetHint: z.string().trim().min(1).nullable().default(null),
    recordedAt: z.string().datetime(),
    expiresAt: z.string().datetime(),
    sourceApplicationId: z.number().int().positive().nullable().default(null),
  })
  .strict();
export type SiteQuotaCooldown = z.infer<typeof SiteQuotaCooldownSchema>;

/** A prior application to this posting observed on the employer's site. */
export const ApplyAlreadyAppliedSchema = z
  .object({
    evidence: z.string().trim().min(1),
    appliedDate: z.string().trim().min(1).optional(),
  })
  .strict();
export type ApplyAlreadyApplied = z.infer<typeof ApplyAlreadyAppliedSchema>;

/** A model decision about an already-issued send; this tool never presses anything. */
export const ApplySendOutcomeDecisionSchema = z
  .object({
    sendCallId: z.string().min(1),
    outcome: z.enum(["confirmed", "failed", "uncertain", "waiting"]),
    evidence: z.string().min(1),
  })
  .strict();
export type ApplySendOutcomeDecision = z.infer<
  typeof ApplySendOutcomeDecisionSchema
>;
/** Without a sendCallId, finish reports the latest send call. */
export const ApplyFinishSendOutcomeSchema =
  ApplySendOutcomeDecisionSchema.partial({ sendCallId: true });
export type ApplyFinishSendOutcome = z.infer<
  typeof ApplyFinishSendOutcomeSchema
>;

export const ConsolidateQuestionIdsSchema = z.array(
  z.number().int().positive(),
);

/** A field question, one question for several fields, or a browser handoff. */
export const ApplyPersonRequestSchema = z.union([
  z.string(),
  z
    .object({
      ref: z.string().min(1),
      question: z.string().trim().min(1).optional(),
      existingQuestionId: z.number().int().positive().optional(),
      consolidateQuestionIds: ConsolidateQuestionIdsSchema.optional(),
    })
    .strict()
    .refine(
      (item) =>
        item.consolidateQuestionIds === undefined ||
        item.existingQuestionId !== undefined,
      {
        path: ["consolidateQuestionIds"],
        message: "Name the surviving existingQuestionId.",
      },
    ),
  z
    .object({
      refs: z.array(z.string().min(1)).min(2),
      question: z.string().trim().min(1),
      existingQuestionId: z.number().int().positive().optional(),
      consolidateQuestionIds: ConsolidateQuestionIdsSchema.optional(),
    })
    .strict()
    .refine(
      (item) =>
        item.consolidateQuestionIds === undefined ||
        item.existingQuestionId !== undefined,
      {
        path: ["consolidateQuestionIds"],
        message: "Name the surviving existingQuestionId.",
      },
    ),
  z
    .object({
      onPage: z.enum([
        "sign_in",
        "captcha",
        "mfa",
        "passkey",
        "other",
        "own_browser",
      ]),
      instructions: z.string(),
    })
    .strict(),
]);
export type ApplyPersonRequest = z.infer<typeof ApplyPersonRequestSchema>;
