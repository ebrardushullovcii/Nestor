import {
  ACTION_LABEL,
  blocks,
  shortcutKeys,
  shortcutConflict,
} from "../shared/shortcut-labels";
import { ShortcutList } from "@renderer/components/workspace/shortcut-list";
import {
  desktopPlatform,
  type DesktopPlatform,
} from "@renderer/components/workspace/platform";
import type {
  LiveAssistantSettings,
  LiveHotkeyAction,
  LiveHotkeyConflict,
} from "@nestor/contracts";
import { Dialog } from "@renderer/components/ui/dialog";
import { Button } from "@renderer/components/ui/button";
import { cn } from "@renderer/lib/utils";
import { FADING_DIALOG } from "../shared/fading-dialog";

export function ShortcutGuide(props: {
  hotkeys: LiveAssistantSettings["hotkeys"];
  conflicts: readonly LiveHotkeyConflict[];
  open: boolean;
  close: () => void;
  edit: () => void;
}) {
  const platform = desktopPlatform();
  return (
    <Dialog
      title="Keyboard shortcuts"
      className={cn("max-w-xl", FADING_DIALOG)}
      initialFocus="first-focusable"
      description={
        platform === "darwin"
          ? "⌥ Option · ⇧ Shift · ⌘ Command · ⌃ Control · ↩ Return"
          : "Choose Edit shortcuts to change or turn off call shortcuts."
      }
      open={props.open}
      onClose={props.close}
      footer={
        <Button size="sm" onClick={props.edit}>
          Edit shortcuts
        </Button>
      }
    >
      <ShortcutList
        // The dialog scrolls, so the keys end where its button does.
        className="overflow-visible pr-0"
        groups={[
          {
            group: "Workspace",
            entries: [
              {
                rowId: "help",
                label: "Show keyboard shortcuts",
                scope: "When you’re not typing",
                combos: [["?"]],
              },
              {
                rowId: "sidebar",
                label: "Show or hide the sidebar",
                scope: "When you’re not typing, in a wide window",
                combos: [shortcutKeys("CmdOrCtrl+B", platform)],
              },
            ],
          },
          {
            group: "During a call · works in other apps too",
            entries: (Object.keys(ACTION_LABEL) as LiveHotkeyAction[]).map(
              (action) => {
                const combo = props.hotkeys[action];
                const conflict = props.conflicts.find(
                  (item) => item.action === action && blocks(item),
                );
                return {
                  rowId: action,
                  label: ACTION_LABEL[action],
                  ...(conflict
                    ? { scope: shortcutConflict(conflict.reason) }
                    : !combo
                      ? { scope: "Off" }
                      : {}),
                  combos:
                    combo && !conflict ? [shortcutKeys(combo, platform)] : [],
                };
              },
            ),
          },
          composerGroup(platform),
        ]}
      />
    </Dialog>
  );
}

function composerGroup(platform: DesktopPlatform) {
  return {
    group: "In the question box",
    entries: [
      {
        rowId: "send",
        label: "Send the question or edited suggestion",
        combos: [shortcutKeys("Enter", platform)],
      },
      {
        rowId: "newline",
        label: "Start a new line",
        combos: [shortcutKeys("Shift+Enter", platform)],
      },
      {
        rowId: "paste",
        label: "Paste an image",
        combos: [shortcutKeys("CmdOrCtrl+V", platform)],
      },
      {
        rowId: "remove",
        label: "Remove the focused image",
        combos: [
          shortcutKeys(
            platform === "darwin" ? "Backspace" : "Delete",
            platform,
          ),
        ],
      },
      {
        rowId: "cancel",
        label: "Cancel a suggestion edit",
        combos: [["Esc"]],
      },
    ],
  };
}
