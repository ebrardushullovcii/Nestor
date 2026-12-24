import type { LiveInterviewBrief, LivePrepare } from "@nestor/contracts";
import { AiAction } from "../shell/ai-action";
import { AssistantMarkdown } from "@renderer/components/assistant-markdown";

import { PinButton } from "../conversation/pin-button";
import { PostingLink } from "./posting-link";

function companyDetails({ facts }: LiveInterviewBrief) {
  return [
    facts.domain,
    facts.team && "Team · " + facts.team,
    facts.location && "Role location · " + facts.location,
  ]
    .filter(Boolean)
    .join("\n");
}

export function CompanyPin({
  brief,
  worded,
}: {
  brief: LiveInterviewBrief;
  worded: boolean;
}) {
  return (
    <PinButton
      label="Pin company overview"
      worded={worded}
      snapshot={() => ({
        kind: "company",
        title: brief.facts.job.company,
        detail: [
          companyDetails(brief),
          brief.facts.source,
          !brief.companySummary && brief.facts.overview,
        ]
          .filter(Boolean)
          .join("\n"),
        answer: brief.companySummary,
      })}
    />
  );
}

export function CompanyInfo({
  brief,
  ready,
  run,
}: {
  brief: LiveInterviewBrief;
  ready: boolean;
  run: (input: LivePrepare) => void;
}) {
  const { facts, companySummary, interview, generating, error } = brief;
  const digestingNow = !!brief.digesting && !companySummary;
  return (
    <section className="grid min-w-0 gap-3 text-sm">
      <div className="grid gap-1">
        <p className="whitespace-pre-line leading-6">{companyDetails(brief)}</p>
        <p className="text-xs text-muted-foreground">
          <PostingLink
            url={facts.url}
            label={facts.source || "Saved posting"}
          />
        </p>
      </div>
      {companySummary ? (
        <div className="grid gap-1" aria-live="polite">
          <strong>Company overview</strong>
          <div className="max-w-[75ch] text-sm leading-6">
            <AssistantMarkdown content={companySummary} />
          </div>
        </div>
      ) : (
        <p className="text-foreground-soft">
          {facts.overview
            ? "From the posting · " + facts.overview
            : "No company description in the saved posting."}
        </p>
      )}
      <div>
        <AiAction
          label="Summarize the company"
          again="Summarize again"
          note="Your AI reads the posting and the listings found."
          ready={ready}
          pending={generating === "company" || digestingNow}
          done={!!companySummary}
          disabled={!!generating}
          onClick={() =>
            run({ action: "company", jobId: facts.job.id, interview })
          }
        />
        {error ? (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        ) : null}
      </div>
    </section>
  );
}
