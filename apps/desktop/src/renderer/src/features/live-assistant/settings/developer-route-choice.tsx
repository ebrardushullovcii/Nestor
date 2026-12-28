import type {
  LiveDeveloperConnection,
  LiveDeveloperModel,
  LiveDeveloperRoute,
  LiveDeveloperTool,
} from "@nestor/contracts";
import { useState } from "react";
import { Input } from "@renderer/components/ui/input";
import { effortLevels } from "../models/model-choices";
import { useLiveValue } from "../state/live-store";
import {
  ChoiceSelect,
  ChoiceSetting,
  type SaveSettings,
} from "../shared/setting-fields";

import type { Task } from "./model-tasks";

type Stage = "live" | "afterCall" | Task;
interface ChoiceProps {
  stage: Stage;
  inherit?: { label: string; local: LiveDeveloperRoute | undefined };
  label: string;
  hint: string;
  /** The tool that answers then; undefined while the provider does. */
  route: LiveDeveloperRoute | undefined;
  connections: readonly LiveDeveloperConnection[];
  save: SaveSettings;
}

const PROVIDER = { value: "provider", label: "Your provider" } as const;
const TYPED = { value: "__typed__", label: "Type a model…" };
/** Nobody waits for the work after a call, so it may think longer. */
const EFFORT = { live: "low", afterCall: "medium" } as const;

/** The effort they had, or the nearest that model accepts. */
function withModel(
  route: LiveDeveloperRoute,
  model: string,
  listed: LiveDeveloperModel | undefined,
): LiveDeveloperRoute {
  const { reasoningEffort } = route;
  const efforts = listed?.efforts;
  const kept = !efforts?.length || efforts.includes(reasoningEffort);
  return {
    ...route,
    model,
    reasoningEffort: kept ? reasoningEffort : (efforts.at(-1) ?? "low"),
  };
}

function ModelAndEffort(props: {
  label: string;
  route: LiveDeveloperRoute;
  models: readonly LiveDeveloperModel[];
  choose: (route: LiveDeveloperRoute) => Promise<void>;
}) {
  const { label, route, models, choose } = props;
  const [typing, setTyping] = useState(false);
  const listed = models.find(({ model }) => model === route.model);
  const options = models.map((item) => ({
    value: item.model,
    label: item.label,
  }));
  if (!listed && route.model)
    options.push({ value: route.model, label: route.model });
  return (
    <>
      <ChoiceSelect
        label={label + ": model"}
        value={typing ? TYPED.value : route.model || null}
        placeholder="Choose one"
        options={[...options, TYPED]}
        onChange={(model) => {
          setTyping(model === TYPED.value);
          if (model === TYPED.value) return;
          const next = models.find((item) => item.model === model);
          void choose(withModel(route, model, next));
        }}
      />
      {typing ? (
        <Input
          autoFocus
          aria-label={label + ": model name"}
          placeholder="As the tool itself writes it"
          defaultValue={listed ? "" : route.model}
          onBlur={(event) => {
            const model = event.target.value.trim();
            if (model) void choose({ ...route, model });
            setTyping(false);
          }}
          onKeyDown={(event) =>
            event.key === "Enter" && event.currentTarget.blur()
          }
        />
      ) : null}
      <ChoiceSelect
        label={label + ": effort"}
        value={route.reasoningEffort}
        options={effortLevels(listed?.efforts).map((level) => ({
          ...level,
          label: level.label + " effort",
        }))}
        onChange={(reasoningEffort) =>
          void choose({ ...route, reasoningEffort })
        }
      />
    </>
  );
}

/** Who answers at that time: the provider under AI model, or one of the tools. */
export function DeveloperRouteChoice(props: ChoiceProps) {
  const { stage, label, route, connections, save, inherit } = props;
  const chosen = useLiveValue((view) => view.settings.developer[stage]);
  const inherited = inherit && !chosen;
  const choose = (next: LiveDeveloperRoute | "provider" | null) =>
    save({ developer: { [stage]: next } });
  const models = (tool: LiveDeveloperTool) =>
    connections.find((item) => item.tool === tool)?.models ?? [];
  const pick = (tool: LiveDeveloperTool | "provider" | "inherit") => {
    if (tool === "inherit") return void choose(null);
    if (tool === "provider") return void choose(tool);
    const available = models(tool);
    const base = inherit?.local;
    if (base?.tool === tool) {
      const listed = available.find(({ model }) => model === base.model);
      return void choose(withModel(base, base.model, listed));
    }
    const first = available[0];
    if (!first) return;
    const later = stage === "afterCall" || stage === "summary";
    const reasoningEffort = later ? EFFORT.afterCall : EFFORT.live;
    void choose(
      withModel(
        { tool, model: first.model, reasoningEffort },
        first.model,
        first,
      ),
    );
  };
  return (
    <ChoiceSetting
      label={label}
      hint={
        route && !chosen && !inherit
          ? props.hint + " Selected from your local configuration."
          : props.hint
      }
      value={inherited ? "inherit" : (route?.tool ?? PROVIDER.value)}
      options={[
        ...(inherit
          ? [{ value: "inherit" as const, label: inherit.label }]
          : []),
        PROVIDER,
        // One that can't answer isn't offered; its row says what it needs.
        ...connections
          .filter(
            ({ tool, ready }) => ready || (!inherited && tool === route?.tool),
          )
          .map(({ tool }) => ({
            value: tool,
            label: DEVELOPER_TOOLS[tool].name,
          })),
      ]}
      onChange={pick}
      more={
        route && !inherited ? (
          <ModelAndEffort
            key={route.tool}
            label={label}
            route={route}
            models={models(route.tool)}
            choose={choose}
          />
        ) : null
      }
    />
  );
}

/** Development builds only. `maker` is whose logo stands beside it. */
export const DEVELOPER_TOOLS: Record<
  LiveDeveloperTool,
  { name: string; maker: string }
> = {
  claude: { name: "Claude Code", maker: "Claude" },
  codex: { name: "Codex", maker: "OpenAI" },
  proxy: { name: "Proxy", maker: "Other" },
};
