import {
  Contrast,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRight,
  SquareArrowOutUpRight,
  Sun,
  type LucideIcon,
} from "lucide-react";
import type { LivePopupView } from "@nestor/contracts";
import { popupCommand, popupSend } from "./popup-view";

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
    now.detached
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
        },
    now.appearance === "normal"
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
  ];
}
