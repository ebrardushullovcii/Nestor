import {
  LIVE_NO_MODEL,
  type LiveModelSettings,
  type LiveDeveloperRoute,
  type LiveAssistantStatus,
  type LiveAssistantSettings,
} from "@nestor/contracts";
import { useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { HintTip } from "@renderer/components/ui/tooltip";
import { useOpenSettings } from "../shared/open-settings";
import { useLiveValue } from "../state/live-store";
import { useModelChoices, useModelActions } from "./model-choices";
import { answerOverride, answerRoute } from "./answer-route";
import { ModelMenu } from "./model-menu";

/** Editing an inherited model changes the default. An override stays independent. */
function selection(
  settings: LiveAssistantSettings | undefined,
  task: ReturnType<typeof answerOverride>,
  local: boolean,
) {
  if (!settings || !task)
    return { answer: settings?.answer, target: undefined };
  const selected = settings.answer[task];
  const override = settings.developer[task];
  const own = local ? override : selected || override === "provider";
  return {
    answer: selected ?? settings.answer,
    target: own ? task : undefined,
  } as const;
}

function menuModel(
  answer: LiveModelSettings | undefined,
  local: LiveDeveloperRoute | undefined,
): LiveModelSettings | undefined {
  if (!local || !answer) return answer;
  return {
    ...answer,
    providerId: "custom",
    model: local.model,
    reasoningEffort: local.reasoningEffort,
  };
}

/** The model that answers, and all it could be changed to. */
function useModelMenu(picture = false) {
  const settings = useLiveValue((view) => view.settings);
  const interview = useLiveValue((view) => view.session?.interview);
  const route = useLiveValue((view) =>
    answerRoute(view.status, interview, picture),
  );
  const { local, ready = false, refused = false } = route ?? {};
  const { answer, target } = selection(
    settings,
    answerOverride(interview, picture),
    !!local,
  );
  const [open, setOpen] = useState(false);
  // Without a usable company the list says whether another one is connected.
  const list = useModelChoices(
    open || !ready,
    local?.model ?? answer?.model,
    local?.tool,
  );
  const actions = useModelActions(local, target, answer);
  const current = menuModel(answer, local);
  return (
    current &&
    route && {
      ...list,
      current,
      route,
      ready,
      refused,
      actions,
      open,
      setOpen,
    }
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
 * the new model. Settings lists both provider keys and local connections.
 */
export function ModelSwitch({ picture = false }: { picture?: boolean }) {
  const menu = useModelMenu(picture);
  if (!menu) return null;
  if (menu.ready || menu.choices?.length) return <ModelMenu {...menu} />;
  return <MissingModel route={menu.route} />;
}

function MissingModel({ route }: { route: LiveAssistantStatus["answer"] }) {
  const openSettings = useOpenSettings();
  const broken = route.local ? route.detail : null;
  const unchosen = route.detail === LIVE_NO_MODEL;
  const name = unchosen ? "Choose a model" : "AI settings";
  const tip = unchosen ? name : "Choose a connection for this task";
  return (
    <HintTip content={broken ?? tip} side="top">
      <Button
        type="button"
        size="xs"
        variant="ghost"
        className="-ml-1 px-1 text-xs text-muted-foreground"
        onClick={() => openSettings("model")}
      >
        {broken ? "AI not ready" : name}
      </Button>
    </HintTip>
  );
}
