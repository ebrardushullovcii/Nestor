import { BriefcaseBusiness } from "lucide-react";
import type { LiveJobLink } from "@nestor/contracts";
import { useEffect, useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { ToggleSetting } from "../settings/setting-fields";

function useJobSearch() {
  const [text, setText] = useState("");
  const [rows, setRows] = useState<LiveJobLink[]>([]);
  const [cursor, setCursor] = useState<string>();
  const [next, setNext] = useState<string | null>(null);
  const [status, setStatus] = useState("Loading jobs…");
  useEffect(() => {
    let current = true;
    setStatus("Loading jobs…");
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
              : "No applications yet. Search for a job above.",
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
        aria-label="Search Job Finder"
        placeholder="Search by role or company"
        maxLength={200}
        value={text}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.preventDefault();
        }}
        onChange={(event) => change(event.target.value)}
      />
      <span className="text-xs text-muted-foreground">
        {status || (text ? "Matching jobs" : "Recent applications")}
      </span>
      <div className="grid max-h-44 overflow-y-auto">
        {rows.map((job) => (
          <button
            type="button"
            className="rounded-(--radius-button) px-2 py-1.5 text-left text-sm hover:bg-accent focus-ring"
            key={job.id}
            onClick={() => props.select(job)}
          >
            {job.company} · {job.title}
          </button>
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
  job: LiveJobLink | null;
  select: (job: LiveJobLink | null) => void;
  resume?: boolean;
  setResume?: (value: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const { job, select } = props;
  if (!job)
    return (
      <div className="grid gap-2">
        <Button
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
    <div className="grid gap-2 rounded-(--radius-field) border border-(--surface-panel-border) p-3">
      <div className="flex items-center justify-between gap-2 text-sm font-medium">
        {job.company} · {job.title}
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
      {props.setResume ? (
        <>
          <p className="text-xs text-muted-foreground">
            Your AI provider receives this posting with live questions. History
            keeps the role and company.
          </p>
          <ToggleSetting
            label="Include my base résumé in live answers"
            checked={!!props.resume}
            onChange={props.setResume}
          />
        </>
      ) : null}
    </div>
  );
}
