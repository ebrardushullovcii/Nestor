import type { LiveModelSettings } from "@nestor/contracts";
import { useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { HintTip } from "@renderer/components/ui/tooltip";
import { useLiveValue } from "../state/live-store";
import { useModelChoices } from "./model-choices";
import { ModelMenu } from "./model-menu";
import { openKeyWindow } from "./provider-dialog";
import { useModelActions } from "./use-model-actions";

/** The model that answers, and all it could be changed to. */
function useModelMenu() {
  const answer = useLiveValue((view) => view.settings.answer);
  const local = useLiveValue((view) => view.status.answer.local);
  const ready = !!useLiveValue((view) => view.status.answer.ready);
  const [open, setOpen] = useState(false);
  // Without a usable company the list says whether another one is connected.
  const list = useModelChoices(open || !ready, answer?.model);
  const actions = useModelActions(local);
  const current: LiveModelSettings | undefined =
    answer && local ? { ...answer, ...local, providerId: "custom" } : answer;
  return current && { ...list, current, ready, actions, open, setOpen };
}

/** The same menu where no model is chosen yet, during the setup. */
export function ChooseModel({ lead }: { lead: boolean }) {
  const menu = useModelMenu();
  if (!menu) return null;
  return (
    <ModelMenu {...menu}>
      <Button type="button" size="sm" variant={lead ? "primary" : "outline"}>
        Choose a model
      </Button>
    </ModelMenu>
  );
}

/**
 * Switch the answer model or its effort mid-call; the whole call so far goes to
 * the new model. While no company is connected it opens the keys instead.
 */
export function ModelSwitch() {
  const menu = useModelMenu();
  if (!menu) return null;
  if (menu.ready || menu.choices?.length) return <ModelMenu {...menu} />;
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
