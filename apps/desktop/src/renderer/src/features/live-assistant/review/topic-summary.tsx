import type { LiveSessionRecord } from "@nestor/contracts";
import { Sparkles } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { Panel } from "@renderer/components/ui/panel";
import { cn } from "@renderer/lib/utils";
import { AnswerMarkdown } from "../chat/answer-markdown";
import { summaryTopics, type SummaryTopic } from "./split-summary";
import { WrittenSection } from "./written-section";

/** What was talked about, topic by topic: the names in the margin, to find one at a glance. */
export function TopicSummary(props: {
  record: LiveSessionRecord;
  ready: boolean;
}) {
  const { session, summary } = props.record;
  const topics = summaryTopics(summary?.text ?? "");
  return (
    <WrittenSection
      title="Summary"
      state={summary}
      written={topics.length > 0}
      writing="Writing the summary…"
      redo="Write again"
      ready={props.ready}
      write={() => window.nestor.liveAssistant.summarize(session.id)}
      before={(write) => (
        <Panel className="grid justify-items-start gap-3 px-5 py-4">
          <p className="max-w-[70ch] text-sm leading-6 text-foreground-soft">
            {props.record.lines.length
              ? "What was discussed, topic by topic, and what comes next. Your AI provider reads the whole call."
              : "There’s no transcript. Your AI can summarize your private questions and notes."}
          </p>
          <Button size="sm" onClick={write}>
            <Sparkles /> Write summary
          </Button>
        </Panel>
      )}
    >
      <Panel className="divide-y divide-(--border-subtle) px-5">
        {topics.map((topic, index) => (
          <Topic key={index} topic={topic} />
        ))}
      </Panel>
    </WrittenSection>
  );
}

function Topic({ topic: { title, body } }: { topic: SummaryTopic }) {
  return (
    <section
      className={cn(
        "grid gap-x-6 gap-y-1 py-4",
        title &&
          "@min-[34rem]/main:grid-cols-[8.5rem_minmax(0,1fr)] @min-[60rem]/main:grid-cols-[12rem_minmax(0,1fr)]",
      )}
    >
      {title ? (
        <h3 className="text-sm leading-6 font-semibold text-primary">
          {title}
        </h3>
      ) : null}
      <div className="max-w-[80ch] min-w-0 text-sm leading-6 [&_p]:leading-6">
        <AnswerMarkdown content={body} />
      </div>
    </section>
  );
}
