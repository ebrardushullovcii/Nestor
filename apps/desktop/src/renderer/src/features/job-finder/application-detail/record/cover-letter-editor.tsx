import { useState } from "react";
import type { ApplicationDetails } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { Textarea } from "@renderer/components/ui/textarea";
import { cn } from "@renderer/lib/cn";
import { formatWhen } from "../timeline/tracker-format";
import type { RecordedCoverLetterProps } from "./recorded-cover-letter-props";

/** Letter text, a few lines first: the whole of it is one press away. */
export function LetterText(props: { text: string; marker?: string }) {
  const [full, setFull] = useState(false);
  const long = props.text.length > 420 || props.text.split("\n").length > 6;
  return (
    <>
      <p
        className={cn(
          "max-w-prose whitespace-pre-wrap wrap-anywhere text-foreground",
          long && !full && "line-clamp-6",
        )}
        data-cover-letter={props.marker ?? ""}
      >
        {props.text}
      </p>
      {long ? (
        <Button
          aria-expanded={full}
          className="justify-self-start px-0"
          onClick={() => setFull((value) => !value)}
          size="xs"
          variant="link"
        >
          {full ? "Show less" : "Show the whole letter"}
        </Button>
      ) : null}
    </>
  );
}

export function CoverLetterEditor({
  letter,
  draft,
  setDraft,
  error,
  saving,
  save,
  setError,
  pending,
  current,
  props,
}: {
  letter: {
    text: string;
    groundedIn: string[];
    reviewReason?: string | undefined;
    needsRefresh?: boolean | undefined;
    fields?: string[] | undefined;
  } | null;
  draft: string | null;
  setDraft: (text: string | null) => void;
  error: string | null;
  saving: boolean;
  save: (text: string) => Promise<void>;
  setError: (error: string | null) => void;
  pending: ApplicationDetails["letterEdit"] | null;
  current: string;
  props: RecordedCoverLetterProps;
}) {
  return (
    <>
      {letter?.reviewReason ? (
        <p className="text-xs text-foreground-soft">{letter.reviewReason}</p>
      ) : null}
      {draft !== null ? (
        <div className="grid min-w-0 gap-2" data-letter-editor>
          <Textarea
            aria-label="Edit cover letter"
            className="min-h-64 max-w-prose resize-y"
            maxLength={12_000}
            onChange={(event) => setDraft(event.target.value)}
            value={draft}
          />
          {error ? (
            <p className="text-xs text-(--warning-text)" role="alert">
              {error}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={saving || !draft.trim()}
              onClick={() => void save(draft)}
              size="compact"
            >
              {saving ? "Saving…" : "Save letter"}
            </Button>
            <Button
              disabled={saving}
              onClick={() => {
                setDraft(null);
                setError(null);
              }}
              size="compact"
              variant="ghost"
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <>
          {pending ? (
            <p className="text-xs text-foreground-soft" data-letter-edit-note>
              Your edit, saved {formatWhen(pending.savedAt)}. Apply puts it on
              the form in place of the earlier letter when it next fills or
              sends this application.
            </p>
          ) : null}
          <LetterText marker={pending ? "edit" : "recorded"} text={current} />
          {props.editable ? (
            <Button
              className="justify-self-start"
              onClick={() => setDraft(current)}
              size="compact"
              variant="soft"
            >
              Edit letter
            </Button>
          ) : null}
        </>
      )}
    </>
  );
}
