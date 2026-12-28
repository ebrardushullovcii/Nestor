import type {
  LiveAssistantStatus,
  LiveDeveloperConnection,
} from "@nestor/contracts";
import { useState } from "react";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import { AdvancedSettings, type SaveSettings } from "../shared/setting-fields";
import { useLiveValue } from "../state/live-store";
import { DeveloperRouteChoice } from "./developer-route-choice";
import { ModelTest } from "./model-settings";
import { tasks, hints, type Task } from "./model-tasks";

export function DeveloperTasks({
  status,
  connections,
  save,
}: {
  status: LiveAssistantStatus;
  connections: readonly LiveDeveloperConnection[];
  save: SaveSettings;
}) {
  const developer = useLiveValue((view) => view.settings.developer);
  const custom = tasks.filter(({ value }) => developer?.[value]);
  const [task, setTask] = useState<Task>(() => custom[0]?.value ?? "technical");
  const later = task === "summary";
  const base = later ? (status.practice ?? status.answer) : status.answer;
  const route = status.overrides?.[task] ?? status.answer;
  const label = tasks.find(({ value }) => value === task)!.label;
  const hint = route.local
    ? hints[task]
    : hints[task] + " Choose the provider model below under AI model.";
  return (
    <div className="pt-4">
      <AdvancedSettings
        open={custom.length > 0}
        note={
          custom.length
            ? `Per-task connections · ${custom.length} customized`
            : "Per-task connections"
        }
      >
        <div className="overflow-x-auto pb-2">
          <SegmentedControl
            label="Connection task"
            options={tasks}
            value={task}
            onValueChange={setTask}
            className="min-w-max"
          />
        </div>
        <DeveloperRouteChoice
          key={task}
          stage={task}
          label={label + " connection"}
          hint={hint}
          inherit={{
            label: later ? "Same as After the call" : "Same as Live answers",
            local: base.local,
          }}
          route={route.local}
          connections={connections}
          save={save}
        />
        {route.local ? (
          <ModelTest
            key={JSON.stringify([task, route.local, developer?.proxyUrl])}
            task={task}
            route={route}
            model={
              route.label + " · " + route.local.reasoningEffort + " effort"
            }
          />
        ) : null}
      </AdvancedSettings>
    </div>
  );
}
