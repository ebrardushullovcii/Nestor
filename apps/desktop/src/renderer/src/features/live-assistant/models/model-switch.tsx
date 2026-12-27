import { LIVE_NO_MODEL, type LiveModelSettings } from "@nestor/contracts";
import { useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { HintTip } from "@renderer/components/ui/tooltip";
import { useOpenSettings } from "../shared/open-settings";
import { useLiveValue } from "../state/live-store";
import { useModelChoices, useModelActions } from "./model-choices";
import { ModelMenu } from "./model-menu";
import { openKeyWindow } from "./provider-dialog";

/** The model that answers, and all it could be changed to. */
function useModelMenu() {
  const answer = useLiveValue((view) => view.settings.answer);
  const local = useLiveValue((view) => view.status.answer.local);
  const ready = !!useLiveValue((view) => view.status.answer.ready);
  const refused = !!useLiveValue((view) => view.status.answer.refused);
  const [open, setOpen] = useState(false);
  // Without a usable company the list says whether another one is connected.
  const list = useModelChoices(
    open || !ready,
    local?.model ?? answer?.model,
    local?.tool,
  );
  const actions = useModelActions(local);
  const current: LiveModelSettings | undefined = answer && {
    ...answer,
    ...(local
      ? {
          model: local.model,
          reasoningEffort: local.reasoningEffort,
          providerId: "custom",
        }
      : {}),
  };
  return (
    current && { ...list, current, ready, refused, actions, open, setOpen }
  );
}

/** The same menu where no model is chosen yet, during the setup. */
export function ChooseModel({ lead }: { lead: boolean }) {
  const menu = useModelMenu();
  if (!menu) return null;
  return (
    <ModelMenu {...menu}>
      <Button type="button" size="sm" variant={lead ? "primary" : "soft"}>
        Choose a model
      </Button>
    </ModelMenu>
  );
}

/**
 * Switch the answer model or its effort mid-call; the whole call so far goes to
 * the new model. While no company is connected it opens the keys instead, and
 * the settings when the tool a development build uses can't answer.
 */
export function ModelSwitch() {
  const menu = useModelMenu();
  const broken = useLiveValue(({ status: { answer } }) =>
    answer.local && !answer.ready ? answer.detail : null,
  );
  const unchosen = !!useLiveValue(
    ({ status: { answer } }) => answer.detail === LIVE_NO_MODEL,
  );
  const openSettings = useOpenSettings();
  if (!menu) return null;
  if (menu.ready || menu.choices?.length) return <ModelMenu {...menu} />;
  const name = unchosen ? "No model chosen" : "No AI yet";
  const tip = unchosen ? "Choose a model" : "Set up an AI";
  return (
    <HintTip content={broken ?? tip} side="top">
      <Button
        type="button"
        size="xs"
        variant="ghost"
        className="-ml-1 px-1 text-xs text-muted-foreground"
        onClick={
          broken || unchosen ? () => openSettings("model") : openKeyWindow
        }
      >
        {broken ? "AI not ready" : name}
      </Button>
    </HintTip>
  );
}
