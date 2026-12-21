import { activeShortcut, shortcutHint } from "../settings/shortcut-labels";
import type { LiveHotkeyAction } from "@nestor/contracts";
import { useState } from "react";
import { Dialog } from "@renderer/components/ui/dialog";
import {
  MoreHorizontal,
  Camera,
  PictureInPicture2,
  CirclePause,
  CirclePlay,
  Eye,
} from "lucide-react";
import { Button } from "@renderer/components/ui/button";

import type { LiveViewState } from "../state/apply-live-event";
import { screenshotLabel } from "./screenshot-label";
import { QuickSettings } from "./quick-settings";

const act = (action: LiveHotkeyAction) =>
  void window.nestor.liveAssistant.runAction(action).catch(() => undefined);

/** The running call's buttons; the same actions as the hotkeys. */
export function CallControls({ view }: { view: LiveViewState }) {
  const [open, setOpen] = useState(false);
  const hint = (label: string, action: LiveHotkeyAction) =>
    shortcutHint(label, activeShortcut(view, action));
  const paused = view.session?.status === "paused";
  return (
    <div
      className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5"
      role="toolbar"
      aria-label="Call controls"
    >
      <Button
        size="sm"
        variant="outline"
        className="px-2 text-xs"
        title={hint(
          paused ? "Resume transcription" : "Pause transcription",
          "toggle_pause",
        )}
        onClick={() => act("toggle_pause")}
      >
        {paused ? <CirclePlay /> : <CirclePause />}{" "}
        {paused ? "Resume" : "Pause"}
      </Button>
      {view.layerHidden ? (
        <Button
          size="sm"
          variant="secondary"
          title={hint("Restore all popups", "toggle_layer")}
          onClick={() => act("toggle_layer")}
        >
          <Eye /> Restore popups
        </Button>
      ) : (
        <Button
          size="sm"
          variant="outline"
          className="px-2 text-xs"
          title={hint("Show or hide the live popup", "toggle_popup")}
          onClick={() => act("toggle_popup")}
        >
          <PictureInPicture2 /> Live popup
        </Button>
      )}
      <Button
        size="icon-sm"
        variant="outline"
        title="More call actions"
        aria-label="More call actions"
        onClick={() => setOpen(true)}
      >
        <MoreHorizontal />
      </Button>
      {open ? (
        <Dialog
          title="More call actions"
          open
          size="sm"
          onClose={() => setOpen(false)}
        >
          <Button
            variant="outline"
            title={hint(screenshotLabel(view.meeting), "screenshot_and_answer")}
            onClick={() => {
              act("screenshot_and_answer");
              setOpen(false);
            }}
          >
            <Camera />
            Screenshot and answer
          </Button>
        </Dialog>
      ) : null}
      <QuickSettings key={view.session?.id} view={view} />
    </div>
  );
}
