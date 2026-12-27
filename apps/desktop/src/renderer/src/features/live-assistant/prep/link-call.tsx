import type { LiveJobLink, LiveSession } from "@nestor/contracts";
import { LiveInterviewKey } from "@nestor/contracts";
import { nearRound } from "../schedule/round-entries";
import { Problem, useAttempt } from "../shared/attempt";
import { JobPicker } from "./job-picker";

/** The scheduled round of this job the call was, going by when it started. */
async function roundOf(session: LiveSession, job: LiveJobLink) {
  const rounds = await window.nestor.liveAssistant
    .listInterviews()
    // It only names the round; the link works without it.
    .catch(() => []);
  const round = nearRound(
    rounds.filter((entry) => entry.job.id === job.id),
    Date.parse(session.startedAt),
  );
  return round ? { roundKey: LiveInterviewKey(round) } : {};
}

/** The job a call belongs to, to set or change during it and afterwards. */
export function LinkCall(props: {
  session: LiveSession;
  titled?: boolean;
  /** Only a saved call needs it: the running one tells every window itself. */
  linked?: ((session: LiveSession) => void) | undefined;
}) {
  const { session, linked } = props;
  const { attempt, problem } = useAttempt();
  const link = async (job: LiveJobLink | null) => {
    const round = job ? await roundOf(session, job) : {};
    await window.nestor.liveAssistant.linkJob({
      sessionId: session.id,
      jobId: job?.id ?? null,
      ...round,
    });
    const next = { ...session };
    delete next.job;
    delete next.roundKey;
    linked?.(job ? { ...next, job, ...round } : next);
  };
  return (
    <>
      <JobPicker
        job={session.job ?? null}
        titled={props.titled}
        select={(job) => void attempt(() => link(job))}
      />
      <Problem text={problem} />
    </>
  );
}
