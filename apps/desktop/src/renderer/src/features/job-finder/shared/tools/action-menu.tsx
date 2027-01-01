import { MoreHorizontal, type LucideIcon } from "lucide-react";
import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";

import { Button } from "@renderer/components/ui/button";
import { Popover } from "@renderer/components/ui/popover";
import { cn } from "@renderer/lib/cn";
import { useBoundedFloatingSurface } from "../layout/bounded-floating-surface";
import { useJobFinderOverlayOwnership } from "../navigation/job-finder-overlay-ownership";
import { isImeComposingEvent } from "../navigation/job-finder-shortcuts";

export interface MenuAction {
  label: string;
  onSelect: () => void;
  icon?: LucideIcon;
  disabled?: boolean;
  /** The key that does the same, as a hint at the end of the row. */
  shortcut?: string;
  /** Why it is off, or what it does beyond its label. */
  title?: string;
  /** Deletes or undoes something: its own group, in the danger colour. */
  destructive?: boolean;
  /** Focus goes back to the button after choosing (default: only on Escape). */
  restoreFocus?: boolean;
  /** Extra attributes for the row, for example a `data-*` hook. */
  data?: Record<`data-${string}`, string>;
}

const ITEM_CLASS =
  "flex h-8 w-full items-center gap-2 rounded-(--radius-small) px-2 text-left text-(length:--text-small) text-foreground outline-none hover:bg-accent focus-visible:bg-accent disabled:cursor-not-allowed disabled:text-(--disabled-foreground) disabled:hover:bg-transparent [&_svg]:size-4 [&_svg]:shrink-0";

/** 32px a row with 2px between, and the menu's 4px edges and border. */
const menuHeight = (actions: readonly MenuAction[], hasFooter: boolean) =>
  actions.length * 34 +
  8 +
  actions.filter((action) => action.destructive).length * 11 +
  (hasFooter ? 40 : 0);

const enabledItems = (menu: HTMLElement) => [
  ...menu.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"),
];

function moveFocus(event: ReactKeyboardEvent<HTMLElement>) {
  const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
  const items = enabledItems(event.currentTarget);
  if (!step || items.length === 0) return;
  event.preventDefault();
  const index = items.indexOf(document.activeElement as HTMLButtonElement);
  items[(index + step + items.length) % items.length]?.focus();
}

/** Closes on a press outside and on Escape, if nothing opened over the menu. */
export function useMenuDismiss(
  open: boolean,
  close: (restoreFocus: boolean) => void,
  isInside: (target: Node) => boolean,
) {
  const { isTopmost } = useJobFinderOverlayOwnership({
    active: open,
    close: () => close(true),
  });
  const inside = useRef(isInside);
  inside.current = isInside;
  useEffect(() => {
    if (!open) return undefined;
    const onPointer = (event: PointerEvent) => {
      if (event.target instanceof Node && !inside.current(event.target))
        close(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isImeComposingEvent(event)) return;
      if (event.key !== "Escape" || !isTopmost()) return;
      event.preventDefault();
      event.stopPropagation();
      close(true);
    };
    document.addEventListener("pointerdown", onPointer);
    // Capture, ahead of a detail sheet's own Escape.
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [close, isTopmost, open]);
}

function ActionRow(props: {
  action: MenuAction;
  onChoose: (action: MenuAction) => void;
}) {
  const { action } = props;
  return (
    <button
      {...action.data}
      className={cn(ITEM_CLASS, action.destructive && "text-destructive")}
      disabled={action.disabled}
      onClick={() => props.onChoose(action)}
      role="menuitem"
      title={action.title}
      type="button"
    >
      {action.icon ? <action.icon aria-hidden /> : null}
      <span className="min-w-0 flex-1 truncate">{action.label}</span>
      {action.shortcut ? (
        <kbd className="font-sans text-xs text-muted-foreground">
          {action.shortcut}
        </kbd>
      ) : null}
    </button>
  );
}

/**
 * A button that opens a short list of actions: the `⋯` that keeps rare
 * actions one press away, or, with `children`, a named button ("Export ▾").
 * Arrow keys move, Escape closes and returns to the button, Tab closes.
 */
export function ActionMenu(props: {
  /** Names the menu, and the button when it is only `⋯`. */
  label: string;
  menuLabel?: string;
  actions: readonly MenuAction[];
  /** The button's own words; without them it is a `⋯` square. */
  children?: ReactNode;
  title?: string;
  /** The button's look; quiet by default. */
  variant?: "ghost" | "soft" | "primary";
  className?: string;
  align?: "start" | "end";
  width?: number;
  disabled?: boolean;
  pending?: boolean;
  /** Extra attributes for the button, for example a `data-*` hook. */
  data?: Record<`data-${string}`, string>;
  /** A quiet line under the actions. */
  footer?: ReactNode;
  /** The active dialog when the menu belongs inside it. */
  container?: HTMLElement | undefined;
  /** Only for a caller that must follow the menu; it opens itself otherwise. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const { actions, label, onOpenChange } = props;
  const menuId = useId();
  const [ownOpen, setOwnOpen] = useState(false);
  const open = props.open ?? ownOpen;
  const setOpen = useCallback(
    (next: boolean) => {
      setOwnOpen(next);
      onOpenChange?.(next);
    },
    [onOpenChange],
  );
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const close = useCallback(
    (restoreFocus: boolean) => {
      setOpen(false);
      if (restoreFocus) triggerRef.current?.focus();
    },
    [setOpen],
  );
  useMenuDismiss(
    open,
    close,
    (target) =>
      !!triggerRef.current?.contains(target) ||
      !!menuRef.current?.contains(target),
  );
  const placement = useBoundedFloatingSurface({
    alignment: props.align ?? "end",
    desiredHeight: menuHeight(actions, Boolean(props.footer)),
    open,
    preferredWidth: props.width ?? 208,
    triggerRef,
  });
  const mounted = open && placement !== null;
  useLayoutEffect(() => {
    if (mounted && menuRef.current) enabledItems(menuRef.current)[0]?.focus();
  }, [mounted]);

  const choose = (action: MenuAction) => {
    close(action.restoreFocus ?? false);
    action.onSelect();
  };
  const named = props.children !== undefined;

  return (
    <>
      <Button
        {...props.data}
        aria-controls={open ? menuId : undefined}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={named ? undefined : label}
        className={props.className}
        disabled={props.disabled}
        onClick={() => (open ? close(false) : setOpen(true))}
        pending={props.pending ?? false}
        ref={triggerRef}
        size={named ? "toolbar" : "icon-sm"}
        title={props.title ?? (named ? undefined : "More")}
        type="button"
        variant={props.variant ?? "ghost"}
      >
        {props.children ?? <MoreHorizontal aria-hidden />}
      </Button>
      {placement ? (
        <Popover
          className="grid gap-0.5 p-1"
          container={props.container}
          id={menuId}
          label={props.menuLabel ?? label}
          onKeyDown={(event) => {
            if (isImeComposingEvent(event)) return;
            if (event.key === "Tab") close(false);
            else moveFocus(event);
          }}
          open={open}
          placement={placement}
          ref={menuRef}
          role="menu"
        >
          {actions.map((action, index) => (
            <Fragment key={action.label}>
              {action.destructive && index > 0 ? (
                <div
                  aria-hidden="true"
                  className="my-1 border-t border-(--surface-panel-border)"
                />
              ) : null}
              <ActionRow action={action} onChoose={choose} />
            </Fragment>
          ))}
          {props.footer ? (
            <div
              className="px-2 pt-1 pb-1.5 text-xs text-muted-foreground"
              role="note"
            >
              {props.footer}
            </div>
          ) : null}
        </Popover>
      ) : null}
    </>
  );
}
