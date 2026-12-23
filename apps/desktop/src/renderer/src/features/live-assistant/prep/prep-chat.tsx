import type { LiveInterviewBrief, LivePrepTurn } from "@nestor/contracts";
import { memo, useEffect, useMemo, useRef, type RefObject } from "react";
import { AskAgain } from "../conversation/answer-actions";
import {
  ANSWER_TEXT,
  ChatQuestion,
  ChatReply,
  ReplyFooter,
  Stopped,
  Writing,
} from "../conversation/chat-parts";
import { PinButton } from "../conversation/pin-button";

/** Questions and answers about the role, the newest in view. */
export function PrepChat({
  brief,
  ask,
}: {
  brief: LiveInterviewBrief;
  ask: (question: string) => void;
}) {
  const { pendingChat } = brief;
  const next = pendingChat?.question;
  // One that was stopped and asked again has its place further down.
  const chat = useMemo(
    () =>
      brief.chat?.filter(
        ({ stopped, question }, at, all) =>
          !stopped ||
          (question !== next &&
            !all.slice(at + 1).some((later) => later.question === question)),
      ),
    [brief.chat, next],
  );
  const again = useRef(ask);
  again.current = ask;
  const log = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [chat?.length, pendingChat]);
  return (
    <div
      ref={log}
      role="log"
      aria-label="Prep chat"
      className="-mr-2 grid min-h-0 min-w-0 content-start gap-6 overflow-y-auto overscroll-contain pt-1"
    >
      {chat?.length ? <CompletedPrep chat={chat} ask={again} /> : null}
      {pendingChat ? (
        <div className="grid gap-2" aria-busy="true">
          <ChatQuestion text={pendingChat.question} />
          {pendingChat.answer ? (
            <div className="max-w-[75ch]">
              <ChatReply answer={pendingChat.answer} ending="writing">
                <Writing />
              </ChatReply>
            </div>
          ) : (
            <p className={ANSWER_TEXT}>Thinking…</p>
          )}
        </div>
      ) : null}
    </div>
  );
}

// Avoid parsing every completed Markdown answer again on each streamed word.
const CompletedPrep = memo(function CompletedPrep({
  chat,
  ask,
}: {
  chat: LivePrepTurn[];
  ask: RefObject<(question: string) => void>;
}) {
  return chat.map(({ question, answer, stopped }, index) => (
    <div key={index} className="group/turn grid min-w-0 gap-2">
      <ChatQuestion text={question} />
      <div className="max-w-[75ch]">
        {answer ? (
          <ChatReply answer={answer} ending={stopped ? "cut" : undefined}>
            <ReplyFooter answer={answer}>
              <PinButton
                label="Pin prep answer"
                snapshot={() => ({ kind: "prep", title: question, answer })}
              />
            </ReplyFooter>
          </ChatReply>
        ) : null}
        {stopped ? (
          <div className="grid gap-1">
            <Stopped />
            <AskAgain retry={() => ask.current(question)} />
          </div>
        ) : null}
      </div>
    </div>
  ));
});
