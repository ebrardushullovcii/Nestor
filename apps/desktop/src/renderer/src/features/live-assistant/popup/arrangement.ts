import {
  Contrast,
  Ghost,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRight,
  SquareArrowOutUpRight,
  Sun,
  type LucideIcon,
} from "lucide-react";
import type { LivePopupView } from "@nestor/contracts";
import { popupAttempt, popupCommand, popupSend } from "./popup-view";

export interface PopupAction {
  label: string;
  Icon: LucideIcon;
  run: () => void;
}

export interface Arranged {
  collapsed: boolean;
  detached: boolean;
  appearance: LivePopupView;
}

interface Arrangement extends PopupAction {
  /** Puts back what was changed. */
  undo?: true;
}

const controls = (detached: boolean): Arrangement =>
  detached
    ? {
        label: "Attach the controls",
        Icon: PanelRight,
        run: () => popupCommand("dock"),
        undo: true,
      }
    : {
        label: "Detach the controls",
        Icon: SquareArrowOutUpRight,
        run: () => popupCommand("detach"),
      };

/** How the popup stands on the screen. Each action keeps its place when it turns into its opposite. */
export function arrangement(now: Arranged): Arrangement[] {
  return [
    now.collapsed
      ? {
          label: "Show answers",
          Icon: PanelLeftOpen,
          run: () => popupCommand("expand"),
          undo: true,
        }
      : {
          label: "Show only the controls",
          Icon: PanelLeftClose,
          run: () => popupCommand("collapse"),
        },
    // Alone, the controls are on their own already; showing the answers puts them back.
    ...(now.collapsed ? [] : [controls(now.detached)]),
    now.appearance !== "dimmed"
      ? {
          label: "Dim for now",
          Icon: Contrast,
          run: () => popupSend("dim"),
        }
      : {
          label: "Stop dimming",
          Icon: Sun,
          run: () => popupSend("restore"),
          undo: true,
        },
    // Nothing can be clicked once it is on, so there is no way back here.
    {
      label: "Turn on stealth",
      Icon: Ghost,
      run: () =>
        popupAttempt(() =>
          window.nestor.liveAssistant.runAction("toggle_stealth"),
        ),
    },
  ];
}
