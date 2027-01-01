import { openedApplicationMessage } from "./open-application";
import { type ApplicationDetails } from "@nestor/contracts";
import type { useToast } from "@renderer/components/ui/toast";
import { describeError } from "../use-application";
import type { ApplyActionBusy } from "./application-action-types";

export function applicationPreparationCommands({
  setBusy,
  id,
  attempt,
  showToast,
  application,
  setRetryFor,
  unconfirmed,
}: {
  setBusy: (action: ApplyActionBusy) => void;
  id: number;
  attempt: number;
  showToast: ReturnType<typeof useToast>["showToast"];
  application: ApplicationDetails["application"];
  setRetryFor: (target: { id: number; attempt: number } | null) => void;
  unconfirmed: boolean;
}) {
  const refill = async () => {
    setBusy("refill");
    try {
      const queued = await window.nestor.jobFinder.refillApplication({
        id,
        attempt,
      });
      showToast(
        queued
          ? {
              title: "Refilling for review",
              description:
                "Nestor will use the previous answers and files and leave Send to you.",
            }
          : {
              title: "This attempt can’t be refilled",
              description: "Check the latest status and open the application.",
              tone: "warning",
            },
      );
    } catch (error) {
      showToast({ title: describeError(error), tone: "warning" });
    } finally {
      setBusy(null);
    }
  };

  const retry = async () => {
    setBusy("retry");
    try {
      const queued = await window.nestor.jobFinder.retryApplication({
        id: application.id,
      });
      if (queued) setRetryFor({ id, attempt });
      else
        showToast({
          title: "It couldn't start again",
          description:
            "Check the latest application status and resume in Shortlisted.",
          tone: "warning",
        });
    } catch (error) {
      showToast({ title: describeError(error), tone: "warning" });
    } finally {
      setBusy(null);
    }
  };

  const act = async (kind: "open" | "stop") => {
    setBusy(kind);
    try {
      const target = { id: application.id };
      const opened =
        kind === "open"
          ? await window.nestor.jobFinder.openApplication(target)
          : null;
      const done = opened
        ? opened.opened
        : await window.nestor.jobFinder.stopApplication(target);
      showToast(
        done
          ? {
              title: opened
                ? openedApplicationMessage(opened)
                : application.receiptCheckPending
                  ? "Receipt check stopped."
                  : "Application stopped.",
            }
          : {
              title:
                kind === "open"
                  ? "The application page isn't open any more."
                  : "It had already moved on.",
              ...(kind === "open" && unconfirmed
                ? {
                    description:
                      "Check your email or the employer’s site before marking the outcome.",
                  }
                : {}),
              tone: "warning",
            },
      );
    } catch (error) {
      showToast({ title: describeError(error), tone: "warning" });
    } finally {
      setBusy(null);
    }
  };

  return { retry, act, refill };
}
