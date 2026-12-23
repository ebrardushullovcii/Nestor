import type { LiveModelSettings } from "@nestor/contracts";
import { useEffect, useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { HintTip } from "@renderer/components/ui/tooltip";
import { useLiveValue } from "../state/live-store";
import { useModelChoices } from "./model-choices";
import { ModelMenu } from "./model-menu";
import { openKeyWindow } from "./provider-dialog";
import { useModelActions } from "./use-model-actions";

const OPEN = "open-model-menu";

/** Opens the menu of models below the question box from anywhere in its window. */
export const openModelMenu = () => window.dispatchEvent(new Event(OPEN));

/**
 * Switch the answer model or its effort mid-call; the whole call so far goes to
 * the new model. The `main` one is the question box's. While no company is connected it opens the keys instead.
 */
export function ModelSwitch({ main = false }: { main?: boolean }) {
  const answer = useLiveValue((view) => view.settings.answer);
  const local = useLiveValue((view) => view.status.answer.local);
  const ready = useLiveValue((view) => view.status.answer.ready);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!main) return undefined;
    const show = () => setOpen(true);
    window.addEventListener(OPEN, show);
    return () => window.removeEventListener(OPEN, show);
  }, [main]);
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
    <HintTip content="Set up an AI" side="top">
      <Button
        type="button"
        size="xs"
        variant="ghost"
        className="-ml-1 px-1 text-xs text-muted-foreground"
        onClick={openKeyWindow}
      >
        No AI yet
      </Button>
    </HintTip>
  );
}
