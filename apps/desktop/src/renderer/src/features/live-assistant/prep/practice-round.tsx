import { useEffect, useRef, useState } from "react";
import type { LivePractice } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { Textarea } from "@renderer/components/ui/textarea";
import { Dialog } from "@renderer/components/ui/dialog";
import { AnswerMarkdown } from "../chat/answer-markdown";
import type { Draft } from "../setup/call-details";
import { failureText } from "../shared/attempt";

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
  const sees = new Intl.ListFormat("en-GB").format(
    [
      job && posting && "the posting",
      resume && "your CV",
      context.trim() && "your notes",
    ].flatMap((part) => part || []),
  );
  return (
    <>
      <p className="text-muted-foreground">
        Your AI asks interview questions for {job?.title ?? "this call"} and
        gives feedback on what you type.
        {sees ? ` It sees ${sees}.` : ""} Nothing is kept when you close this.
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
/** Where the person goes on when the AI is done: the answer to write, or what there is to read. */
function useNextPlace(busy: boolean, review: string) {
  const field = useRef<HTMLTextAreaElement>(null);
  const feedback = useRef<HTMLDivElement>(null);
  const first = useRef<HTMLButtonElement>(null);
  const before = useRef({ busy, review });
  useEffect(() => {
    const { current: was } = before;
    before.current = { busy, review };
    if (busy || (!was.busy && was.review === review)) return;
    const place = feedback.current ?? field.current ?? first.current;
    place?.focus({ preventScroll: true });
  }, [busy, review]);
  return { field, feedback, first };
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
  const place = useNextPlace(busy, review);
  return (
    <div className="grid gap-3 text-sm">
      <PracticeIntro draft={draft} history={history} />{" "}
      {prompt ? (
        <>
          <AnswerMarkdown content={prompt} />
          <Textarea
            ref={place.field}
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
          <div ref={place.feedback} tabIndex={-1} className="outline-none">
            <AnswerMarkdown content={review} />
          </div>
          <Button
            size="sm"
            variant="soft"
            className="justify-self-end"
            onClick={restart}
          >
            Practice again
          </Button>
        </>
      ) : (
        <div className="flex flex-wrap justify-end gap-2">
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
          <Button
            ref={place.first}
            pending={busy}
            size="sm"
            disabled={!!prompt && !answer.trim()}
            onClick={() => void send(false)}
          >
            {prompt ? "Next question" : "Ask the first question"}
          </Button>
        </div>
      )}
    </div>
  );
}

/** With the prep chat's own suggestions: practice answers. */
export function PracticeTool(props: {
  /** An AI model is set up. */
  ready: boolean;
  draft: Draft;
}) {
  const [open, show] = useState(false);
  return (
    <>
      <Button
        variant="soft"
        size="sm"
        type="button"
        disabled={!props.ready}
        onClick={() => show(true)}
      >
        Practice with me
      </Button>
      {open ? (
        <Dialog
          open
          title="Practice with me"
          size="md"
          onClose={() => show(false)}
        >
          <PracticeRound draft={props.draft} />
        </Dialog>
      ) : null}
    </>
  );
}
