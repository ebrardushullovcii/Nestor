import { timingSnapshot } from "./timing/apply-clock";
import {
  withVerificationPrivacy,
  redactVerificationData,
} from "@nestor/core/run-trace";
import type { LLMClient } from "../agent/contracts";
import { traceApplyVault } from "./apply-access-trace";
import { collectObservedEmployerUrls } from "./auxiliary-tab-handoff";
import type { ApplyAgentConfig, ApplyAgentResult } from "./types";
import { ApplyRun } from "./run/apply-run";
import { createApplyTools } from "./tools/create-apply-tools";
import { runApplyConversation } from "./conversation/run-conversation";
import { buildApplyResult } from "./result/build-result";
import { traceInterruptedRun, closeRunPages } from "./run/close-run";
import { readOpeningPage } from "./page/describe-view";

export async function runApplyAgent(
  input: ApplyAgentConfig,
  client: LLMClient,
): Promise<ApplyAgentResult> {
  return withVerificationPrivacy(async () =>
    redactVerificationData(await runApplyAgentPrivate(input, client)),
  );
}

async function runApplyAgentPrivate(
  input: ApplyAgentConfig,
  client: LLMClient,
): Promise<ApplyAgentResult> {
  const run = new ApplyRun(input, client);

  collectObservedEmployerUrls(run.observedEmployerUrls, {
    urls: [run.input.application.startingUrl],
    texts: [run.input.sources.posting.description],
  });
  const vaultHands = traceApplyVault(run.config.hands, () => run.page);
  const modelCallIds = new Map<string, string[]>();
  const { opening, initialOrigin } = await readOpeningPage(run);
  const domainTools = createApplyTools(run, modelCallIds, vaultHands);
  try {
    const loop = await runApplyConversation(run, {
      vaultHands,
      initialOrigin,
      modelCallIds,
      opening,
      domainTools,
    });
    return await buildApplyResult(run, loop);
  } catch (error) {
    if (run.signal.aborted) {
      traceInterruptedRun(run);
    }
    throw error;
  } finally {
    for (const watch of run.sendWatches.values()) watch.stop();
    try {
      await closeRunPages(run);
    } finally {
      run.contextParts.dispose();
      run.abort.abort();
      run.input.onTiming?.(timingSnapshot(run.timingRecord));
    }
  }
}
