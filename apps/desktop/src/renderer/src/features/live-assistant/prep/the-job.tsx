import {
  type LiveInterviewBrief,
  type LivePrepare,
  type LivePin,
  LIVE_INTERVIEWS,
} from "@nestor/contracts";
import { ArrowLeft, ArrowRight, RefreshCw } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Button } from "@renderer/components/ui/button";
import { Spinner } from "@renderer/components/ui/spinner";
import { formatDate, formatDateTime } from "@renderer/lib/format-date";
import { PinButton } from "../shared/pin-button";
import { JobFacts, SavedPosting } from "./job-posting";
import { OtherRoles } from "./other-roles";
import { AnswerMarkdown } from "../chat/answer-markdown";
import { AiAction } from "../shared/ai-action";
import { QuietButton } from "../shared/quiet-button";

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
      <SavedPosting facts={brief.facts} />
      {brief.error ? (
        <p role="alert" className="text-(length:--text-small) text-destructive">
          {brief.error}
        </p>
      ) : null}
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className="-ml-2 max-w-full justify-self-start px-2 [&>span]:min-w-0"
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

/** One thing the AI writes about the job: its text, or the button that asks for it. */
function BriefPart(props: {
  title: string;
  label: string;
  /** What the AI reads for it. */
  note: string;
  text: string | null | undefined;
  /** Stands there until it is written. */
  children?: ReactNode;
  pin: ReactNode;
  ready: boolean;
  pending: boolean;
  disabled: boolean;
  write: () => void;
}) {
  const { title, text, ready, pending, disabled, write } = props;
  return (
    <section className="grid min-w-0 content-start gap-2">
      <div className="min-h-6">
        <h3 className="mr-2 inline align-middle text-sm leading-5 font-semibold">
          {title}
        </h3>
        {/* After its last word, also when a long name takes two lines. */}
        <span className="inline-flex min-h-6 items-center gap-1 align-middle">
          {text && pending ? (
            <Spinner className="size-3.5" aria-label="Writing it again" />
          ) : text && ready ? (
            <QuietButton
              icon={RefreshCw}
              aria-label={props.label + " again"}
              hint={"Write it again. " + props.note}
              disabled={disabled}
              onClick={write}
            />
          ) : null}
          {props.pin}
        </span>
      </div>
      {text ? (
        <div className="max-w-[75ch] text-sm leading-6" aria-live="polite">
          <AnswerMarkdown content={text} />
        </div>
      ) : (
        <>
          {props.children}
          <AiAction
            label={props.label}
            again={props.label}
            note={props.note}
            ready={ready}
            disabled={disabled}
            pending={pending}
            done={false}
            onClick={write}
          />
        </>
      )}
    </section>
  );
}

function briefSnapshot(brief: LiveInterviewBrief): LivePin {
  const { facts, interview, summary } = brief;
  const detail = [
    LIVE_INTERVIEWS[interview],
    [facts.domain, facts.team, facts.location].filter(Boolean).join(" · "),
    facts.pay && "Advertised pay · " + facts.pay,
    facts.submittedAt && "Applied " + formatDate(facts.submittedAt),
    facts.skills.join(" · "),
    facts.source,
    !summary && facts.overview,
  ]
    .filter(Boolean)
    .join("\n");
  return {
    kind: "brief",
    title: facts.job.company + " · " + facts.job.title,
    detail,
    answer: summary,
  };
}

function companySnapshot(brief: LiveInterviewBrief): LivePin {
  const { facts, companySummary } = brief;
  const detail = [
    facts.domain,
    facts.team && "Team · " + facts.team,
    facts.location && "Role location · " + facts.location,
    facts.source,
    !companySummary && facts.overview,
  ];
  return {
    kind: "company",
    title: facts.job.company,
    detail: detail.filter(Boolean).join("\n"),
    answer: companySummary,
  };
}

function rolesSnapshot(brief: LiveInterviewBrief): LivePin {
  const { openings } = brief;
  const roles = openings?.roles.map((role) =>
    [
      role.title,
      role.location,
      role.pay || "Pay not listed",
      role.postedAt && formatDate(role.postedAt),
    ]
      .filter(Boolean)
      .join("\n"),
  );
  const source = [
    openings?.source,
    openings?.region,
    openings?.checkedAt && formatDateTime(openings.checkedAt),
    openings?.more && "Partial results",
  ]
    .filter(Boolean)
    .join(" · ");
  return {
    kind: "roles",
    answer: brief.comparison ?? undefined,
    title: brief.facts.job.company + " · Advertised roles",
    detail: [source, ...(roles ?? [])].join("\n\n"),
  };
}
