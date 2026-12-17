import type { LiveInterviewBrief, LivePrepare } from "@nestor/contracts";
import { Input } from "@renderer/components/ui/input";
import { OptionalAction } from "../settings/automation";
import { useLiveValue } from "../state/live-store";
import { AssistantMarkdown } from "@renderer/components/assistant-markdown";
import { useState } from "react";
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
  const [region, setRegion] = useState(openings?.region ?? "");

  const auto = useLiveValue((view) => view.settings.autoCompare);
  const find = () =>
    run({ action: "openings", jobId: facts.job.id, interview, region });
  return (
    <div className="grid min-w-0 gap-2 text-sm">
      <p className="text-xs leading-5 text-foreground-soft">
        {facts.board
          ? "Check the employer’s public " + facts.board + " board."
          : "No supported public board linked. Search saved jobs at this company."}{" "}
        Filter by a listed location. Figures show advertised pay only.
      </p>
      <form
        className="grid w-full max-w-[27rem] min-w-0 gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (!searching)
            run({ action: "openings", jobId: facts.job.id, interview, region });
        }}
      >
        <Input
          aria-label="Region"
          maxLength={120}
          placeholder="All locations"
          value={region}
          onChange={(e) => setRegion(e.target.value)}
        />
        <OptionalAction
          name="autoRoles"
          pending={!!searching}
          result={!!openings}
          onClick={find}
          hint={
            auto
              ? "Listing search is free. Automatic comparison is on and may use AI credits."
              : undefined
          }
        />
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
            {new Date(openings.checkedAt).toLocaleTimeString()}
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
                {role.postedAt
                  ? " · " + new Date(role.postedAt).toLocaleDateString()
                  : ""}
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
  const hasListings = !!openings?.roles.length;
  return (
    <>
      {brief.comparison ? (
        <AssistantMarkdown content={brief.comparison} />
      ) : null}
      <OptionalAction
        name="autoCompare"
        ready={ready}
        disabled={!!generating || !!searching || !hasListings}
        pending={generating === "compare"}
        result={!!brief.comparison}
        onClick={() =>
          run({ action: "compare", jobId: facts.job.id, interview })
        }
        hint={
          !hasListings
            ? "Find roles first. AI comparison may use credits."
            : undefined
        }
      />
      {brief.error ? <p role="alert">{brief.error}</p> : null}
    </>
  );
}
