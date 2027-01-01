import type {
  ApplicationReviewAttachment,
  ApplicationDetails,
  ApplicationReviewCard,
} from "@nestor/contracts";
import { useState } from "react";

import { Download } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { Disclosure } from "@renderer/components/ui/disclosure";
import { useToast } from "@renderer/components/ui/toast";
import { CopyButton } from "../../shared/tools/copy-button";
import { formatReviewGrounding } from "../../shared/notices/handoff-text";
import {
  buildCoverLetterPdfBytes,
  coverLetterPdfFileName,
} from "./cover-letter-pdf";
import { Subheading } from "../record/record-heading";
import type { RecordedCoverLetterProps } from "./recorded-cover-letter-props";
import { CoverLetterEditor, LetterText } from "./cover-letter-editor";

/** Each field the run put the letter in: typed into a box, or a file it attached. */
function letterPlacements(
  letter: NonNullable<ApplicationReviewCard["letter"]>,
  files: readonly ApplicationReviewAttachment[],
): string[] {
  return [...new Set(letter.fields ?? [])].map((field) => {
    const file = files.find((entry) => entry.field === field);
    return file
      ? `Attached as ${file.fileName} to “${field}”`
      : `Typed into “${field}”`;
  });
}

/**
 * The letter this application asked for, as the run recorded it on the form:
 * where it went, what it was written from, and, before sending, the person's
 * own correction. A saved correction goes on the form at the next fill or
 * send; until then the record keeps showing what is on the form.
 */
export function CoverLetter(props: RecordedCoverLetterProps) {
  const { letter, details } = props;
  const { showToast } = useToast();
  const [savedHere, setSavedHere] = useState<{
    text: string;
    savedAt: string;
  } | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const recorded = letter?.text ?? null;
  const savedEdit = props.sent
    ? null
    : (savedHere ?? details.letterEdit ?? null);
  const pending =
    savedEdit && savedEdit.text.trim() !== recorded?.trim() ? savedEdit : null;
  const current = pending?.text ?? recorded;
  if (!current) return null;
  const placements = letter ? letterPlacements(letter, props.files) : [];
  const groundedIn = formatReviewGrounding(
    letter?.groundedIn,
    "the letter written for this application",
    details,
  );
  const { downloadPdf, save } = coverLetterCommands({
    setSaving,
    setError,
    details,
    setSavedHere,
    setDraft,
    showToast,
    props,
    letter,
  });
  return (
    <section
      aria-label="Cover letter"
      className="grid min-w-0 gap-1.5"
      data-record-section="letter"
      data-letter-edit-pending={pending ? true : undefined}
    >
      <Subheading
        aside={
          <div className="flex flex-wrap items-center gap-1">
            <CopyButton
              label="Copy letter"
              size="toolbar"
              text={current}
              variant="ghost"
            />
            <Button
              onClick={() => downloadPdf(current)}
              size="toolbar"
              type="button"
              variant="ghost"
            >
              <Download aria-hidden />
              Download PDF
            </Button>
          </div>
        }
      >
        Cover letter
      </Subheading>
      <CoverLetterEditor
        letter={letter}
        draft={draft}
        setDraft={setDraft}
        error={error}
        saving={saving}
        save={save}
        setError={setError}
        pending={pending}
        current={current}
        props={props}
      />
      {pending && recorded ? (
        <Disclosure className="text-xs" summary="Letter on the form now">
          <LetterText marker="on-form" text={recorded} />
        </Disclosure>
      ) : null}
      {placements.length ? (
        <ul
          className="grid gap-0.5 text-xs text-foreground-soft"
          data-letter-fields
        >
          {placements.map((placement) => (
            <li key={placement}>
              {props.sent ? "Sent · " : ""}
              {placement}
            </li>
          ))}
        </ul>
      ) : null}
      {groundedIn.length ? (
        <Disclosure
          className="text-xs"
          summary="What the letter was written from"
        >
          <ul className="grid gap-1" data-letter-grounding>
            {groundedIn.map((entry) => (
              <li className="wrap-anywhere" key={entry}>
                {entry}
              </li>
            ))}
          </ul>
        </Disclosure>
      ) : null}
    </section>
  );
}

function coverLetterCommands({
  setSaving,
  setError,
  details,
  setSavedHere,
  setDraft,
  showToast,
  props,
  letter,
}: {
  setSaving: (saving: boolean) => void;
  setError: (error: string | null) => void;
  details: ApplicationDetails;
  setSavedHere: (edit: { text: string; savedAt: string }) => void;
  setDraft: (text: string | null) => void;
  showToast: ReturnType<typeof useToast>["showToast"];
  props: RecordedCoverLetterProps;
  letter: ApplicationReviewCard["letter"];
}) {
  async function save(text: string) {
    setSaving(true);
    setError(null);
    try {
      const result = await window.nestor.jobFinder.saveApplicationLetter({
        id: details.application.id,
        text,
      });
      if (!result.saved) {
        setError(result.reason ?? "The letter wasn’t saved.");
        return;
      }
      setSavedHere({ text: text.trim(), savedAt: new Date().toISOString() });
      setDraft(null);
      showToast({ title: "Letter saved for this application." });
    } catch {
      setError("The letter wasn’t saved. Try again.");
    } finally {
      setSaving(false);
    }
  }
  function downloadPdf(letterText: string) {
    try {
      const bytes = buildCoverLetterPdfBytes(letterText);
      const blob = new Blob([bytes], { type: "application/pdf" });
      const url = URL.createObjectURL(blob);
      try {
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = coverLetterPdfFileName(details, props.files, letter);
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

  return { downloadPdf, save };
}
