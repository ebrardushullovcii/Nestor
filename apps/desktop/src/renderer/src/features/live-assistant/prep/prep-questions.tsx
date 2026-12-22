import type {
  LiveInterviewBrief,
  LivePrepare,
  LivePrepTurn,
} from "@nestor/contracts";
import {
  ANSWER_TEXT,
  ChatQuestion,
  ChatReply,
  ReplyFooter,
} from "../answering/chat-parts";
import { SendHorizontal } from "lucide-react";
import { memo, useEffect, useRef, useState, type ReactNode } from "react";
import { PinButton } from "../popup/pin-button";
import { ClearChat } from "./clear-chat";
import { prepSuggestions } from "./prep-suggestions";

import { Button } from "@renderer/components/ui/button";
import { HintTip } from "@renderer/components/ui/tooltip";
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
  hasNotes,
  tools,
}: {
  /** More ways to prepare, beside the suggestions. */
  tools: ReactNode;
  context: string;
  hasNotes: boolean;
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
  const started = !!brief.chat?.length || !!brief.pendingChat;
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 text-(length:--text-small) leading-5">
      <div className="flex flex-wrap items-center gap-2">
        {ready && !started
          ? prepSuggestions(brief, context, hasNotes).map(
              ({ label, question }) => (
                <HintTip key={label} content={label}>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={!!brief.generating}
                    className="max-w-full"
                    onClick={() => ask(question)}
                  >
                    <span className="truncate">{label}</span>
                  </Button>
                </HintTip>
              ),
            )
          : null}
        {tools}
        {brief.chat?.length ? <ClearChat brief={brief} run={run} /> : null}
      </div>
      {started ? <PrepResults brief={brief} /> : null}
      <PrepAsk brief={brief} ready={ready} ask={ask} />
      {ready ? (
        <p className="text-(length:--text-small) text-foreground-soft">
          Saved here. Your AI receives{" "}
          {brief.facts.job.id ? "the posting and " : ""}your call details.
        </p>
      ) : brief.facts.job.id ? (
        <p className="text-(length:--text-small) text-muted-foreground">
          Set up an AI model in Settings to ask about this call.
        </p>
      ) : null}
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
  const about = facts.job.company || "this call";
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
          disabled={!props.ready}
          aria-label={"Ask about " + about}
          placeholder={"Ask about " + about}
          value={question}
          maxLength={2000}
          onChange={(event) => setQuestion(event.target.value)}
        />
        <InputGroupAddon align="inline-end">
          <InputGroupButton
            type="submit"
            variant="primary"
            size="icon-sm"
            aria-label="Ask"
            title="Ask"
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

function PrepResults({ brief }: { brief: LiveInterviewBrief }) {
  const { chat, pendingChat } = brief;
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
      {chat?.length ? <CompletedPrep chat={chat} /> : null}
      {pendingChat ? (
        <div className="grid gap-2" aria-busy="true">
          <ChatQuestion text={pendingChat.question} />
          <p className={ANSWER_TEXT + " max-w-[75ch] whitespace-pre-wrap"}>
            {pendingChat.answer || "Thinking…"}
          </p>
        </div>
      ) : null}
    </div>
  );
}

// Avoid parsing every completed Markdown answer again on each streamed word.
const CompletedPrep = memo(function CompletedPrep({
  chat,
}: {
  chat: LivePrepTurn[];
}) {
  return chat.map(({ question, answer }, index) => (
    <div key={index} className="group/turn grid min-w-0 gap-2">
      <ChatQuestion text={question} />
      <div className="max-w-[75ch]">
        <ChatReply answer={answer}>
          <ReplyFooter answer={answer}>
            <PinButton
              label="Pin prep answer"
              snapshot={() => ({ kind: "prep", title: question, answer })}
            />
          </ReplyFooter>
        </ChatReply>
      </div>
    </div>
  ));
});
