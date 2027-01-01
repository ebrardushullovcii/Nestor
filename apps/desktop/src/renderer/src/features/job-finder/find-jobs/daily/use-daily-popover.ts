import { type PopoverPlacement } from "@renderer/components/ui/popover";
import { useEffect, useId, useRef, useState } from "react";
import { useEffectWhileKeptRouteShown } from "../../shared/layout/kept-route-visibility";

const POPOVER_WIDTH = 352;
export function useDailyPopover() {
  const timeInputId = useId();
  const capInputId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);

  const [placement, setPlacement] = useState<PopoverPlacement | null>(null);
  const [historyId, setHistoryId] = useState<string | null>(null);

  const open = placement !== null;
  useEffectWhileKeptRouteShown(
    () => () => {
      setPlacement(null);
      setHistoryId(null);
    },
    [],
  );
  return {
    timeInputId,
    capInputId,
    triggerRef,
    surfaceRef,
    placement,
    setPlacement,
    historyId,
    setHistoryId,
    open,
  };
}
export function useDailyPopoverDismissal(input: {
  popover: ReturnType<typeof useDailyPopover>;
}) {
  const { triggerRef, surfaceRef, setPlacement, open } = input.popover;
  useEffect(() => {
    if (!open) return undefined;
    const onDismiss = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent) {
        if (event.key === "Escape") {
          setPlacement(null);
          triggerRef.current?.focus();
        }
        return;
      }
      const target = event.target as Node;
      if (
        !surfaceRef.current?.contains(target) &&
        !triggerRef.current?.contains(target)
      ) {
        setPlacement(null);
      }
    };
    window.addEventListener("mousedown", onDismiss);
    window.addEventListener("keydown", onDismiss);
    return () => {
      window.removeEventListener("mousedown", onDismiss);
      window.removeEventListener("keydown", onDismiss);
    };
  }, [open]);
}
export function dailyPopoverTrigger(input: {
  popover: ReturnType<typeof useDailyPopover>;
}) {
  const { triggerRef, setPlacement, open } = input.popover;
  const togglePopover = () => {
    if (open) {
      setPlacement(null);
      return;
    }
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const width = Math.min(
      POPOVER_WIDTH,
      Math.max(260, window.innerWidth - 16),
    );
    const left = Math.max(
      8,
      Math.min(rect.right - width, window.innerWidth - width - 8),
    );
    setPlacement({
      top: rect.bottom + 6,
      left,
      width,
      maxHeight: Math.max(240, window.innerHeight - rect.bottom - 20),
    });
  };
  return { togglePopover };
}
