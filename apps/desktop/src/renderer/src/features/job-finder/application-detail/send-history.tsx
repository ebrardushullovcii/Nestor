import type { ApplicationDetails } from "@nestor/contracts";
import { Disclosure } from "@renderer/components/ui/disclosure";
import { formatReceiptMoment } from "./receipt-basis";
import { SendReceipt, hasFinalSubmitRequest } from "./send-receipt";

type SendHistoryRecord = NonNullable<ApplicationDetails["sendHistory"]>[number];

/**
 * The ledger's records grouped by send call (one idempotency key is one press
 * of the employer's submit), oldest first. Later records of a call revise
 * that one send; they are not further sends.
 */
function groupSendHistory(
  history: readonly SendHistoryRecord[],
): SendHistoryRecord[][] {
  const groups = new Map<string, SendHistoryRecord[]>();
  for (const entry of history) {
    const group = groups.get(entry.idempotencyKey);
    if (group) group.push(entry);
    else groups.set(entry.idempotencyKey, [entry]);
  }
  return [...groups.values()];
}

/**
 * Each send's number: its place in the order the sends were made, 1 for the
 * first, whatever order they are listed in. The receipts are listed with the
 * one in effect first and the rest newest first, the send history oldest
 * first; one send has the same number in both.
 */
export function sendNumbers(
  receipts: readonly Pick<SendHistoryRecord, "attemptedAt">[],
): number[] {
  const numbers = new Array<number>(receipts.length);
  receipts
    .map((entry, listed) => ({ at: Date.parse(entry.attemptedAt), listed }))
    // Sends recorded at the same moment keep their listed order, later first.
    .sort((a, b) => a.at - b.at || b.listed - a.listed)
    .forEach(({ listed }, made) => {
      numbers[listed] = made + 1;
    });
  return numbers;
}

function countLabel(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/**
 * Every ledger record of the application's sends, oldest first, grouped by
 * the send each one belongs to, so the original evidence stays readable after
 * a send is checked, reopened or settled again, and a revision of one send is
 * never read as another send.
 */
export function SendHistory({ details }: { details: ApplicationDetails }) {
  const history = details.sendHistory ?? [];
  if (history.length === 0) return null;
  // The ledger names the record in effect for each send. Older payloads
  // without that list fall back to the receipts shown above.
  const current = new Set(
    details.sendHistoryInEffect ??
      [details.receipt, ...(details.otherSendReceipts ?? [])].flatMap(
        (entry) => (entry ? [entry.id] : []),
      ),
  );
  const groups = groupSendHistory(history);
  return (
    <Disclosure
      summary={`Send history (${countLabel(
        groups.length,
        "send attempt",
        "send attempts",
      )}, ${countLabel(history.length, "record", "records")})`}
      summaryClassName="-ml-2"
    >
      <ol className="grid gap-4" data-send-history>
        {groups.map((group, index) => {
          const first = group[0]!;
          // Only a send whose record in effect is known gets in effect and
          // replaced labels; the rest are shown as recorded.
          const known = group.some((entry) => current.has(entry.id));
          return (
            <li
              key={first.idempotencyKey}
              className="grid min-w-0 gap-2"
              data-send-history-attempt={index + 1}
            >
              <p className="text-xs font-medium text-foreground">
                {groups.length > 1
                  ? `Send attempt ${index + 1} of ${groups.length}`
                  : "Send attempt"}
                <span className="font-normal text-foreground-soft">
                  {` · tried ${formatReceiptMoment(first.attemptedAt)}`}
                  {group.length > 1
                    ? ` · ${group.length} revisions of one record`
                    : ""}
                </span>
              </p>
              <ol className="grid gap-2.5">
                {group.map((entry, revision) => {
                  const previous = group[revision - 1];
                  return (
                    <li key={entry.id} data-send-history-entry={entry.outcome}>
                      <SendReceipt
                        inHistory
                        receipt={entry}
                        {...(group.length > 1
                          ? {
                              position: {
                                index: revision + 1,
                                count: group.length,
                              },
                            }
                          : {})}
                        omitTried={entry.attemptedAt === first.attemptedAt}
                        omitRequestLine={
                          previous !== undefined &&
                          hasFinalSubmitRequest(previous)
                        }
                        {...(known
                          ? {
                              record: current.has(entry.id)
                                ? ("current" as const)
                                : ("replaced" as const),
                            }
                          : {})}
                      />
                    </li>
                  );
                })}
              </ol>
            </li>
          );
        })}
      </ol>
    </Disclosure>
  );
}
