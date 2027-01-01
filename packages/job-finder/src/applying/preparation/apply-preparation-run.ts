import type { AgentApplicationPreparationInput } from "./apply-agent-preparation-input";
import {
  type ApplyExecutionResult,
  AiBehaviorPreferenceSchema,
  intendedAccountEmail,
} from "@nestor/contracts";

import {
  toApplyAuthority,
  type ApplyPreparationInput,
} from "./apply-preparation-authority";
import type { ApplyAuthority } from "@nestor/browser-agent";
import {
  applicationPageHands,
  applyRunBindings,
  applyRunPermissions,
  applyRunSources,
  applyRunApplication,
} from "./apply-agent-config";
import { replayWithApprovedLetter } from "./prepared-application-snapshot";
import { runApplyAgentSafely } from "./apply-agent-safe-run";
import { createApplicationLetterProvider } from "../documents/application-letter-provider";
import { recordPreparationFailure } from "./apply-preparation-failure";
import { buildApplyReviewCard } from "../review/apply-review-card";
import { decideApplySubmissionHandoff } from "../sending/apply-submission-handoff";
import { toQuestions, toBlocker } from "./apply-agent-results";
import { resolvePreparationDisposition } from "./apply-preparation-disposition";
import { recordPreparedExecution } from "../sending/apply-prepared-execution";

export async function runAgentApplicationPreparation(
  input: AgentApplicationPreparationInput,
): Promise<ApplyExecutionResult> {
  const { executionInput } = input;
  const now = input.now ?? (() => new Date());

  const { targetUrl, isContinuation } =
    resolveApplicationPreparationTarget(input);
  const authority = toApplyAuthority(executionInput);
  const allowedOrigins = [...authority.allowedOrigins];
  const activeAuthority: ApplyAuthority = {
    ...authority,
    allowedOrigins,
  };
  const activeEnvelope = input.envelope ?? null;
  const hands = applicationPageHands(input, now);
  // Whichever explicit edit the person saved most recently (this application's
  // edit or the job's Shortlisted letter), else drafts (getLatestApprovedCoverLetter
  // keeps that order). Only with neither does Apply write a letter.
  const approvedLetterText = await input.letters?.getApprovedText?.(
    executionInput.job.id,
    input.applicationRecordId,
  );
  const applicationInstructions = executionInput.instructions ?? [];
  const resolvedReplay = replayWithApprovedLetter(
    input.replay,
    approvedLetterText,
    input.earlierLetterText,
  );
  const outcome = await runApplyAgentSafely(input, {
    ...applyRunBindings(input, hands),
    ...applyRunPermissions(input, resolvedReplay, activeAuthority),
    sources: applyRunSources(input, approvedLetterText),
    application: applyRunApplication(
      input,
      targetUrl,
      isContinuation,
      applicationInstructions,
    ),
    siteLabel: input.siteLabel,
    writing: AiBehaviorPreferenceSchema.parse(
      executionInput.settings.aiBehavior ?? {},
    ).applying,
    ...(input.letters
      ? {
          letters: createApplicationLetterProvider({
            ...input.letters,
            // The application's own edit, else the job's letter from
            // Shortlisted: the same words for every letter field and file.
            ...(approvedLetterText?.trim()
              ? { approvedText: approvedLetterText }
              : {}),
            application: {
              jobId: executionInput.job.id,
              applicationId:
                executionInput.idempotencyKey ?? executionInput.job.id,
            },
            ...(input.signal ? { signal: input.signal } : {}),
          }),
        }
      : {}),
    now,
    ...(input.onProgress ? { onProgress: input.onProgress } : {}),
    ...(input.signal ? { signal: input.signal } : {}),
  });

  input.signal?.throwIfAborted();
  if (!outcome.ok) {
    return recordPreparationFailure(executionInput, outcome, targetUrl, now);
  }

  const result = outcome.result;
  logApplyTiming(result);
  const authorityMode = toApplyAuthority(executionInput).mode;
  if (authorityMode === "autonomous_submit")
    await input.session.drainIntermediateWrites?.();
  const intermediateSaved =
    authorityMode === "autonomous_submit" &&
    input.session.readIntermediateWriteCount() > 0;
  const reviewCard = buildApplyReviewCard({
    result,
    siteLabel: input.siteLabel,
    intendedEmail: intendedAccountEmail(executionInput.profile),
    preparedAt: now().toISOString(),
    intermediateSaved,
  });
  input.onPrepared?.({
    result,
    handoff: decideApplySubmissionHandoff({
      result,
      mode: authorityMode,
      envelope: activeEnvelope,
      siteLabel: input.siteLabel,
    }),
    reviewCard,
  });

  const questions = toQuestions(result);
  const blocker = toBlocker(result, questions);
  const disposition = resolvePreparationDisposition(input, result, reviewCard, {
    intermediateSaved,
    authorityMode,
    questions,
    blocker,
  });

  return recordPreparedExecution(input, result, {
    targetUrl,
    now,
    questions,
    blocker,
    disposition,
  });
}

function logApplyTiming(
  result: Extract<
    Awaited<ReturnType<typeof runApplyAgentSafely>>,
    { ok: true }
  >["result"],
) {
  // One line the developer can read beside the person's own notes. The same
  // numbers are in the run's trail; this is so a slow run can be diagnosed
  // from the console without opening the record.
  const timingNote = result.notes.find((note) =>
    note.startsWith("[apply] timing"),
  );
  if (timingNote) {
    console.info(timingNote);
  }
}

function originOf(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:"
      ? parsed.origin
      : null;
  } catch {
    return null;
  }
}

export function resolveApplicationPreparationTarget(input: {
  executionInput: ApplyPreparationInput;
  currentUrl?: string;
}): { targetUrl: string; isContinuation: boolean } {
  const configuredUrl =
    input.executionInput.job.applicationUrl ??
    input.executionInput.job.canonicalUrl;
  const isContinuation =
    !input.executionInput.reopenFromAddress &&
    Boolean(input.executionInput.startingUrl?.trim());
  const permittedOrigins = new Set(
    [
      originOf(configuredUrl),
      ...(input.executionInput.applyAllowedOrigins ?? []).map(originOf),
    ].filter((origin): origin is string => origin !== null),
  );
  const currentUrl = input.currentUrl?.trim() ?? "";
  const currentOrigin = originOf(currentUrl);

  // The browser runtime owns the exact Page binding. Its live URL, observed
  // after an authorized sign-in or other setup, is newer than the persisted
  // checkpoint and listing URLs. Only trust it inside this application's
  // already-authorized origins.
  if (currentOrigin && permittedOrigins.has(currentOrigin)) {
    return { targetUrl: currentUrl, isContinuation };
  }

  const persistedStart = input.executionInput.startingUrl?.trim();
  return {
    targetUrl:
      persistedStart && originOf(persistedStart)
        ? persistedStart
        : configuredUrl,
    isContinuation,
  };
}
