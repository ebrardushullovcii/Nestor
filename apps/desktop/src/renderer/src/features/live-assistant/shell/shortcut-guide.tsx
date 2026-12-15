import { ShortcutList } from "@renderer/components/workspace/shortcut-list";
import { desktopPlatform } from "@renderer/components/workspace/platform";
import type {
  LiveAssistantSettings,
  LiveHotkeyAction,
} from "@nestor/contracts";
import { Dialog } from "@renderer/components/ui/dialog";
import { Button } from "@renderer/components/ui/button";
import { ACTION_LABEL } from "../settings/hotkey-settings";

export function ShortcutGuide(props: {
  hotkeys: LiveAssistantSettings["hotkeys"];
  open: boolean;
  close: () => void;
  edit: () => void;
}) {
  return (
    <Dialog
      title="Keyboard shortcuts"
      className="max-w-xl"
      initialFocus="first-focusable"
      description="During a call, your custom shortcuts work even when another app is in front."
      open={props.open}
      onClose={props.close}
      footer={
        <Button size="sm" onClick={props.edit}>
          Edit shortcuts
        </Button>
      }
    >
      <ShortcutList
        groups={[
          {
            group: "Workspace",
            entries: [
              {
                rowId: "help",
                label: "Show keyboard shortcuts",
                scope: "Outside text fields, controls, and dialogs",
                combos: [["?"]],
              },
              {
                rowId: "sidebar",
                label: "Show or hide the sidebar",
                scope: "Wide layout only, outside overlays and text fields",
                combos: [[desktopPlatform() === "darwin" ? "⌘" : "Ctrl", "B"]],
              },
            ],
          },
          {
            group: "During a call",
            entries: (Object.keys(ACTION_LABEL) as LiveHotkeyAction[]).map(
              (action) => {
                const combo = props.hotkeys[action];
                return {
                  rowId: action,
                  label: ACTION_LABEL[action],
                  combos: combo ? [combo.split("+")] : [],
                };
              },
            ),
          },
        ]}
      />
    </Dialog>
  );
}
