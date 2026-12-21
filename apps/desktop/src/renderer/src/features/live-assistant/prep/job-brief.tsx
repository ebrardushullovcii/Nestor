import {
  type LiveInterviewBrief,
  type LiveJobFacts,
  type LivePrepare,
} from "@nestor/contracts";
import { BriefcaseBusiness, Building2, Layers } from "lucide-react";
import { OptionalAction } from "../settings/automation";
import { AssistantMarkdown } from "@renderer/components/assistant-markdown";
import { PostingLink } from "./posting-link";
import { OtherRoles } from "./other-roles";
import { CompanyInfo, CompanyPin } from "./company-info";
import { useState } from "react";
import { PinButton, briefSnapshot, rolesSnapshot } from "../popup/pin-button";
import { PrepQuestions } from "./prep-questions";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import { SentApplication } from "./sent-application";
import { CALL_TAB, briefSlots } from "../shell/call-styles";

type BriefProps = {
  brief: LiveInterviewBrief;
  ready: boolean;
  context: string;
  full?: boolean;
  browse?: boolean;
  panel?: "role" | "company" | "roles";
};
type Run = (input: LivePrepare) => void;
type Tab = "prep" | "role" | "sent" | "company" | "roles";
const TABS: { value: Tab; label: string }[] = [
  { value: "prep", label: "Prep chat" },
  { value: "role", label: "Job brief" },
  { value: "sent", label: "What you sent" },
  { value: "company", label: "Company" },
  { value: "roles", label: "Other roles" },
];
function JobFacts({ facts }: { facts: LiveJobFacts }) {
  return (
    <div className="grid gap-3 text-(length:--text-small) leading-5">
      <div>
        <p className="text-xs font-medium text-foreground-soft">Role</p>
        <p className="font-medium">
          {[facts.job.title, facts.location].filter(Boolean).join(" · ")}
        </p>
        <p className="text-muted-foreground">
          {[facts.team, facts.domain].filter(Boolean).join(" · ")}
        </p>
      </div>
      <div>
        <p className="text-xs font-medium text-foreground-soft">
          Advertised pay
        </p>
        <p className="font-medium">
          {facts.pay || "No pay listed in saved details"}
        </p>
      </div>
      <p className="text-xs text-muted-foreground">
        {facts.submittedAt
          ? "Applied " +
            new Date(facts.submittedAt).toLocaleDateString() +
            " · "
          : null}
        <PostingLink url={facts.url} label={facts.source || "Saved posting"} />
      </p>
      {facts.skills.length ? (
        <p className="mt-1">{facts.skills.join(" · ")}</p>
      ) : null}
      {facts.overview ? (
        <details className="mt-1 text-foreground-soft">
          <summary className="cursor-pointer font-medium">
            Posting excerpt
          </summary>
          {facts.overview}
        </details>
      ) : null}
    </div>
  );
}

export function InterviewBrief({
  brief,
  ready,
  panel,
  context,
  browse,
  full,
}: BriefProps) {
  const [tab, setSection] = useState<Tab>("prep");
  const [error, setError] = useState(false);
  const run: Run = (request) => {
    setError(false);
    void window.nestor.liveAssistant
      .prepare(
        browse && request.action !== "clear"
          ? { ...request, browse: true }
          : request,
      )
      .catch(() => setError(true));
  };
  const section = panel ?? tab;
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
      {error ? <p role="alert">Couldn’t update the brief. Try again.</p> : null}
      <div className={briefSlots.body({ layout })}>
        {section !== "prep" && section !== "sent" ? (
          <BriefTitle brief={brief} section={section} />
        ) : null}
        {section === "sent" ? (
          <SentApplication jobId={brief.facts.job.id} />
        ) : null}
        <div hidden={section !== "role"}>
          <div className="grid min-w-0 gap-3">
            <JobSummary
              brief={brief}
              ready={ready}
              context={context}
              run={run}
            />
          </div>
        </div>
        <div
          hidden={section !== "prep"}
          className="flex min-h-0 flex-1 flex-col"
        >
          <PrepQuestions
            context={context}
            brief={brief}
            ready={ready}
            run={run}
          />
        </div>
        <div hidden={section !== "company"}>
          <CompanyInfo brief={brief} ready={ready} run={run} />
        </div>
        <div hidden={section !== "roles"}>
          <OtherRoles ready={ready} brief={brief} run={run} />
        </div>
      </div>
    </section>
  );
}

function BriefTitle({
  brief,
  section,
}: {
  brief: LiveInterviewBrief;
  section: NonNullable<BriefProps["panel"]>;
}) {
  const Icon =
    section === "role"
      ? BriefcaseBusiness
      : section === "company"
        ? Building2
        : Layers;
  return (
    <div className="mb-4 flex shrink-0 items-center justify-between gap-2 border-b border-(--border-subtle) pb-3">
      <h2 className="flex items-center gap-2 text-base font-semibold">
        <Icon className="size-4 shrink-0 text-foreground-soft" />
        {section === "role"
          ? "Job brief"
          : section === "company"
            ? brief.facts.job.company
            : "Other roles"}
      </h2>
      {section === "role" ? (
        <PinButton
          label="Pin job brief"
          snapshot={() => briefSnapshot(brief)}
        />
      ) : section === "company" ? (
        <CompanyPin brief={brief} />
      ) : section === "roles" && brief.openings?.roles.length ? (
        <PinButton
          label="Pin other roles"
          snapshot={() => rolesSnapshot(brief)}
        />
      ) : null}
    </div>
  );
}

function JobSummary({ brief, context, ready, run }: BriefProps & { run: Run }) {
  const { job } = brief.facts;
  return (
    <>
      <JobFacts facts={brief.facts} />
      {brief.summary ? <AssistantMarkdown content={brief.summary} /> : null}
      <OptionalAction
        name="autoBrief"
        ready={ready}
        disabled={!!brief.generating}
        pending={brief.generating === "summarize"}
        result={!!brief.summary}
        onClick={() =>
          run({
            jobId: job.id,
            interview: brief.interview,
            action: "summarize",
            context,
          })
        }
      />
      {brief.error ? <p role="alert">{brief.error}</p> : null}
    </>
  );
}
