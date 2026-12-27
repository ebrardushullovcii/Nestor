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

type Stage = "live" | "afterCall";
interface ChoiceProps {
  stage: Stage;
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
  const { stage, label, route, connections, save } = props;
  const chosen = useLiveValue((view) => view.settings.developer[stage]);
  const choose = (next: LiveDeveloperRoute | "provider") =>
    save({ developer: { [stage]: next } });
  const models = (tool: LiveDeveloperTool) =>
    connections.find((item) => item.tool === tool)?.models ?? [];
  const pick = (tool: LiveDeveloperTool | "provider") => {
    if (tool === "provider") return void choose(tool);
    const model = models(tool)[0]?.model;
    if (model) void choose({ tool, model, reasoningEffort: EFFORT[stage] });
  };
  return (
    <ChoiceSetting
      label={label}
      hint={
        route && !chosen
          ? props.hint +
            " NESTOR_LIVE_LOCAL_CLI chose this one, until you choose here."
          : props.hint
      }
      value={route?.tool ?? PROVIDER.value}
      options={[
        PROVIDER,
        // One that can't answer isn't offered; its row says what it needs.
        ...connections
          .filter(({ tool, ready }) => ready || tool === route?.tool)
          .map(({ tool }) => ({
            value: tool,
            label: DEVELOPER_TOOLS[tool].name,
          })),
      ]}
      onChange={pick}
      more={
        route ? (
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
