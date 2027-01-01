import type {
  ApplicationAfterPressObservation,
  ApplicationDetails,
} from "@nestor/contracts";
import { Disclosure } from "@renderer/components/ui/disclosure";
import { CopyButton } from "../../shared/tools/copy-button";
import { evidenceDestination } from "./receipt-basis";
import { formatWhen } from "../tracking/tracker-format";
import { pageHost } from "./record-description";

interface PostSendPageEvidenceItem {
  pageText: string;
  title: string | null;
  pageUrl: string | null;
  observedAt: string | null;
  headings: readonly string[];
}

type ApplicationDetailsWithPostSendEvidence = ApplicationDetails & {
  postSendPages?: readonly ApplicationAfterPressObservation[] | undefined;
  postSendEvidence?: readonly ApplicationAfterPressObservation[] | undefined;
  afterPress?: readonly ApplicationAfterPressObservation[] | undefined;
  confirmationPageText?: string | null | undefined;
  pageText?: string | null | undefined;
};

/**
 * Extracts persisted post-send employer pageText evidence from application
 * details (post-press page observations, receipt evidence pageText, or raw
 * post-submit page detail not already shown verbatim in evidence summaries).
 */
function extractPostSendPageEvidence(
  details: ApplicationDetails,
): PostSendPageEvidenceItem[] {
  const extended = details as ApplicationDetailsWithPostSendEvidence;
  const items: PostSendPageEvidenceItem[] = [];
  const seen = new Set<string>();
  const add = (item: PostSendPageEvidenceItem) => {
    const text = item.pageText.trim();
    if (!text || seen.has(text)) return;
    seen.add(text);
    items.push({ ...item, pageText: text });
  };

  collectObservedPages({ extended, add });

  for (const direct of [extended.confirmationPageText, extended.pageText]) {
    if (typeof direct === "string" && direct.trim()) {
      add({
        pageText: direct,
        title: null,
        pageUrl: null,
        observedAt:
          details.receipt?.verifiedAt ?? details.receipt?.attemptedAt ?? null,
        headings: [],
      });
    }
  }

  collectReceiptPages({ details, add });

  return items;
}

export function PostSendPageEvidence({
  details,
}: {
  details: ApplicationDetails;
}) {
  const items = extractPostSendPageEvidence(details);
  if (items.length === 0) return null;
  return (
    <Disclosure
      className="text-xs"
      contentClassName="grid gap-2.5 pt-1"
      summary={
        items.length === 1
          ? "Employer confirmation page"
          : `Employer confirmation page (${items.length})`
      }
      summaryClassName="-ml-2"
    >
      <div className="grid gap-2.5" data-post-send-evidence>
        {items.map((item, index) => {
          const meta = [
            item.title,
            item.pageUrl ? (pageHost(item.pageUrl) ?? item.pageUrl) : null,
            item.observedAt ? formatWhen(item.observedAt) : null,
          ]
            .filter(Boolean)
            .join(" · ");
          return (
            <div
              className="grid min-w-0 gap-1.5 rounded-(--radius-field) bg-(--surface-well) p-3"
              key={`${item.observedAt ?? ""}:${index}`}
            >
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 wrap-anywhere text-xs text-foreground-muted">
                  {meta || "Saved employer page text"}
                </span>
                <CopyButton
                  accessibleName="employer confirmation page text"
                  label="Copy text"
                  size="toolbar"
                  text={item.pageText}
                  variant="ghost"
                />
              </div>
              <div
                className="max-h-64 overflow-auto overscroll-contain whitespace-pre-wrap wrap-anywhere text-(length:--text-small) leading-5 text-foreground-soft"
                data-post-send-page-text
              >
                {item.pageText}
              </div>
            </div>
          );
        })}
      </div>
    </Disclosure>
  );
}

function collectObservedPages({
  extended,
  add,
}: {
  extended: ApplicationDetailsWithPostSendEvidence;
  add: (item: PostSendPageEvidenceItem) => void;
}) {
  const observationLists = [
    extended.postSendPages,
    extended.postSendEvidence,
    extended.afterPress,
  ];
  for (const list of observationLists) {
    if (!list) continue;
    for (const obs of list) {
      if (obs && typeof obs.pageText === "string" && obs.pageText.trim()) {
        add({
          pageText: obs.pageText,
          title: obs.title?.trim() || null,
          pageUrl: obs.pageUrl?.trim() || null,
          observedAt: obs.observedAt?.trim() || null,
          headings: obs.headings ?? [],
        });
      }
    }
  }
}

function collectReceiptPages({
  details,
  add,
}: {
  details: ApplicationDetails;
  add: (item: PostSendPageEvidenceItem) => void;
}) {
  const receipts = [
    ...(details.receipt ? [details.receipt] : []),
    ...(details.otherSendReceipts ?? []),
  ];
  for (const receipt of receipts) {
    const shownSummaries = new Set(
      receipt.evidence.map((entry) => entry.summary.trim()),
    );
    for (const entry of receipt.evidence) {
      const record = entry as Record<string, unknown>;
      if (typeof record.pageText === "string" && record.pageText.trim()) {
        add({
          pageText: record.pageText,
          title: null,
          pageUrl: evidenceDestination(entry),
          observedAt: entry.observedAt,
          headings: [],
        });
      }
    }
    const detailText = receipt.browserAction?.detail?.trim();
    if (detailText && !shownSummaries.has(detailText)) {
      add({
        pageText: detailText,
        title: null,
        pageUrl: receipt.evidence[0]
          ? evidenceDestination(receipt.evidence[0])
          : null,
        observedAt: receipt.verifiedAt ?? receipt.attemptedAt,
        headings: [],
      });
    }
  }
}
