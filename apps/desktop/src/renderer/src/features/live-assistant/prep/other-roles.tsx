import type { LiveInterviewBrief, LivePrepare } from "@nestor/contracts";
import { Search } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { AiAction } from "../shell/ai-action";
import { AssistantMarkdown } from "@renderer/components/assistant-markdown";
import { formatDate, formatDateTime } from "@renderer/lib/format-date";
import { useState } from "react";
import { useLiveValue } from "../state/live-store";
import { PostingLink } from "./posting-link";

export function OtherRoles({
  brief,
  ready,
  run,
}: {
  brief: LiveInterviewBrief;
  ready: boolean;
  run: (input: LivePrepare) => void;
}) {
  const { facts, openings, searching, searchError, interview } = brief;
  const compares = useLiveValue(({ settings }) => settings.autoCompare);
  const [region, setRegion] = useState(openings?.region ?? "");
  const find = () =>
    run({ action: "openings", jobId: facts.job.id, interview, region });
  return (
    <div className="grid min-w-0 gap-2 text-sm">
      <p className="text-xs leading-5 text-foreground-soft">
        {facts.board
          ? "Looks on the employer’s public " + facts.board + " board."
          : "Looks through your saved jobs at this company."}{" "}
        Pay is what the listing says.{" "}
        {ready && compares
          ? "Then your AI compares them with this job."
          : "Finding them uses no AI."}
      </p>
      <form
        className="flex w-full max-w-[27rem] min-w-0 gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (!searching) find();
        }}
      >
        <Input
          aria-label="Location"
          size="toolbar"
          maxLength={120}
          placeholder="All locations"
          value={region}
          onChange={(e) => setRegion(e.target.value)}
        />
        <Button
          type="submit"
          size="sm"
          variant="outline"
          pending={!!searching}
          disabled={!!searching}
        >
          <Search />
          {openings ? "Search again" : "Find roles"}
        </Button>
      </form>
      <RoleComparison brief={brief} ready={ready} run={run} />
      {searchError ? <p role="alert">{searchError}</p> : null}
      <ListingResults openings={openings} />
    </div>
  );
}
function ListingResults({
  openings,
}: {
  openings: LiveInterviewBrief["openings"];
}) {
  return (
    <>
      {openings ? (
        <div aria-live="polite" className="grid gap-2">
          <p className="text-xs text-muted-foreground">
            {openings.source} · {openings.region || "All locations"} ·{" "}
            {formatDateTime(openings.checkedAt)}
            {openings.more ? " · Partial results" : ""}
          </p>
          {!openings.roles.length ? (
            <p>No other matches in these listings.</p>
          ) : null}
          {openings.roles.map((role, i) => (
            <div
              key={i}
              className="grid gap-1 border-t border-(--surface-panel-border) pt-2"
            >
              <PostingLink url={role.url} label={role.title} />
              <p className="text-xs text-muted-foreground">
                {role.location || "Location unspecified"}
                {role.postedAt ? " · " + formatDate(role.postedAt) : ""}
              </p>
              <p>{role.pay || "Pay not listed"}</p>
            </div>
          ))}
        </div>
      ) : null}
    </>
  );
}

function RoleComparison({
  brief,
  ready,
  run,
}: Parameters<typeof OtherRoles>[0]) {
  const { openings, searching, generating, facts, interview } = brief;
  // Nothing to compare yet: the button would only sit there disabled.
  if (!openings?.roles.length && !brief.comparison) return null;
  return (
    <>
      {brief.comparison ? (
        <div className="max-w-[75ch] text-sm leading-6">
          <AssistantMarkdown content={brief.comparison} />
        </div>
      ) : null}
      <AiAction
        label="Compare with this job"
        again="Compare again"
        note="Your AI reads the posting and the roles found."
        ready={ready}
        disabled={!!generating || !!searching || !openings?.roles.length}
        pending={generating === "compare"}
        done={!!brief.comparison}
        onClick={() =>
          run({ action: "compare", jobId: facts.job.id, interview })
        }
      />
      {brief.error ? <p role="alert">{brief.error}</p> : null}
    </>
  );
}
