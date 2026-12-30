import type { AgentApplicationPreparationInput } from "./apply-agent-preparation-input";
import { runApplyAgent, type ApplyAgentResult } from "@nestor/browser-agent";
import {
  type ApplyAgentTiming,
  NESTOR_REQUEST_REJECTED_MESSAGE,
} from "@nestor/contracts";
import {
  getRejectedModelRequest,
  getAiProviderAccessFailure,
} from "@nestor/ai-providers";

/**
 * Runs the apply loop and turns a thrown error into an answer.
 *
 * Anything can throw: a page read, a schema that refuses a value, a browser
 * that went away. When it does, this run still has to end as something the
 * person can see, or they are left with a record that says it is running, a
 * button that does nothing, and no way back.
 */
export async function runApplyAgentSafely(
  input: AgentApplicationPreparationInput,
  config: Parameters<typeof runApplyAgent>[0],
): Promise<
  | { ok: true; result: ApplyAgentResult }
  | {
      ok: false;
      detail: string;
      timing?: ApplyAgentTiming;
      requestRejected?: true;
    }
> {
  let timing: ApplyAgentTiming | undefined;
  try {
    return {
      ok: true,
      result: await runApplyAgent(
        {
          ...config,
          onTiming: (value) => {
            timing = value;
          },
        },
        input.llmClient,
      ),
    };
  } catch (error) {
    if (getRejectedModelRequest(error))
      return {
        ok: false,
        ...(timing ? { timing } : {}),
        detail: NESTOR_REQUEST_REJECTED_MESSAGE,
        requestRejected: true,
      };
    // The AI account refused the call: say that, and Apply picks the
    // application up again by itself once calls go through.
    const access = getAiProviderAccessFailure(error);
    if (access)
      return {
        ok: false,
        ...(timing ? { timing } : {}),
        detail: access.message,
      };
    const reason =
      error instanceof Error && error.message.trim()
        ? error.message.trim().replace(/\.?$/u, ".")
        : "Something went wrong while it was working through the form.";
    return {
      ok: false,
      ...(timing ? { timing } : {}),
      detail: `Job Finder hit a problem on ${input.siteLabel} it could not work around. ${reason} Nothing was sent, and anything it filled in is still on the page.`,
    };
  }
}
