import { ChevronDown } from "lucide-react";
import {
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";

import { Button } from "@renderer/components/ui/button";
import { Popover } from "@renderer/components/ui/popover";
import { useMenuDismiss } from "./action-menu";
import { useBoundedFloatingSurface } from "../layout/bounded-floating-surface";
import { useEffectWhileKeptRouteShown } from "../layout/kept-route-visibility";

/**
 * A button that opens a small panel of choices under it: a list's Filters, a
 * search's options. A press outside or Escape closes it (Escape returns to
 * the button), and so does leaving the screen. A panel opened from inside
 * this one counts as inside.
 */
export function PopoverButton(props: {
  /** Names the panel. */
  label: string;
  /** The button's words. */
  children: ReactNode;
  /** The panel, given a way to close it. */
  panel: ReactNode | ((close: () => void) => ReactNode);
  title?: string;
  ariaLabel?: string;
  align?: "start" | "end";
  width?: number;
  /** About how tall the panel gets, so it opens where it fits. */
  height?: number;
  className?: string;
  disabled?: boolean;
  ref?: Ref<HTMLButtonElement>;
  /** Extra attributes for the button, for example a `data-*` hook. */
  data?: Record<`data-${string}`, string>;
  onOpenChange?: (open: boolean) => void;
}) {
  const { onOpenChange } = props;
  const panelId = useId();
  const [open, setOpenState] = useState(false);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const panel = useRef<HTMLDivElement | null>(null);
  const focusPanel = useRef(false);
  // React sends a press in a panel opened from this one up through it, before
  // the document hears it, although that panel is drawn elsewhere.
  const pressedInside = useRef(false);
  const setOpen = useCallback(
    (next: boolean) => {
      setOpenState(next);
      onOpenChange?.(next);
    },
    [onOpenChange],
  );
  const close = useCallback(
    (restoreFocus: boolean) => {
      setOpen(false);
      if (restoreFocus) trigger.current?.focus();
    },
    [setOpen],
  );
  useEffectWhileKeptRouteShown(() => () => setOpenState(false), []);
  useMenuDismiss(open, close, (target) => {
    const inside = pressedInside.current;
    pressedInside.current = false;
    return (
      inside ||
      !!trigger.current?.contains(target) ||
      !!panel.current?.contains(target)
    );
  });
  const placement = useBoundedFloatingSurface({
    alignment: props.align ?? "start",
    desiredHeight: props.height ?? 320,
    open,
    preferredWidth: props.width ?? 320,
    triggerRef: trigger,
  });
  const mounted = open && placement !== null;
  useLayoutEffect(() => {
    if (mounted && focusPanel.current) panel.current?.focus();
  }, [mounted]);
  const { ref } = props;
  return (
    <>
      <Button
        {...props.data}
        aria-controls={open ? panelId : undefined}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={props.ariaLabel}
        className={props.className}
        disabled={props.disabled}
        onClick={(event) => {
          if (open) close(false);
          else {
            focusPanel.current = event.detail === 0;
            setOpen(true);
          }
        }}
        ref={(node) => {
          trigger.current = node;
          if (typeof ref === "function") ref(node);
          else if (ref) ref.current = node;
        }}
        size="toolbar"
        title={props.title}
        type="button"
        variant="soft"
      >
        {props.children}
        <ChevronDown aria-hidden="true" />
      </Button>
      {placement ? (
        <Popover
          className="scroll-edge-shadow p-4 [--scroll-edge-inset:1rem]"
          id={panelId}
          label={props.label}
          onPointerDownCapture={() => {
            pressedInside.current = true;
          }}
          open={open}
          placement={placement}
          ref={panel}
          tabIndex={-1}
        >
          <div className="grid gap-4">
            {typeof props.panel === "function"
              ? props.panel(() => close(true))
              : props.panel}
          </div>
        </Popover>
      ) : null}
    </>
  );
}
