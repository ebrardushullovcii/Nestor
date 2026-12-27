import type { LiveJobFacts, LivePosting } from "@nestor/contracts";
import { useEffect, useState } from "react";
import { ExternalLink } from "lucide-react";
import { Disclosure } from "@renderer/components/ui/disclosure";
import { cleanDescription } from "@renderer/lib/job-description";
import { formatDate } from "@renderer/lib/format-date";
import { TextLink } from "@renderer/components/ui/text-link";

type Loaded = { jobId: number; posting: LivePosting | null; failed?: true };

function usePosting(jobId: number) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  useEffect(() => {
    let current = true;
    window.nestor.liveAssistant
      .jobPosting(jobId)
      .then((posting) => current && setLoaded({ jobId, posting }))
      .catch(
        () => current && setLoaded({ jobId, posting: null, failed: true }),
      );
    return () => {
      current = false;
    };
  }, [jobId]);
  return loaded?.jobId === jobId ? loaded : null;
}

function Points({ title, items }: { title: string; items: string[] }) {
  if (!items.length) return null;
  return (
    <section className="grid gap-1.5">
      <h3 className="text-sm leading-5 font-semibold">{title}</h3>
      <ul className="grid max-w-[75ch] list-disc gap-1 pl-5 text-sm leading-6 [overflow-wrap:anywhere]">
        {items.map((item, index) => (
          <li key={index}>{item}</li>
        ))}
      </ul>
    </section>
  );
}

function WholePosting(props: { facts: LiveJobFacts; text: string }) {
  const { job, location } = props.facts;
  const paragraphs = cleanDescription(props.text, {
    title: job.title,
    company: job.company,
    location: location ?? "",
  });
  if (!paragraphs.length) return null;
  return (
    <Disclosure className="-ml-2" summary="Read the whole posting">
      <div className="grid max-w-[75ch] gap-3 px-2 text-sm leading-6 [overflow-wrap:anywhere]">
        <p className="text-(length:--text-small) leading-5 text-foreground-soft">
          Nestor’s copy. It stays here if the employer takes the posting down.
        </p>
        {paragraphs.map((paragraph, index) => (
          <p key={index} className="whitespace-pre-wrap">
            {paragraph}
          </p>
        ))}
      </div>
    </Disclosure>
  );
}

/** What the employer asked for, in their words, from Job Finder's saved copy. */
export function SavedPosting({ facts }: { facts: LiveJobFacts }) {
  const loaded = usePosting(facts.job.id);
  if (loaded?.failed)
    return (
      <p role="alert" className="text-(length:--text-small)">
        Couldn’t read the saved posting. Open the tab again.
      </p>
    );
  const posting = loaded?.posting;
  if (!posting) return null;
  const { asks, extras, duties, text } = posting;
  if (!text && !asks.length && !extras.length && !duties.length) return null;
  return (
    <div className="grid min-w-0 gap-4 border-t border-(--border-subtle) pt-4">
      <Points title="What they ask for" items={asks} />
      <Points title="Nice to have" items={extras} />
      <Points title="What you’d do" items={duties} />
      <WholePosting facts={facts} text={text} />
    </div>
  );
}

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

export function PostingLink({
  url,
  label,
}: {
  url: string | null;
  label: string;
}) {
  const [failed, setFailed] = useState(false);
  if (!url) return <span>{label}</span>;
  return (
    <TextLink
      className="text-left no-underline"
      onClick={() => {
        setFailed(false);
        void window.nestor.liveAssistant
          .openPosting(url)
          .catch(() => setFailed(true));
      }}
    >
      <span className="underline decoration-from-font underline-offset-4">
        {failed ? "Couldn’t open listing. Retry" : label}
      </span>
      <ExternalLink className="ml-1 inline size-3 align-baseline" />
    </TextLink>
  );
}
