import { Button } from "@renderer/components/ui/button";
import { useModalFocusTrap } from "@renderer/features/job-finder/components/profile/use-modal-focus-trap";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { usePresence } from "@renderer/components/ui/use-presence";

/** What leaving would lose, named for the person. */
export type JobFinderLeaveConfirmation = {
  title: string;
  description: string;
  reasons: string[];
};

/** Said in the dialog when Save could not save; the edits stay on the page. */
export const UNSAVED_CHANGES_SAVE_FAILED =
  "Your changes could not be saved. They are still on the page. Stay to fix them, or discard them.";

/**
 * App-owned replacement for the native browser/Electron leave prompt raised by
 * the router-level navigation guard. Names the exact unsaved scope and offers
 * three outcomes: save (save the edits, then leave), discard (leave without
 * saving, committing the held navigation once) or stay (keep every draft and
 * the current focus). A save that fails keeps the dialog open and says so.
 * Never uses `window.confirm`; in-app navigation must always meet this dialog
 * first.
 */
export function JobFinderUnsavedChangesDialog(props: {
  confirmation: JobFinderLeaveConfirmation | null;
  /**
   * Saves the edits and, when they saved, leaves. Resolves false when they
   * could not be saved; the dialog then stays open and says so.
   */
  onSave: () => Promise<boolean>;
  onLeaveWithoutSaving: () => void;
  onStay: () => void;
  /** What going on does: leaving this page (default) or closing Nestor. */
  leaving?: "page" | "window";
}) {
  const goOn = props.leaving === "window" ? "close" : "leave";
  const titleId = useId();
  const descriptionId = useId();
  const reasonsId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const open = props.confirmation !== null;
  const [save, setSave] = useState<"idle" | "saving" | "failed">("idle");
  const saveRun = useRef(0);
  // Each time the dialog opens it starts fresh; a save still running when it
  // closed no longer speaks for it.
  useEffect(() => {
    if (open) return;
    saveRun.current += 1;
    setSave("idle");
  }, [open]);
  const stay = () => {
    if (save !== "saving") props.onStay();
  };
  // Escape, backdrop, and focus restore all resolve to staying so closing the
  // dialog can never discard a draft by accident.
  useModalFocusTrap(open, dialogRef, stay);
  const presence = usePresence(open);
  // What the dialog asked when it closed, drawn while it leaves.
  const last = useRef(props.confirmation);
  if (props.confirmation) last.current = props.confirmation;

  if (!presence.mounted || !last.current) {
    return null;
  }

  const confirmation = last.current;

  return createPortal(
    <div
      aria-hidden={presence.exiting || undefined}
      className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-(--modal-scrim) px-4 py-6 backdrop-blur-sm"
      data-scrim-motion={presence.motion}
      inert={presence.exiting || undefined}
      onClick={presence.exiting ? undefined : stay}
    >
      <div
        aria-describedby={`${descriptionId} ${reasonsId}`}
        aria-labelledby={titleId}
        aria-modal={presence.exiting ? undefined : "true"}
        className="surface-panel-shell grid w-full max-w-lg gap-5 rounded-(--radius-field) border border-(--surface-panel-border) p-5 shadow-(--modal-shadow)"
        data-dialog-motion={presence.motion}
        onClick={(event) => event.stopPropagation()}
        ref={dialogRef}
        role={presence.exiting ? undefined : "dialog"}
        tabIndex={-1}
      >
        <div className="grid gap-2">
          <p className="text-(length:--text-tiny) tracking-(--tracking-label) text-foreground-muted">
            Unsaved changes
          </p>
          <h2 className="text-(--text-headline)" id={titleId}>
            {confirmation.title}
          </h2>
          <p
            className="text-(length:--text-item) leading-6 text-foreground-soft"
            id={descriptionId}
          >
            {confirmation.description}
          </p>
        </div>
        <ul className="grid gap-2" id={reasonsId}>
          {confirmation.reasons.map((reason) => (
            <li
              className="flex items-start gap-2 text-(length:--text-item) leading-6 text-foreground"
              key={reason}
            >
              <span
                aria-hidden="true"
                className="mt-2.5 size-1.5 shrink-0 rounded-full bg-destructive"
              />
              {reason}
            </li>
          ))}
        </ul>
        {save === "failed" ? (
          <p
            className="text-(length:--text-item) leading-6 text-(--warning-text)"
            role="alert"
          >
            {UNSAVED_CHANGES_SAVE_FAILED}
          </p>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2">
          {/* Staying is the safe default, so it owns the first (initially
              focused) position in the dialog's tab order. */}
          <Button
            disabled={save === "saving"}
            onClick={stay}
            type="button"
            variant="secondary"
          >
            Stay on this page
          </Button>
          <Button
            disabled={save === "saving"}
            onClick={props.onLeaveWithoutSaving}
            type="button"
            variant="destructive"
          >
            Discard and {goOn}
          </Button>
          <Button
            onClick={() => {
              if (save === "saving") return;
              const run = ++saveRun.current;
              setSave("saving");
              void props
                .onSave()
                .catch(() => false)
                .then((saved) => {
                  // A save that worked leaves; the dialog closes with it.
                  if (run === saveRun.current && !saved) setSave("failed");
                });
            }}
            pending={save === "saving"}
            type="button"
            variant="primary"
          >
            {save === "saving" ? "Saving…" : `Save and ${goOn}`}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
