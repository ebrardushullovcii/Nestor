import type { ApplicationDetails } from "@nestor/contracts";
import { Disclosure } from "@renderer/components/ui/disclosure";
import { StatusBadge } from "../../shared/notices/status-badge";
import {
  evidenceDestination,
  evidenceSource,
  formatReceiptMoment,
  hasRecordedChecker,
  isReopenedForCheck,
  receiptBasis,
  receiptCheckPages,
  receiptCheckSource,
  receiptCheckedBy,
  unavailableReceiptSources,
} from "./receipt-basis";
import { formatWhen } from "../timeline/tracker-format";
import { pageHost } from "./record-description";

// The ledger's outcome, as recorded. What it rests on is the timing line and
// each note's source, never a verdict read from the notes' words.
const OUTCOME_LABEL = {
  submitted: "Recorded as sent",
  not_submitted: "Not sent",
  outcome_uncertain: "Not sure it went through",
} as const;

const OUTCOME_TONE = {
  submitted: "positive",
  not_submitted: "neutral",
  outcome_uncertain: "warning",
} as const;

/**
 * Finds the original confirmed-send timestamp for a re-confirmed receipt so
 * attempt, original sent, and later check dates stay distinct on screen.
 */
export function originalSentAtForReceipt(
  details: ApplicationDetails,
  receipt: NonNullable<ApplicationDetails["receipt"]>,
): string | null {
  if (receipt.outcome !== "submitted") return null;
  const sameCallSubmitted = (details.sendHistory ?? []).filter(
    (entry) =>
      entry.idempotencyKey === receipt.idempotencyKey &&
      entry.outcome === "submitted",
  );
  const earliest = sameCallSubmitted[0];
  if (earliest && earliest.id !== receipt.id) {
    return earliest.verifiedAt ?? earliest.attemptedAt;
  }
  return details.application.submittedAt;
}

/**
 * The words the person typed when reopening, from the format the reopen
 * record writes ("…for checking: <their note>", or an older build's
 * `Their note: “…”`). The rest of that summary is Nestor's wording, so the
 * top-level view shows only their note. Raw evidence stays verbatim inside
 * Send history.
 */
function extractReopenUserNote(
  summary: string,
): { text: string; typedByPerson: boolean } | null {
  const trimmed = summary.trim();
  const modern = /^The person reopened this send for checking:\s*(.+)$/u.exec(
    trimmed,
  );
  if (modern?.[1]?.trim())
    return { text: modern[1].trim(), typedByPerson: true };
  const legacy = /Their note:\s*[“"](.+)[”"]\s*$/u.exec(trimmed);
  if (legacy?.[1]?.trim())
    return { text: legacy[1].trim(), typedByPerson: true };
  if (trimmed.startsWith("The person reopened this send for checking")) {
    return null;
  }
  return trimmed ? { text: trimmed, typedByPerson: false } : null;
}

export function SendReceipt({
  receipt,
  originalSentAt = null,
  inHistory = false,
  record,
  omitTried = false,
  omitRequestLine = false,
  omitOutcomeBadge = false,
  emailConfirmed = false,
  position,
}: {
  receipt: NonNullable<ApplicationDetails["receipt"]>;
  originalSentAt?: string | null;
  inHistory?: boolean;
  /**
   * In Send history: whether this record is the one the ledger holds in
   * effect now, or one a later revision of the same send replaced.
   */
  record?: "current" | "replaced";
  /** The send's group heading already names when it was tried. */
  omitTried?: boolean;
  /** An earlier revision of this send already showed the same request line. */
  omitRequestLine?: boolean;
  /** EvidenceReview directly above already displays the delivery StatusBadge. */
  omitOutcomeBadge?: boolean;
  emailConfirmed?: boolean;
  /** In Send history: this record's place among its send's records. */
  position?: { index: number; count: number };
}) {
  const reopened = isReopenedForCheck(receipt);
  const basis = receiptBasis(receipt);
  const checkedBy = receiptCheckedBy(receipt);
  // Send history tells apart records written within the same minute.
  const when = inHistory ? formatReceiptMoment : formatWhen;
  const { timingLine } = receiptTiming({
    when,
    receipt,
    originalSentAt,
    checkedBy,
    reopened,
    omitTried,
  });
  const { evidenceList } = receiptEvidenceList({
    receipt,
    when,
    reopened,
    inHistory,
  });
  // A record with no recorded checker is shown as recorded, not as a
  // confirmation: it carries no positive weight.
  const tone =
    receipt.outcome === "submitted" && !hasRecordedChecker(receipt)
      ? "neutral"
      : OUTCOME_TONE[receipt.outcome];

  return (
    <div
      className="grid min-w-0 gap-1.5"
      data-submission-receipt
      data-outcome={receipt.outcome}
      data-receipt-basis={basis}
      data-outcome-tone={tone}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <ReceiptRevisionMarkers position={position} record={record} />
        {omitOutcomeBadge ? null : (
          <StatusBadge tone={tone}>
            {reopened
              ? "Reopened for checking"
              : OUTCOME_LABEL[receipt.outcome]}
          </StatusBadge>
        )}
        {timingLine ? (
          <span className="text-xs text-foreground-soft">{timingLine}</span>
        ) : null}
      </div>
      {!omitRequestLine && hasFinalSubmitRequest(receipt) ? (
        <p className="text-(length:--text-small) leading-5 text-foreground-soft">
          The browser recorded a submission request. Receipt is unconfirmed.
        </p>
      ) : null}
      {emailConfirmed && basis === "model" && evidenceList ? (
        <Disclosure summary="View AI receipt note" summaryClassName="-ml-2">
          {evidenceList}
        </Disclosure>
      ) : (
        evidenceList
      )}
    </div>
  );
}

export function hasFinalSubmitRequest(
  receipt: NonNullable<ApplicationDetails["receipt"]>,
): boolean {
  return (
    receipt.outcome === "outcome_uncertain" &&
    Boolean(
      receipt.browserAction?.requestsAfterClick?.some(
        (request) => request.finalSubmit,
      ),
    )
  );
}

function receiptTiming({
  when,
  receipt,
  originalSentAt,
  checkedBy,
  reopened,
  omitTried,
}: {
  when: (iso: string | null) => string;
  receipt: NonNullable<ApplicationDetails["receipt"]>;
  originalSentAt: string | null;
  checkedBy: string;
  reopened: boolean;
  omitTried: boolean;
}) {
  const triedText = when(receipt.attemptedAt);
  // When this record was tried, then what it records after that.
  const after: string[] = [];
  if (receipt.outcome === "submitted") {
    confirmedReceiptMoments({
      originalSentAt,
      when,
      receipt,
      after,
      checkedBy,
    });
  } else if (reopened) {
    const reopenedAt = receipt.evidence[0]?.observedAt
      ? when(receipt.evidence[0].observedAt)
      : null;
    if (reopenedAt) after.push(`you reopened it ${reopenedAt}`);
  } else if (receipt.outcome === "not_submitted") {
    const checkedAt =
      receipt.verifiedAt ?? receipt.evidence[0]?.observedAt ?? null;
    if (checkedAt) after.push(`${checkedBy} ${when(checkedAt)}`);
  } else {
    const checkedAt = receipt.evidence[0]?.observedAt ?? null;
    const checkedText = checkedAt ? when(checkedAt) : null;
    if (checkedText && checkedText !== triedText)
      after.push(`${checkedBy} ${checkedText}`);
  }
  const timingLine = (
    omitTried ? after : [`Tried ${triedText}`, ...after]
  ).join(" · ");

  return { timingLine };
}

function receiptEvidenceList({
  receipt,
  when,
  reopened,
  inHistory,
}: {
  receipt: NonNullable<ApplicationDetails["receipt"]>;
  when: (iso: string | null) => string;
  reopened: boolean;
  inHistory: boolean;
}) {
  // Moments the timing line already gives; an evidence entry observed at
  // another moment says when, in Send history.
  const shownMoments = new Set(
    [receipt.attemptedAt, receipt.verifiedAt, receipt.evidence[0]?.observedAt]
      .filter((value): value is string => Boolean(value))
      .map((value) => when(value)),
  );

  const visibleEvidence = (
    reopened && !inHistory
      ? receipt.evidence.flatMap((entry) => {
          const note = extractReopenUserNote(entry.summary);
          return note
            ? [{ entry, text: note.text, typedByPerson: note.typedByPerson }]
            : [];
        })
      : receipt.evidence.map((entry) => ({
          entry,
          text: entry.summary,
          typedByPerson: false,
        }))
  ).map(({ entry, text, typedByPerson }) => {
    const noted = inHistory ? when(entry.observedAt) : "";
    return {
      id: entry.id,
      kind: entry.kind,
      source: typedByPerson ? "Your note" : evidenceSource(entry, receipt),
      text,
      check: entry.receiptCheck ? receiptCheckSource(entry.receiptCheck) : null,
      pages: entry.receiptCheck ? receiptCheckPages(entry.receiptCheck) : [],
      unavailable: entry.receiptCheck
        ? unavailableReceiptSources(entry.receiptCheck)
        : null,
      // Older evidence can point to either the form or the confirmation page.
      destination:
        entry.kind === "operator_confirmation"
          ? null
          : evidenceDestination(entry),
      notedAt: noted && !shownMoments.has(noted) ? noted : null,
    };
  });
  const evidenceList =
    visibleEvidence.length > 0 ? (
      <ul className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-0.5 border-l-2 border-(--surface-panel-border) pl-3">
        {visibleEvidence.map((entry) => (
          <li
            // Long confirmation quotes and URLs wrap inside the pane
            // instead of pushing it wider than the detail (D1/D2).
            className="min-w-0 wrap-anywhere text-(length:--text-small) leading-5 text-foreground-soft"
            key={entry.id}
            data-evidence-kind={entry.kind}
          >
            {entry.check && (
              <span className="block font-medium">{entry.check}</span>
            )}
            {entry.unavailable && (
              <span className="block">{entry.unavailable}</span>
            )}
            <span className="text-foreground-muted">{entry.source}: </span>
            <span data-evidence-note>{entry.text}</span>
            {entry.pages.map((page) => (
              <span
                className="block truncate text-foreground-muted"
                data-receipt-check-page
                key={page}
                title={page}
              >
                {`Page open during check: ${pageHost(page) ?? page}`}
              </span>
            ))}
            {entry.destination && !entry.pages.includes(entry.destination) && (
              <span
                className="block truncate text-foreground-muted"
                data-evidence-destination
                title={entry.destination}
              >
                {`Recorded page: ${pageHost(entry.destination) ?? entry.destination}`}
              </span>
            )}
            {entry.notedAt && (
              <span className="block text-foreground-muted">{`Noted ${entry.notedAt}`}</span>
            )}
          </li>
        ))}
      </ul>
    ) : null;

  return { evidenceList };
}

function ReceiptRevisionMarkers({
  position,
  record,
}: {
  position: { index: number; count: number } | undefined;
  record: "current" | "replaced" | undefined;
}) {
  return (
    <>
      {position ? (
        <span
          className="text-xs tabular-nums text-foreground-muted"
          data-send-history-position={position.index}
        >
          {`Record ${position.index} of ${position.count}`}
        </span>
      ) : null}
      {record ? (
        <span
          className={
            record === "current"
              ? "text-xs font-medium text-foreground"
              : "text-xs text-foreground-muted"
          }
          data-send-history-record={record}
        >
          {record === "current" ? "In effect" : "Replaced"}
        </span>
      ) : null}
    </>
  );
}

function confirmedReceiptMoments({
  originalSentAt,
  when,
  receipt,
  after,
  checkedBy,
}: {
  originalSentAt: string | null;
  when: (iso: string | null) => string;
  receipt: NonNullable<ApplicationDetails["receipt"]>;
  after: string[];
  checkedBy: string;
}) {
  const sentText = originalSentAt ? when(originalSentAt) : null;
  const verifiedText = receipt.verifiedAt ? when(receipt.verifiedAt) : null;
  if (sentText && verifiedText && sentText !== verifiedText)
    after.push(`first recorded ${sentText}`);
  if (verifiedText) after.push(`${checkedBy} ${verifiedText}`);
}
