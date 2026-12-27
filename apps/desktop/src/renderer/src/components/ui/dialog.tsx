import * as React from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";

import { cn } from "@renderer/lib/utils";
import { Button } from "./button";
import { usePresence } from "./use-presence";

/**
 * The one modal shell.
 *
 * Seven hand-rolled modals shipped three different scrims (two of them at a
 * different z layer, one of them not centred, one with `backdrop-blur-sm`
 * duplicated inside a single class string) and three different close
 * affordances (an icon Button, the same Button forced to `size-10`, and a raw
 * text button inside a panel using a literal Tailwind radius). This is one scrim, one
 * shell and exactly one close affordance.
 *
 * The trap is local on purpose: a primitive must not reach into Job Finder's
 * overlay-ownership hook. Callers that need app-level inertness compose that
 * around this shell.
 */
const OVER_PAGE =
  "place-items-center overflow-y-auto bg-(--modal-scrim) px-4 py-6";
const GROUNDS = {
  /** Over the page, blurred. */
  blur: { scrim: OVER_PAGE + " backdrop-blur-sm", panel: "" },
  /** Over the page, only dimmed. */
  dim: { scrim: OVER_PAGE, panel: "" },
  /** In place of what a small window shows: as large as that, and its title moves it. */
  fill: {
    scrim: "grid-rows-1 own-edge:right-px own-edge:bottom-px",
    panel:
      "h-full max-h-none max-w-none content-start grid-rows-[auto_minmax(0,auto)_auto] gap-3 shadow-none own-edge:border-(--control-border)! [-webkit-app-region:no-drag] [&_h2]:flex-1 [&_h2]:[-webkit-app-region:drag]",
  },
};
/** What every dialog below it stands on. */
export const DialogGround = React.createContext<keyof typeof GROUNDS>("blur");

const DIALOG_WIDTH_CLASS = {
  sm: "max-w-md",
  md: "max-w-lg",
  lg: "max-w-2xl",
} as const;

export type DialogSize = keyof typeof DIALOG_WIDTH_CLASS;

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  'input:not([disabled]):not([type="hidden"])',
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[contenteditable="true"]',
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return [
    ...container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
  ].filter(
    (element) =>
      !element.closest('[hidden],[inert],[aria-hidden="true"]') &&
      element.tabIndex >= 0,
  );
}

function Dialog({
  children,
  className,
  closeLabel = "Close",
  description,
  footer,
  headerActions,
  ignoreOutside = false,
  initialFocus = "dialog",
  onClose,
  open,
  size = "md",
  title,
}: {
  children?: React.ReactNode;
  className?: string;
  closeLabel?: string;
  description?: React.ReactNode;
  footer?: React.ReactNode;
  headerActions?: React.ReactNode;
  /** A press beside the dialog leaves it open; the X and Escape still close it. */
  ignoreOutside?: boolean;
  /**
   * "dialog" focuses the labelled container so a screen reader announces the
   * dialog name and description rather than the first action.
   */
  initialFocus?: "dialog" | "first-focusable";
  onClose: () => void;
  open: boolean;
  size?: DialogSize;
  title: string;
}) {
  const ground = React.useContext(DialogGround);
  const fills = ground === "fill";
  const titleId = React.useId();
  const descriptionId = React.useId();
  const dialogRef = React.useRef<HTMLDivElement | null>(null);
  const onCloseRef = React.useRef(onClose);

  React.useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  React.useEffect(() => {
    if (!open) {
      return;
    }

    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }

    const opener =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;

    if (initialFocus === "first-focusable") {
      (getFocusableElements(dialog)[0] ?? dialog).focus();
    } else {
      dialog.focus();
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      // A nested dialog or portalled picker owns its own Escape and Tab.
      const target = event.target;
      if (
        target instanceof Element &&
        target.closest(
          '[data-slot="select-content"], [data-slot="popover"], [role="menu"]',
        )
      )
        return;
      if (
        target instanceof Element &&
        target.closest('[aria-modal="true"]') &&
        !dialog.contains(target)
      )
        return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
        return;
      }

      if (event.key !== "Tab") {
        return;
      }

      const focusable = getFocusableElements(dialog);
      if (focusable.length === 0) {
        event.preventDefault();
        dialog.focus();
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;

      if (event.shiftKey && (active === first || active === dialog)) {
        event.preventDefault();
        last?.focus();
        return;
      }

      if (!event.shiftKey && active === last) {
        event.preventDefault();
        first?.focus();
      }
    };

    document.addEventListener("keydown", handleKeyDown, true);

    return () => {
      document.removeEventListener("keydown", handleKeyDown, true);
      // Focus goes back to whatever opened the dialog, never to <body>.
      if (opener && opener.isConnected) {
        opener.focus();
      }
    };
  }, [initialFocus, open]);

  // Arrives and leaves with a 160 ms fade and a 0.98 -> 1 scale.
  const presence = usePresence(open);
  // What the dialog showed when it closed, drawn while it leaves.
  const current = { children, description, footer, headerActions, title };
  const lastContent = React.useRef(current);
  if (open) lastContent.current = current;
  const shown = lastContent.current;

  if (!presence.mounted) {
    return null;
  }

  return createPortal(
    <div
      aria-hidden={presence.exiting || undefined}
      className={cn("fixed inset-0 z-[140] grid", GROUNDS[ground].scrim)}
      data-scrim-motion={presence.motion}
      inert={presence.exiting || undefined}
      onClick={presence.exiting || ignoreOutside ? undefined : onClose}
      onMouseDown={
        ignoreOutside
          ? (event) => {
              // The keyboard stays in the dialog that stays open.
              if (event.target === event.currentTarget) event.preventDefault();
            }
          : undefined
      }
    >
      <div
        aria-describedby={shown.description ? descriptionId : undefined}
        aria-labelledby={titleId}
        aria-modal={presence.exiting ? undefined : "true"}
        className={cn(
          "surface-panel-shell grid w-full outline-none max-h-[calc(100dvh-3rem)] gap-4 rounded-(--radius-panel) border border-(--surface-panel-border) p-5 shadow-(--modal-shadow)",
          // Without a footer no row, and no gap above it.
          shown.footer
            ? "grid-rows-[auto_minmax(0,1fr)_auto]"
            : "grid-rows-[auto_minmax(0,1fr)]",
          DIALOG_WIDTH_CLASS[size],
          className,
          GROUNDS[ground].panel,
          // What runs on below goes on to the window's edge.
          fills && !shown.footer && "grid-rows-[auto_minmax(0,auto)] pb-0",
        )}
        data-dialog-motion={fills ? undefined : presence.motion}
        data-slot="dialog"
        onClick={(event) => event.stopPropagation()}
        ref={dialogRef}
        role={presence.exiting ? undefined : "dialog"}
        tabIndex={-1}
      >
        <div className="grid gap-2">
          <div className="flex items-start justify-between gap-4">
            <h2
              // Its first line is level with the X.
              className={cn(
                "text-(--text-headline)",
                !fills && "min-h-9 content-center",
              )}
              id={titleId}
            >
              {shown.title}
            </h2>
            {shown.headerActions}
            {/* The single close affordance for every dialog in the app. */}
            <Button
              aria-label={closeLabel}
              // The sign itself ends where the content does.
              className={cn("shrink-0", fills ? "-mr-1.25" : "-mr-2.5")}
              data-slot="dialog-close"
              onClick={onClose}
              size={fills ? "icon-xs" : "icon"}
              type="button"
              variant="ghost"
            >
              <X aria-hidden="true" className={fills ? "size-3.5" : "size-4"} />
            </Button>
          </div>
          {shown.description ? (
            <p
              className="text-(length:--text-small) leading-5 text-foreground-soft"
              id={descriptionId}
            >
              {shown.description}
            </p>
          ) : null}
        </div>
        <div
          // The scrollbar's lane sits in the panel's right padding, so the
          // fields end on the same edge as the header and footer.
          className={cn(
            "-ml-1 -mr-3 min-h-0 overflow-y-auto overscroll-contain px-1",
            fills && !shown.footer && "pb-5 [--scroll-edge-inset:1.25rem]",
          )}
          data-slot="dialog-body"
        >
          {shown.children}
        </div>
        {shown.footer ? (
          <div
            className="flex flex-wrap items-center justify-end gap-2"
            data-slot="dialog-footer"
          >
            {shown.footer}
          </div>
        ) : null}
      </div>
    </div>,
    document.body,
  );
}

export { Dialog };
