import type { LiveInterviewBrief, LivePrepare } from "@nestor/contracts";
import { useState, type ReactNode } from "react";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import { cn } from "@renderer/lib/cn";
import { SettingsSection } from "../shared/setting-fields";
import { CALL_TAB, CALL_TABS } from "../shared/call-tabs";
import { PrepQuestions, type PrepQuestionsProps } from "./prep-questions";
import { TheJob } from "./the-job";

/** The brief's section and what is under its tabs: they fill the page. */
const BRIEF =
  "flex min-h-74 min-w-0 flex-[1_1_0] flex-col [overflow-wrap:anywhere]";

const BRIEF_BODY =
  "flex min-h-0 flex-[1_1_0] flex-col overflow-y-auto pt-3 pr-[calc(0.5rem-var(--lane,0px))] pb-4 pl-4";

type BriefProps = Omit<PrepQuestionsProps, "run" | "hasNotes" | "tools"> & {
  hasNotes?: boolean;
  browse?: boolean;
  /** More ways to prepare, beside the chat's suggestions. */
  tools?: ReactNode;
  /** What the employer received. Only the main window can read it. */
  sent?: ReactNode;
};
/** Holds the brief: a linked job's own page, or cards side by side. */
export function PrepArea(props: { linked: boolean; children: ReactNode }) {
  return (
    <div
      className={cn(
        "min-h-0 flex-1",
        props.linked
          ? "flex flex-col"
          : "grid content-start gap-4 p-4 pr-[calc(1rem-var(--lane,0px))] min-[53rem]:auto-cols-fr min-[53rem]:grid-flow-col min-[53rem]:content-stretch",
      )}
    >
      {props.children}
    </div>
  );
}

/** Asks for one piece of prep, and says when that didn't work. */
function useBrief(browse: boolean | undefined) {
  const [failed, setFailed] = useState(false);
  const run = (request: LivePrepare) => {
    setFailed(false);
    void window.nestor.liveAssistant
      .prepare(browse ? { ...request, browse: true } : request)
      .catch(() => setFailed(true));
  };
  const problem = failed ? (
    <p role="alert" className="text-(length:--text-small) text-destructive">
      Couldn’t update the brief. Try again.
    </p>
  ) : null;
  return { run, problem };
}

/** The job's page beside a running call, in the main window and the popup. */
export function JobPanel(props: {
  brief: LiveInterviewBrief;
  context: string;
  ready: boolean;
}) {
  const { run, problem } = useBrief(false);
  return (
    <section
      aria-label="The job"
      className="grid min-w-0 content-start gap-3 [overflow-wrap:anywhere]"
    >
      {problem}
      <h2 className="text-sm leading-5 font-semibold">
        {props.brief.facts.job.title}
      </h2>
      <TheJob {...props} run={run} />
    </section>
  );
}

type Tab = "prep" | "job" | "sent";
const TABS: { value: Tab; label: string }[] = [
  { value: "prep", label: "Prep chat" },
  { value: "job", label: "The job" },
  { value: "sent", label: "What you sent" },
];
export function InterviewBrief(props: BriefProps) {
  const { brief, ready, context, browse, sent } = props;
  const [tab, select] = useState<Tab>("prep");
  const { run, problem } = useBrief(browse);
  const chat = (hasNotes: boolean) => (
    <PrepQuestions
      context={context}
      hasNotes={hasNotes}
      brief={brief}
      ready={ready}
      run={run}
      tools={props.tools}
      uses={props.uses}
      sources={props.sources ?? props.brief.sources}
    />
  );
  if (!brief.facts.job.id)
    return (
      <SettingsSection fill title="Prep chat">
        {problem}
        {chat(props.hasNotes ?? !!context.trim())}
      </SettingsSection>
    );
  return (
    <section aria-label="Interview brief" className={BRIEF}>
      <SegmentedControl
        label="Interview details"
        variant="tabs"
        className={CALL_TABS}
        segmentClassName={CALL_TAB}
        value={tab}
        onValueChange={select}
        options={TABS}
      />
      <div className={BRIEF_BODY}>
        {problem}
        {tab === "sent" ? sent : null}
        <div hidden={tab !== "job"}>
          <TheJob brief={brief} ready={ready} context={context} run={run} />
        </div>
        <div hidden={tab !== "prep"} className="flex min-h-0 flex-1 flex-col">
          {chat(false)}
        </div>
      </div>
    </section>
  );
}
