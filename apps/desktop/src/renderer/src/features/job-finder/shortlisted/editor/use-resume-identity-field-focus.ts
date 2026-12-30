import type { RefObject } from "react";
import type { Dispatch, SetStateAction } from "react";

import type { ResumeDraftIdentity } from "@nestor/contracts";
import { useLayoutEffect } from "react";

// Keep exactly what the person typed while they type: a trailing space is the
// separator before the next word. Fields are trimmed when they lose focus.

interface IdentityFocusProps {
  disabled: boolean;
  identity: ResumeDraftIdentity | null;
  onChange: (identity: ResumeDraftIdentity) => void;
  selectedTargetId: string | null;
  /** New for every request to open a field, so the same one opens again. */
  selectionKey?: number;
}

export function useIdentityFieldFocus({
  props,
  setIsOpen,
  containerRef,
}: {
  props: Pick<IdentityFocusProps, "selectedTargetId" | "selectionKey">;
  setIsOpen: Dispatch<SetStateAction<boolean>>;
  containerRef: RefObject<HTMLDetailsElement | null>;
}) {
  useLayoutEffect(() => {
    const targetId = props.selectedTargetId;
    if (!targetId?.startsWith("identity:")) {
      return;
    }

    setIsOpen(true);

    const focusTarget = () => {
      const container = containerRef.current;
      if (!container) {
        return null;
      }
      if (!container.open) {
        container.open = true;
      }
      const target = container.querySelector<HTMLElement>(
        `[data-resume-editor-target="${targetId}"]`,
      );
      if (target && document.activeElement !== target) {
        target.focus({ preventScroll: true });
      }
      return target;
    };

    focusTarget();

    const alignScroll = (target: HTMLElement, container: HTMLElement) => {
      const scrollRegion =
        container.closest<HTMLElement>(
          "[data-resume-workspace-scroll-region]",
        ) ??
        container.closest<HTMLElement>("[data-resume-editor-scroll-region]") ??
        container.closest<HTMLElement>("[data-resume-preview-scroll-region]");
      if (!scrollRegion) {
        return;
      }

      const regionTop = scrollRegion.scrollTop;
      const regionBottom = regionTop + scrollRegion.clientHeight;
      const regionRect = scrollRegion.getBoundingClientRect();
      const targetRect = target.getBoundingClientRect();
      const targetTop =
        scrollRegion.scrollTop + targetRect.top - regionRect.top;
      const targetBottom = targetTop + targetRect.height;

      if (targetTop < regionTop) {
        scrollRegion.scrollTop = Math.max(0, targetTop - 24);
        return;
      }

      if (targetBottom > regionBottom) {
        scrollRegion.scrollTop = targetBottom - scrollRegion.clientHeight + 24;
      }
    };

    // Chromium 131+ implements closed <details> via `content-visibility: hidden`
    // on `::details-content`, which does not unlock focusability until after a
    // full frame commit when transitioning from closed -> open (especially when
    // the parent editor pane simultaneously switches from display:none -> flex).
    // Focus immediately, then re-verify across the next two animation frames.
    let frame2 = 0;
    const frame1 = window.requestAnimationFrame(() => {
      const target = focusTarget();
      const container = containerRef.current;
      if (target && container) {
        alignScroll(target, container);
      }
      if (!target || document.activeElement !== target) {
        frame2 = window.requestAnimationFrame(() => {
          const retryTarget = focusTarget();
          const retryContainer = containerRef.current;
          if (retryTarget && retryContainer) {
            alignScroll(retryTarget, retryContainer);
          }
        });
      }
    });

    const settleTimer = window.setTimeout(() => {
      const active = document.activeElement;
      if (!active || active === document.body) {
        focusTarget();
      }
    }, 60);

    return () => {
      window.cancelAnimationFrame(frame1);
      if (frame2) window.cancelAnimationFrame(frame2);
      window.clearTimeout(settleTimer);
    };
  }, [props.selectedTargetId, props.selectionKey]);
}
