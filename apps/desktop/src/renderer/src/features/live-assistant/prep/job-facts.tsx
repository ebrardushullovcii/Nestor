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
    ["Skills", facts.skills.join(", ")],
  ].filter(([, value]) => value);
  return (
    <dl className="grid grid-cols-[repeat(auto-fit,minmax(11rem,1fr))] gap-x-6 gap-y-3 text-(length:--text-small) leading-5">
      {rows.map(([name, value]) => (
        <div
          key={name}
          className={name === "Skills" ? "col-span-full" : undefined}
        >
          <dt className="text-xs text-foreground-soft">{name}</dt>
          <dd className="font-medium">{value}</dd>
        </div>
      ))}
      <div className="col-span-full">
        <PostingLink
          url={facts.url}
          label={
            facts.url
              ? "Open the posting" + (facts.source ? " on " + facts.source : "")
              : facts.source || "Saved posting"
          }
        />
      </div>
    </dl>
  );
}
