import type { JobCoverLetter, JobRow } from "@nestor/contracts";
import { Download, Mail, PenLine, RefreshCw, Sparkles } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { Button } from "@renderer/components/ui/button";
import { Textarea } from "@renderer/components/ui/textarea";
import { useToast } from "@renderer/components/ui/toast";
import { cn } from "@renderer/lib/cn";
import { CopyButton } from "@renderer/features/job-finder/components/copy-button";
import { formatDateTime } from "@renderer/features/job-finder/lib/format-date";

import { aiAccessFailureCause } from "../applications/ai-access-wait";
import { buildCoverLetterPdfBytes } from "../applications/sent-review";

type LetterJob = Pick<JobRow, "id" | "title" | "company">;
type LetterBridge = Pick<
  Window["nestor"]["jobFinder"],
  "getJobCoverLetter" | "saveJobCoverLetter" | "draftJobCoverLetter"
>;

const WRITE_FAILED = "Job Finder couldn’t write the letter right now. Try again.";
const SAVE_FAILED = "The letter wasn’t saved. Try again.";

/** The calls this section needs, when the bridge has them. */
function letterBridge(): LetterBridge | null {
  // Partial: screens and tests may expose only some of the bridge.
  const bridge: Partial<LetterBridge> | undefined = window.nestor?.jobFinder;
  return typeof bridge?.getJobCoverLetter === "function" &&
    typeof bridge.saveJobCoverLetter === "function" &&
    typeof bridge.draftJobCoverLetter === "function"
    ? (bridge as LetterBridge)
    : null;
}

/** Whether this build's bridge can read, write and save a job's letter. */
export function coverLetterAvailable(): boolean {
  return letterBridge() !== null;
}

/** "acorn-cover-letter.pdf": what the file is and who it is for. */
export function jobCoverLetterFileName(job: LetterJob): string {
  const slug = job.company
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
  return `${slug || "job"}-cover-letter.pdf`;
}

/**
 * The job's cover letter, before Apply: read it, have Job Finder write it,
 * write or edit it, copy it or download it. What is saved here is the letter
 * Apply puts on the form for this job when the application asks for one.
 * It opens in the resume pane's place from the Cover letter toggle beside
 * Resume, Edit and Changes; closed, it still reads the saved letter so the
 * toggle can say one is there.
 */
export function ShortlistedCoverLetter(props: {
  job: LetterJob | null;
  open: boolean;
  /** Whether a letter is saved for `jobId`, as each read or save settles. */
  onSavedChange?: (jobId: number, saved: boolean) => void;
}) {
  const bridge = letterBridge();
  if (!props.job || !bridge) return null;
  // One instance per job: switching jobs drops the last job's letter, edit
  // and any answer still on its way, so nothing lands on the wrong job.
  return (
    <JobLetter
      bridge={bridge}
      job={props.job}
      key={props.job.id}
      onSavedChange={props.onSavedChange}
      open={props.open}
    />
  );
}

/**
 * The pane's Cover letter toggle: pressed while the letter is open, with a
 * dot (and "saved" for a screen reader) when this job has a saved letter.
 */
export function CoverLetterToggle(props: {
  open: boolean;
  saved: boolean;
  onToggle: () => void;
}) {
  return (
    <Button
      aria-pressed={props.open}
      className={cn(props.open && "bg-(--surface-fill-chip) text-foreground")}
      data-cover-letter-saved={props.saved ? "true" : "false"}
      data-cover-letter-toggle
      onClick={props.onToggle}
      size="toolbar"
      title={
        props.open
          ? "Back to the resume"
          : props.saved
            ? "Read or edit the cover letter saved for this job"
            : "Write a cover letter for this job"
      }
      type="button"
      variant="ghost"
    >
      <Mail aria-hidden />
      Cover letter
      {props.saved ? (
        <>
          <span
            aria-hidden="true"
            className="size-1.5 shrink-0 rounded-full bg-primary-fill"
            data-cover-letter-dot
          />
          <span className="sr-only">, saved</span>
        </>
      ) : null}
    </Button>
  );
}

function JobLetter(props: {
  bridge: LetterBridge;
  job: LetterJob;
  open: boolean;
  onSavedChange?: ((jobId: number, saved: boolean) => void) | undefined;
}) {
  const { bridge, job, onSavedChange } = props;
  const { showToast } = useToast();
  const [loaded, setLoaded] = useState<{ letter: JobCoverLetter | null }>();
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState<"drafting" | "saving" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    let current = true;
    void bridge.getJobCoverLetter({ jobId: job.id }).then(
      (letter) => {
        if (!current) return;
        setLoaded({ letter });
        setLoadFailed(false);
      },
      () => {
        if (current) setLoadFailed(true);
      },
    );
    return () => {
      current = false;
    };
  }, [bridge, job.id, loadAttempt]);

  const letter = loaded?.letter ?? null;
  const saved = Boolean(letter);
  useEffect(() => {
    if (loaded) onSavedChange?.(job.id, saved);
  }, [loaded, saved, job.id, onSavedChange]);

  async function write() {
    setBusy("drafting");
    setError(null);
    try {
      const result = await bridge.draftJobCoverLetter({ jobId: job.id });
      if (!alive.current) return;
      if (result.drafted) {
        setLoaded({ letter: result.letter });
        setEditing(null);
      } else {
        setError(aiAccessFailureCause(result.reason) ?? result.reason);
        // Read the saved letter again: the person may have saved their own
        // here or elsewhere while this draft was written, and it was kept.
        setLoadAttempt((attempt) => attempt + 1);
      }
    } catch {
      if (alive.current) setError(WRITE_FAILED);
    } finally {
      if (alive.current) setBusy(null);
    }
  }

  async function save(text: string) {
    setBusy("saving");
    setError(null);
    try {
      const result = await bridge.saveJobCoverLetter({ jobId: job.id, text });
      if (!alive.current) return;
      if (result.saved) {
        setLoaded({ letter: result.letter });
        setEditing(null);
        showToast({ title: "Cover letter saved for this job." });
      } else {
        setError(result.reason);
      }
    } catch {
      if (alive.current) setError(SAVE_FAILED);
    } finally {
      if (alive.current) setBusy(null);
    }
  }

  function download(text: string) {
    try {
      const blob = new Blob([buildCoverLetterPdfBytes(text)], {
        type: "application/pdf",
      });
      const url = URL.createObjectURL(blob);
      try {
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = jobCoverLetterFileName(job);
        document.body.append(anchor);
        anchor.click();
        anchor.remove();
      } finally {
        setTimeout(() => URL.revokeObjectURL(url), 1_000);
      }
    } catch {
      showToast({
        title: "Couldn’t export the cover letter PDF.",
        tone: "warning",
      });
    }
  }

  const errorLine = error ? (
    <p className="text-xs text-(--warning-text)" role="alert">
      {error}
    </p>
  ) : null;
  const drafting = busy === "drafting";

  let body: ReactNode;
  if (!loaded && !loadFailed) {
    body = (
      <p className="text-xs text-foreground-soft" role="status">
        Reading the saved letter…
      </p>
    );
  } else if (!loaded) {
    body = (
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-xs text-(--warning-text)" role="alert">
          Couldn’t read the saved letter.
        </p>
        <Button
          onClick={() => {
            setLoadFailed(false);
            setLoadAttempt((n) => n + 1);
          }}
          size="toolbar"
          variant="ghost"
        >
          Try again
        </Button>
      </div>
    );
  } else if (editing !== null) {
    const unchanged = editing.trim() === letter?.text.trim();
    body = (
      <div className="grid min-w-0 gap-2" data-letter-editor>
        <Textarea
          aria-label="Cover letter text"
          className="min-h-56 max-w-prose resize-y"
          maxLength={12_000}
          onChange={(event) => setEditing(event.target.value)}
          placeholder="Dear hiring team,"
          value={editing}
        />
        {errorLine}
        <div className="flex flex-wrap gap-2">
          <Button
            disabled={!editing.trim() || unchanged}
            onClick={() => void save(editing)}
            pending={busy === "saving"}
            size="compact"
          >
            {busy === "saving" ? "Saving…" : "Save letter"}
          </Button>
          <Button
            disabled={busy === "saving"}
            onClick={() => {
              setEditing(null);
              setError(null);
            }}
            size="compact"
            variant="ghost"
          >
            Cancel
          </Button>
        </div>
      </div>
    );
  } else if (!letter) {
    body = (
      <div className="grid min-w-0 gap-2">
        <p className="text-xs text-foreground-soft">
          No cover letter for this job yet. Write one here to read and edit it
          before Apply, or Apply writes one if the application asks for it.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            onClick={() => void write()}
            pending={drafting}
            size="compact"
            variant="outline"
          >
            <Sparkles aria-hidden />
            {drafting ? "Writing draft…" : "Write draft"}
          </Button>
          <Button
            disabled={drafting}
            onClick={() => setEditing("")}
            size="compact"
            variant="ghost"
          >
            <PenLine aria-hidden />
            Write your own
          </Button>
        </div>
        {errorLine}
      </div>
    );
  } else {
    body = (
      <div className="grid min-w-0 gap-2">
        <p className="text-xs text-foreground-soft" data-letter-note>
          {letter.authorship === "user_edited"
            ? "Your letter"
            : "Job Finder’s draft"}
          , saved {formatDateTime(letter.savedAt)}. Automatically attached if
          this application asks for one.
        </p>
        <div
          className="max-w-prose text-sm leading-relaxed break-words whitespace-pre-wrap text-foreground"
          data-letter-text
        >
          {letter.text}
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <Button
            disabled={drafting}
            onClick={() => setEditing(letter.text)}
            size="toolbar"
            variant="ghost"
          >
            <PenLine aria-hidden />
            Edit
          </Button>
          <Button
            onClick={() => void write()}
            pending={drafting}
            size="toolbar"
            variant="ghost"
          >
            <RefreshCw aria-hidden />
            {drafting ? "Writing draft…" : "Regenerate draft"}
          </Button>
          <CopyButton
            label="Copy letter"
            size="toolbar"
            text={letter.text}
            variant="ghost"
          />
          <Button
            onClick={() => download(letter.text)}
            size="toolbar"
            variant="ghost"
          >
            <Download aria-hidden />
            Download PDF
          </Button>
        </div>
        {errorLine}
      </div>
    );
  }

  // The letter as it will be is not the saved one yet. It stays so while the
  // person looks at another view, so the mark for Approve and Apply does too.
  const unsaved =
    busy === "drafting"
      ? "writing"
      : busy === "saving" ||
          (editing !== null && editing.trim() !== (letter?.text.trim() ?? ""))
        ? "edited"
        : undefined;
  if (!props.open)
    return unsaved ? <span data-unsaved-text={unsaved} hidden /> : null;
  return (
    <section
      aria-label="Cover letter"
      className="min-h-0 flex-1 overflow-y-auto rounded-(--radius-panel) border border-(--surface-panel-border) bg-(--surface-panel) px-4 py-3"
      data-shortlisted-cover-letter
      data-unsaved-text={unsaved}
    >
      <div className="grid max-w-prose min-w-0 gap-3">
        <h3 className="flex items-center gap-2 text-sm font-medium text-foreground">
          Cover letter
        </h3>
        {body}
      </div>
    </section>
  );
}
