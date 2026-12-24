import type { LiveInterviewBrief, LivePrepare } from "@nestor/contracts";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { Disclosure } from "@renderer/components/ui/disclosure";
import {
  PinButton,
  briefSnapshot,
  companySnapshot,
  rolesSnapshot,
} from "../conversation/pin-button";
import { BriefPart } from "./brief-part";
import { JobFacts } from "./job-facts";
import { OtherRoles } from "./other-roles";

interface JobProps {
  brief: LiveInterviewBrief;
  context: string;
  ready: boolean;
  run: (input: LivePrepare) => void;
}

/** The role and the company on one page, and the employer's other roles behind a link. */
export function TheJob(props: JobProps) {
  const { brief } = props;
  const { company } = brief.facts.job;
  const [others, show] = useState(false);
  if (others)
    return (
      <div className="grid min-w-0 content-start gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Button
            type="button"
            size="xs"
            variant="soft"
            onClick={() => show(false)}
          >
            <ArrowLeft />
            Back to the job
          </Button>
          <h2 className="min-w-0 text-sm leading-5 font-semibold [overflow-wrap:anywhere]">
            Other roles at {company}
          </h2>
          {brief.openings?.roles.length ? (
            <PinButton
              label="Pin other roles"
              snapshot={() => rolesSnapshot(brief)}
            />
          ) : null}
        </div>
        <OtherRoles brief={brief} ready={props.ready} run={props.run} />
      </div>
    );
  return (
    <div className="@container grid min-w-0 content-start gap-5">
      <JobFacts facts={brief.facts} />
      <div className="grid min-w-0 gap-x-8 gap-y-5 border-t border-(--border-subtle) pt-4 @min-[44rem]:grid-cols-2">
        <RolePart {...props} />
        <CompanyPart {...props} />
      </div>
      {brief.error ? (
        <p role="alert" className="text-(length:--text-small) text-destructive">
          {brief.error}
        </p>
      ) : null}
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className="-ml-3 max-w-full justify-self-start [&>span]:min-w-0"
        onClick={() => show(true)}
      >
        <span className="truncate" title={"Other roles at " + company}>
          Other roles at {company}
        </span>
        <ArrowRight />
      </Button>
    </div>
  );
}

function RolePart({ brief, context, ready, run }: JobProps) {
  const { facts, summary, generating, interview } = brief;
  return (
    <div className="grid min-w-0 content-start gap-3">
      <BriefPart
        title="The role"
        label="Summarize the job"
        note="Your AI reads the posting and your notes for this call."
        text={summary}
        ready={ready}
        disabled={!!generating}
        pending={generating === "summarize" || (!!brief.digesting && !summary)}
        pin={
          <PinButton
            label="Pin job brief"
            snapshot={() => briefSnapshot(brief)}
          />
        }
        write={() =>
          run({ jobId: facts.job.id, interview, action: "summarize", context })
        }
      >
        {facts.overview ? (
          <p className="max-w-[75ch] text-sm leading-6">{facts.overview}</p>
        ) : null}
      </BriefPart>
      {summary && facts.overview ? (
        <Disclosure className="-ml-2" summary="From the posting">
          <p className="max-w-[75ch] px-2 text-sm leading-6 text-foreground-soft">
            {facts.overview}
          </p>
        </Disclosure>
      ) : null}
    </div>
  );
}

function CompanyPart({ brief, ready, run }: JobProps) {
  const { facts, companySummary, generating, interview } = brief;
  return (
    <BriefPart
      title={facts.job.company}
      label="Summarize the company"
      note="Your AI reads the posting and the other roles found."
      text={companySummary}
      ready={ready}
      disabled={!!generating}
      pending={
        generating === "company" || (!!brief.digesting && !companySummary)
      }
      pin={
        <PinButton
          label="Pin company overview"
          snapshot={() => companySnapshot(brief)}
        />
      }
      write={() => run({ action: "company", jobId: facts.job.id, interview })}
    />
  );
}
