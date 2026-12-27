import type {
  LiveAnswerLabel,
  LiveReviewedAnswer,
  LiveSessionRecord,
  LiveCallPicture,
} from "@nestor/contracts";
import { Sparkles, MessagesSquare } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { Button } from "@renderer/components/ui/button";
import { Panel } from "@renderer/components/ui/panel";
import { Disclosure } from "@renderer/components/ui/disclosure";
import { AnswerLabel, countLabels } from "./answer-label";
import { picturesOf } from "./call-questions";
import { WrittenSection } from "./written-section";
import { AnswerMarkdown } from "../chat/answer-markdown";
import { CopyMessage } from "../chat/copy-message";
import { CallPictures } from "./call-picture";
import { SaveExample } from "./save-example";

/** Enough for most interviews; the rest of a very long one is one press away. */
const AT_FIRST = 20;

/** In the order the topics came up; a topic they came back to stays one group. */
function byTopic(answers: readonly LiveReviewedAnswer[]) {
  const groups = new Map<string, LiveReviewedAnswer[]>();
  for (const answer of answers) {
    const group = groups.get(answer.topic);
    if (group) group.push(answer);
    else groups.set(answer.topic, [answer]);
  }
  return [...groups];
}

/** Each question of the interview, and how it was answered. */
export function YourAnswers(props: {
  record: LiveSessionRecord;
  ready: boolean;
  openLine: (lineId: string) => void;
}) {
  const { record } = props;
  const { session, review } = record;
  const answers = review?.answers ?? [];
  const nothingFound = !!review && !answers.length;
  return (
    <WrittenSection
      title="Your answers"
      state={review}
      written={answers.length > 0}
      writing="Reading your answers…"
      redo="Review again"
      ready={props.ready}
      write={() => window.nestor.liveAssistant.reviewAnswers(session.id)}
      before={(write) => (
        <Panel className="grid justify-items-start gap-3 px-5 py-4">
          <p className="max-w-[70ch] text-sm leading-6 text-foreground-soft">
            {nothingFound
              ? "Nestor found no question with an answer to look at in this call."
              : "What was good in each answer, what was missing, and what to practice before the next round."}
          </p>
          <Button size="sm" variant="soft" onClick={write}>
            <Sparkles /> {nothingFound ? "Look again" : "Review my answers"}
          </Button>
        </Panel>
      )}
    >
      <Answers record={record} answers={answers} openLine={props.openLine} />
    </WrittenSection>
  );
}

function Answers(props: {
  record: LiveSessionRecord;
  answers: readonly LiveReviewedAnswer[];
  openLine: (lineId: string) => void;
}) {
  const { record, answers, openLine } = props;
  const [only, show] = useState<LiveAnswerLabel | null>(null);
  const [all, showAll] = useState(false);
  const pictures = useMemo(() => picturesOf(record), [record]);
  const chosen = answers.filter(({ label }) => !only || label === only);
  const shown = all ? chosen : chosen.slice(0, AT_FIRST);
  return (
    <div className="grid gap-4">
      <Counts answers={answers} only={only} show={show} />
      {byTopic(shown).map(([topic, group]) => (
        <section key={topic} className="grid gap-2">
          {topic ? (
            <h3 className="text-(length:--text-small) font-semibold text-foreground-soft">
              {topic}
            </h3>
          ) : null}
          <Panel className="divide-y divide-(--border-subtle) overflow-hidden">
            {group.map((answer) => (
              <AnswerCard
                key={answers.indexOf(answer)}
                answer={answer}
                pictures={pictures(answer.lineId)}
                openLine={openLine}
              />
            ))}
          </Panel>
        </section>
      ))}
      {chosen.length > shown.length ? (
        <Button
          size="sm"
          variant="soft"
          className="justify-self-start"
          onClick={() => showAll(true)}
        >
          Show all {chosen.length} questions
        </Button>
      ) : null}
    </div>
  );
}

/** How many of each. Pressed, only those show. */
function Counts(props: {
  answers: readonly LiveReviewedAnswer[];
  only: LiveAnswerLabel | null;
  show: (label: LiveAnswerLabel | null) => void;
}) {
  const { only, show } = props;
  const counts = countLabels(props.answers);
  return (
    <div role="group" aria-label="Show only" className="flex flex-wrap gap-2">
      {counts.map(({ label, count }) => (
        <Button
          key={label}
          size="sm"
          variant="soft"
          disabled={counts.length < 2}
          aria-pressed={only === label}
          className="disabled:text-foreground aria-pressed:bg-accent-tint"
          onClick={() => show(only === label ? null : label)}
        >
          <AnswerLabel label={label} className="text-foreground" />
          <span className="font-semibold tabular-nums">{count}</span>
        </Button>
      ))}
    </div>
  );
}

const NOTHING_SAID = {
  strong: "",
  could_be_stronger: "",
  missed: "No reply to this was heard.",
  unclear: "Your reply wasn’t recorded clearly enough to judge.",
};

/** One question: closed, what was asked and how it went; open, why, and a better answer. */
function AnswerCard(props: {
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
          <AnswerMarkdown content={stronger} />
        </Part>
      ) : null}
      {pictures.length ? (
        <Part title={pictures.length > 1 ? "On screen" : "The picture"}>
          <CallPictures pictures={pictures} />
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
