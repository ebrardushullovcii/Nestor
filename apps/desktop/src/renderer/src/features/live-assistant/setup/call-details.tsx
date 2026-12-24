import {
  LIVE_INTERVIEWS,
  type LiveInterviewEntry,
  type LiveJobLink,
  type LiveInterview,
} from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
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
import { SettingsSection, ToggleSetting } from "../settings/setting-fields";
import { JobPicker } from "../prep/job-picker";
import { useHistory } from "../review/use-history";
import { CallNotes } from "./call-notes";

export interface Draft {
  interview: LiveInterview;
  job: LiveJobLink | null;
  title: string;
  context: string;
  resume: boolean;
  posting: boolean;
  prep: boolean;
  summaries: boolean;
}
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
          select={(job) =>
            change({
              job,
              resume: false,
              posting: true,
              prep: false,
              summaries: false,
            })
          }
        />
        {job ? <LiveContext draft={draft} change={change} /> : null}
        {job ? (
          <JobActions
            job={job}
            entry={entry?.job.id === job.id ? entry : undefined}
            history={history}
            historyVersion={historyVersion}
          />
        ) : null}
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
  if (!past && !entry) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {past ? (
        <Button size="sm" variant="outline" onClick={() => history(job)}>
          Past calls
        </Button>
      ) : null}
      {entry ? (
        <Button asChild size="sm" variant="outline">
          <Link to={"/job-finder/applications?jobId=" + job.id}>
            View application
          </Link>
        </Button>
      ) : null}
    </div>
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

function LiveContext({ draft, change }: Pick<DetailProps, "draft" | "change">) {
  const { resume } = draft;
  return (
    <details className="text-sm">
      <summary className="cursor-pointer font-medium">
        Used in live answers ·{" "}
        {[
          draft.posting && "Job posting",
          resume && "Résumé",
          draft.prep && "Prep chat",
          draft.summaries && "Past summaries",
        ]
          .filter(Boolean)
          .join(", ") || "No job details"}
      </summary>
      <p className="my-2 text-xs text-foreground-soft">
        Sent to your AI provider with each question in this call.
      </p>
      <ToggleSetting
        label="Job posting"
        checked={draft.posting}
        onChange={(posting) => change({ posting })}
      />
      <ToggleSetting
        label="What I sent them"
        hint="The résumé and form answers this employer received. Your base résumé when nothing was sent yet."
        checked={resume}
        onChange={(resume) => change({ resume })}
      />
      <ToggleSetting
        label="Prep chat"
        hint="The last six questions and answers."
        checked={draft.prep}
        onChange={(prep) => change({ prep })}
      />
      <ToggleSetting
        label="Earlier interview summaries"
        hint="The last three for this job."
        checked={draft.summaries}
        onChange={(summaries) => change({ summaries })}
      />
    </details>
  );
}
