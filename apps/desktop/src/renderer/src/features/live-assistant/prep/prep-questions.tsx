import type {
  LiveInterviewBrief,
  LivePrepare,
  LivePrepTurn,
} from "@nestor/contracts";
import {
  ChatQuestion,
  ChatReply,
  ReplyFooter,
  SendNote,
} from "../answering/chat-parts";
import { SendHorizontal } from "lucide-react";
import { memo, useEffect, useRef, useState } from "react";
import { PinButton } from "../popup/pin-button";

import { Button } from "@renderer/components/ui/button";
import { Dialog } from "@renderer/components/ui/dialog";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@renderer/components/ui/input-group";

export function PrepQuestions({
  brief,
  ready,
  run,
  context,
}: {
  context: string;
  brief: LiveInterviewBrief;
  ready: boolean;
  run: (input: LivePrepare) => void;
}) {
  const ask = (question: string) =>
    run({
      context,
      jobId: brief.facts.job.id,
      interview: brief.interview,
      action: "ask",
      question,
    });
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 text-(length:--text-small) leading-5">
      <PrepResults brief={brief} run={run} />
      <PrepAsk brief={brief} ready={ready} ask={ask} />
      {ready ? (
        <SendNote>
          Chat is saved locally. Your provider receives the posting, call
          context, role results and recent chat.
        </SendNote>
      ) : (
        <p className="text-xs text-muted-foreground">
          Set up an AI model in Settings to summarize or ask about the job.
        </p>
      )}
      {brief.error ? (
        <p role="alert" className="text-destructive">
          {brief.error}
        </p>
      ) : null}
    </div>
  );
}

/** One line to ask about the role, in the call's question box. */
function PrepAsk(props: {
  brief: LiveInterviewBrief;
  ready: boolean;
  ask: (question: string) => void;
}) {
  const { chat, generating, facts } = props.brief;
  const [question, setQuestion] = useState("");
  const response = chat?.at(-1);
  useEffect(() => {
    if (response)
      setQuestion((value) => (value.trim() === response.question ? "" : value));
  }, [response]);
  const disabled = !props.ready || !question.trim() || !!generating;
  return (
    <form
      className="mt-auto"
      onSubmit={(event) => {
        event.preventDefault();
        if (!disabled) props.ask(question);
      }}
    >
      <InputGroup size="composer">
        <InputGroupInput
          aria-label="Ask about this job"
          placeholder={"Ask about " + facts.job.company}
          value={question}
          maxLength={2000}
          onChange={(event) => setQuestion(event.target.value)}
        />
        <InputGroupAddon align="inline-end">
          <InputGroupButton
            type="submit"
            variant="primary"
            size="icon-sm"
            aria-label="Ask about the role"
            title="Ask about the role"
            pending={generating === "ask"}
            disabled={disabled}
          >
            <SendHorizontal />
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
    </form>
  );
}

type ResultsProps = {
  brief: LiveInterviewBrief;
  run: (input: LivePrepare) => void;
};
function PrepResults({ brief, run }: ResultsProps) {
  const { chat, pendingChat } = brief;
  const log = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [chat?.length, pendingChat]);
  if (!chat?.length && !pendingChat)
    return (
      <p className="pt-2 text-muted-foreground">
        Ask about the role or practise an interview question.
      </p>
    );
  return (
    <>
      <div className="flex justify-end">
        <ClearChat brief={brief} run={run} />
      </div>
      <div
        ref={log}
        data-scroll-gutter="none"
        role="log"
        aria-label="Prep chat"
        className="grid min-h-0 min-w-0 content-start gap-4 overflow-y-auto overscroll-contain"
      >
        {chat?.length ? <CompletedPrep chat={chat} /> : null}
        {pendingChat ? (
          <div className="grid gap-2" aria-busy="true">
            <ChatQuestion text={pendingChat.question} />
            <p className="whitespace-pre-wrap">
              {pendingChat.answer || "Thinking…"}
            </p>
          </div>
        ) : null}
      </div>
    </>
  );
}

function ClearChat({ brief, run }: ResultsProps) {
  const [open, setOpen] = useState(false);
  const clear = () => {
    run({
      action: "clearChat",
      jobId: brief.facts.job.id,
      interview: brief.interview,
    });
    setOpen(false);
  };
  return (
    <>
      <Button
        size="xs"
        variant="ghost"
        disabled={!!brief.generating}
        onClick={() => setOpen(true)}
      >
        Clear chat
      </Button>
      <Dialog
        title="Clear this prep chat?"
        description="This deletes all prep questions and answers for this job on this computer. Your calls, notes and pins stay available."
        open={open}
        size="sm"
        onClose={() => setOpen(false)}
        footer={
          <>
            <Button variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button variant="destructive" onClick={clear}>
              Delete chat
            </Button>
          </>
        }
      />
    </>
  );
}

// Avoid parsing every completed Markdown answer again on each streamed word.
const CompletedPrep = memo(function CompletedPrep({
  chat,
}: {
  chat: LivePrepTurn[];
}) {
  return chat.map(({ question, answer }, index) => (
    <div key={index} className="grid min-w-0 gap-2">
      <ChatQuestion text={question} />
      <ChatReply answer={answer}>
        <ReplyFooter answer={answer}>
          <PinButton
            label="Pin prep answer"
            snapshot={() => ({ kind: "prep", title: question, answer })}
          />
        </ReplyFooter>
      </ChatReply>
    </div>
  ));
});
