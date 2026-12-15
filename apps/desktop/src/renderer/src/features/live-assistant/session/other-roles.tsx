import type { LiveInterviewBrief, LivePrepare } from "@nestor/contracts";
import { Input } from "@renderer/components/ui/input";
import { Button } from "@renderer/components/ui/button";
import { useState } from "react";
import { PostingLink } from "./posting-link";

export function OtherRoles({
  brief,
  run,
}: {
  brief: LiveInterviewBrief;
  run: (input: LivePrepare) => void;
}) {
  const { facts, openings, searching, searchError, interview } = brief;
  const [region, setRegion] = useState(openings?.region ?? "");
  return (
    <div className="grid min-w-0 gap-2 text-sm">
      <p className="text-xs leading-5 text-foreground-soft">
        {facts.board
          ? "Check the employer’s public " + facts.board + " board."
          : "No supported public board linked. Search saved jobs at this company."}{" "}
        Filter by a listed location. Figures show advertised pay only.
      </p>
      <form
        className="flex min-w-0 items-center gap-2"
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
        <Button size="sm" variant="outline" pending={!!searching}>
          Find roles
        </Button>
      </form>
      {searchError ? <p role="alert">{searchError}</p> : null}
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
    </div>
  );
}
