import { BriefcaseBusiness } from "lucide-react";
import type { LiveJobLink } from "@nestor/contracts";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { Item } from "@renderer/components/ui/item";
import { TextLink } from "@renderer/components/ui/text-link";
import { LoadingNote } from "../shell/loading-note";

const LOADING = "Loading jobs…";

function useJobSearch() {
  const [text, setText] = useState("");
  const [rows, setRows] = useState<LiveJobLink[]>([]);
  const [cursor, setCursor] = useState<string>();
  const [next, setNext] = useState<string | null>(null);
  const [status, setStatus] = useState<string>(LOADING);
  useEffect(() => {
    let current = true;
    setStatus(LOADING);
    async function load() {
      try {
        const page = await window.nestor.liveAssistant.searchJobs({
          text,
          cursor,
        });
        if (!current) return;
        setRows((old) => (cursor ? [...old, ...page.rows] : page.rows));
        setNext(page.nextCursor);
        setStatus(
          page.rows.length
            ? ""
            : text
              ? "No matching jobs."
              : "No recent applications. Search all jobs by role or company.",
        );
      } catch {
        if (current)
          setStatus("Couldn’t load jobs. You can still start a call.");
      }
    }
    const timer = setTimeout(() => void load(), text ? 180 : 0);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [text, cursor]);
  function change(value: string) {
    setText(value);
    setCursor(undefined);
    setRows([]);
    setNext(null);
  }
  return { text, change, status, rows, next, setCursor };
}
function JobResults(props: { select: (job: LiveJobLink) => void }) {
  const { text, change, status, rows, next, setCursor } = useJobSearch();
  return (
    <div className="grid gap-2">
      <Input
        autoFocus
        aria-label="Search Job Finder"
        placeholder="Search by role or company"
        maxLength={200}
        value={text}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
          event.preventDefault();
          if (!status && rows.length === 1 && rows[0]) props.select(rows[0]);
        }}
        onChange={(event) => change(event.target.value)}
      />
      {status === LOADING ? (
        <LoadingNote className="text-(length:--text-small) text-muted-foreground">
          {status}
        </LoadingNote>
      ) : (
        <span className="text-(length:--text-small) text-muted-foreground">
          {status || (text ? "Matching jobs" : "Recent applications")}
        </span>
      )}
      <div className="grid min-w-0 max-h-44 overflow-y-auto">
        {rows.map((job) => (
          <Item asChild size="sm" key={job.id}>
            <button
              className="text-left whitespace-normal [overflow-wrap:anywhere]"
              type="button"
              onClick={() => props.select(job)}
            >
              {job.company} · {job.title}
            </button>
          </Item>
        ))}
        {next ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={!!status}
            onClick={() => setCursor(next)}
          >
            More jobs
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export function JobPicker(props: {
  /** One quiet line, in a header. */
  compact?: boolean;
  /** More to do with a linked job, before "Unlink". */
  actions?: ReactNode;
  job: LiveJobLink | null;
  select: (job: LiveJobLink | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const { job, select } = props;
  const trigger = useRef<HTMLButtonElement>(null);
  if (!job)
    return (
      <div
        className="grid min-w-0 gap-2"
        onKeyDown={(event) => {
          if (open && event.key === "Escape") {
            event.stopPropagation();
            setOpen(false);
            trigger.current?.focus();
          }
        }}
      >
        <Button
          ref={trigger}
          type="button"
          size="sm"
          variant="outline"
          className="justify-self-start"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <BriefcaseBusiness />
          {open ? "Cancel" : "Link a Job Finder job"}
        </Button>
        {open ? (
          <JobResults
            select={(value) => {
              select(value);
              setOpen(false);
            }}
          />
        ) : null}
      </div>
    );
  const name = (
    <span className="min-w-0 [overflow-wrap:anywhere]">
      {job.company} · {job.title}
    </span>
  );
  const unlink = () => select(null);
  if (props.compact)
    return (
      <p className="flex min-w-0 flex-wrap items-center gap-x-2 text-(length:--text-small) text-muted-foreground">
        {name}
        <TextLink onClick={unlink}>Unlink</TextLink>
      </p>
    );
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-(--border-subtle) pb-3 text-sm font-medium">
      {name}
      {/* Their words end where the fields below do. */}
      <div className="-mr-3 ml-auto flex flex-wrap items-center">
        {props.actions}
        <Button size="sm" variant="ghost" type="button" onClick={unlink}>
          Unlink
        </Button>
      </div>
    </div>
  );
}
