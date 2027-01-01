import {
  ApplyAlreadyAppliedSchema,
  ApplyEligibilityConflictConfirmationSchema,
  ApplyPersonRequestSchema,
  ApplyFinishSendOutcomeSchema,
  ApplySiteQuotaReachedSchema,
} from "@nestor/contracts";
import { z } from "zod";
import {
  asString,
  type ApplyProposalParse,
  type Arguments,
  propose,
  refuse,
} from "./argument-values";

const SettledQuestionIdsSchema = z.array(z.number().int().positive());

const EmployerPageLocationSchema = z
  .object({
    pageUrl: z
      .string()
      .url()
      .refine((value) => {
        const url = URL.parse(value);
        return url?.protocol === "https:" || url?.protocol === "http:";
      }, "Expected an HTTP or HTTPS page URL."),
    quote: z.string().min(1),
    location: z.string().trim().min(1).optional(),
  })
  .strict();

/** The end of a run: every problem is checked in turn and the first one is reported. */
export function parseFinish(args: Arguments): ApplyProposalParse {
  const location = EmployerPageLocationSchema.optional().safeParse(
    args.employerPageLocation,
  );
  const conflict =
    ApplyEligibilityConflictConfirmationSchema.optional().safeParse(
      args.eligibilityConflictConfirmation,
    );
  const send = ApplyFinishSendOutcomeSchema.optional().safeParse(
    args.sendOutcome,
  );
  const applied = ApplyAlreadyAppliedSchema.optional().safeParse(
    args.alreadyApplied,
  );
  const quota = ApplySiteQuotaReachedSchema.optional().safeParse(
    args.siteQuotaReached,
  );
  const settled = SettledQuestionIdsSchema.optional().safeParse(
    args.settledQuestionIds,
  );
  const requests = (Array.isArray(args.forPerson) ? args.forPerson : []).map(
    (item) => ApplyPersonRequestSchema.safeParse(item),
  );
  const forPerson = requests.flatMap((item) =>
    item.success ? [item.data] : [],
  );
  const reason = asString(args.reason) ?? "Finished without saying why.";
  const duplicate = args.duplicateOfApplication;
  const problem = [
    args.outcome !== undefined && args.outcome !== "declined"
      ? 'finish outcome must be "declined" if supplied.'
      : undefined,
    location.error?.message,
    conflict.error?.message,
    send.error?.message,
    args.applicationClosed !== undefined &&
    typeof args.applicationClosed !== "boolean"
      ? "applicationClosed must be a boolean."
      : undefined,
    applied.error?.message,
    quota.error?.message,
    quota.data?.resetAt &&
    (quota.data.resetKind === "rolling_window" ||
      quota.data.resetKind === "unknown")
      ? "Do not pass resetAt when resetKind is 'rolling_window' or 'unknown'; pass cooldownHours for a rolling window duration and omit resetAt unless the site explicitly states a fixed reset timestamp (resetKind: 'observed_reset')."
      : undefined,
    duplicate !== undefined && !isApplicationId(duplicate)
      ? "duplicateOfApplication must be an application id."
      : undefined,
    /<\/reason>\s*<parameter\b|<parameter\s+name=/iu.test(reason)
      ? "Malformed tool call: pass employerPageLocation and other fields as structured JSON arguments rather than XML tags inside reason."
      : undefined,
    settled.error?.message,
    requests.find((item) => !item.success)?.error?.message,
    args.needsPerson === true && !forPerson.length && !conflict.data
      ? "needsPerson: true requires at least one forPerson item describing the question or on-page step (e.g. onPage: 'captcha' | 'sign_in' | 'mfa' | 'own_browser' | 'other')."
      : undefined,
  ].find((entry) => entry !== undefined);
  if (problem !== undefined) return refuse(problem);
  return propose({
    tool: "finish",
    ...(args.outcome === "declined" ? { outcome: args.outcome } : {}),
    ...(send.data ? { sendOutcome: send.data } : {}),
    ...(location.data ? { employerPageLocation: location.data } : {}),
    ...(conflict.data
      ? { eligibilityConflictConfirmation: conflict.data }
      : {}),
    reason,
    ...(args.continueInCompanion === true ? { continueInCompanion: true } : {}),
    stuck: args.stuck === true,
    applicationClosed: args.applicationClosed === true,
    ...(isApplicationId(duplicate)
      ? { duplicateOfApplication: duplicate }
      : {}),
    ...(applied.data ? { alreadyApplied: applied.data } : {}),
    ...(quota.data ? { siteQuotaReached: quota.data } : {}),
    // A named item or eligibility conflict confirmation is waiting on the person.
    needsPerson:
      args.needsPerson === true ||
      forPerson.length > 0 ||
      Boolean(conflict.data),
    forPerson,
    ...(settled.data ? { settledQuestionIds: settled.data } : {}),
  });
}

const isApplicationId = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 1;
