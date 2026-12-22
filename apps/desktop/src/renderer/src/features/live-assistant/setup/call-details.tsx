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
import { meetingPlace } from "../schedule/meeting-place";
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
  draft: Draft;
  change: (patch: Partial<Draft>) => void;
};
export function CallDetails({ draft, change, entry, history }: DetailProps) {
  const { job, title, context } = draft;
  const notes = (
    <CallNotes
      main={!job}
      value={context}
      change={(value) => change({ context: value })}
    />
  );
  return (
    <SettingsSection
      title="Call details"
      detail={
        job
          ? null
          : "Add notes or link a job for tailored answers. Both are optional."
      }
    >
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
}: {
  entry: LiveInterviewEntry | undefined;
  job: LiveJobLink;
  history: (job: LiveJobLink) => void;
}) {
  return (
    <div className="grid min-w-0 gap-1 text-sm">
      {entry ? (
        <p className="select-text [overflow-wrap:anywhere]">
          {[
            entry.dueAt
              ? new Date(entry.dueAt).toLocaleString(undefined, {
                  dateStyle: "medium",
                  timeStyle: "short",
                })
              : "No date yet",
            meetingPlace(entry.place)?.label,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" onClick={() => history(job)}>
          Past calls
        </Button>
        {entry ? (
          <Button asChild size="sm" variant="ghost">
            <Link to={"/job-finder/applications?jobId=" + job.id}>
              View application
            </Link>
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export function CallType({
  compact,
  draft,
  change,
}: Pick<DetailProps, "draft" | "change"> & { compact?: boolean }) {
  return (
    <Field className={compact ? "flex h-auto items-center gap-2" : ""}>
      <FieldLabel htmlFor="interview-type">Call type</FieldLabel>
      <Select
        value={draft.interview}
        onValueChange={(interview: LiveInterview) => change({ interview })}
      >
        <SelectTrigger
          id="interview-type"
          size={compact ? "toolbar" : "default"}
          className={
            compact
              ? "w-fit text-(length:--text-small) font-semibold"
              : "w-full"
          }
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
    </Field>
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
