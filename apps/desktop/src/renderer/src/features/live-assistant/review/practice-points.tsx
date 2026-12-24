import type {
  LiveJobLink,
  LivePracticePoint,
  LiveSessionRecord,
} from "@nestor/contracts";
import { useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { Dialog } from "@renderer/components/ui/dialog";
import { Panel } from "@renderer/components/ui/panel";
import { PracticeRound } from "../prep/practice-round";
import { useSourceFacts } from "../prep/use-source-facts";
import { SECTION_TITLE } from "./written-section";

/** No longer once the job was deleted. */
function useHasPosting(job: LiveJobLink | undefined) {
  const facts = useSourceFacts(job?.id ?? null);
  return !!job && !!facts;
}

/** At most three things, each with a question to try it on right away. */
export function PracticePoints(props: {
  record: LiveSessionRecord;
  ready: boolean;
}) {
  const { session, review, sources } = props.record;
  const [chosen, choose] = useState<LivePracticePoint | null>(null);
  const has = useHasPosting(session.job);
  // Off in the call, off here too.
  const posting = has && sources?.posting !== false;
  if (!review?.practice.length && !review?.again) return null;
  const { job = null, interview = "general", context } = session;
  return (
    <section aria-label="What to practice" className="grid min-w-0 gap-3">
      <h2 className={SECTION_TITLE}>What to practice</h2>
      {review.practice.length ? (
        <Panel className="divide-y divide-(--border-subtle)">
          {review.practice.map((point) => (
            <Point
              key={point.title}
              point={point}
              ready={props.ready}
              practice={() => choose(point)}
            />
          ))}
        </Panel>
      ) : null}
      {review.again ? (
        <p className="max-w-[80ch] text-(length:--text-small) leading-5 text-foreground-soft">
          <span className="font-semibold">Also in earlier interviews:</span>{" "}
          {review.again}
        </p>
      ) : null}
      {chosen ? (
        <Dialog
          open
          size="md"
          title={chosen.title}
          onClose={() => choose(null)}
        >
          <PracticeRound
            first={chosen.question}
            draft={{ job, interview, context, posting, resume: false }}
          />
        </Dialog>
      ) : null}
    </section>
  );
}

function Point(props: {
  point: LivePracticePoint;
  ready: boolean;
  practice: () => void;
}) {
  const { title, why, question } = props.point;
  return (
    <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 px-5 py-4">
      <div className="grid max-w-[80ch] min-w-0 flex-[1_1_18rem] gap-1 text-sm leading-6">
        <h3 className="text-sm leading-6 font-semibold">{title}</h3>
        {why ? <p>{why}</p> : null}
        <p className="text-(length:--text-small) leading-5 text-foreground-soft">
          Try it with: “{question}”
        </p>
      </div>
      <Button
        size="sm"
        variant="soft"
        disabled={!props.ready}
        onClick={props.practice}
      >
        Practice this
      </Button>
    </div>
  );
}
