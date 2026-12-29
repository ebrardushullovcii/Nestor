import type { LiveJobLink } from "@nestor/contracts";
import { BriefcaseBusiness } from "lucide-react";
import { Popover } from "radix-ui";
import {
  useRef,
  useState,
  type ReactNode,
  type RefObject,
  useEffect,
} from "react";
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

const MORE = "more";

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
    : "No recent applications. Search Job Finder by role or company, or skip this step.";
}

function JobRow(props: {
  job: LiveJobLink;
  linked: boolean;
  select: (job: LiveJobLink) => void;
}) {
  const { job, linked } = props;
  return (
    <CommandItem
      value={String(job.id)}
      disabled={linked}
      onSelect={() => props.select(job)}
    >
      <span className="grid min-w-0 flex-1 text-(length:--text-small) leading-5">
        <span className="truncate font-medium" title={job.company}>
          {job.company}
        </span>
        <span className="truncate text-foreground-soft" title={job.title}>
          {job.title}
        </span>
      </span>
      {linked ? <span className="text-xs">Linked</span> : null}
    </CommandItem>
  );
}

function JobResults(props: {
  current: LiveJobLink | null;
  select: (job: LiveJobLink) => void;
}) {
  const jobs = useJobSearch();
  const note = resultNote(jobs);
  const rows = jobs.found?.rows ?? [];
  const values = rows.flatMap(({ id }) =>
    id === props.current?.id ? [] : String(id),
  );
  if (jobs.more) values.push(MORE);
  // Enter takes the first result until the arrows move; new ones start over.
  const [active, activate] = useState("");
  return (
    <Command
      value={values.includes(active) ? active : (values[0] ?? "")}
      onValueChange={activate}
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
            {rows.map((job) => (
              <JobRow
                key={job.id}
                job={job}
                linked={job.id === props.current?.id}
                select={props.select}
              />
            ))}
            {jobs.more ? (
              <CommandItem
                value={MORE}
                className="text-(length:--text-small) text-foreground-soft"
                onSelect={() => {
                  activate(values.at(-2) ?? "");
                  jobs.more?.();
                }}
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
  button: RefObject<HTMLButtonElement | null>;
  job: LiveJobLink | null;
  select: (job: LiveJobLink) => void;
}) {
  const [open, show] = useState(false);
  const { button, job } = props;
  return (
    <Popover.Root open={open} onOpenChange={show}>
      <Popover.Trigger asChild>
        {job ? (
          <Button ref={button} type="button" size="xs" variant="soft">
            Change
          </Button>
        ) : (
          <Button ref={button} type="button" size="xs" variant="soft">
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
  /** More about the linked job, after its line. */
  actions?: ReactNode;
  job: LiveJobLink | null;
  /** The company stands in the title above. */
  titled?: boolean | undefined;
  select: (job: LiveJobLink | null) => void;
}) {
  const { job, actions } = props;
  // The same button before and after, so the keyboard stays on it.
  const button = useRef<HTMLButtonElement>(null);
  function select(next: LiveJobLink | null) {
    props.select(next);
    // A new call gets another page with the job, or without it.
    requestAnimationFrame(() => {
      if (!button.current) document.querySelector("main")?.focus();
    });
  }
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-(length:--text-small) leading-5">
      {job ? (
        <p className="min-w-0 text-(length:--text-small) [overflow-wrap:anywhere] text-foreground-soft">
          {props.titled ? null : (
            <>
              <span className="font-medium text-foreground">{job.company}</span>
              {" · "}
            </>
          )}
          {job.title}
        </p>
      ) : null}
      <div className="flex shrink-0 items-center gap-1.5">
        <PickJob button={button} job={job} select={select} />
        {job ? (
          <Button
            type="button"
            size="xs"
            variant="soft"
            onClick={() => {
              button.current?.focus();
              select(null);
            }}
          >
            Unlink job
          </Button>
        ) : null}
      </div>
      {actions}
    </div>
  );
}

/** Applications stand first, so a later page can hold them once more. */
function withMore(shown: LiveJobLink[], rows: LiveJobLink[]) {
  const ids = new Set(shown.map(({ id }) => id));
  return [...shown, ...rows.filter(({ id }) => !ids.has(id))];
}

/** Recent applications first; with words, every job that matches them. */
function useJobSearch() {
  const [{ text, cursor }, ask] = useState<{ text: string; cursor?: string }>({
    text: "",
  });
  const [found, setFound] = useState<{
    text: string;
    rows: LiveJobLink[];
    next: string | null;
  }>();
  const [busy, setBusy] = useState(true);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    setBusy(true);
    setFailed(false);
    const load = async () => {
      try {
        const { rows, nextCursor } =
          await window.nestor.liveAssistant.searchJobs({ text, cursor });
        if (!current) return;
        setFound((old) => ({
          text,
          rows: cursor ? withMore(old?.rows ?? [], rows) : rows,
          next: nextCursor,
        }));
      } catch {
        if (current) setFailed(true);
      } finally {
        if (current) setBusy(false);
      }
    };
    const timer = setTimeout(() => void load(), text ? 180 : 0);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [text, cursor]);
  const next = found?.next;
  return {
    text,
    /** The last ones found stay until the new ones are there. */
    found,
    busy,
    failed,
    search: (words: string) => ask({ text: words }),
    more: next ? () => ask({ text, cursor: next }) : undefined,
  };
}
