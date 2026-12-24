import type {
  LiveInterviewBrief,
  LiveJobFacts,
  LivePrepare,
} from "@nestor/contracts";
import { AssistantMarkdown } from "@renderer/components/assistant-markdown";
import { formatDate } from "@renderer/lib/format-date";
import { AiAction } from "../shell/ai-action";
import { PostingLink } from "./posting-link";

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
          ? "Applied " + formatDate(facts.submittedAt) + " · "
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

/** The saved facts of the job, and the summary the AI can write of them. */
export function JobSummary({
  brief,
  context,
  ready,
  run,
}: {
  brief: LiveInterviewBrief;
  context: string;
  ready: boolean;
  run: (input: LivePrepare) => void;
}) {
  const { job } = brief.facts;
  const digestingNow = !!brief.digesting && !brief.summary;
  return (
    <>
      <JobFacts facts={brief.facts} />
      {brief.summary ? (
        <div className="max-w-[75ch] text-sm leading-6">
          <AssistantMarkdown content={brief.summary} />
        </div>
      ) : null}
      <AiAction
        label="Summarize the job"
        again="Summarize again"
        note="Your AI reads the posting and your notes for this call."
        ready={ready}
        disabled={!!brief.generating}
        pending={brief.generating === "summarize" || digestingNow}
        done={!!brief.summary}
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
