import type {
  LiveAnswerLabel,
  LiveReviewedAnswer,
  LiveSessionRecord,
} from "@nestor/contracts";
import { Sparkles } from "lucide-react";
import { useMemo, useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { Panel } from "@renderer/components/ui/panel";
import { AnswerCard } from "./answer-card";
import { AnswerLabel, countLabels } from "./answer-label";
import { picturesOf } from "./call-questions";
import { WrittenSection } from "./written-section";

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
