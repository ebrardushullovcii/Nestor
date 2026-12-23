import type { LiveModelSettings } from "@nestor/contracts";
import { useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { useLiveValue } from "../state/live-store";
import { useModelChoices } from "./model-choices";
import { ModelMenu } from "./model-menu";
import { openKeyWindow } from "./provider-dialog";
import { useModelActions } from "./use-model-actions";

/**
 * Switch the answer model or its effort mid-call; the whole call so far goes to
 * the new model. While no company is connected it opens the keys instead.
 */
export function ModelSwitch() {
  const answer = useLiveValue((view) => view.settings.answer);
  const local = useLiveValue((view) => view.status.answer.local);
  const ready = useLiveValue((view) => view.status.answer.ready);
  const [open, setOpen] = useState(false);
  // Without a usable company the list says whether another one is connected.
  const list = useModelChoices(open || !ready, answer?.model);
  const actions = useModelActions(local);
  if (!answer) return null;
  const current: LiveModelSettings = local
    ? { ...answer, ...local, providerId: "custom" }
    : answer;
  if (ready || list.choices?.length)
    return (
      <ModelMenu
        {...list}
        current={current}
        ready={!!ready}
        actions={actions}
        open={open}
        setOpen={setOpen}
      />
    );
  return (
    <Button
      type="button"
      size="xs"
      variant="ghost"
      className="-ml-1 px-1 text-xs font-medium text-foreground-soft"
      onClick={openKeyWindow}
    >
      Set up an AI
    </Button>
  );
}
