import {
  AppWindow,
  BriefcaseBusiness,
  EyeOff,
  Ghost,
  Keyboard,
  Power,
  SlidersHorizontal,
} from "lucide-react";
import { useEffect, useRef } from "react";
import type { LiveHotkeyAction } from "@nestor/contracts";
import { shortcutKeys } from "../shared/shortcut-labels";
import { useLiveValue } from "../state/live-store";
import { arrangement, type Arranged, type PopupAction } from "./arrangement";
import { popupCommand, popupSend } from "./popup-view";
import { useSolidPopup } from "./use-popup-view";

interface Item extends PopupAction {
  shortcut?: string | null | undefined;
}

/** What a call needs. How the popup stands is in its settings; what was changed there is put back here too. */
function items(props: MenuProps, bar: boolean): Item[] {
  const { run, shortcut } = props;
  return [
    {
      label: "Quick settings",
      Icon: SlidersHorizontal,
      run: () => popupCommand("settings"),
    },
    {
      label: "Open Nestor",
      Icon: AppWindow,
      run: () => popupSend({ workspace: true }),
    },
    {
      label: "Job notes",
      Icon: BriefcaseBusiness,
      run: () => popupCommand("notes"),
    },
    ...arrangement(props).filter(({ undo }) => undo),
    {
      label: bar ? "Hide shortcut bar" : "Show shortcut bar",
      Icon: Keyboard,
      run: () => run("toggle_shortcuts"),
      shortcut: shortcut("toggle_shortcuts"),
    },
    {
      label: "Turn on stealth",
      Icon: Ghost,
      run: () => run("toggle_stealth"),
      shortcut: shortcut("toggle_stealth"),
    },
    {
      label: "Hide everything",
      Icon: EyeOff,
      run: () => run("toggle_layer"),
      shortcut: shortcut("toggle_layer"),
    },
    {
      label: "Quit Nestor",
      Icon: Power,
      run: () => {
        // The popup asks once more, so it has to be there.
        if (props.collapsed) popupCommand("expand");
        run("quit_app");
      },
      shortcut: shortcut("quit_app"),
    },
  ];
}

interface MenuProps extends Arranged {
  run: (action: LiveHotkeyAction) => void;
  shortcut: (action: LiveHotkeyAction) => string | null | undefined;
  /** `picked` when an item was pressed, not Escape. */
  close: (picked: boolean) => void;
}

/** Everything about the popup itself, away from the buttons for the call. */
export function MoreMenu(props: MenuProps) {
  const { close } = props;
  const menu = useRef<HTMLDivElement>(null);
  const bar = !!useLiveValue((view) => view.settings.popup.shortcutBar);
  useSolidPopup();
  useEffect(() => {
    menu.current?.querySelector("button")?.focus();
  }, []);
  const move = (event: React.KeyboardEvent) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      return close(false);
    }
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const buttons = [...(menu.current?.querySelectorAll("button") ?? [])];
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    buttons.at((at + step) % buttons.length)?.focus();
  };
  return (
    <div
      ref={menu}
      role="menu"
      aria-label="More popup actions"
      className="grid content-start p-1.5"
      onKeyDown={move}
    >
      {items(props, bar).map(({ label, Icon, run, shortcut }) => (
        <button
          key={label}
          type="button"
          role="menuitem"
          className="flex min-h-8 items-center gap-2 rounded-(--radius-small) px-2 text-left text-(length:--text-small) text-foreground hover:bg-accent focus-visible:bg-accent focus-ring focus-visible:-outline-offset-2"
          onClick={() => {
            close(true);
            run();
          }}
        >
          <Icon className="size-4 shrink-0 text-muted-foreground" />
          <span className="flex-1 whitespace-nowrap">{label}</span>
          {shortcut ? (
            // As in the tips.
            <kbd className="rounded-(--radius-small) border border-(--border-subtle) px-1 font-sans text-xs leading-4 text-muted-foreground">
              {shortcutKeys(shortcut).join(" ")}
            </kbd>
          ) : null}
        </button>
      ))}
    </div>
  );
}
