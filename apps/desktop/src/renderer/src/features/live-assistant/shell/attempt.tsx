import { isKeyFailure } from "@nestor/live-assistant";
import { useCallback, useState } from "react";
import { useLiveValue } from "../state/live-store";
import { failureText } from "./failure-text";

export { failureText };

/** Why something failed, until that is over: a missing or refused key, once there is another. */
export function useFailure() {
  const changedAt = useLiveValue((view) => view.status.aiChangedAt);
  const [failure, setFailure] = useState({ text: "", at: changedAt });
  const over = failure.at !== changedAt && isKeyFailure(failure.text);
  return {
    failure: over ? "" : failure.text,
    setFailure: useCallback(
      (text: string) => setFailure({ text, at: changedAt }),
      [changedAt],
    ),
  };
}

/** Runs what a button asked for. `problem` is why it didn’t happen, to show beside it. */
export function useAttempt() {
  const { failure: problem, setFailure: setProblem } = useFailure();
  const attempt = async (action: () => Promise<unknown>) => {
    setProblem("");
    try {
      await action();
      return true;
    } catch (reason) {
      setProblem(failureText(reason));
      return false;
    }
  };
  return { attempt, problem };
}

export function Problem({ text }: { text: string }) {
  return text ? (
    <p
      role="alert"
      className="text-xs text-destructive [overflow-wrap:anywhere]"
    >
      {text}
    </p>
  ) : null;
}
