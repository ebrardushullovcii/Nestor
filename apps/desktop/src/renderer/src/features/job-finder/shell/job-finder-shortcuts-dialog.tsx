import { ShortcutList } from "@renderer/components/workspace/shortcut-list";
import { Button } from "@renderer/components/ui/button";
import { X } from "lucide-react";
import { useId, useMemo, useRef } from "react";
import { createPortal } from "react-dom";

import { usePresence } from "@renderer/components/ui/use-presence";

import type { JobFinderPlatform } from "../shared/navigation/job-finder-shortcuts";
import {
  buildJobFinderShortcutHelp,
  groupJobFinderShortcutHelp,
} from "../shared/navigation/job-finder-shortcuts";
import { useModalFocusTrap } from "../shared/layout/use-modal-focus-trap";

const JOB_FINDER_SHORTCUTS_DIALOG_LABEL = "Keyboard shortcuts";

/**
 * The keyboard-shortcut reference used to live inside the sidebar More menu,
 * where roughly 270px of non-navigation content stopped the menu from showing
 * its own seven destinations without scrolling. It is reference material, not a
 * destination, so it lives here instead — reachable from `?`, from the More
 * menu's single footer entry, and from the dialog itself.
 *
 * Rows are a strict two-column list: the action on the left, its keycaps on the
 * right with each key as its own `kbd` joined by "+" ("⌘ + K"), and one muted scope
 * line under the action. Every row is the same height.
 */
export function JobFinderShortcutsDialog(props: {
  onClose: () => void;
  open: boolean;
  platform: JobFinderPlatform;
}) {
  const titleId = useId();
  const descriptionId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  useModalFocusTrap(props.open, dialogRef, props.onClose);

  const groups = useMemo(
    () =>
      groupJobFinderShortcutHelp(buildJobFinderShortcutHelp(props.platform)),
    [props.platform],
  );

  const presence = usePresence(props.open);
  if (!presence.mounted) {
    return null;
  }

  return createPortal(
    <div
      aria-hidden={presence.exiting || undefined}
      className="fixed inset-0 z-[80] grid place-items-center overflow-y-auto bg-(--modal-scrim) px-4 py-6 backdrop-blur-sm"
      data-scrim-motion={presence.motion}
      inert={presence.exiting || undefined}
      onClick={presence.exiting ? undefined : props.onClose}
    >
      <div
        aria-describedby={descriptionId}
        aria-labelledby={titleId}
        aria-modal={presence.exiting ? undefined : "true"}
        className="surface-panel-shell grid max-h-[calc(100dvh-3rem)] w-full max-w-xl grid-rows-[auto_auto_minmax(0,1fr)] gap-4 rounded-(--radius-panel) border border-(--surface-panel-border) p-5 shadow-(--modal-shadow)"
        data-dialog-motion={presence.motion}
        data-job-finder-shortcuts-dialog
        onClick={(event) => event.stopPropagation()}
        ref={dialogRef}
        role={presence.exiting ? undefined : "dialog"}
        tabIndex={-1}
      >
        <div className="flex items-start justify-between gap-4">
          <h2
            className="text-(--text-headline)"
            data-title-role="dialog"
            id={titleId}
          >
            {JOB_FINDER_SHORTCUTS_DIALOG_LABEL}
          </h2>
          {/* One close affordance shape across every Job Finder dialog. */}
          <Button
            aria-label="Close"
            className="shrink-0"
            onClick={props.onClose}
            ref={closeRef}
            size="icon"
            type="button"
            variant="ghost"
          >
            <X aria-hidden="true" className="size-4" />
          </Button>
        </div>
        <p
          className="text-(length:--text-small) leading-5 text-foreground-soft"
          id={descriptionId}
        >
          These work while you are using Job Finder. Only the ones that say
          “Approve” change your profile, a resume, or an application.
        </p>
        <ShortcutList
          // Room under the last row and a soft fade at the region's bottom
          // edge (as in Activity): a row scrolling under the edge fades out
          // instead of being sliced flat through its words at 1280×720, and
          // at the end the last row sits whole above the fade (S6).
          className="pb-6 [mask-image:linear-gradient(to_bottom,black_calc(100%-1.5rem),transparent)]"
          groups={groups}
          omitPlus={props.platform === "darwin"}
        />
      </div>
    </div>,
    document.body,
  );
}
