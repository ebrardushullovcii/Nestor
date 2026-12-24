import {
  LIVE_INTERVIEWS,
  type LiveInterviewEntry,
  type LiveJobLink,
  type LiveInterview,
  type LiveSources,
} from "@nestor/contracts";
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
import { CallNotes } from "./call-notes";
import { DraftJob } from "./draft-job";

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
export type DetailProps = {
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
