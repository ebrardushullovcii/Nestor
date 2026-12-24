import {
  BriefcaseBusiness,
  EyeOff,
  MousePointerClick,
  SlidersHorizontal,
} from "lucide-react";
import { useEffect, useRef } from "react";
import type { LiveHotkeyAction } from "@nestor/contracts";
import { Kbd, KbdGroup } from "@renderer/components/ui/kbd";
import { shortcutKeys } from "../settings/shortcut-labels";
import { arrangement, type Arranged, type PopupAction } from "./arrangement";
import { popupCommand } from "./popup-view";
import { useSolidPopup } from "./use-popup-view";

interface Item extends PopupAction {
  shortcut?: string | null | undefined;
}

/** What a call needs. How the popup stands is in its settings; what was changed there is put back here too. */
function items(props: MenuProps): Item[] {
  const { collapsed, run, shortcut } = props;
  return [
    {
      label: "Job notes",
      Icon: BriefcaseBusiness,
      run: () => popupCommand("notes"),
    },
    ...arrangement(props).filter(({ undo }) => undo),
    // With the answers hidden there is nothing to click through.
    ...(collapsed
      ? []
      : [
          {
            label: "Click through to the meeting",
            Icon: MousePointerClick,
            run: () => popupCommand("click-through"),
          },
        ]),
    {
      label: "Hide everything",
      Icon: EyeOff,
      run: () => run("toggle_layer"),
      shortcut: shortcut("toggle_layer"),
    },
    {
      label: "Settings",
      Icon: SlidersHorizontal,
      run: () => popupCommand("settings"),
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
      className="grid content-start p-1"
      onKeyDown={move}
    >
      {items(props).map(({ label, Icon, run, shortcut }) => (
        <button
          key={label}
          type="button"
          role="menuitem"
          className="flex min-h-8 items-center gap-2 rounded-(--radius-small) px-2 text-left text-(length:--text-small) text-foreground hover:bg-accent focus-visible:bg-accent focus-ring"
          onClick={() => {
            close(true);
            run();
          }}
        >
          <Icon className="size-4 shrink-0 text-muted-foreground" />
          <span className="flex-1 whitespace-nowrap">{label}</span>
          {shortcut ? (
            <KbdGroup>
              {shortcutKeys(shortcut).map((key) => (
                // The menu has the usual colour of a key in dark.
                <Kbd key={key} className="dark:bg-foreground/15">
                  {key}
                </Kbd>
              ))}
            </KbdGroup>
          ) : null}
        </button>
      ))}
    </div>
  );
}
