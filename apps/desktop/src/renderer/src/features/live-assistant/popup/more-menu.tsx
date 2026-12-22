import {
  BriefcaseBusiness,
  Contrast,
  EyeOff,
  MousePointerClick,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRight,
  PictureInPicture2,
  SlidersHorizontal,
  Sun,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useRef } from "react";
import type { LiveHotkeyAction, LivePopupView } from "@nestor/contracts";
import { Kbd, KbdGroup } from "@renderer/components/ui/kbd";
import { shortcutKeys } from "../settings/shortcut-labels";
import { popupCommand } from "./popup-view";

interface Item {
  label: string;
  Icon: LucideIcon;
  run: () => void;
  shortcut?: string | null | undefined;
}

const view = (command: "dim" | "restore") =>
  void window.nestor.liveAssistant.setPopupView(command);

function items(props: MenuProps): Item[] {
  const { collapsed, detached, appearance, notes, run, shortcut } = props;
  const dimmed = appearance === "dimmed" || appearance === "click-through";
  return [
    ...(notes
      ? [
          {
            label: "Job notes",
            Icon: BriefcaseBusiness,
            run: () => popupCommand("notes"),
          },
        ]
      : []),
    collapsed
      ? {
          label: "Show answers",
          Icon: PanelLeftOpen,
          run: () => popupCommand("expand"),
        }
      : {
          label: "Show only the controls",
          Icon: PanelLeftClose,
          run: () => popupCommand("collapse"),
        },
    detached
      ? {
          label: "Attach the controls",
          Icon: PanelRight,
          run: () => popupCommand("dock"),
        }
      : {
          label: "Detach the controls",
          Icon: PictureInPicture2,
          run: () => popupCommand("detach"),
        },
    dimmed
      ? { label: "Stop dimming", Icon: Sun, run: () => view("restore") }
      : { label: "Dim for now", Icon: Contrast, run: () => view("dim") },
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

interface MenuProps {
  /** The call has a job, so there is a brief to read. */
  notes: boolean;
  collapsed: boolean;
  detached: boolean;
  appearance: LivePopupView;
  run: (action: LiveHotkeyAction) => void;
  shortcut: (action: LiveHotkeyAction) => string | null | undefined;
  /** `picked` when an item was pressed, not Escape. */
  close: (picked: boolean) => void;
}

/** Everything about the popup itself, away from the buttons for the call. */
export function MoreMenu(props: MenuProps) {
  const { close } = props;
  const menu = useRef<HTMLDivElement>(null);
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
                <Kbd key={key}>{key}</Kbd>
              ))}
            </KbdGroup>
          ) : null}
        </button>
      ))}
    </div>
  );
}
