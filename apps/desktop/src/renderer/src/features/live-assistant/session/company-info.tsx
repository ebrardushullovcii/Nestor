import type { LiveInterviewBrief, LivePrepare } from "@nestor/contracts";
import { OptionalAction } from "../settings/automation";
import { AssistantMarkdown } from "@renderer/components/assistant-markdown";

import { PinButton } from "../popup/pin-button";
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

export function CompanyPin({ brief }: { brief: LiveInterviewBrief }) {
  return (
    <PinButton
      label="Pin company overview"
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
          <AssistantMarkdown content={companySummary} />
        </div>
      ) : (
        <p className="text-foreground-soft">
          {facts.overview
            ? "From the posting · " + facts.overview
            : "No company description in the saved posting."}
        </p>
      )}
      <div>
        <OptionalAction
          name="autoCompany"
          ready={ready}
          pending={generating === "company"}
          result={!!companySummary}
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
