import type { ApplicationDetails } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { Check, ExternalLink, X } from "lucide-react";
import { formProgress } from "../application-detail/form-progress";
import { formatReviewGrounding } from "../shared/handoff-text";
import { BrowserAnswerSheet } from "./browser-answer-sheet";
import { finishFiles, Step } from "./browser-finish-details";
import { BrowserFinishFiles } from "./browser-finish-files";

/**
 * Everything a person needs to finish an application in their own browser
 * after a site refused Nestor's: the page, each answer Apply prepared under
 * the form's own question, the files to attach, and a way to say how it
 * went. It only shows what the run recorded; nothing here sends anything.
 */
export function OwnBrowserFinish(props: {
  blockedUrl?: string;
  /** Workbench already shows the open and settlement controls. */
  resourcesOnly?: boolean;
  /** The waiting application's record; undefined while it loads. */
  record: ApplicationDetails | null | undefined;
  disabled: boolean;
  onOpen: (browser: "own" | "nestor") => void;
  onSettle: ((sent: boolean) => void) | null;
}) {
  const { record } = props;
  const {
    answers,
    profileDetails,
    letter,
    letterGroundedIn,
    files,
    showAttachmentStatus,
    site,
    unconfirmed,
    hasAnswerSheet,
    noPreparedAnswers,
  } = browserFinishResources(record);
  let n = 0;
  return (
    <ol
      className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-6"
      data-own-browser-finish
    >
      {props.resourcesOnly ? null : (
        <Step n={++n} title="Open the application in your browser">
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={props.disabled}
              onClick={() => props.onOpen("own")}
            >
              <ExternalLink aria-hidden />
              Open in my browser
            </Button>
            <Button
              disabled={props.disabled}
              onClick={() => props.onOpen("nestor")}
              variant="outline"
            >
              Open in Nestor
            </Button>
          </div>
          <p className="text-sm text-foreground-soft">
            {noPreparedAnswers
              ? "Your browser opens the apply link fresh."
              : "Your browser opens the apply link fresh. Copy any answers you need from the sheet below."}
          </p>
          <p className="break-all text-xs text-foreground-muted">
            {props.blockedUrl}
          </p>
        </Step>
      )}

      <BrowserHandoffNotes
        {...{
          record,
          noPreparedAnswers,
          resourcesOnly: props.resourcesOnly,
          unconfirmed,
          hasFiles: files.length > 0,
        }}
      />
      {unconfirmed ? (
        <Step n={++n} title="Check whether the earlier send went through">
          <p className="text-sm text-foreground-soft">
            Check {site}’s application history or your email for a confirmation
            before filling the form or sending again.
          </p>
        </Step>
      ) : null}

      {hasAnswerSheet ? (
        <BrowserAnswerSheet
          record={record}
          props={props}
          n={++n}
          profileDetails={profileDetails}
          answers={answers}
          letter={letter}
          letterGroundedIn={letterGroundedIn}
        />
      ) : null}

      {files.length > 0 ? (
        <BrowserFinishFiles
          n={++n}
          files={files}
          props={props}
          showAttachmentStatus={showAttachmentStatus}
        />
      ) : null}

      {props.onSettle && record ? (
        <Step n={++n} title="Tell Nestor how it went">
          <p className="text-sm text-foreground-soft">
            {unconfirmed
              ? "Report what the employer site or confirmation email shows."
              : `After you submit, look for ${site}’s confirmation on the page or in your email.`}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={props.disabled}
              onClick={() => props.onSettle?.(true)}
              variant="outline"
            >
              <Check aria-hidden />
              It went through
            </Button>
            <Button
              disabled={props.disabled}
              onClick={() => props.onSettle?.(false)}
              variant="outline"
            >
              <X aria-hidden />
              It didn’t go through
            </Button>
          </div>
        </Step>
      ) : null}
    </ol>
  );
}

function BrowserHandoffNotes({
  record,
  noPreparedAnswers,
  resourcesOnly,
  unconfirmed,
  hasFiles,
}: {
  record: ApplicationDetails | null | undefined;
  noPreparedAnswers: boolean;
  resourcesOnly: boolean | undefined;
  unconfirmed: boolean | undefined;
  hasFiles: boolean;
}) {
  return (
    <>
      {" "}
      {record?.handoffStep ? (
        <li className="pl-9 text-sm text-foreground-soft">
          Apply reached step {record.handoffStep.index} of{" "}
          {record.handoffStep.total}. The site may start earlier if the original
          tab closed.
        </li>
      ) : null}
      {record === undefined ? (
        <li className="pl-9 text-sm text-foreground-soft" role="status">
          Loading the answers Apply prepared…
        </li>
      ) : null}
      {noPreparedAnswers && !resourcesOnly ? (
        <li className="pl-9" data-own-browser-no-answers>
          <p className="rounded-(--radius-field) border border-(--surface-panel-border) px-3 py-2 text-sm text-foreground-soft">
            {hasFiles
              ? "No answers were recorded to copy. Fill the form in your browser and attach any requested files from the list below."
              : "No answers were recorded to copy. Fill the form in your browser."}
          </p>
        </li>
      ) : null}
      {resourcesOnly && record && !unconfirmed ? (
        <li className="pl-9 text-sm text-foreground-soft">
          {noPreparedAnswers
            ? "No answers were recorded to copy."
            : "If the site starts over, check what it kept and copy any missing answers below."}
        </li>
      ) : null}
    </>
  );
}

function browserFinishResources(record: ApplicationDetails | null | undefined) {
  const { answers, profileDetails } = formProgress(record?.reviewCard ?? null);
  const { letter, letterGroundedIn } = browserFinishLetter(record);
  const files = record ? finishFiles(record) : [];
  const showAttachmentStatus =
    files.length > 1 || files[0]?.status !== "uploaded" || !files[0]?.path;
  const site = record?.application.company ?? "the employer";
  const unconfirmed =
    record?.receipt?.outcome === "outcome_uncertain" ||
    record?.otherSendReceipts?.some(
      (receipt) => receipt.outcome === "outcome_uncertain",
    );
  const hasAnswerSheet =
    answers.length > 0 || profileDetails.length > 0 || letter !== null;
  const noPreparedAnswers = Boolean(record) && !hasAnswerSheet && !unconfirmed;
  return {
    answers,
    profileDetails,
    letter,
    letterGroundedIn,
    files,
    showAttachmentStatus,
    site,
    unconfirmed,
    hasAnswerSheet,
    noPreparedAnswers,
  };
}

function browserFinishLetter(record: ApplicationDetails | null | undefined) {
  const recordedLetter = record?.reviewCard?.letter ?? null;
  // The person's saved edit is the letter they paste in their own browser.
  const letter =
    recordedLetter && record?.letterEdit
      ? { ...recordedLetter, text: record.letterEdit.text }
      : recordedLetter;
  const letterGroundedIn = formatReviewGrounding(
    letter?.groundedIn,
    null,
    record,
  );
  return { letter, letterGroundedIn };
}
