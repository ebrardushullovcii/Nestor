import {
  LIVE_INTERVIEWS,
  type LiveInterviewBrief,
  type LiveJobFacts,
  type LivePrepare,
} from "@nestor/contracts";
import { PostingLink } from "./posting-link";
import { OtherRoles } from "./other-roles";
import { CompanyInfo, CompanyPin } from "./company-info";
import { useState } from "react";
import { PinButton, briefSnapshot, rolesSnapshot } from "../popup/pin-button";
import { PrepQuestions } from "./prep-questions";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";

type BriefProps = {
  brief: LiveInterviewBrief;
  ready: boolean;
  context: string;
  panel?: "role" | "company" | "roles";
};
type Run = (input: LivePrepare) => void;
function JobFacts({ facts }: { facts: LiveJobFacts }) {
  return (
    <div className="grid gap-1 text-sm">
      <p className="text-foreground-soft">
        {[facts.domain, facts.team, facts.location].filter(Boolean).join(" · ")}
      </p>
      <p className="font-medium">
        {facts.pay
          ? "Advertised pay · " + facts.pay
          : "No pay listed in saved details"}
      </p>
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

export function InterviewBrief({ brief, ready, panel, context }: BriefProps) {
  const [tab, setSection] = useState<"role" | "company" | "roles">("role");
  const [error, setError] = useState(false);
  const run: Run = (request) => {
    setError(false);
    void window.nestor.liveAssistant
      .prepare(request)
      .catch(() => setError(true));
  };
  const { job } = brief.facts;
  const section = panel ?? tab;
  return (
    <section
      aria-label="Interview brief"
      className="grid min-w-0 content-start gap-3 [overflow-wrap:anywhere]"
    >
      <div>
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs font-medium text-primary">
            {LIVE_INTERVIEWS[brief.interview]}
          </p>
          {section === "role" ? (
            <PinButton
              label="Pin job brief"
              snapshot={() => briefSnapshot(brief)}
            />
          ) : section === "company" ? (
            <CompanyPin brief={brief} />
          ) : brief.openings?.roles.length ? (
            <PinButton
              label="Pin other roles"
              snapshot={() => rolesSnapshot(brief)}
            />
          ) : null}
        </div>
        <h2 className="text-base font-semibold">
          {job.company} · {job.title}
        </h2>
      </div>
      {!panel ? (
        <SegmentedControl
          label="Interview details"
          className="w-fit"
          value={section}
          onValueChange={setSection}
          options={[
            { value: "role", label: "Job brief" },
            { value: "company", label: "Company" },
            { value: "roles", label: "Other roles" },
          ]}
        />
      ) : null}
      {error ? <p role="alert">Couldn’t update the brief. Try again.</p> : null}
      <div hidden={section !== "role"}>
        <div className="grid min-w-0 gap-3">
          <JobFacts facts={brief.facts} />
          <PrepQuestions
            context={context}
            brief={brief}
            ready={ready}
            run={run}
          />
        </div>
      </div>
      <div hidden={section !== "company"}>
        <CompanyInfo brief={brief} ready={ready} run={run} />
      </div>
      <div hidden={section !== "roles"}>
        <OtherRoles brief={brief} run={run} />
      </div>
    </section>
  );
}
