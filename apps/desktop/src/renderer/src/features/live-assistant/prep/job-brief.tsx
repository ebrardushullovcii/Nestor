import { type LiveInterviewBrief, type LivePrepare } from "@nestor/contracts";
import { JobSummary } from "./job-summary";
import { OtherRoles } from "./other-roles";
import { CompanyInfo, CompanyPin } from "./company-info";
import { useState, type ReactNode } from "react";
import type { JobSection } from "./job-sections";
import {
  PinButton,
  briefSnapshot,
  rolesSnapshot,
} from "../conversation/pin-button";
import { PrepQuestions } from "./prep-questions";
import { SettingsSection } from "../settings/setting-fields";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import { cn } from "@renderer/lib/cn";
import { CALL_TAB, briefSlots } from "../shell/call-styles";

type BriefProps = {
  brief: LiveInterviewBrief;
  ready: boolean;
  context: string;
  hasNotes?: boolean;
  full?: boolean;
  browse?: boolean;
  panel?: JobSection;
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
          : "grid content-start gap-4 p-4 min-[53rem]:auto-cols-fr min-[53rem]:grid-flow-col min-[53rem]:content-stretch",
      )}
    >
      {props.children}
    </div>
  );
}

const FAILED = "Couldn’t update the brief. Try again.";
type Run = (input: LivePrepare) => void;
type Tab = "prep" | "role" | "sent" | "company" | "roles";
const TABS: { value: Tab; label: string }[] = [
  { value: "prep", label: "Prep chat" },
  { value: "role", label: "Job brief" },
  { value: "sent", label: "What you sent" },
  { value: "company", label: "Company" },
  { value: "roles", label: "Other roles" },
];
export function InterviewBrief({
  brief,
  ready,
  panel,
  context,
  hasNotes = !!context.trim(),
  browse,
  full,
  tools,
  sent,
}: BriefProps) {
  const [tab, setSection] = useState<Tab>("prep");
  const [error, setError] = useState(false);
  const run: Run = (request) => {
    setError(false);
    void window.nestor.liveAssistant
      .prepare(browse ? { ...request, browse: true } : request)
      .catch(() => setError(true));
  };
  const linked = !!brief.facts.job.id;
  if (!linked)
    return (
      <SettingsSection fill title="Prep chat">
        {error ? <p role="alert">{FAILED}</p> : null}
        <PrepQuestions
          context={context}
          hasNotes={hasNotes}
          brief={brief}
          ready={ready}
          run={run}
          tools={tools}
        />
      </SettingsSection>
    );
  const layout = panel ? "panel" : full ? "workspace" : "inline";
  return (
    <section
      aria-label="Interview brief"
      className={briefSlots.section({ layout })}
      data-brief-layout={layout}
    >
      {!panel ? (
        <SegmentedControl
          label="Interview details"
          variant="tabs"
          className={briefSlots.tabs({ layout })}
          segmentClassName={CALL_TAB}
          value={tab}
          onValueChange={setSection}
          options={TABS}
        />
      ) : null}
      {error ? <p role="alert">{FAILED}</p> : null}
      <div className={briefSlots.body({ layout })}>
        <BriefBody
          brief={brief}
          ready={ready}
          context={context}
          section={panel ?? tab}
          run={run}
          tools={tools}
          sent={sent}
          full={!!full}
        />
      </div>
    </section>
  );
}

function BriefBody(props: {
  brief: LiveInterviewBrief;
  ready: boolean;
  context: string;
  section: Tab;
  run: Run;
  tools: ReactNode;
  sent: ReactNode;
  full: boolean;
}) {
  const { brief, ready, context, section, run } = props;
  return (
    <>
      {section !== "prep" && section !== "sent" ? (
        <BriefTitle brief={brief} section={section} full={props.full} />
      ) : null}
      {section === "sent" ? props.sent : null}
      <div hidden={section !== "role"}>
        <div className="grid min-w-0 gap-3">
          <JobSummary brief={brief} ready={ready} context={context} run={run} />
        </div>
      </div>
      <div hidden={section !== "prep"} className="flex min-h-0 flex-1 flex-col">
        <PrepQuestions
          context={context}
          brief={brief}
          ready={ready}
          run={run}
          hasNotes={false}
          tools={props.tools}
        />
      </div>
      <div hidden={section !== "company"}>
        <CompanyInfo brief={brief} ready={ready} run={run} />
      </div>
      <div hidden={section !== "roles"}>
        <OtherRoles ready={ready} brief={brief} run={run} />
      </div>
    </>
  );
}

/** Under the tabs, which already name the page: whose job it is, and the pin. */
function BriefTitle({
  brief,
  section,
  full,
}: {
  brief: LiveInterviewBrief;
  section: JobSection;
  full: boolean;
}) {
  const { company } = brief.facts.job;
  return (
    <div className="mb-2 flex min-h-6 shrink-0 items-center gap-2">
      <h2 className="min-w-0 [overflow-wrap:anywhere] text-sm leading-5 font-semibold">
        {section === "roles" ? "Other roles at " + company : company}
      </h2>
      {section === "role" ? (
        <PinButton
          label="Pin job brief"
          worded={full}
          snapshot={() => briefSnapshot(brief)}
        />
      ) : section === "company" ? (
        <CompanyPin brief={brief} worded={full} />
      ) : brief.openings?.roles.length ? (
        <PinButton
          label="Pin other roles"
          worded={full}
          snapshot={() => rolesSnapshot(brief)}
        />
      ) : null}
    </div>
  );
}
