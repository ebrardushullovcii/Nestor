import type { LiveInterviewBrief, LivePrepare } from "@nestor/contracts";
import { useEffect, useState, type ReactNode } from "react";
import { SendButton } from "../conversation/send-button";
import { PrepChat } from "./prep-chat";
import { ClearChat } from "./clear-chat";
import { prepSuggestions } from "./prep-suggestions";

import { Button } from "@renderer/components/ui/button";
import { HintTip } from "@renderer/components/ui/tooltip";
import {
  InputGroup,
  InputGroupAddon,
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
  const { interview } = brief;
  const jobId = brief.facts.job.id;
  const ask = (question: string) =>
    run({ context, jobId, interview, action: "ask", question });
  const stop = brief.pendingChat
    ? () => run({ jobId, interview, action: "stop" })
    : undefined;
  const asked = new Set(brief.chat?.map(({ question }) => question));
  if (brief.pendingChat) asked.add(brief.pendingChat.question);
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 text-(length:--text-small) leading-5">
      {asked.size ? <PrepChat brief={brief} ask={ask} /> : null}
      {/* Beside the box they fill, also once there is a conversation. */}
      <div className="mt-auto flex flex-wrap items-center gap-2 pb-1">
        {ready
          ? prepSuggestions(brief, context, hasNotes)
              .filter(({ question }) => !asked.has(question))
              .map(({ label, question }) => (
                <HintTip key={label} content={label}>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={!!brief.generating}
                    className="max-w-full [&>span]:min-w-0"
                    onClick={() => ask(question)}
                  >
                    <span className="truncate">{label}</span>
                  </Button>
                </HintTip>
              ))
          : null}
        {tools}
        {brief.chat?.length ? <ClearChat brief={brief} run={run} /> : null}
      </div>
      {ready ? null : (
        <p className="text-(length:--text-small) text-foreground-soft">
          Practice and questions about the role need an AI model.
        </p>
      )}
      <PrepAsk brief={brief} ready={ready} ask={ask} stop={stop} />
      {ready ? (
        <p className="text-(length:--text-small) text-foreground-soft">
          Saved here. Your AI receives{" "}
          {brief.facts.job.id ? "the posting and " : ""}your call details.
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
  stop: (() => void) | undefined;
}) {
  const { chat, generating, pendingChat, facts } = props.brief;
  const [question, setQuestion] = useState("");
  const response = chat?.at(-1);
  useEffect(() => {
    if (response)
      setQuestion((value) => (value.trim() === response.question ? "" : value));
  }, [response]);
  const about = facts.job.company || "this call";
  // The question stays in the box until its answer is there.
  const typed = !!question.trim() && question.trim() !== pendingChat?.question;
  const busy = !!generating && !pendingChat;
  const disabled = !props.ready || !typed || busy;
  return (
    <form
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
          <SendButton stop={props.stop} typed={typed} disabled={disabled} />
        </InputGroupAddon>
      </InputGroup>
    </form>
  );
}
