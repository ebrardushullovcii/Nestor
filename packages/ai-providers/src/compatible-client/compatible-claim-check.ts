import type { ResumeClaimCheckInput } from "../shared";
import {
  buildResumeClaimCheckPayload,
  buildResumeClaimCheckPrompt,
  normalizeResumeClaimChecks,
} from "./openai-compatible-resume-claims";
import { modelConversationKeys } from "../model-requests/model-request-identity";
import type { CompatibleClientState } from "./compatible-client-state";

export async function checkResumeClaims(
  state: CompatibleClientState,
  input: ResumeClaimCheckInput,
) {
  const { fetchModelJson, reasoningEffortFor } = state;
  const { signal, timeoutMs, ...rest } = input;
  if (rest.claims.length === 0) {
    return [];
  }
  // These are reference keys, not candidate facts. Short request-local
  // IDs avoid making the checker read and repeat hundreds of opaque
  // persistence IDs. Keep their source identity alongside the complete
  // text, and restore the original IDs before any verdict is stored.
  const evidenceIds = new Map(
    rest.evidence.map((entry, index) => [String(index + 1), entry.id]),
  );
  const modelInput = {
    ...rest,
    evidence: rest.evidence.map((entry, index) => ({
      ...entry,
      id: String(index + 1),
      sourceId: entry.id,
    })),
  };
  const claimPayload = buildResumeClaimCheckPayload(modelInput);
  const { evidence, importedResume } = claimPayload;
  const systemPrompt = buildResumeClaimCheckPrompt();
  const payload = await fetchModelJson(
    "checkResumeClaims",
    systemPrompt,
    claimPayload,
    {
      conversationKey: modelConversationKeys.resumeClaimChecking(rest.evidence),
      promptCache: {
        stableSystem: systemPrompt,
        stableLead: JSON.stringify({
          evidence,
          ...(importedResume ? { importedResume } : {}),
        }).slice(0, -1),
      },
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      ...(signal ? { signal } : {}),
      reasoningEffort: reasoningEffortFor("claim_check"),
    },
  );
  return normalizeResumeClaimChecks(payload, modelInput).map((check) => ({
    ...check,
    evidenceIds: check.evidenceIds.flatMap((id) => {
      const original = evidenceIds.get(id);
      return original === undefined ? [] : [original];
    }),
  }));
}
