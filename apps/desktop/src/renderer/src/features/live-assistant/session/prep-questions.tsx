import type { LiveInterviewBrief, LivePrepare } from "@nestor/contracts";
import { ArrowUp, Sparkles } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { PinButton } from "../popup/pin-button";
import { AssistantMarkdown } from "@renderer/components/assistant-markdown";
import { Button } from "@renderer/components/ui/button";
import { Dialog } from "@renderer/components/ui/dialog";
import { Input } from "@renderer/components/ui/input";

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
  const [question, setQuestion] = useState("");
  const { generating, summary, chat, error } = brief;
  const response = chat?.at(-1);
  useEffect(() => {
    if (response)
      setQuestion((value) => (value.trim() === response.question ? "" : value));
  }, [response]);
  const selection = {
    context,
    jobId: brief.facts.job.id,
    interview: brief.interview,
  };
  return (
    <div className="grid min-w-0 gap-2 border-t border-(--surface-panel-border) pt-3 text-sm">
      <p className="text-xs leading-5 text-foreground-soft">
        {ready
          ? "Chat is saved locally. Your AI provider receives the posting, call context, role results and recent chat when you ask."
          : "Set up an AI model in Settings to summarize or ask about the job."}
      </p>
      <Button
        variant="outline"
        size="sm"
        className="justify-self-start"
        pending={generating === "summarize"}
        disabled={!ready || !!generating}
        onClick={() => run({ ...selection, action: "summarize" })}
      >
        <Sparkles />
        {summary ? "Refresh brief" : "Summarize job & company"}
      </Button>
      <PrepResults brief={brief} run={run} />
      <form
        className="flex min-w-0 items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (ready && question.trim() && !generating)
            run({ ...selection, action: "ask", question });
        }}
      >
        <Input
          aria-label="Ask about this job"
          placeholder={response ? "Ask a follow-up…" : "What should I expect?"}
          value={question}
          maxLength={2000}
          onChange={(e) => setQuestion(e.target.value)}
        />
        <Button
          size="icon-sm"
          aria-label="Ask about the role"
          pending={generating === "ask"}
          disabled={!ready || !question.trim() || !!generating}
        >
          <ArrowUp />
        </Button>
      </form>
      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

type ResultsProps = {
  brief: LiveInterviewBrief;
  run: (input: LivePrepare) => void;
};
function PrepResults({ brief, run }: ResultsProps) {
  const { summary, chat } = brief;
  const log = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [chat?.length]);
  if (!chat?.length && !summary) return null;
  return (
    <>
      {summary ? (
        <div className="grid gap-2">
          <strong>Interview brief</strong>
          <AssistantMarkdown content={summary} />
        </div>
      ) : null}
      {chat?.length ? (
        <>
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-medium">Prep chat</h3>
            <ClearChat brief={brief} run={run} />
          </div>
          <div
            ref={log}
            role="log"
            aria-label="Prep chat"
            className="grid max-h-64 min-w-0 gap-4 overflow-y-auto overscroll-contain pr-1"
          >
            {chat.map(({ question, answer }, index) => (
              <div key={index} className="grid min-w-0 gap-2">
                <p className="max-w-[90%] justify-self-end rounded-(--radius-panel) bg-(--nav-active-surface) px-3 py-2 text-(--nav-active-foreground)">
                  {question}
                </p>
                <div className="flex min-w-0 items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <AssistantMarkdown content={answer} />
                  </div>
                  <PinButton
                    label="Pin prep answer"
                    snapshot={() => ({ kind: "prep", title: question, answer })}
                  />
                </div>
              </div>
            ))}
          </div>
        </>
      ) : null}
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
