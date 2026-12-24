import type { LiveJobFacts } from "@nestor/contracts";
import { formatDate } from "@renderer/lib/format-date";
import { PostingLink } from "./posting-link";

/** What the saved posting says, at a glance. A fact it doesn't have isn't named. */
export function JobFacts({ facts }: { facts: LiveJobFacts }) {
  const rows = [
    ["Pay", facts.pay || "Not in the posting"],
    ["Where", facts.location],
    ["Team", facts.team],
    ["Website", facts.domain],
    ["Applied", facts.submittedAt && formatDate(facts.submittedAt)],
  ].filter(([, value]) => value);
  const skills = facts.skills.join(", ");
  return (
    <dl className="flex flex-wrap gap-x-8 gap-y-3 text-(length:--text-small) leading-5">
      {rows.map(([name, value]) => (
        <div key={name} className="min-w-0">
          <dt className="text-xs text-foreground-soft">{name}</dt>
          <dd className="font-medium [overflow-wrap:anywhere]">{value}</dd>
        </div>
      ))}
      <div className="min-w-0">
        <dt className="text-xs text-foreground-soft">Posting</dt>
        <dd className="font-medium [overflow-wrap:anywhere]">
          <PostingLink
            url={facts.url}
            label={facts.source || (facts.url ? "Open it" : "Saved in Nestor")}
          />
        </dd>
      </div>
      {skills ? (
        <div className="basis-full">
          <dt className="text-xs text-foreground-soft">Skills</dt>
          <dd className="font-medium">{skills}</dd>
        </div>
      ) : null}
    </dl>
  );
}
