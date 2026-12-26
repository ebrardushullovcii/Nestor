import { useEffect, useRef, type FormEvent } from "react";
import { useLiveValue } from "../state/live-store";
import { useChatKey, withAdded } from "./chat-keys";

const SEND = ["send"] as const;

/**
 * Typing to Nestor from the meeting: the words show after the chat box's
 * while it goes on, and are put in it when it stops without sending them.
 */
export function useTyped(
  question: string,
  setQuestion: (text: string) => void,
) {
  const typing = useLiveValue((view) => view.typing);
  const before = useRef(typing);
  useEffect(() => {
    const was = before.current;
    before.current = typing;
    if (was?.on && typing && !typing.on && typing.text.trim())
      setQuestion(withAdded(question, typing.text));
  }, [typing, question, setQuestion]);
  return typing?.on ? typing : undefined;
}

/**
 * The send shortcut, from the meeting. Given `answer`, there is nothing to
 * send, and it answers what was just said instead.
 */
export function useSendKey(
  submit: (event?: FormEvent, added?: string) => void,
  answer?: (action: () => Promise<unknown>) => void,
) {
  useChatKey(SEND, ({ text }) => {
    if (text?.trim() || !answer) return submit(undefined, text);
    answer(() => window.nestor.liveAssistant.runAction("answer_now"));
  });
}

/** What the chat box shows: its words, and those typed from the meeting after them. */
export function shownQuestion(draft: {
  question: string;
  typing?: { text: string } | undefined;
}) {
  return draft.typing
    ? withAdded(draft.question, draft.typing.text)
    : draft.question;
}

export function TypingNote({
  on,
  overLimit,
}: {
  on: boolean;
  overLimit: boolean;
}) {
  return on ? (
    <p role="status" className="text-xs text-foreground-soft">
      Typing to Nestor · {overLimit ? "" : "Enter sends · "}Esc stops
    </p>
  ) : null;
}
