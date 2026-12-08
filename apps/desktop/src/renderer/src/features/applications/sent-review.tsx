import { lazy, Suspense, useCallback, useState, type ReactNode } from "react";
import {
  isNonApplicationFormNoiseAnswer,
  type ApplicationAttachmentReceipt,
  type ApplicationDetails,
  type ApplicationReviewAnswer,
  type ApplicationReviewCard,
  type SentResume,
} from "@nestor/contracts";
import {
  ExternalLink,
  FileText,
  FolderOpen,
  Paperclip,
  Search,
} from "lucide-react";
import { Badge } from "@renderer/components/ui/badge";
import { Button } from "@renderer/components/ui/button";
import { Disclosure } from "@renderer/components/ui/disclosure";
import { Input } from "@renderer/components/ui/input";
import { useToast } from "@renderer/components/ui/toast";
import {
  CopyButton,
  CopyIconButton,
} from "@renderer/features/job-finder/components/copy-button";
import { StatusBadge } from "@renderer/features/job-finder/components/status-badge";
import { isUnfilledDeclinedApplication } from "@renderer/features/job-finder/lib/application-work-state";
import {
  LEVEL_HINT,
  LEVEL_LABEL,
} from "@renderer/features/shortlisted/resume-format";
import {
  formatReviewGrounding,
  formatReviewLabel,
} from "@renderer/features/needs-you/handoff-text";
import { cn } from "@renderer/lib/cn";
import { formatWhen } from "./tracker-format";

const ArchivedPdfPreview = lazy(() => import("./archived-pdf-preview"));

/**
 * A multi-select answer is stored as a JSON list of its exact options so an
 * option containing a comma keeps its identity. Show it as the plain list
 * the person chose; any other answer is shown exactly as stored.
 */
function reviewAnswerText(answer: string): string {
  if (!answer.startsWith("[")) return answer;
  try {
    const choices: unknown = JSON.parse(answer);
    return Array.isArray(choices) &&
      choices.length > 0 &&
      choices.every((choice) => typeof choice === "string")
      ? choices.join(", ")
      : answer;
  } catch {
    return answer;
  }
}

/** The record's sections (`data-record-section`), for the detail's jump links. */
export type RecordSection = "sent" | "resume" | "letter" | "answers";

/** A subsection heading inside the record: small, set, never a box. */
function Subheading(props: {
  children: ReactNode;
  count?: string;
  aside?: ReactNode;
}) {
  return (
    <div className="flex min-h-8 min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1">
      <h4
        className="text-(length:--text-small) font-semibold text-foreground outline-none"
        tabIndex={-1}
      >
        {props.children}
        {props.count ? (
          <span className="ml-2 font-normal tabular-nums text-foreground-muted">
            {props.count}
          </span>
        ) : null}
      </h4>
      {props.aside}
    </div>
  );
}

const SHOW_FILE_LABEL =
  typeof navigator !== "undefined" && /^Mac/u.test(navigator.platform)
    ? "Show in Finder"
    : "Show in folder";

const RESUME_PROVENANCE_LABEL = {
  verified_sent_pdf: "Verified sent PDF",
  archived_attachment_unconfirmed: "Archived résumé — attachment unconfirmed",
  archived_no_pdf_upload_recorded:
    "Archived résumé — no PDF upload recorded on the confirmed send",
  unavailable: "Unavailable",
} satisfies Record<SentResume["provenance"], string>;

function ResumeFile(props: {
  resume: SentResume | null | undefined;
  attachmentReceipt?: ApplicationAttachmentReceipt | undefined;
  earlierPdfUpload: ApplicationDetails["earlierPdfUpload"];
  id: number;
  /** The form's names for the upload, e.g. "CV" and "Resume". */
  fields: string[];
}) {
  const { resume, attachmentReceipt, id } = props;
  const [previewOpen, setPreviewOpen] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [busy, setBusy] = useState<"open" | "reveal" | null>(null);
  const markUnavailable = useCallback(() => setUnavailable(true), []);
  const { showToast } = useToast();
  const provenance = unavailable
    ? "unavailable"
    : (resume?.provenance ?? "unavailable");
  const available = provenance !== "unavailable";
  async function act(action: "open" | "reveal") {
    setBusy(action);
    try {
      const api = window.nestor.jobFinder;
      const result = await (action === "open"
        ? api.openApplicationResume({ id })
        : api.revealApplicationResume({ id }));
      if (result === "unavailable") setUnavailable(true);
      else if (result === "failed")
        showToast({ title: "Couldn’t open the PDF viewer.", tone: "warning" });
    } catch {
      showToast({
        title: "Couldn’t access the archived PDF.",
        tone: "warning",
      });
    } finally {
      setBusy(null);
    }
  }
  return (
    <section
      aria-label="Archived resume"
      className="grid min-w-0 gap-2"
      data-record-section="resume"
    >
      <Subheading>Resume</Subheading>
      {/* A quiet well, not a third box: the panel is the only frame. */}
      <div className="grid min-w-0 gap-3 rounded-(--radius-field) bg-(--surface-well) p-3">
        <div className="flex min-w-0 items-start gap-3">
          <span
            aria-hidden="true"
            className="flex size-9 shrink-0 items-center justify-center rounded-(--radius-small) bg-(--surface-panel-raised) text-foreground-soft"
          >
            <FileText className="size-4.5" />
          </span>
          <div className="grid min-w-0 flex-1 gap-0.5">
            {resume?.fileName || resume?.level ? (
              <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                {resume?.fileName ? (
                  <p className="min-w-0 font-semibold break-all text-foreground">
                    {resume.fileName}
                  </p>
                ) : null}
                {resume?.level ? (
                  <Badge
                    className="shrink-0"
                    data-resume-level={resume.level}
                    title={LEVEL_HINT[resume.level]}
                  >
                    {LEVEL_LABEL[resume.level]}
                  </Badge>
                ) : null}
              </div>
            ) : null}
            <StatusBadge
              className="justify-self-start text-left"
              tone={provenance === "verified_sent_pdf" ? "positive" : "neutral"}
            >
              {RESUME_PROVENANCE_LABEL[provenance]}
            </StatusBadge>
            {provenance === "verified_sent_pdf" && props.fields.length > 0 ? (
              <p className="text-xs text-foreground-soft">
                Attached as {props.fields.join(", ")}
              </p>
            ) : null}
            {provenance === "archived_no_pdf_upload_recorded" &&
            attachmentReceipt?.mode === "stored_profile" ? (
              <p
                className="text-xs text-foreground-soft"
                data-attachment-receipt-mode="stored_profile"
              >
                {attachmentReceipt.selectedResumeLabel
                  ? `Submitted with stored profile resume (${attachmentReceipt.selectedResumeLabel}) — no file upload was requested.`
                  : "Submitted with your stored profile resume — no file upload was requested."}
              </p>
            ) : null}
            {provenance === "archived_no_pdf_upload_recorded" &&
            attachmentReceipt?.mode === "no_file_input" ? (
              <p
                className="text-xs text-foreground-soft"
                data-attachment-receipt-mode="no_file_input"
              >
                Submitted on a form with no file upload input (stored profile or
                quick apply).
              </p>
            ) : null}
            {available &&
            resume &&
            "matchesPreflightHash" in resume &&
            resume.matchesPreflightHash ? (
              <p className="text-xs text-foreground-soft">
                Matches the SHA-256 recorded before sending.
              </p>
            ) : null}
            {!available ? (
              <p role="status" className="text-xs text-foreground-soft">
                The archived PDF is unavailable on this computer.
              </p>
            ) : null}
            {props.earlierPdfUpload ? (
              <p className="break-words text-xs text-foreground-soft">
                {props.earlierPdfUpload.fileName} was recorded as a PDF upload
                before this send, on attempt {props.earlierPdfUpload.attempt} ·{" "}
                {formatWhen(props.earlierPdfUpload.recordedAt)}
              </p>
            ) : null}
          </div>
        </div>
        {available ? (
          <div className="flex flex-wrap gap-2">
            <Button
              onClick={() => void act("open")}
              disabled={busy !== null}
              pending={busy === "open"}
              size="toolbar"
              variant="outline"
            >
              <ExternalLink aria-hidden />
              Open PDF
            </Button>
            <Button
              onClick={() => void act("reveal")}
              disabled={busy !== null}
              pending={busy === "reveal"}
              size="toolbar"
              variant="ghost"
            >
              <FolderOpen aria-hidden />
              {SHOW_FILE_LABEL}
            </Button>
          </div>
        ) : null}
      </div>
      {available ? (
        <Disclosure
          summary="Preview PDF"
          summaryClassName="-ml-2"
          open={previewOpen}
          onOpenChange={setPreviewOpen}
        >
          {previewOpen ? (
            <Suspense fallback={<p role="status">Opening the PDF…</p>}>
              <ArchivedPdfPreview id={id} onUnavailable={markUnavailable} />
            </Suspense>
          ) : null}
        </Disclosure>
      ) : null}
      {resume?.textContent ? (
        <Disclosure
          // Without the PDF, the saved words are the record: open them.
          key={provenance}
          defaultOpen={!available}
          summary="Resume text"
          summaryClassName="-ml-2"
          contentClassName="max-h-72 overflow-auto overscroll-contain rounded-(--radius-field) bg-(--surface-well) p-3 text-(length:--text-small) leading-5 whitespace-pre-wrap break-words text-foreground-soft"
        >
          {resume.textContent}
        </Disclosure>
      ) : null}
    </section>
  );
}

/** The letter, a few lines first: the whole of it is one press away. */
function CoverLetter(props: { text: string }) {
  const [full, setFull] = useState(false);
  const long = props.text.length > 420 || props.text.split("\n").length > 6;
  return (
    <section
      aria-label="Cover letter"
      className="grid min-w-0 gap-1.5"
      data-record-section="letter"
    >
      <Subheading
        aside={
          <CopyButton
            label="Copy letter"
            size="toolbar"
            text={props.text}
            variant="ghost"
          />
        }
      >
        Cover letter
      </Subheading>
      <p
        className={cn(
          "max-w-prose whitespace-pre-wrap break-words text-foreground",
          long && !full && "line-clamp-6",
        )}
        data-cover-letter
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
    </section>
  );
}

function AnswerRow(props: {
  answer: ApplicationReviewAnswer;
  details: ApplicationDetails;
  sent: boolean;
}) {
  const { answer, details } = props;
  const text = reviewAnswerText(answer.answer);
  const question = formatReviewLabel(answer.question, answer.source, details);
  const groundedIn = formatReviewGrounding(
    answer.groundedIn,
    answer.source,
    details,
  );
  return (
    <div
      className={cn(
        "group/copy grid min-w-0 gap-0.5 pr-8",
        props.sent && "py-2.5 first:pt-0 last:pb-0",
      )}
      data-answer
    >
      <dt className="text-foreground-soft">{question}</dt>
      <dd className="relative whitespace-pre-wrap break-words text-foreground">
        {text}
        {answer.sourceId?.startsWith("observed.") ? (
          <span className="ml-2 text-xs text-foreground-muted">
            {answer.source}
          </span>
        ) : answer.written ? (
          <span className="ml-2 text-xs text-foreground-muted">
            written for this job
          </span>
        ) : null}
        {groundedIn.length > 0 ? (
          <span className="block text-xs text-foreground-muted">
            Based on {groundedIn.join(" · ")}
          </span>
        ) : null}
        {/* Beside the answer it copies, in the row's right gutter. */}
        <CopyIconButton
          accessibleName={`answer to “${question}”`}
          className="absolute -top-0.5 -right-7"
          text={text}
        />
      </dd>
    </div>
  );
}

function RecordedAnswers({
  answers,
  details,
  sent,
}: {
  answers: ApplicationReviewAnswer[];
  details: ApplicationDetails;
  sent: boolean;
}) {
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const matching = needle
    ? answers.filter((item) =>
        (item.question + "\n" + reviewAnswerText(item.answer))
          .toLowerCase()
          .includes(needle),
      )
    : answers;
  // Every answer, whatever the search shows: the whole form in one paste.
  const allText = answers
    .map(
      (item) =>
        formatReviewLabel(item.question, item.source, details) +
        "\n" +
        reviewAnswerText(item.answer),
    )
    .join("\n\n");
  return (
    <section
      aria-label={sent ? "Submitted answers" : "Recorded answers"}
      className="grid min-w-0 gap-2"
      data-record-section="answers"
    >
      {sent ? (
        <>
          <Subheading
            aside={
              <CopyButton
                accessibleName="answers"
                label="Copy all"
                size="toolbar"
                text={allText}
                variant="ghost"
              />
            }
            count={
              needle
                ? `${matching.length} of ${answers.length}`
                : String(answers.length)
            }
          >
            Submitted answers
          </Subheading>
          {answers.length > 3 ? (
            <label className="relative min-w-0">
              <Search
                aria-hidden
                className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-foreground-muted"
              />
              <Input
                aria-label="Search submitted answers"
                className="h-8 pl-8"
                type="search"
                placeholder="Search questions or answers"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
          ) : null}
        </>
      ) : null}
      {!matching.length ? (
        <p role="status" className="py-2 text-sm text-foreground-soft">
          No matching answers.
        </p>
      ) : (
        <dl
          className={
            sent
              ? // A long form scrolls in place, so the job and the timeline
                // below stay a short scroll away.
                "grid max-h-[28rem] divide-y divide-(--surface-panel-border) overflow-y-auto overscroll-contain"
              : "grid gap-2"
          }
        >
          {matching.map((answer, index) => (
            <AnswerRow
              answer={answer}
              details={details}
              key={answer.fieldKey ?? `${answer.question}:${index}`}
              sent={sent}
            />
          ))}
        </dl>
      )}
    </section>
  );
}

const OUTCOME_LABEL = {
  submitted: "Sent",
  not_submitted: "Not sent",
  outcome_uncertain: "Not sure it went through",
} as const;

const OUTCOME_TONE = {
  submitted: "positive",
  not_submitted: "neutral",
  outcome_uncertain: "warning",
} as const;

const SEND_MUTATION_METHODS = new Set(["POST", "PUT", "PATCH"]);
const TELEMETRY_PATH_RE =
  /(?:^|\/)(?:telemetry|analytics|metrics|beacon|track(?:ing)?|events?|log(?:s|ging)?|rum|sentry|datadog|segment|amplitude|mixpanel|posthog|heap|fullstory|hotjar|gtag|collect|pixel|ping)(?:\/|$|\.)/iu;
const TELEMETRY_HOST_RE =
  /(?:^|\.)(?:google-analytics\.com|analytics\.google\.com|googletagmanager\.com|doubleclick\.net|segment\.(?:io|com)|amplitude\.com|mixpanel\.com|sentry\.io|datadoghq\.(?:com|eu)|posthog\.com|hotjar\.(?:com|io)|fullstory\.com|heapanalytics\.com|clarity\.ms|nr-data\.net|newrelic\.com|intercom\.io|bugsnag\.com|logrocket\.(?:com|io)|plausible\.io|statsig\.com|launchdarkly\.com|facebook\.(?:com|net)|ads\.|px\.|pixel\.)/iu;

function isObservedSendRequest(request: {
  method: string;
  host: string;
  path: string;
  status: number | null;
  finalSubmit: boolean;
}): boolean {
  if (request.finalSubmit) return true;
  if (!SEND_MUTATION_METHODS.has(request.method.toUpperCase())) return false;
  if (request.status === null || request.status < 200 || request.status >= 300)
    return false;
  if (
    TELEMETRY_HOST_RE.test(request.host) ||
    TELEMETRY_PATH_RE.test(request.path)
  )
    return false;
  return true;
}

/**
 * Whether the record shows at all, and whether it is a send. Shared with the
 * detail, whose jump links name only the sections the record draws.
 */
export function describeRecord(details: ApplicationDetails): {
  sent: boolean;
  card: ApplicationReviewCard | null;
} | null {
  const { reviewCard: card, receipt, application } = details;
  // Only what reached a form: before any page was filled (a run that could
  // not open the job's page) the resume alone was listed under "What Apply
  // filled in", beside "Nothing was sent".
  if (
    !card &&
    !receipt &&
    application.state !== "submitted" &&
    !application.submittedAt
  )
    return null;
  const hasFilledContent = Boolean(
    card?.answers.length || card?.attachments.length || card?.letter,
  );
  if (
    (application.state === "skipped" ||
      application.state === "blocked" ||
      application.state === "stopped" ||
      isUnfilledDeclinedApplication(details)) &&
    !receipt &&
    !hasFilledContent
  )
    return null;
  const sent =
    receipt?.outcome === "submitted" ||
    (!receipt &&
      (application.state === "submitted" || application.submittedAt !== null));
  return { sent, card };
}

/**
 * What Apply put on the form, and its receipt once sent. Read-only: it shows
 * what the run recorded, and nothing here can change or send it.
 */
export function SentReview(props: { details: ApplicationDetails }) {
  const record = describeRecord(props.details);
  if (!record) return null;
  const { sent, card } = record;
  const { receipt } = props.details;
  // One line per file: a form that asks for the same PDF twice ("Resume"
  // and "Your CV") lists it once, under both of the form's names.
  const files: { fileName: string; labels: string[] }[] = [];
  for (const { label, fileName } of card?.attachments ?? []) {
    const same = files.find((entry) => entry.fileName === fileName);
    if (!same) files.push({ fileName, labels: [label] });
    else if (!same.labels.includes(label)) same.labels.push(label);
  }
  const resume = props.details.sentResume;
  const verifiedFileName =
    resume?.provenance === "verified_sent_pdf" ? resume.fileName : null;
  const resumeFields =
    files.find((file) => file.fileName === verifiedFileName)?.labels ?? [];
  const otherFiles = files.filter((file) => file.fileName !== verifiedFileName);
  const personConfirmed =
    sent &&
    receipt?.evidence.some((entry) => entry.kind === "operator_confirmation");

  const receiptBlock = receipt ? (
    <div className="grid min-w-0 gap-1.5" data-submission-receipt>
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <StatusBadge tone={OUTCOME_TONE[receipt.outcome]}>
          {OUTCOME_LABEL[receipt.outcome]}
        </StatusBadge>
        <span className="text-xs text-foreground-soft">
          {`Tried ${formatWhen(receipt.attemptedAt)}`}
          {receipt.verifiedAt
            ? ` · ${personConfirmed ? "you confirmed" : "site confirmed"} ${formatWhen(receipt.verifiedAt)}`
            : ""}
        </span>
      </div>
      {receipt.outcome === "outcome_uncertain" ? (
        <p className="text-xs text-foreground-soft">
          {receipt.browserAction
            ? receipt.browserAction.requestsAfterClick?.some(
                isObservedSendRequest,
              )
              ? "A send request was observed, but the site has not confirmed receipt. Nestor will not send it again automatically."
              : "No application request or receipt was confirmed after the press. Nestor will not send it again automatically."
            : "A press was recorded, but receipt is unconfirmed. Check the site before marking the outcome."}
        </p>
      ) : null}
      {receipt.evidence.length > 0 ? (
        <ul className="grid gap-0.5 border-l-2 border-(--surface-panel-border) pl-3">
          {receipt.evidence.map((entry) => (
            <li className="text-xs text-foreground-soft" key={entry.id}>
              {entry.summary}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  ) : null;

  const filledLine = card ? (
    <p className="text-xs text-foreground-soft">
      {`Filled on ${card.siteLabel} · ${formatWhen(card.preparedAt)}`}
    </p>
  ) : null;

  const otherFilesList =
    otherFiles.length > 0 ? (
      <ul className="grid min-w-0 gap-1.5">
        {otherFiles.map((file) => (
          <li className="flex min-w-0 items-baseline gap-2" key={file.fileName}>
            <Paperclip
              aria-hidden
              className="size-3.5 shrink-0 translate-y-0.5 text-foreground-muted"
            />
            <span className="grid min-w-0 gap-0.5">
              <span className="min-w-0 break-words text-foreground">
                {file.fileName}
              </span>
              <span className="text-xs text-foreground-soft">
                {file.labels.join(", ")}
                {sent && /\.pdf$/iu.test(file.fileName)
                  ? " · No archived copy linked to this attachment."
                  : ""}
              </span>
            </span>
          </li>
        ))}
      </ul>
    ) : null;

  const waiting =
    card &&
    props.details.application.state !== "blocked" &&
    card.waitingOnYou.length > 0 ? (
      // Body text with an amber marker: a run of amber prose read as a
      // warning banner, where amber only means "waiting on you".
      <ul className="grid gap-0.5 text-foreground">
        {card.waitingOnYou.map((item) => (
          <li className="flex items-baseline gap-2" key={item}>
            <span
              aria-hidden="true"
              className="size-1.5 shrink-0 -translate-y-0.5 rounded-full bg-(--warning-text)"
            />
            <span className="min-w-0">{item}</span>
          </li>
        ))}
      </ul>
    ) : null;

  const visibleAnswers = (card?.answers ?? []).filter(
    (item) => !isNonApplicationFormNoiseAnswer(item, card?.pageUrl),
  );
  if (!sent)
    return (
      // The detail's one disclosure style for work in progress: the same
      // quiet summary as "Log a reply…", contents indented under the chevron.
      <Disclosure
        className="text-sm"
        contentClassName="grid gap-3 pl-7.5"
        defaultOpen
        key="filled"
        summary="What Apply filled in"
      >
        {props.details.application.state === "ready" &&
        card?.intermediateSaved ? (
          <p className="text-foreground-soft">
            Earlier answers or attachments were saved on the employer’s site.
            This application has not been sent. Review it before you send.
          </p>
        ) : null}
        {receiptBlock}
        {filledLine}
        {files.length > 0 ? (
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
            {files.map((file) => (
              <div className="contents" key={file.fileName}>
                <dt className="text-foreground-soft">
                  {file.labels.join(", ")}
                </dt>
                <dd className="min-w-0 break-words">{file.fileName}</dd>
              </div>
            ))}
          </dl>
        ) : null}
        {waiting}
        {card?.letter ? <CoverLetter text={card.letter.text} /> : null}
        {visibleAnswers.length ? (
          <RecordedAnswers
            answers={visibleAnswers}
            details={props.details}
            sent={false}
          />
        ) : null}
      </Disclosure>
    );

  return (
    <section
      aria-labelledby={`sent-record-${props.details.application.id}`}
      className="grid min-w-0 gap-5 text-sm"
      data-sent-record
      data-record-section="sent"
    >
      <div className="grid min-w-0 gap-2">
        <h3
          className="font-display text-(length:--text-heading-3) font-semibold text-(--text-headline) outline-none"
          id={`sent-record-${props.details.application.id}`}
          tabIndex={-1}
        >
          What was sent
        </h3>
        {receiptBlock}
        {!receipt ? (
          <p className="text-xs text-foreground-soft">
            No submission receipt was recorded.
          </p>
        ) : null}
        {filledLine}
      </div>
      <ResumeFile
        key={props.details.application.id}
        attachmentReceipt={card?.attachmentReceipt}
        fields={resumeFields}
        id={props.details.application.id}
        resume={resume}
        earlierPdfUpload={props.details.earlierPdfUpload}
      />
      {otherFilesList ? (
        <div className="grid min-w-0 gap-1.5">
          <Subheading>
            {verifiedFileName ? "Other attachments" : "Attachments"}
          </Subheading>
          {otherFilesList}
        </div>
      ) : null}
      {waiting}
      {card?.letter ? <CoverLetter text={card.letter.text} /> : null}
      {visibleAnswers.length ? (
        <RecordedAnswers
          answers={visibleAnswers}
          details={props.details}
          sent
        />
      ) : (
        <section
          aria-label="Submitted answers"
          className="grid min-w-0 gap-1"
          data-record-section="answers"
        >
          <Subheading>Submitted answers</Subheading>
          <p className="text-sm text-foreground-soft">
            Submitted answers were not recorded for this application.
          </p>
        </section>
      )}
    </section>
  );
}
