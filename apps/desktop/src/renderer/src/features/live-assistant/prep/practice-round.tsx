import { useState } from "react";
import { AssistantMarkdown } from "@renderer/components/assistant-markdown";
import { Button } from "@renderer/components/ui/button";
import { Textarea } from "@renderer/components/ui/textarea";
import type { LivePractice } from "@nestor/contracts";
import type { Draft } from "../setup/call-details";
import { failureText } from "../shell/attempt";

type RoundDraft = Pick<
  Draft,
  "job" | "interview" | "context" | "posting" | "resume"
>;

function usePractice(draft: RoundDraft, first: string) {
  const [history, save] = useState<LivePractice["history"]>([]);
  const [prompt, ask] = useState(first);
  const [answer, write] = useState("");
  const [review, show] = useState("");
  const [busy, pending] = useState(false);
  const [error, fail] = useState("");
  async function send(finish: boolean) {
    const next =
      prompt && answer.trim()
        ? [...history, { prompt, reply: answer.trim() }]
        : history;
    pending(true);
    fail("");
    try {
      const result = await window.nestor.liveAssistant.practice({
        history: next.slice(-10),
        finish,
        interview: draft.interview,
        jobId: draft.job?.id,
        context: draft.context,
        posting: draft.posting,
        resume: draft.resume,
      });
      save(next);
      write("");
      if (finish) {
        show(result);
        ask("");
      } else ask(result);
    } catch (reason) {
      fail(failureText(reason, "Practice failed. Your answer is still here."));
    } finally {
      pending(false);
    }
  }
  return {
    history,
    prompt,
    answer,
    write,
    review,
    busy,
    error,
    send,
    restart: () => {
      save([]);
      show("");
      ask(first);
    },
  };
}
function PracticeIntro({
  draft,
  history,
}: {
  draft: RoundDraft;
  history: LivePractice["history"];
}) {
  const { job, posting, resume, context } = draft;
  const sees = [
    job && posting && "the posting",
    job && resume && "your résumé",
    context.trim() && "your notes",
  ].filter(Boolean);
  return (
    <>
      <p className="text-muted-foreground">
        Your AI asks interview questions for {job?.title ?? "this call"} and
        gives feedback on what you type.
        {sees.length ? ` It sees ${sees.join(", ")}.` : ""} Nothing is kept when
        you close this.
      </p>
      {history.length ? (
        <details>
          <summary className="w-fit cursor-pointer text-xs focus-ring">
            {history.length} answered
          </summary>
          {history.map((item, i) => (
            <div key={i} className="mt-3 grid gap-1">
              <p className="font-medium">{item.prompt}</p>
              <p className="whitespace-pre-wrap text-foreground-soft">
                {item.reply}
              </p>
            </div>
          ))}
        </details>
      ) : null}
    </>
  );
}
export function PracticeRound({
  draft,
  first = "",
}: {
  draft: RoundDraft;
  /** Starts with this question instead of one the AI chooses. */
  first?: string;
}) {
  const { history, prompt, answer, write, review, busy, error, send, restart } =
    usePractice(draft, first);
  return (
    <div className="grid gap-3 text-sm">
      <PracticeIntro draft={draft} history={history} />{" "}
      {prompt ? (
        <>
          <AssistantMarkdown content={prompt} />
          <Textarea
            maxLength={4000}
            className="min-h-32"
            disabled={busy}
            aria-label="Practice reply"
            placeholder="Type your answer…"
            value={answer}
            onChange={(e) => write(e.target.value)}
          />
        </>
      ) : null}
      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
      {review ? (
        <>
          <AssistantMarkdown content={review} />
          <Button
            size="sm"
            variant="soft"
            className="justify-self-start"
            onClick={restart}
          >
            Practice again
          </Button>
        </>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button
            pending={busy}
            size="sm"
            disabled={!!prompt && !answer.trim()}
            onClick={() => void send(false)}
          >
            {prompt ? "Next question" : "Ask the first question"}
          </Button>
          {prompt ? (
            <Button
              disabled={busy || (!history.length && !answer.trim())}
              variant="soft"
              size="sm"
              onClick={() => void send(true)}
            >
              Finish and get feedback
            </Button>
          ) : null}
        </div>
      )}
    </div>
  );
}
