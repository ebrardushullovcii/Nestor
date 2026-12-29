import {
  LIVE_INTERVIEWS,
  type LiveInterviewEntry,
  type LiveJobLink,
  type LiveInterview,
  type LiveSources,
  LIVE_CONTEXT_LIMIT,
  LiveSourcesFor,
  LiveSourcesSchema,
} from "@nestor/contracts";
import { FileText } from "lucide-react";
import { useState } from "react";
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
import { Button } from "@renderer/components/ui/button";
import { Textarea } from "@renderer/components/ui/textarea";
import { cn } from "@renderer/lib/cn";
import { TextLink } from "@renderer/components/ui/text-link";
import { SettingsSection } from "../shared/setting-fields";
import { JobPicker } from "../prep/job-picker";
import { useHistory } from "../review/use-history";

/** One call before it starts, with what its answers may use. */
export interface Draft extends LiveSources {
  interview: LiveInterview;
  job: LiveJobLink | null;
  title: string;
  context: string;
}
type DetailProps = {
  entry: LiveInterviewEntry | undefined;
  history: (job: LiveJobLink) => void;
  historyVersion: number;
  draft: Draft;
  change: (patch: Partial<Draft>) => void;
};
export function CallDetails(props: DetailProps) {
  const { draft, change, entry } = props;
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
        {job && !entry ? null : <DraftJob {...props} />}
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

const LINK = /^https?:\/\/\S+$/i;

/** One box for anything about the call. Prep and live answers both read it. */
function CallNotes(props: {
  value: string;
  change: (value: string) => void;
  /** Leave room to paste a posting when no job is linked. */
  main: boolean;
}) {
  const { value, change, main } = props;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const link = value.trim();
  async function read() {
    setBusy(true);
    setError("");
    try {
      change(await window.nestor.liveAssistant.readLink(link));
    } catch {
      setError("Couldn’t read that page. Paste its text instead.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Field>
      <FieldLabel htmlFor="call-context">About this call</FieldLabel>
      <Textarea
        id="call-context"
        maxLength={LIVE_CONTEXT_LIMIT}
        className={cn("max-h-96", main ? "min-h-48" : "min-h-24")}
        value={value}
        disabled={busy}
        onChange={(event) => {
          setError("");
          change(event.target.value);
        }}
        placeholder={
          main
            ? "Paste a job description or link, or describe the role and your experience."
            : "Who are you meeting, and what will you talk about?"
        }
      />
      {LINK.test(link) ? (
        <div className="flex flex-wrap items-center gap-2 text-xs text-foreground-soft">
          <Button
            type="button"
            size="sm"
            variant="soft"
            pending={busy}
            disabled={busy}
            onClick={() => void read()}
          >
            <FileText />
            Read this page
          </Button>
          The AI can’t open links, so Nestor puts the page’s text here.
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </Field>
  );
}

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
        ) : (
          <span className="text-foreground-soft">
            Optional · From Job Finder
          </span>
        )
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
