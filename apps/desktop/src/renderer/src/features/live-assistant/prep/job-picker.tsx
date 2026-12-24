import type { LiveJobLink } from "@nestor/contracts";
import { BriefcaseBusiness } from "lucide-react";
import { Popover } from "radix-ui";
import { useState, type ReactNode } from "react";
import { Button } from "@renderer/components/ui/button";
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@renderer/components/ui/command";
import { POPOVER_SURFACE_CLASS } from "@renderer/components/ui/popover";
import { cn } from "@renderer/lib/utils";
import { useJobSearch } from "./use-job-search";

/** What stands under the search while there is nothing to pick. */
function resultNote({
  busy,
  failed,
  found,
  text,
}: ReturnType<typeof useJobSearch>) {
  if (failed) return "Couldn’t load your jobs. You can still start a call.";
  if (found?.rows.length) return null;
  if (busy) return "Loading jobs…";
  return text
    ? "No job matches that."
    : "No applications yet. Search all jobs by role or company.";
}

function JobResults(props: {
  current: LiveJobLink | null;
  select: (job: LiveJobLink) => void;
}) {
  const jobs = useJobSearch();
  const note = resultNote(jobs);
  return (
    <Command
      shouldFilter={false}
      loop
      className="[&_[data-slot=command-input-wrapper]]:h-10"
    >
      <CommandInput
        aria-label="Search your jobs"
        placeholder="Search by role or company"
        maxLength={200}
        className="text-(length:--text-small)"
        value={jobs.text}
        onValueChange={jobs.search}
      />
      <CommandList className="p-0">
        {note ? (
          <p
            role="status"
            className="px-3 py-3 text-(length:--text-small) text-muted-foreground"
          >
            {note}
          </p>
        ) : (
          <CommandGroup
            heading={jobs.found?.text ? "Matching jobs" : "Recent applications"}
          >
            {jobs.found?.rows.map((job) => (
              <CommandItem
                key={job.id}
                value={String(job.id)}
                disabled={job.id === props.current?.id}
                onSelect={() => props.select(job)}
              >
                <span className="grid min-w-0 flex-1 text-(length:--text-small) leading-5">
                  <span className="truncate font-medium" title={job.company}>
                    {job.company}
                  </span>
                  <span
                    className="truncate text-foreground-soft"
                    title={job.title}
                  >
                    {job.title}
                  </span>
                </span>
                {job.id === props.current?.id ? (
                  <span className="text-xs">Linked</span>
                ) : null}
              </CommandItem>
            ))}
            {jobs.more ? (
              <CommandItem
                value="more"
                className="text-(length:--text-small) text-foreground-soft"
                onSelect={jobs.more}
              >
                More jobs
              </CommandItem>
            ) : null}
          </CommandGroup>
        )}
      </CommandList>
    </Command>
  );
}

/** A button, and the jobs to pick from right under it. */
function PickJob(props: {
  job: LiveJobLink | null;
  select: (job: LiveJobLink) => void;
}) {
  const [open, show] = useState(false);
  const { job } = props;
  return (
    <Popover.Root open={open} onOpenChange={show}>
      <Popover.Trigger asChild>
        {job ? (
          <Button type="button" size="xs" variant="ghost">
            Change
          </Button>
        ) : (
          <Button
            type="button"
            size="sm"
            variant="soft"
            className="justify-self-start"
          >
            <BriefcaseBusiness />
            Link a job
          </Button>
        )}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          aria-label="Link a job"
          align="start"
          sideOffset={4}
          collisionPadding={8}
          className={cn(
            POPOVER_SURFACE_CLASS,
            "static flex max-h-[min(22rem,var(--radix-popover-content-available-height))] w-80 max-w-[calc(100vw-1rem)] flex-col overflow-hidden",
          )}
        >
          <JobResults
            current={job}
            select={(next) => {
              props.select(next);
              show(false);
            }}
          />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** Links a call to a job, or names the linked one with what to do about it. */
export function JobPicker(props: {
  /** More about the linked job, under its line. */
  actions?: ReactNode;
  job: LiveJobLink | null;
  select: (job: LiveJobLink | null) => void;
}) {
  const { job, select, actions } = props;
  if (!job) return <PickJob job={null} select={select} />;
  return (
    <div className="grid min-w-0 gap-1 text-(length:--text-small) leading-5">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <p className="min-w-0 [overflow-wrap:anywhere] text-foreground-soft">
          <span className="font-medium text-foreground">{job.company}</span> ·{" "}
          {job.title}
        </p>
        <div className="flex shrink-0 items-center">
          <PickJob job={job} select={select} />
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={() => select(null)}
          >
            Remove
          </Button>
        </div>
      </div>
      {actions ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          {actions}
        </div>
      ) : null}
    </div>
  );
}
