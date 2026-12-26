import { LIVE_QUESTION_LIMIT } from "@nestor/contracts";
import { useLayoutEffect, useRef, useState } from "react";
import { useLiveValue } from "../state/live-store";

// Echoes from this window may trail the current keystroke by several frames.
export function useAnswerDraft() {
  const sessionId = useLiveValue((view) => view.session?.id);
  const remote = useLiveValue((view) => view.draft);
  const [source] = useState(() => crypto.randomUUID());
  const sequence = useRef(0);
  const [question, show] = useState(remote?.text ?? "");
  const [failed, setFailed] = useState(false);
  useLayoutEffect(() => {
    if (remote?.sessionId !== sessionId || !remote) return;
    if (remote.source === source && remote.sequence < sequence.current) return;
    show(remote.text);
    setFailed(false);
  }, [remote, sessionId, source]);
  function setQuestion(text: string) {
    show(text);
    if (!sessionId) return;
    const next = ++sequence.current;
    // Keep the entire draft locally until it fits. Ignore older sync echoes.
    if (text.length > LIVE_QUESTION_LIMIT) return;
    void window.nestor.liveAssistant
      .updateDraft({ sessionId, text, source, sequence: next })
      .catch(() => {
        if (next === sequence.current) setFailed(true);
      });
  }
  return { question, setQuestion, failed };
}
