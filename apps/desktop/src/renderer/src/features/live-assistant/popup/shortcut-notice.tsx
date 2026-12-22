import { X } from "lucide-react";
import { useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { HintTip } from "@renderer/components/ui/tooltip";
import { editableShortcut } from "../settings/shortcut-labels";
import { Problem, useAttempt } from "../shell/attempt";
import { useLiveValue } from "../state/live-store";

const SEEN = "nestor.live.shortcut-clashes";

/** Said once per clash: the shortcuts another app has, and free ones instead. */
export function ShortcutNotice() {
  const conflicts = useLiveValue((view) => view.status.hotkeyConflicts);
  const [seen, setSeen] = useState(() => localStorage.getItem(SEEN));
  const { attempt, problem } = useAttempt();
  const taken = (conflicts ?? []).filter(
    ({ reason, alternative }) =>
      alternative && (reason === "in_use" || reason === "system"),
  );
  const [first] = taken;
  const names = taken.map((item) => item.accelerator).join(" ");
  if (!first?.alternative || names === seen) return null;
  const dismiss = () => {
    localStorage.setItem(SEEN, names);
    setSeen(names);
  };
  const change = () =>
    void attempt(() =>
      window.nestor.liveAssistant.updateSettings({
        hotkeys: Object.fromEntries(
          taken.map((item) => [item.action, item.alternative]),
        ),
      }),
    );
  const many = taken.length > 1;
  return (
    <div
      role="status"
      className="flex shrink-0 items-center gap-1.5 text-xs text-foreground-soft"
    >
      <span className="min-w-0 flex-1">
        <Problem text={problem} />
        {many
          ? taken.length + " shortcuts are used by other apps."
          : editableShortcut(first.accelerator) + " is used by another app."}
      </span>
      <Button size="xs" variant="outline" onClick={change}>
        {many ? "Change them" : "Use " + editableShortcut(first.alternative)}
      </Button>
      <HintTip content="Leave as it is">
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="Leave as it is"
          onClick={dismiss}
        >
          <X />
        </Button>
      </HintTip>
    </div>
  );
}
