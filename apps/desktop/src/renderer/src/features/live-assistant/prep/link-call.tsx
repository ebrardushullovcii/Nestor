import type { LiveSession } from "@nestor/contracts";
import { Problem, useAttempt } from "../shell/attempt";
import { JobPicker } from "./job-picker";

/** The job a call belongs to, to set or change during it and afterwards. */
export function LinkCall(props: {
  session: LiveSession;
  /** Only a saved call needs it: the running one tells every window itself. */
  linked?: ((session: LiveSession) => void) | undefined;
}) {
  const { job, ...rest } = props.session;
  const { attempt, problem } = useAttempt();
  return (
    <>
      <JobPicker
        compact
        job={job ?? null}
        select={(next) =>
          void attempt(async () => {
            await window.nestor.liveAssistant.linkJob({
              sessionId: rest.id,
              jobId: next?.id ?? null,
            });
            props.linked?.(next ? { ...rest, job: next } : rest);
          })
        }
      />
      <Problem text={problem} />
    </>
  );
}
