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
import { Textarea } from "@renderer/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@renderer/components/ui/select";
import { SettingsSection, ToggleSetting } from "../settings/setting-fields";
import { JobPicker } from "../prep/job-picker";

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
  return (
    <SettingsSection
      title="Call details"
      detail="Add context or link a job to tailor answers to the role."
    >
      <div className="grid gap-3 lg:gap-4">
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
        {!entry ? <CallType draft={draft} change={change} /> : null}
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
        <Field>
          <FieldLabel htmlFor="call-context">About this call</FieldLabel>
          <Textarea
            id="call-context"
            maxLength={4000}
            className="min-h-16 lg:min-h-24"
            value={context}
            onChange={(event) => change({ context: event.target.value })}
            placeholder="Who are you meeting and what will you discuss?"
          />
        </Field>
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
              : "Awaiting date",
            entry.place,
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
          className={compact ? "w-40 text-xs font-semibold" : "w-full"}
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
        Live answer context ·{" "}
        {[
          draft.posting && "Job posting",
          resume && "Résumé",
          draft.prep && "Prep chat",
          draft.summaries && "Past summaries",
        ]
          .filter(Boolean)
          .join(", ") || "No job details"}
      </summary>
      <p className="my-2 text-xs text-muted-foreground">
        Your AI provider receives the selected material with live questions for
        this call. Review keeps the role and company.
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
        hint="Last six exchanges"
        checked={draft.prep}
        onChange={(prep) => change({ prep })}
      />
      <ToggleSetting
        label="Previous interview summaries"
        hint="Last three saved summaries"
        checked={draft.summaries}
        onChange={(summaries) => change({ summaries })}
      />
    </details>
  );
}
