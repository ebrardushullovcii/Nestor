import { z } from "zod";
import { normalizeEmployerKey } from "./job-finder-intelligence";
import { ProfileAnswerTargetSchema } from "./profile";

export const MAX_SITE_QUOTA_COOLDOWN_HOURS = 87_600;

export const SiteQuotaScopeSchema = z.enum(["platform", "employer", "unknown"]);
export type SiteQuotaScope = z.infer<typeof SiteQuotaScopeSchema>;

const SiteQuotaScopeInputSchema = z
  .enum(["platform", "employer", "unknown", "account", "site"])
  .transform((value): SiteQuotaScope =>
    value === "account" || value === "site" ? "platform" : value,
  );

export const SiteQuotaResetKindSchema = z.enum([
  "observed_reset",
  "rolling_window",
  "unknown",
]);
export type SiteQuotaResetKind = z.infer<typeof SiteQuotaResetKindSchema>;

/**
 * An explicit platform-wide or employer-scoped application quota refusal
 * observed on a site (e.g. a weekly platform cap or an employer's 90-day cap).
 */
export const ApplySiteQuotaReachedSchema = z
  .object({
    origin: z.string().trim().min(1),
    quote: z.string().trim().min(1),
    scope: SiteQuotaScopeInputSchema.default("unknown"),
    employer: z.string().trim().min(1).nullable().optional(),
    resetKind: SiteQuotaResetKindSchema.optional(),
    resetAt: z.string().datetime({ offset: true }).nullable().optional(),
    resetHint: z.string().trim().min(1).nullable().optional(),
    cooldownHours: z
      .number()
      .int()
      .min(1)
      .max(MAX_SITE_QUOTA_COOLDOWN_HOURS)
      .nullable()
      .optional(),
  })
  .strict();
export type ApplySiteQuotaReached = z.infer<typeof ApplySiteQuotaReachedSchema>;

/** Persisted site- or employer-scoped application quota cooldown. */
export const SiteQuotaCooldownSchema = z
  .object({
    origin: z.string().trim().min(1),
    quote: z.string().trim().min(1),
    scope: SiteQuotaScopeInputSchema,
    employer: z.string().trim().min(1).nullable().default(null),
    employerKey: z.string().trim().default(""),
    resetKind: SiteQuotaResetKindSchema.default("unknown"),
    resetAt: z.string().datetime().nullable().default(null),
    resetHint: z.string().trim().min(1).nullable().default(null),
    windowHours: z
      .number()
      .int()
      .min(1)
      .max(MAX_SITE_QUOTA_COOLDOWN_HOURS)
      .nullable()
      .default(null),
    recordedAt: z.string().datetime(),
    expiresAt: z.string().datetime(),
    sourceApplicationId: z.number().int().positive().nullable().default(null),
  })
  .strict();
export type SiteQuotaCooldown = z.infer<typeof SiteQuotaCooldownSchema>;

/**
 * Returns whether an active quota cooldown applies to a target `(origin, company)`.
 * Platform-wide cooldowns match every employer on the origin. Employer-scoped
 * and unknown-scope cooldowns match only when both the cooldown and target have
 * the same non-empty normalized employer key — unknown scope or unknown
 * employer never freezes unrelated employers.
 */
export function doesSiteQuotaCooldownApply(
  cooldown: Pick<SiteQuotaCooldown, "origin" | "scope" | "employerKey">,
  target: {
    origin: string | null | undefined;
    company?: string | null | undefined;
  },
): boolean {
  if (!target.origin || cooldown.origin !== target.origin) return false;
  if (cooldown.scope === "platform") return true;
  if (!cooldown.employerKey) return false;
  const targetKey = target.company ? normalizeEmployerKey(target.company) : "";
  return targetKey !== "" && targetKey === cooldown.employerKey;
}

function formatQuotaWindowHours(hours: number): string {
  if (hours % 24 === 0) {
    const days = hours / 24;
    return `${days} ${days === 1 ? "day" : "days"}`;
  }
  return `${hours} ${hours === 1 ? "hour" : "hours"}`;
}

/** Formats a truthful pause/skip reason without inventing exact reset times for rolling or unknown limits. */
export function formatSiteQuotaCooldownReason(
  cooldown: SiteQuotaCooldown,
): string {
  const host = URL.parse(cooldown.origin)?.host ?? cooldown.origin;
  const employerLabel = cooldown.employer ?? (cooldown.employerKey || null);
  let timing = "";
  if (cooldown.resetKind === "observed_reset") {
    if (cooldown.resetHint) timing = ` (${cooldown.resetHint})`;
    else if (cooldown.resetAt) timing = ` (resets ${cooldown.resetAt})`;
    else if (cooldown.windowHours !== null) {
      timing = ` (observed wait: ${formatQuotaWindowHours(cooldown.windowHours)})`;
    }
  } else if (cooldown.resetKind === "rolling_window") {
    if (cooldown.resetHint) {
      timing = ` (${cooldown.resetHint}; rolling limit, exact reset unknown)`;
    } else if (cooldown.windowHours !== null) {
      timing = ` (rolling ${formatQuotaWindowHours(cooldown.windowHours)} window; exact reset unknown)`;
    } else {
      timing = " (rolling limit; exact reset unknown)";
    }
  } else {
    timing = cooldown.resetHint
      ? ` (${cooldown.resetHint}; reset time unknown)`
      : " (reset time unknown)";
  }
  if (cooldown.scope === "platform") {
    return `Paused by site application quota on ${host}: "${cooldown.quote}"${timing}.`;
  }
  if (cooldown.scope === "employer") {
    return `Paused by site application quota${employerLabel ? ` for ${employerLabel}` : ""} on ${host}: "${cooldown.quote}"${timing}.`;
  }
  return `Paused by site application quota${employerLabel ? ` for ${employerLabel}` : ""} on ${host} (scope unclear): "${cooldown.quote}"${timing}.`;
}

/** A prior application to this posting observed on the employer's site. */
export const ApplyAlreadyAppliedSchema = z
  .object({
    evidence: z.string().trim().min(1),
    appliedDate: z.string().trim().min(1).optional(),
  })
  .strict();
export type ApplyAlreadyApplied = z.infer<typeof ApplyAlreadyAppliedSchema>;

/**
 * A genuine hard eligibility conflict observed on an explicitly selected job
 * where the form still accepts the person's honest, accurate answers.
 */
export const ApplyEligibilityConflictConfirmationSchema = z
  .object({
    kind: z.enum(["work_authorization", "residence", "language", "other"]),
    requirement: z.string().trim().min(1),
    applicantFact: z.string().trim().min(1),
  })
  .strict();
export type ApplyEligibilityConflictConfirmation = z.infer<
  typeof ApplyEligibilityConflictConfirmationSchema
>;

/**
 * When delivery is still pending because the site reported a future release or
 * processing window (for example, an Undo delay, scheduled send, or delayed
 * acknowledgement without an explicit countdown), the model can schedule the
 * existing verification-only receipt check for that time.
 */
export const ApplyReceiptCheckScheduleSchema = z
  .object({
    checkAt: z.string().datetime({ offset: true }),
    reason: z.string().trim().min(1).max(300).optional(),
  })
  .strict();
export type ApplyReceiptCheckSchedule = z.infer<
  typeof ApplyReceiptCheckScheduleSchema
>;

const ApplySendOutcomeDecisionBaseSchema = z
  .object({
    sendCallId: z.string().min(1),
    outcome: z.enum(["confirmed", "failed", "uncertain", "waiting"]),
    evidence: z.string().min(1),
    receiptCheck: ApplyReceiptCheckScheduleSchema.optional(),
  })
  .strict();

function validateSendOutcomeReceiptCheck(
  value: {
    outcome: "confirmed" | "failed" | "uncertain" | "waiting";
    receiptCheck?: ApplyReceiptCheckSchedule | undefined;
  },
  ctx: z.RefinementCtx,
): void {
  if (value.receiptCheck !== undefined && value.outcome !== "uncertain") {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["receiptCheck"],
      message: "receiptCheck is only allowed when outcome is 'uncertain'.",
    });
  }
}

/** A model decision about an already-issued send; this tool never presses anything. */
export const ApplySendOutcomeDecisionSchema =
  ApplySendOutcomeDecisionBaseSchema.superRefine(
    validateSendOutcomeReceiptCheck,
  );
export type ApplySendOutcomeDecision = z.infer<
  typeof ApplySendOutcomeDecisionSchema
>;
/** Without a sendCallId, finish reports the latest send call. */
export const ApplyFinishSendOutcomeSchema = ApplySendOutcomeDecisionBaseSchema
  .partial({ sendCallId: true })
  .superRefine(validateSendOutcomeReceiptCheck);
export type ApplyFinishSendOutcome = z.infer<
  typeof ApplyFinishSendOutcomeSchema
>;

export const ConsolidateQuestionIdsSchema = z.array(
  z.number().int().positive(),
);

/**
 * Where an answer belongs. `global`: the person's own fact, saved for every
 * site and employer. `employer`: true only for this employer's form (an
 * essay, a role-specific question). The apply model may say which at ask
 * time; the person decides when answering.
 */
export const NeedsYouAnswerScopeSchema = z.enum(["global", "employer"]);
export type NeedsYouAnswerScope = z.infer<typeof NeedsYouAnswerScopeSchema>;

/** Optional links the apply model can give a question when it asks. */
export const NeedsYouFactLinksSchema = z.object({
  answerScope: NeedsYouAnswerScopeSchema.optional(),
  /** The typed Profile field this answer fills. */
  profileTarget: ProfileAnswerTargetSchema.optional(),
  /** A stable name for the fact, shared by every form that asks it. */
  factKey: z.string().trim().min(1).max(200).optional(),
  /** An earlier open item asking the same fact. */
  sameAsTaskId: z.number().int().positive().optional(),
});
export type NeedsYouFactLinks = z.infer<typeof NeedsYouFactLinksSchema>;

/** Scope supplied by Apply, retained with the field across attempts. */
export const ApplyQuestionScopeSchema = z.object({
  eligibilityCountry: z
    .string()
    .regex(/^[A-Z]{2}$/u)
    .optional(),
  roleSpecific: z.boolean().optional(),
});

const ApplyQuestionFields = {
  ...NeedsYouFactLinksSchema.shape,
  ...ApplyQuestionScopeSchema.shape,
  eligibilityKind: z
    .enum(["work_authorization", "visa_sponsorship"])
    .optional(),
};

/** A field question, one question for several fields, or a browser handoff. */
export const ApplyPersonRequestSchema = z.union([
  z.string(),
  z
    .object({
      ref: z.string().min(1),
      question: z.string().trim().min(1).optional(),
      existingQuestionId: z.number().int().positive().optional(),
      consolidateQuestionIds: ConsolidateQuestionIdsSchema.optional(),
      ...ApplyQuestionFields,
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
      ...ApplyQuestionFields,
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
