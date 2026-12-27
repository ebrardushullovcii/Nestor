import { Button } from "@renderer/components/ui/button";
import { Notice, NOTICE_TEXT } from "../readiness/notice";
import { pressed } from "../shared/pressed";
import { activeShortcut, shortcutText } from "../shared/shortcut-labels";
import { useLiveValue } from "../state/live-store";
import { popupAttempt } from "./popup-view";

const quit = () =>
  popupAttempt(() => window.nestor.liveAssistant.runAction("quit_app"));

/** Quitting was asked for once. It goes by itself when nobody confirms it. */
export function QuitNote({ stealth }: { stealth: boolean }) {
  const asked = useLiveValue((view) => view.quitAsked);
  const shortcut = useLiveValue((view) => activeShortcut(view, "quit_app"));
  if (!asked) return null;
  return (
    <Notice weight="quiet">
      <p className={NOTICE_TEXT}>
        {shortcut
          ? `Press ${shortcutText(shortcut)} again to quit Nestor.`
          : "Quit Nestor?"}
        {" The call is saved."}
        {asked.unsaved ? " Unsaved edits in Job Finder are lost." : null}
      </p>
      {/* In stealth nothing can be clicked. */}
      {stealth ? null : (
        <Button size="xs" variant="soft" onClick={pressed(quit)}>
          Quit Nestor
        </Button>
      )}
    </Notice>
  );
}
