import { useState } from "react";

const DIDNT_WORK = "That didn’t work. Try again.";

/** Why a request failed, in words; a mistake of ours says nothing useful. */
export function failureText(reason: unknown, fallback = DIDNT_WORK) {
  if (reason instanceof TypeError || !(reason instanceof Error))
    return fallback;
  return reason.message || fallback;
}

/** Runs what a button asked for. `problem` is why it didn’t happen, to show beside it. */
export function useAttempt() {
  const [problem, setProblem] = useState("");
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
