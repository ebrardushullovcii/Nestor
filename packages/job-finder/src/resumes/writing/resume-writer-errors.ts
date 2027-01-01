import type { ResumeFailureAccessReason } from "@nestor/contracts";
import {
  getAiProviderAccessFailure,
  NO_AI_PROVIDER_REASON,
  AI_MODEL_NOT_CONFIGURED_MESSAGE,
  aiProviderAccessReasonFromMessage,
  isAiProviderAccessMessage,
} from "@nestor/ai-providers";
import { PostingAiAccessError } from "../read-resume-listing";

export function resolveResumeAiAccessError(
  error: unknown,
): { message: string; reason?: ResumeFailureAccessReason } | null {
  const access = getAiProviderAccessFailure(error);
  if (access) {
    return {
      message: access.message,
      ...(access.owner === "person" ? { reason: access.reason } : {}),
    };
  }
  if (error instanceof PostingAiAccessError) {
    const normalized =
      error.message.trim() === NO_AI_PROVIDER_REASON
        ? AI_MODEL_NOT_CONFIGURED_MESSAGE
        : error.message;
    const reason =
      error.accessReason ?? aiProviderAccessReasonFromMessage(normalized);
    return {
      message: normalized,
      ...(reason ? { reason } : {}),
    };
  }
  const message = (
    error instanceof Error ? error.message : String(error)
  ).trim();
  if (!isAiProviderAccessMessage(message)) return null;
  const unwrapped = message.replace(
    /^The resume could not be written:\s*/u,
    "",
  );
  const clean = isAiProviderAccessMessage(unwrapped) ? unwrapped : message;
  const normalized =
    clean === NO_AI_PROVIDER_REASON ? AI_MODEL_NOT_CONFIGURED_MESSAGE : clean;
  const reason = aiProviderAccessReasonFromMessage(normalized);
  return {
    message: normalized,
    ...(reason ? { reason } : {}),
  };
}

export function describeWriterFailure(error: unknown): string {
  const access = resolveResumeAiAccessError(error);
  if (access) return access.message;
  const message = (
    error instanceof Error ? error.message : String(error)
  ).trim();
  return `The resume could not be written: ${message}`;
}

export const isAiAccessFailureRow = (row: {
  failure?: { kind?: string } | null | undefined;
  error?: string | null | undefined;
}): boolean =>
  row.failure?.kind === "ai_access" || isAiProviderAccessMessage(row.error);
