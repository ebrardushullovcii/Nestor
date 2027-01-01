import { receiptCheckToast } from "./receipt-check-toast";
import { type ApplicationDetails } from "@nestor/contracts";
import type { useToast } from "@renderer/components/ui/toast";
import { ownSendUndoable, undoOwnSend } from "../record/own-send-report";
import { describeError } from "../use-application";
import type { ApplyActionBusy } from "./application-action-types";

export function applicationConfirmationCommands({
  setBusy,
  application,
  showToast,
  unconfirmed,
}: {
  setBusy: (action: ApplyActionBusy) => void;
  application: ApplicationDetails["application"];
  showToast: ReturnType<typeof useToast>["showToast"];
  unconfirmed: boolean;
}) {
  const reopen = async () => {
    const reopenSend = window.nestor.jobFinder?.reopenConfirmedSend;
    if (typeof reopenSend !== "function") return;
    setBusy("reopen");
    try {
      const result = await reopenSend({ id: application.id });
      showToast(
        result.reopened
          ? {
              title: "Reopened for checking",
              description:
                "No new application was sent. Check with AI or on the employer’s site, then mark what you find.",
            }
          : result.reason === "no_ledger_record"
            ? {
                title: "Couldn’t reopen this record",
                description:
                  "No saved submission record was found for this application.",
                tone: "warning",
              }
            : { title: "It had already moved on.", tone: "warning" },
      );
    } catch (error) {
      showToast({ title: describeError(error), tone: "warning" });
    } finally {
      setBusy(null);
    }
  };

  const settle = async (sent: boolean, ownSend = false) => {
    setBusy(ownSend ? "own_send" : sent ? "sent" : "not_sent");
    try {
      const report =
        (unconfirmed && window.nestor.jobFinder.resolveUncertainSend) ||
        window.nestor.jobFinder.reportApplicationSend;
      const done = await report({
        id: application.id,
        sent,
      });
      const undoable =
        done && ownSend && (await ownSendUndoable(application.id));
      showToast(
        done
          ? ownSend
            ? {
                title: "Recorded that you sent it yourself",
                description: "Moved to Applied. Nestor didn’t send anything.",
                tone: "success",
                ...(undoable
                  ? {
                      action: {
                        label: "Undo",
                        onClick: () =>
                          void undoOwnSend(application.id, showToast),
                      },
                    }
                  : {}),
              }
            : sent
              ? { title: "Moved to Applied", tone: "success" }
              : {
                  title: "Marked as not sent",
                  tone: "success",
                }
          : { title: "It had already moved on.", tone: "warning" },
      );
    } catch (error) {
      showToast({ title: describeError(error), tone: "warning" });
    } finally {
      setBusy(null);
    }
  };

  const takeBackOwnSend = async () => {
    setBusy("undo_own_send");
    try {
      await undoOwnSend(application.id, showToast);
    } finally {
      setBusy(null);
    }
  };

  return { settle, reopen, takeBackOwnSend };
}

export function applicationReceiptCheckCommand({
  setBusy,
  application,
  showToast,
}: {
  setBusy: (action: ApplyActionBusy) => void;
  application: ApplicationDetails["application"];
  showToast: ReturnType<typeof useToast>["showToast"];
}) {
  const checkWithAi = async () => {
    const check = window.nestor.jobFinder?.checkUncertainSend;
    if (typeof check !== "function") return;
    setBusy("check_ai");
    try {
      const result = await check({ id: application.id });
      showToast(receiptCheckToast(result));
    } catch (error) {
      showToast({ title: describeError(error), tone: "warning" });
    } finally {
      setBusy(null);
    }
  };

  return { checkWithAi };
}
