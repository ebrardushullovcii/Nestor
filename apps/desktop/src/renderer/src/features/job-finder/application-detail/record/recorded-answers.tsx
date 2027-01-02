import { useState } from "react";
import type {
  ApplicationDetails,
  ApplicationReviewAnswer,
} from "@nestor/contracts";
import { Search } from "lucide-react";
import { Input } from "@renderer/components/ui/input";
import { CopyButton, CopyIconButton } from "../../shared/tools/copy-button";
import {
  formatReviewGrounding,
  formatReviewLabel,
} from "../../shared/notices/handoff-text";
import { cn } from "@renderer/lib/cn";
import { Subheading } from "./record-heading";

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

/** An internal key such as `profile.workArrangement`, with no words around it. */
const INTERNAL_KEY = /^[a-z][A-Za-z0-9]*(?:\.[A-Za-z0-9_-]+)*$/u;

/**
 * The recorded source in words. Known fact keys get their profile names; any
 * other bare internal key is spelled out ("profile work arrangement") rather
 * than shown in camelCase. Anything else is kept exactly as recorded.
 */
function readableSource(
  answer: ApplicationReviewAnswer,
  details: ApplicationDetails,
): string {
  const source =
    formatReviewGrounding([answer.source], answer.source, details)[0] ??
    formatReviewLabel(answer.source, answer.source, details);
  if (!INTERNAL_KEY.test(source) || !/[.A-Z_]/u.test(source)) return source;
  return source
    .replace(/([a-z0-9])([A-Z])/gu, "$1 $2")
    .replace(/[._-]+/gu, " ")
    .toLowerCase()
    .trim();
}

/**
 * Where the record says an answer came from, in the run's own words. A stored
 * profile fact or saved answer the run cited reads "based on …". An answer
 * Apply chose for this application, a value shown on the form, and a value
 * recorded without a source each keep the phrase the run recorded. Nothing
 * here is inferred from the question or the value.
 */
function answerAttribution(
  answer: ApplicationReviewAnswer,
  details: ApplicationDetails,
): string {
  const source = readableSource(answer, details);
  const storedSource =
    !answer.written &&
    (answer.sourceId?.startsWith("profile.") ||
      answer.sourceId?.startsWith("answerLibrary.")) &&
    answer.source !== "chosen for this application";
  return storedSource ? `based on ${source}` : source;
}

export function AnswerRow(props: {
  answer: ApplicationReviewAnswer;
  details: ApplicationDetails;
  sent: boolean;
  profileOnly?: boolean;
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
        "group/copy grid min-w-0 gap-0.5",
        props.sent && "py-2.5 first:pt-0 last:pb-0",
      )}
      data-answer={props.profileOnly ? undefined : true}
      data-profile-detail={props.profileOnly || undefined}
    >
      <dt className="pr-8 text-foreground-soft">{question}</dt>
      <dd className="relative min-w-0 pr-8 whitespace-pre-wrap wrap-anywhere text-foreground">
        {text}
        {/* Profile details to copy are introduced as coming from the profile.
            Real spaces keep the value and its source apart when read aloud. */}
        {props.profileOnly ? null : (
          <>
            {" "}
            <span
              className="ml-1.5 text-xs text-foreground-muted"
              data-answer-source
            >
              {answerAttribution(answer, details)}
            </span>
          </>
        )}
        {groundedIn.length > 0 ? " " : null}
        {groundedIn.length > 0 ? (
          <span className="block text-xs text-foreground-muted">
            Based on {groundedIn.join(" · ")}
          </span>
        ) : null}
        {/* Beside the answer it copies, in the row's right gutter. */}
        <CopyIconButton
          accessibleName={`answer to “${question}”`}
          className="absolute -top-0.5 right-1"
          text={text}
        />
      </dd>
    </div>
  );
}

export function RecordedAnswers({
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
  // The run records every field it filled on the site's pages, which on a
  // job board can include signing up and the board's own profile.
  const recordedFieldsNote = (
    <p className="text-xs text-foreground-soft" data-recorded-fields-note>
      Fields Apply recorded on the site’s pages for this job. They can include
      account sign-up and site profile fields, not only answers sent to the
      employer.
    </p>
  );
  return (
    <section
      aria-label="Recorded answers"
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
            Recorded answers
          </Subheading>
          {recordedFieldsNote}
          {answers.length > 3 ? (
            <label className="relative min-w-0">
              <Search
                aria-hidden
                className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-foreground-muted"
              />
              <Input
                aria-label="Search recorded answers"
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
      {sent ? null : recordedFieldsNote}
    </section>
  );
}
