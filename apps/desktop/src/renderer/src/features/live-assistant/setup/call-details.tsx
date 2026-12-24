import {
  LIVE_INTERVIEWS,
  type LiveInterviewEntry,
  LiveSourceDefaults,
  type LiveJobLink,
  type LiveInterview,
  type LiveSources,
} from "@nestor/contracts";
import { TextLink } from "@renderer/components/ui/text-link";
import { Link } from "react-router-dom";
import { Field, FieldLabel } from "@renderer/components/ui/field";
import { Input } from "@renderer/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@renderer/components/ui/select";
import { SettingsSection } from "../settings/setting-fields";
import { JobPicker } from "../prep/job-picker";
import { useHistory } from "../review/use-history";
import { CallNotes } from "./call-notes";

/** One call before it starts, with what its answers may use. */
export interface Draft extends LiveSources {
  interview: LiveInterview;
  job: LiveJobLink | null;
  title: string;
  context: string;
}
export const sourcesOf = ({
  posting,
  resume,
  prep,
  examples,
  summaries,
}: LiveSources): LiveSources => ({
  posting,
  resume,
  prep,
  examples,
  summaries,
});
type DetailProps = {
  entry: LiveInterviewEntry | undefined;
  history: (job: LiveJobLink) => void;
  historyVersion: number;
  draft: Draft;
  change: (patch: Partial<Draft>) => void;
};
export function CallDetails(props: DetailProps) {
  const { draft, change, entry, history, historyVersion } = props;
  const { job, title, context } = draft;
  const notes = (
    <CallNotes
      main={!job}
      value={context}
      change={(value) => change({ context: value })}
    />
  );
  return (
    <SettingsSection title="Call details">
      <div className="grid gap-4">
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
          select={(job) =>
            change({
              job,
              ...LiveSourceDefaults(!!job),
              examples: draft.examples,
            })
          }
        />
        <Field>
          <FieldLabel htmlFor="call-name">Call name</FieldLabel>
          <Input
            id="call-name"
            maxLength={200}
            placeholder={
              job
                ? `${job.company} — ${job.title}`
                : "e.g. Design interview at Acme"
            }
            value={title}
            onChange={(event) => change({ title: event.target.value })}
          />
        </Field>
        {notes}
      </div>
    </SettingsSection>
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

export function CallType({
  draft,
  change,
}: Pick<DetailProps, "draft" | "change">) {
  return (
    <Select
      value={draft.interview}
      onValueChange={(interview: LiveInterview) => change({ interview })}
    >
      <SelectTrigger
        aria-label="Call type"
        title="Call type"
        size="toolbar"
        className="w-fit text-(length:--text-small) font-semibold"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent position="popper">
        {Object.entries(LIVE_INTERVIEWS).map(([value, label]) => (
          <SelectItem key={value} value={value}>
            {label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
