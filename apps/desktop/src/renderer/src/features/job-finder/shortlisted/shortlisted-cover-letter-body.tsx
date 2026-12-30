import type { ReactNode } from "react";
import type { Dispatch, SetStateAction, JSX } from "react";

import type { JobCoverLetter } from "@nestor/contracts";
import { Download, PenLine, RefreshCw, Sparkles } from "lucide-react";

import { Button } from "@renderer/components/ui/button";
import { Textarea } from "@renderer/components/ui/textarea";
import { CopyButton } from "../shared/copy-button";
import { formatTime } from "@renderer/lib/format-date";
import { dayNameInSentence } from "@renderer/lib/day-names";

type LetterBridge = Pick<
  Window["nestor"]["jobFinder"],
  "getJobCoverLetter" | "saveJobCoverLetter" | "draftJobCoverLetter"
>;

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
interface RenderLetterBodyInput {
  loaded: { letter: JobCoverLetter | null } | undefined;
  loadFailed: boolean;
  setLoadFailed: Dispatch<SetStateAction<boolean>>;
  setLoadAttempt: Dispatch<SetStateAction<number>>;
  editing: string | null;
  letter: {
    text: string;
    savedAt: string;
    authorship: "user_edited" | "system_grounded";
    revision: number;
  } | null;
  setEditing: (value: string | null) => void;
  errorLine: JSX.Element | null;
  save: (text: string) => Promise<void>;
  busy: "drafting" | "saving" | null;
  setError: Dispatch<SetStateAction<string | null>>;
  write: () => Promise<void>;
  drafting: boolean;
  download: (text: string) => void;
}

export function renderLetterBody({
  loaded,
  loadFailed,
  setLoadFailed,
  setLoadAttempt,
  editing,
  letter,
  setEditing,
  errorLine,
  save,
  busy,
  setError,
  write,
  drafting,
  download,
}: RenderLetterBodyInput) {
  let body: ReactNode;
  if (!loaded)
    return renderLetterReadState({ loadFailed, setLoadFailed, setLoadAttempt });
  if (editing !== null) {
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
            variant="soft"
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
          , saved {dayNameInSentence(new Date(letter.savedAt), new Date())} at{" "}
          {formatTime(letter.savedAt)}. Apply attaches it if the form asks for
          one.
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
  return body;
}

function renderLetterReadState({
  loadFailed,
  setLoadFailed,
  setLoadAttempt,
}: Pick<
  RenderLetterBodyInput,
  "loadFailed" | "setLoadFailed" | "setLoadAttempt"
>) {
  if (!loadFailed) {
    return (
      <p className="text-xs text-foreground-soft" role="status">
        Reading the saved letter…
      </p>
    );
  }

  return (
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
}
