import type { ApplicationDetails, TrackerRow } from "@nestor/contracts";
import { Check } from "lucide-react";
import { plural } from "../../lists";
import { formProgress } from "./form-progress";
import {
  hasFinalSubmitRequest,
  originalSentAtForReceipt,
} from "./send-receipt";
import { formatWhen } from "../tracking/tracker-format";

function recordedForm(work: ApplicationDetails | null) {
  const earlier = work?.earlierSendForm;
  if (
    earlier &&
    (earlier.filledFieldCount || earlier.attachedFileNames.length)
  ) {
    return {
      earlier: true,
      fields: earlier.filledFieldCount,
      attached: earlier.attachedFileNames,
      retained: [],
      preparedAt: null,
      hasLetter: false,
    };
  }
  const card = work?.reviewCard ?? null;
  const files = card?.attachments ?? [];
  return {
    earlier: false,
    fields: formProgress(card).answers.length,
    attached: files
      .filter((file) => !file.retained)
      .map((file) => file.fileName),
    retained: files
      .filter((file) => file.retained)
      .map((file) => file.fileName),
    preparedAt: card?.preparedAt ?? null,
    hasLetter: Boolean(card?.letter),
  };
}

function formSteps(work: ApplicationDetails | null) {
  const { earlier, fields, attached, retained, preparedAt, hasLetter } =
    recordedForm(work);
  const steps = [
    fields > 0
      ? { label: `Filled ${plural(fields, "field")}`, at: preparedAt }
      : null,
    attached.length
      ? {
          label: `${earlier ? "On the form" : "Attached"}: ${[...new Set(attached)].join(", ")}`,
          at: preparedAt,
        }
      : null,
    retained.length
      ? {
          label: `Already on the form: ${[...new Set(retained)].join(", ")}`,
          at: preparedAt,
        }
      : null,
    hasLetter ? { label: "Added a cover letter", at: preparedAt } : null,
  ].filter((step) => step !== null);
  return { earlier: Boolean(earlier), steps };
}

function sendStep(row: TrackerRow, work: ApplicationDetails | null) {
  if (work?.receipt) {
    const { receipt } = work;
    if (receipt.outcome === "submitted") {
      return { label: "Sent", at: originalSentAtForReceipt(work, receipt) };
    }
    return hasFinalSubmitRequest(receipt)
      ? { label: "Send pressed", at: receipt.attemptedAt }
      : null;
  }
  const lane = work?.application.status.lane ?? row.lane;
  return lane === "sent"
    ? { label: "Sent", at: work?.application.submittedAt ?? row.appliedAt }
    : null;
}

export function ApplicationSoFar({
  row,
  work,
  recordedProgress,
}: {
  row: TrackerRow;
  work: ApplicationDetails | null;
  recordedProgress: string | null;
}) {
  const { earlier, steps } = formSteps(work);
  const send = sendStep(row, work);
  if (send) steps.push(send);
  return steps.length || recordedProgress ? (
    <section className="grid gap-2 text-(length:--text-small)">
      <h3 className="font-semibold">So far</h3>
      {earlier && steps.length ? (
        <p className="text-foreground-soft">
          From the attempt that pressed Send.
        </p>
      ) : null}
      {!steps.length && recordedProgress ? (
        <p className="text-foreground-soft">
          Nothing is recorded on the form yet.
        </p>
      ) : null}
      <ul className="grid gap-1">
        {steps.map((step) => (
          <li
            key={step.label}
            className="flex items-baseline justify-between gap-2"
          >
            <span className="flex min-w-0 items-start gap-2">
              <Check
                aria-hidden
                className="size-4 shrink-0 text-(--success-text)"
              />
              {step.label}
            </span>
            {step.at ? (
              <time
                className="shrink-0 tabular-nums text-foreground-muted"
                dateTime={step.at}
              >
                {formatWhen(step.at)}
              </time>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  ) : null;
}
