import type { RefObject } from "react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useBoundedFloatingSurface } from "./bounded-floating-surface";
import { useJobFinderOverlayOwnership } from "../navigation/job-finder-overlay-ownership";
import { isImeComposingEvent } from "../navigation/job-finder-shortcuts";

const POPOVER_PREFERRED_WIDTH_PX = 360;
const POPOVER_DESIRED_HEIGHT_PX = 320;

export function usePageStatusOverflow(
  moreRef: RefObject<HTMLButtonElement | null>,
) {
  const [isPopoverOpen, setPopoverOpen] = useState(false);
  const closePopover = useCallback((restoreFocus: boolean) => {
    setPopoverOpen(false);
    if (restoreFocus) moreRef.current?.focus();
  }, []);
  const { isTopmost } = useJobFinderOverlayOwnership({
    active: isPopoverOpen,
    close: () => closePopover(true),
  });
  const placement = useBoundedFloatingSurface({
    alignment: "start",
    desiredHeight: POPOVER_DESIRED_HEIGHT_PX,
    open: isPopoverOpen,
    preferredWidth: POPOVER_PREFERRED_WIDTH_PX,
    triggerRef: moreRef,
  });
  const popoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isPopoverOpen) return undefined;
    const closeOnOutsidePress = (event: PointerEvent) => {
      const target = event.target;
      if (
        target instanceof Node &&
        !moreRef.current?.contains(target) &&
        !popoverRef.current?.contains(target)
      ) {
        closePopover(true);
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isImeComposingEvent(event)) return;
      if (event.key !== "Escape" || !isTopmost()) return;
      event.preventDefault();
      closePopover(true);
    };
    document.addEventListener("pointerdown", closeOnOutsidePress);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsidePress);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [closePopover, isPopoverOpen, isTopmost]);

  const isPopoverMounted = isPopoverOpen && placement !== null;
  useLayoutEffect(() => {
    if (!isPopoverMounted) return;
    popoverRef.current
      ?.querySelector<HTMLElement>("button:not(:disabled), a[href]")
      ?.focus();
  }, [isPopoverMounted]);

  return { isPopoverOpen, setPopoverOpen, popoverRef, placement, closePopover };
}
