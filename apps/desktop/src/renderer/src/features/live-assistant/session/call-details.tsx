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
import { SettingsSection } from "../settings/setting-fields";
import { JobPicker } from "./job-picker";

export interface Draft {
  interview: LiveInterview;
  job: LiveJobLink | null;
  title: string;
  context: string;
  resume: boolean;
}
type DetailProps = {
  entry: LiveInterviewEntry | undefined;
  history: (job: LiveJobLink) => void;
  draft: Draft;
  change: (patch: Partial<Draft>) => void;
};
export function CallDetails({ draft, change, entry, history }: DetailProps) {
  const { job, title, context, resume } = draft;
  return (
    <SettingsSection
      title="Call details"
      detail="Add context or link a job to tailor answers to the role."
    >
      <div className="grid gap-3 lg:gap-4">
        <JobPicker
          job={job}
          select={(job) => change({ job, resume: false })}
          resume={resume}
          setResume={(resume) => change({ resume })}
        />
        {job ? (
          <JobActions
            job={job}
            entry={entry?.job.id === job.id ? entry : undefined}
            history={history}
          />
        ) : null}
        <Field>
          <FieldLabel htmlFor="interview-type">Call type</FieldLabel>
          <Select
            value={draft.interview}
            onValueChange={(interview: LiveInterview) => change({ interview })}
          >
            <SelectTrigger id="interview-type" className="w-full">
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
