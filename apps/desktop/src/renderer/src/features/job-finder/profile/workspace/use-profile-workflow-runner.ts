import { useCallback, useState } from "react";
import type { ProfileWorkflowResult } from "@nestor/contracts";
import { describeFailure } from "../../shared/notices/describe-failure";
import type { WorkflowReader } from "./use-profile-workflow-reader";

export type PendingKey =
  | "import"
  | "analyze"
  | "setup"
  | `review:${string}`
  | `site:${string}`
  | `instruction:${string}`;

export function useProfileWorkflowMessages() {
  const [message, setMessage] = useState<string | null>(null);

  return { message, setMessage };
}

export type SetWorkflowMessage = ReturnType<
  typeof useProfileWorkflowMessages
>["setMessage"];

export function useProfileWorkflowRunner(
  reader: WorkflowReader,
  setMessage: SetWorkflowMessage,
) {
  const { live, reads, apply, refresh } = reader;
  const [pending, setPending] = useState<ReadonlySet<PendingKey>>(new Set());

  /** Runs one step; resolves to its result, or null when it failed. */
  const run = useCallback(
    async (
      key: PendingKey,
      step: () => Promise<ProfileWorkflowResult>,
      describe: {
        action: string;
        done?: (result: ProfileWorkflowResult) => string | null;
        onSuccess?: (result: ProfileWorkflowResult) => void;
        onError?: (userMessage: string) => void;
      },
    ): Promise<ProfileWorkflowResult | null> => {
      setPending((current) => new Set(current).add(key));
      try {
        const result = await step();
        // The step's answer is newer than any read started before it ended:
        // those are dropped, and one read after it catches later changes.
        reads.current++;
        apply(result);
        void refresh();
        if (live.current) {
          describe.onSuccess?.(result);
          setMessage(describe.done ? describe.done(result) : result.message);
        }
        return result;
      } catch (reason: unknown) {
        if (live.current) {
          const userMessage = describeFailure(reason, {
            action: describe.action,
          }).userMessage;
          describe.onError?.(userMessage);
          setMessage(userMessage);
        }
        return null;
      } finally {
        if (live.current)
          setPending((current) => {
            const next = new Set(current);
            next.delete(key);
            return next;
          });
      }
    },
    [apply, refresh],
  );

  return { run, pending };
}

export type RunProfileWorkflow = ReturnType<
  typeof useProfileWorkflowRunner
>["run"];
