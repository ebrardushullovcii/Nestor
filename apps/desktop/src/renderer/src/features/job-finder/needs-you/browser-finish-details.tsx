import type {
  ApplicationDetails,
  ApplicationReviewAnswer,
} from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { CircleDot, FileText, FolderOpen, SquareCheck } from "lucide-react";
import type { ReactNode } from "react";
import { useState } from "react";
import { formProgress } from "../application-detail/form-progress";
import { CopyButton } from "../shared/copy-button";
import {
  formatReviewGrounding,
  formatReviewLabel,
} from "../shared/handoff-text";

/** Controls where the person picks an option rather than typing. */
const CHOICE_CONTROLS = new Set(["select", "combobox", "radio", "checkbox"]);

/**
 * An answer as the person gives it on the form: the options to pick for a
 * choice, or the text to type. A stored JSON list is several picked options.
 */
function handAnswer(answer: ApplicationReviewAnswer): {
  kind: "text" | "choice" | "choices";
  values: string[];
} {
  if (answer.answer.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(answer.answer);
      if (
        Array.isArray(parsed) &&
        parsed.length > 0 &&
        parsed.every((value) => typeof value === "string")
      )
        return { kind: "choices", values: parsed };
    } catch {
      // Not a list: the text itself.
    }
  }
  if (answer.control === "checkbox")
    return { kind: "choices", values: [answer.answer] };
  if (answer.control && CHOICE_CONTROLS.has(answer.control))
    return { kind: "choice", values: [answer.answer] };
  return { kind: "text", values: [answer.answer] };
}

/** What Copy puts on the clipboard for one answer. */
export function answerText(answer: ApplicationReviewAnswer): string {
  return handAnswer(answer).values.join(", ");
}

/** Every answer under its question, followed by the resume's file path. */
export function allAnswersText(details: ApplicationDetails): string {
  const card = details.reviewCard;
  const { answers, profileDetails } = formProgress(card);
  const rows = [...profileDetails, ...answers];
  return [
    ...rows.map(
      (answer) =>
        `${formatReviewLabel(answer.question, answer.source, details)}\n${answerText(answer)}`,
    ),
    // The person's saved edit is the letter they paste in their own browser.
    ...(card?.letter &&
    !rows.some((answer) => answer.answer === card.letter?.text)
      ? [`Cover letter\n${details.letterEdit?.text ?? card.letter.text}`]
      : []),
    ...(details.resumeFilePath
      ? [`Resume file path\n${details.resumeFilePath}`]
      : []),
  ].join("\n\n");
}

export interface FinishFile {
  fileName: string;
  labels: string[];
  path: string | null;
  status: "prepared" | "uploaded" | "retained" | "recorded";
}

const fileStatus = {
  prepared: "Prepared for this application",
  uploaded: "Uploaded by Apply",
  retained: "Already on the form",
  recorded: "Attachment recorded",
} satisfies Record<FinishFile["status"], string>;

/** The selected résumé has a local path. Names on the site alone cannot identify it. */
export function finishFiles(details: ApplicationDetails): FinishFile[] {
  const files: FinishFile[] = [];
  const selected: FinishFile | null = details.resumeFileName
    ? {
        fileName: details.resumeFileName,
        labels: ["Resume"],
        path: details.resumeFilePath ?? null,
        status: "prepared",
      }
    : null;
  if (selected) files.push(selected);
  for (const [index, file] of (
    details.reviewCard?.attachments ?? []
  ).entries()) {
    const matched =
      selected && details.resumeAttachmentIndexes?.includes(index);
    const status = file.retained
      ? "retained"
      : matched || file.uploadedAt || file.savedSha256
        ? "uploaded"
        : "recorded";
    if (
      matched &&
      (selected.status === "prepared" || selected.status === status)
    ) {
      if (!selected.labels.includes(file.label))
        selected.labels.push(file.label);
      selected.status = status;
    } else {
      files.push({
        fileName: file.fileName,
        labels: [file.label],
        path: null,
        status,
      });
    }
  }
  return files;
}

export function filesLeadCopy(files: FinishFile[]): string {
  if (new Set(files.map((file) => file.fileName)).size < files.length)
    return "Some files share a name. Check which version the form needs before choosing a file.";
  if (files.length === 1 && files[0]?.path) {
    if (files[0].status === "uploaded")
      return "The same file Apply attached. Drag it from the folder onto the form, or paste its path in the file picker.";
    if (files[0].status === "prepared")
      return "The resume prepared for this application. Drag it from the folder onto the form, or paste its path in the file picker.";
  }
  return "Check what’s already on the form in your browser. Attach any missing files.";
}

export const SHOW_FILE_LABEL =
  typeof navigator !== "undefined" && /^Mac/u.test(navigator.platform)
    ? "Show in Finder"
    : "Show in folder";

export function Step(props: {
  n: number;
  title: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <li className="grid grid-cols-[1.5rem_minmax(0,1fr)] gap-x-3">
      <span
        aria-hidden="true"
        className="flex size-6 items-center justify-center rounded-full border border-(--control-border) text-xs font-semibold text-foreground-soft"
      >
        {props.n}
      </span>
      <div className="grid min-w-0 gap-3">
        <div className="flex min-h-6 min-w-0 flex-wrap items-center justify-between gap-2">
          <h3 className="min-w-0 break-words text-sm font-semibold text-foreground">
            {props.title}
          </h3>
          {props.aside ? <div className="shrink-0">{props.aside}</div> : null}
        </div>
        {props.children}
      </div>
    </li>
  );
}

export function AnswerRow(props: {
  answer: ApplicationReviewAnswer;
  record: ApplicationDetails | null | undefined;
  disabled: boolean;
}) {
  const { answer, record } = props;
  const hand = handAnswer(answer);
  const question = formatReviewLabel(answer.question, answer.source, record);
  const groundedIn = formatReviewGrounding(
    answer.groundedIn,
    answer.source,
    record,
  );
  return (
    <li
      className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-1 px-3 py-2.5"
      data-own-browser-answer={answer.fieldKey ?? question}
    >
      <p className="min-w-0 break-words text-xs text-foreground-soft [overflow-wrap:anywhere]">
        {question}
      </p>
      <div className="row-span-2 -mr-1">
        <CopyButton
          accessibleName={`answer to “${question}”`}
          disabled={props.disabled}
          text={answerText(answer)}
        />
      </div>
      {hand.kind === "text" ? (
        <p className="min-w-0 whitespace-pre-wrap break-words text-sm text-foreground [overflow-wrap:anywhere]">
          {hand.values[0]}
        </p>
      ) : (
        <ul
          aria-label={
            hand.kind === "choice" ? "Option to pick" : "Options to tick"
          }
          className="grid min-w-0 gap-1"
        >
          {hand.values.map((value) => (
            <li
              className="flex items-start gap-2 text-sm text-foreground"
              key={value}
            >
              {hand.kind === "choice" ? (
                <CircleDot
                  aria-hidden
                  className="mt-0.5 size-4 shrink-0 text-primary"
                />
              ) : (
                <SquareCheck
                  aria-hidden
                  className="mt-0.5 size-4 shrink-0 text-primary"
                />
              )}
              <span className="min-w-0 break-words [overflow-wrap:anywhere]">
                <span className="sr-only">
                  {hand.kind === "choice" ? "Pick " : "Tick "}
                </span>
                {value}
              </span>
            </li>
          ))}
        </ul>
      )}
      {groundedIn.length > 0 ? (
        <p
          className="col-start-1 break-words text-xs text-foreground-muted"
          data-own-browser-grounded-in
        >
          Based on {groundedIn.join(" · ")}
        </p>
      ) : null}
    </li>
  );
}

export function FileRow(props: {
  file: FinishFile;
  showAttachmentStatus: boolean;
  disabled: boolean;
}) {
  const { file } = props;
  const [notice, setNotice] = useState<string | null>(null);
  const subtitle = props.showAttachmentStatus
    ? `${file.labels.join(", ")} · ${fileStatus[file.status]}`
    : file.labels.join(", ");
  return (
    <li
      className="grid gap-2 px-3 py-2.5"
      data-own-browser-file={file.fileName}
    >
      <div className="flex min-w-0 items-start gap-2.5">
        <FileText
          aria-hidden
          className="mt-0.5 size-4 shrink-0 text-foreground-soft"
        />
        <div className="grid min-w-0 gap-0.5">
          <p className="break-all text-sm font-medium text-foreground">
            {file.fileName}
          </p>
          <p className="break-words text-xs text-foreground-soft [overflow-wrap:anywhere]">
            {subtitle}
          </p>
        </div>
      </div>
      {file.path ? (
        <div className="flex flex-wrap gap-2 pl-6.5">
          <Button
            disabled={props.disabled}
            onClick={() => {
              setNotice(null);
              void window.nestor.jobFinder
                .revealSavedFile(file.path!)
                .then((result) => {
                  if (result.outcome === "not_found")
                    setNotice(
                      "That file is no longer there. Open the application in Applications to find the resume it used.",
                    );
                  else if (result.outcome === "unsupported")
                    setNotice("Showing files is not supported on this device.");
                })
                .catch(() =>
                  setNotice("The file could not be shown. Try again."),
                );
            }}
            size="compact"
            variant="outline"
          >
            <FolderOpen aria-hidden />
            {SHOW_FILE_LABEL}
          </Button>
          <CopyButton
            accessibleName={`the path to ${file.fileName}`}
            disabled={props.disabled}
            label="Copy path"
            size="compact"
            text={file.path}
            variant="outline"
          />
        </div>
      ) : null}
      {notice ? (
        <p className="pl-6.5 text-xs text-(--warning-text)" role="status">
          {notice}
        </p>
      ) : null}
    </li>
  );
}
