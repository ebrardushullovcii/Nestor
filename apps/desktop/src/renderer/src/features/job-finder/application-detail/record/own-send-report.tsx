import type { ApplicationDetails, TrackerStatus } from "@nestor/contracts";
import { Undo2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "@renderer/components/ui/button";
import { Disclosure } from "@renderer/components/ui/disclosure";
import type { ToastInput } from "@renderer/components/ui/toast";

import { describeError } from "../use-application";

/**
 * The person's own report that they applied on the employer's site themselves
 * ("I sent it myself" here, "I sent it" in Needs you), on an application
 * Apply had left unsent. It can be taken back while it still stands and the
 * employer has not replied. Undo only corrects that report: the application
 * returns to where it was, and nothing is sent or started.
 */

/** Whether the store kept this report so it can be taken back. */
export async function ownSendUndoable(id: number): Promise<boolean> {
  const read = window.nestor.jobFinder?.ownSendReport;
  if (typeof read !== "function") return false;
  try {
    return (await read({ id })).undoable;
  } catch {
    return false;
  }
}

/** Takes the report back and says what happened. */
export async function undoOwnSend(
  id: number,
  showToast: (toast: ToastInput) => void,
): Promise<void> {
  try {
    const result = await window.nestor.jobFinder.undoOwnSendReport({ id });
    showToast(
      result.undone
        ? {
            title: "Took back your report",
            description:
              "This application is back where it was. Nestor sent nothing.",
            tone: "success",
          }
        : result.reason === "employer_replied"
          ? {
              title: "The employer has already replied",
              description: "Your report stays as it is.",
              tone: "warning",
            }
          : { title: "It had already moved on.", tone: "warning" },
    );
  } catch (error) {
    showToast({ title: describeError(error), tone: "warning" });
  }
}

/**
 * Whether the report on this sent application can still be taken back. The
 * store answers: it knows whether that report still stands and whether the
 * employer has replied since.
 *
 * It is asked again each time the application is read again (`details` is a
 * new object then). An employer's receipt or reply ends the Undo without
 * touching the application's own row or its tracker status, and the store
 * announces both, so the pane reads the application again.
 */
export function useOwnSendUndo(
  details: ApplicationDetails | null,
  sent: boolean,
  trackerStatus: TrackerStatus | undefined,
): boolean {
  const [undoable, setUndoable] = useState<number | null>(null);
  const id = details?.application.id;
  // Each question to the store is numbered. One still on its way is never
  // dropped because the application was read again, and an answer that
  // lands late never replaces a newer one. The last answer stays up
  // meanwhile, so the control neither blinks nor closes over an unrelated
  // change.
  const asked = useRef(0);
  const answered = useRef(0);
  useEffect(() => {
    const question = ++asked.current;
    if (!sent || id === undefined) {
      answered.current = question;
      setUndoable(null);
      return;
    }
    void ownSendUndoable(id).then((can) => {
      if (question < answered.current) return;
      answered.current = question;
      setUndoable(can ? id : null);
    });
  }, [details, id, sent, trackerStatus]);
  return sent && undoable === id;
}

/** The way back, kept quiet under a sent application's actions. */
export function OwnSendUndo(props: {
  disabled: boolean;
  pending: boolean;
  onUndo: () => void;
}) {
  return (
    <Disclosure
      className="text-sm"
      contentClassName="grid gap-2 pl-7.5"
      summary="Didn’t send it after all?"
    >
      <p className="text-xs text-foreground-soft">
        Takes back your report that you sent this yourself. The application goes
        back to where it was, and Nestor sends nothing.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          disabled={props.disabled}
          onClick={props.onUndo}
          pending={props.pending}
          size="toolbar"
          variant="soft"
        >
          <Undo2 aria-hidden />
          Undo my report
        </Button>
      </div>
    </Disclosure>
  );
}
