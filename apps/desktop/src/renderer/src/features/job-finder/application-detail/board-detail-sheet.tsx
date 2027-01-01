import { hasOpenJobFinderOverlays } from "../shared/navigation/job-finder-overlay-ownership";
import { isTyping } from "../shared/navigation/is-typing";
import { X } from "lucide-react";
import { useRef, type ReactNode } from "react";

import { Button } from "@renderer/components/ui/button";
import { useEffectWhileKeptRouteShown } from "../shared/layout/kept-route-visibility";

/** Shown and not inside a kept route that is hidden. */
function onScreen(node: Element): boolean {
  return !node.closest('[data-kept-route="hidden"]');
}

/**
 * The open card's details, as a sheet over the right of the board, so the
 * board keeps the whole width. Escape or the close button puts it away; in a
 * field, Escape leaves the field first (to the close button), so a second
 * Escape closes. Focus goes back to the card, in its new column if it moved.
 */
export function BoardDetailSheet(props: {
  onClose: () => void;
  children: ReactNode;
}) {
  const onClose = useRef(props.onClose);
  const closeButton = useRef<HTMLButtonElement>(null);
  onClose.current = props.onClose;
  useEffectWhileKeptRouteShown(() => {
    const opener = document.activeElement;
    const openerCard =
      opener instanceof HTMLElement ? opener.dataset.boardCardId : undefined;
    closeButton.current?.focus({ preventScroll: true });
    const modalOpen = () =>
      [...document.querySelectorAll('[aria-modal="true"]')].some(onScreen);
    // Capture, so the list's own Escape (clear the ticks) waits its turn.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (isTyping(event.target)) return;
      if (modalOpen() || hasOpenJobFinderOverlays()) return;
      event.preventDefault();
      onClose.current();
    };
    // In a field, after the field's own handlers had their turn (an editor's
    // Escape cancels it): leave the field for the close button.
    const onFieldKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const field = event.target;
      if (!isTyping(field) || !(field instanceof HTMLElement)) return;
      const button = closeButton.current;
      if (!button || !button.closest('[role="dialog"]')?.contains(field))
        return;
      if (modalOpen() || hasOpenJobFinderOverlays()) return;
      event.preventDefault();
      button.focus({ preventScroll: true });
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("keydown", onFieldKey);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("keydown", onFieldKey);
      // A move to another stage redraws the card in that column.
      const card =
        opener instanceof HTMLElement && opener.isConnected
          ? opener
          : openerCard
            ? [
                ...document.querySelectorAll<HTMLElement>(
                  `[data-board-card-id="${Number(openerCard)}"]`,
                ),
              ].find(onScreen)
            : undefined;
      if (card && onScreen(card)) card.focus();
    };
  }, []);
  return (
    <div
      aria-label="Application details"
      className="absolute inset-y-0 right-0 z-20 flex w-[28rem] max-w-full flex-col overflow-hidden rounded-(--radius-panel) border border-(--surface-panel-border) bg-card shadow-(--modal-shadow)"
      role="dialog"
    >
      <div className="flex shrink-0 justify-end px-2 pt-2">
        <Button
          aria-label="Close details"
          ref={closeButton}
          onClick={props.onClose}
          size="icon-sm"
          title="Close · Esc"
          type="button"
          variant="ghost"
        >
          <X aria-hidden />
        </Button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 pb-4 scroll-edge-shadow [--scroll-edge-inset:1rem]">
        {props.children}
      </div>
    </div>
  );
}
