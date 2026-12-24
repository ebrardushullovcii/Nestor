import type { LiveCallPicture, LiveReviewedAnswer } from "@nestor/contracts";
import { MessagesSquare } from "lucide-react";
import type { ReactNode } from "react";
import { AssistantMarkdown } from "@renderer/components/assistant-markdown";
import { Button } from "@renderer/components/ui/button";
import { Disclosure } from "@renderer/components/ui/disclosure";
import { CopyMessage } from "../conversation/copy-message";
import { AnswerLabel } from "./answer-label";
import { CallPicture } from "./call-picture";
import { SaveExample } from "./save-example";

const NOTHING_SAID = {
  strong: "",
  could_be_stronger: "",
  missed: "No reply to this was heard.",
  unclear: "Your reply wasn’t recorded clearly enough to judge.",
};

/** One question: closed, what was asked and how it went; open, why, and a better answer. */
export function AnswerCard(props: {
  answer: LiveReviewedAnswer;
  pictures: readonly LiveCallPicture[];
  openLine: (lineId: string) => void;
}) {
  const { answer, pictures, openLine } = props;
  const { question, label, lineId, said, good, missing, stronger } = answer;
  const example = stronger || (label === "strong" ? said : "");
  return (
    <Disclosure
      size="block"
      summaryClassName="gap-2.5 rounded-none px-4 py-3 text-sm leading-5 text-foreground hover:bg-accent focus-visible:-outline-offset-2 [details[open]>&]:pb-2"
      contentClassName="grid gap-4 px-4 pt-1 pb-4 pl-10.5"
      summary={
        <span className="flex min-w-0 flex-1 flex-wrap items-start justify-between gap-x-6 gap-y-1">
          <span className="min-w-0 flex-[1_1_18rem]">{question}</span>
          <AnswerLabel
            label={label}
            className="text-(length:--text-small) leading-5 font-normal"
          />
        </span>
      }
    >
      <Part title="You said">
        {said ? (
          <blockquote className="border-l-2 border-(--border-strong) pl-3 whitespace-pre-wrap text-foreground-soft">
            {said}
          </blockquote>
        ) : (
          <p className="text-foreground-soft">{NOTHING_SAID[label]}</p>
        )}
      </Part>
      {good ? <Part title="What was good">{good}</Part> : null}
      {missing ? <Part title="What was missing">{missing}</Part> : null}
      {stronger ? (
        <Part
          title="Stronger answer"
          aside={<CopyMessage kind="reply" text={stronger} />}
        >
          <AssistantMarkdown content={stronger} />
        </Part>
      ) : null}
      {pictures.length ? (
        <Part title={pictures.length > 1 ? "On screen" : "The picture"}>
          <div className="flex flex-wrap gap-3">
            {pictures.map((picture) => (
              <CallPicture key={picture.id} picture={picture} />
            ))}
          </div>
        </Part>
      ) : null}
      <div className="flex flex-wrap gap-2 empty:hidden">
        {example ? <SaveExample question={question} text={example} /> : null}
        {lineId ? (
          <Button size="sm" variant="ghost" onClick={() => openLine(lineId)}>
            <MessagesSquare /> Show in conversation
          </Button>
        ) : null}
      </div>
    </Disclosure>
  );
}

/** Named in the same margin as the topics of the summary. */
function Part(props: {
  title: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="grid gap-x-6 gap-y-1 text-sm leading-6 @min-[42rem]/main:grid-cols-[8.5rem_minmax(0,1fr)]">
      <div className="flex min-h-6 items-center gap-1 self-start">
        <h4 className="text-(length:--text-small) font-semibold text-foreground-soft">
          {props.title}
        </h4>
        {props.aside}
      </div>
      <div className="max-w-[80ch] min-w-0 whitespace-pre-wrap [&_[data-assistant-markdown]]:whitespace-normal [&_p]:leading-6">
        {props.children}
      </div>
    </section>
  );
}
