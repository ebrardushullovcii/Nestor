import {
  activeShortcut,
  shortcutHint,
  shortcutKeys,
} from "../settings/shortcut-labels";
import { EyeOff, Eye } from "lucide-react";
import { useState } from "react";
import { Button } from "@renderer/components/ui/button";
import type { LiveViewState } from "../state/apply-live-event";
import { Kbd, KbdGroup } from "@renderer/components/ui/kbd";

type VisibilityView = Pick<
  LiveViewState,
  "layerHidden" | "settings" | "status"
>;

export function AssistantVisibility({
  view,
  close,
  compact,
}: {
  view: VisibilityView;
  close: () => void;
  compact?: boolean;
}) {
  const [failed, setFailed] = useState(false);
  const shortcut = activeShortcut(view, "toggle_layer");
  const hidden = view.layerHidden;
  const label = hidden ? "Restore popups" : "Hide assistant";
  const detail = hidden
    ? "Show Live Assistant and its popups again."
    : "Hide all popups and minimize Live Assistant without changing transcription.";
  const restore = shortcut
    ? "Press " +
      shortcutKeys(shortcut, undefined, "hint").join(" + ") +
      " to restore."
    : "Reopen Nestor to restore.";
  async function toggle() {
    setFailed(false);
    try {
      await window.nestor.liveAssistant.runAction("toggle_layer");
      close();
    } catch {
      setFailed(true);
    }
  }
  return (
    <div className="grid min-w-0 flex-1 gap-1.5">
      <Button
        size={compact ? "xs" : "sm"}
        variant="outline"
        className="justify-start"
        aria-label={label}
        title={hidden ? shortcutHint(detail, shortcut) : detail + " " + restore}
        onClick={() => void toggle()}
      >
        {hidden ? <Eye /> : <EyeOff />}
        {label}
        {shortcut ? (
          <KbdGroup className="ml-auto min-w-0 overflow-hidden pl-1">
            {shortcutKeys(shortcut).map((key) => (
              <Kbd key={key}>{key}</Kbd>
            ))}
          </KbdGroup>
        ) : null}
      </Button>
      {!compact && !hidden ? (
        <p className="text-xs leading-5 text-foreground-soft">
          {detail} {!shortcut ? restore : null}
        </p>
      ) : null}
      {failed ? (
        <p role="alert" className="text-xs text-destructive">
          Couldn’t change visibility. Try again.
        </p>
      ) : null}
    </div>
  );
}
