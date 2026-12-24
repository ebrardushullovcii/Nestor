import {
  LiveSourcesFor,
  LiveSourcesSchema,
  type LiveInterviewEntry,
  type LiveJobLink,
} from "@nestor/contracts";
import { Link } from "react-router-dom";
import { TextLink } from "@renderer/components/ui/text-link";
import { JobPicker } from "../prep/job-picker";
import { useHistory } from "../review/use-history";
import type { DetailProps } from "./call-details";

/** The job the coming call is about, to link, change or remove. */
export function DraftJob(props: DetailProps) {
  const { draft, change, entry, history, historyVersion } = props;
  const { job } = draft;
  return (
    <JobPicker
      job={job}
      actions={
        job ? (
          <JobActions
            job={job}
            entry={entry?.job.id === job.id ? entry : undefined}
            history={history}
            historyVersion={historyVersion}
          />
        ) : null
      }
      select={(next) =>
        change({
          job: next,
          ...LiveSourcesFor(LiveSourcesSchema.parse(draft), {
            before: !!job,
            now: !!next,
          }),
        })
      }
    />
  );
}

function JobActions({
  entry,
  job,
  history,
  historyVersion,
}: {
  entry: LiveInterviewEntry | undefined;
  job: LiveJobLink;
  history: (job: LiveJobLink) => void;
  historyVersion: number;
}) {
  const past = useHistory({ job, historyVersion }, "").sessions?.length;
  return (
    <>
      {past ? (
        <TextLink onClick={() => history(job)}>Past calls</TextLink>
      ) : null}
      {entry ? (
        <TextLink asChild>
          <Link to={"/job-finder/applications?jobId=" + job.id}>
            View application
          </Link>
        </TextLink>
      ) : null}
    </>
  );
}
