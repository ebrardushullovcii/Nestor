import { BriefcaseBusiness } from "lucide-react";
import type { LiveJobLink } from "@nestor/contracts";
import { useEffect, useRef, useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { Item } from "@renderer/components/ui/item";
import { cva } from "class-variance-authority";
import { LoadingNote } from "../shell/loading-note";

const LOADING = "Loading jobs…";

/** A linked job: a framed card in setup, one quiet line in a review header. */
const linkedVariants = cva("", {
  variants: {
    compact: {
      true: "text-(length:--text-small)",
      false:
        "grid gap-2 rounded-(--radius-field) border border-(--surface-panel-border) p-3",
    },
  },
  defaultVariants: { compact: false },
});
const linkedLabelVariants = cva("flex items-center gap-2", {
  variants: {
    compact: {
      true: "text-muted-foreground",
      false: "justify-between text-sm font-medium",
    },
  },
  defaultVariants: { compact: false },
});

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
  compact?: boolean;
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
  return (
    <div className={linkedVariants({ compact: props.compact })}>
      <div className={linkedLabelVariants({ compact: props.compact })}>
        <span className="min-w-0 [overflow-wrap:anywhere]">
          {job.company} · {job.title}
        </span>
        <Button
          size="sm"
          variant="ghost"
          type="button"
          onClick={() => {
            select(null);
          }}
        >
          Unlink
        </Button>
      </div>
    </div>
  );
}
