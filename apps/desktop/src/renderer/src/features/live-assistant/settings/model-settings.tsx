import {
  LiveModelSettingsSchema,
  type LiveAssistantSettings,
  type LiveAssistantStatus,
  type LiveModelSettings,
  type LiveModelTask,
} from "@nestor/contracts";
import { useState } from "react";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import { Alert, AlertDescription } from "@renderer/components/ui/alert";
import { Button } from "@renderer/components/ui/button";
import {
  SettingsSection,
  ToggleSetting,
  type SaveSettings,
  AdvancedSettings,
} from "../shared/setting-fields";
import { modelLabel, useModelChoices } from "../models/model-choices";
import { providerRoute } from "../models/answer-route";
import { ModelPicker, useProviderOptions } from "./model-picker";
import { AddKey } from "../models/provider-dialog";
import { failureText } from "../shared/attempt";
import { tasks, hints, type Task } from "./model-tasks";

interface ModelProps {
  settings: LiveAssistantSettings;
  status: LiveAssistantStatus;
  save: SaveSettings;
}

/** Those the provider does. In a development build other tools can do some. */
function tasksOf({ answer, overrides }: LiveAssistantStatus) {
  return tasks.filter(({ value }) => !(overrides?.[value] ?? answer).local);
}

function providerDefault(
  { status, settings }: ModelProps,
  own: ReturnType<typeof tasksOf>,
) {
  const defaultTask = status.answer.local
    ? own.find(({ value }) => !settings.answer[value])?.value
    : "chat";
  const route =
    defaultTask && defaultTask !== "chat"
      ? status.overrides?.[defaultTask]
      : providerRoute(status);
  return { defaultTask, route } as const;
}

/** One model for everything; the rest is only for who wants more than one. */
export function ModelSettings(props: ModelProps) {
  const { settings, status, save } = props;
  const chat = LiveModelSettingsSchema.parse(settings.answer);
  const { choices } = useModelChoices(false, chat.model);
  const own = tasksOf(status);
  const others = own.filter(({ value }) => settings.answer[value]).length;
  const saved = useProviderOptions(null);
  const { defaultTask, route } = providerDefault(props, own);
  if (!route) return null;
  // Without a key there is no model to choose; the companies above ask for one.
  if (!route.ready && chat.providerId !== "custom" && !saved.length)
    return null;
  return (
    <SettingsSection
      title="AI model"
      detail={
        own.length
          ? "Your provider’s default model. Choose a different model for individual tasks under Advanced."
          : "Your provider’s default model."
      }
    >
      <ModelPicker
        model={chat}
        connected={route.ready}
        save={(model) => void save({ answer: model })}
      >
        {defaultTask ? (
          <ModelTest
            key={JSON.stringify([defaultTask, chat])}
            task={defaultTask}
            route={route}
            model={modelLabel(chat.model, choices)}
            canAddKey={chat.providerId !== "custom"}
          />
        ) : null}
      </ModelPicker>
      {own.length ? (
        <div className="pt-4">
          <AdvancedSettings
            open={others > 0}
            note={others ? `${others} with their own model` : undefined}
          >
            <TaskModels {...props} chat={chat} own={own} />
          </AdvancedSettings>
        </div>
      ) : null}
    </SettingsSection>
  );
}

function TaskModels(
  props: ModelProps & {
    chat: LiveModelSettings;
    own: ReturnType<typeof tasksOf>;
  },
) {
  const { status, save, chat, own } = props;
  const { answer } = props.settings;
  // Opens on what they set themselves.
  const [picked, setTask] = useState<Task>(
    () => own.find(({ value }) => answer[value])?.value ?? own[0]!.value,
  );
  const { choices } = useModelChoices(false, chat.model);
  const task =
    own.find(({ value }) => value === picked)?.value ?? own[0]!.value;
  const override = answer[task];
  const selected = override ?? chat;
  const route = status.overrides?.[task] ?? status.answer;
  const check = (
    <ModelTest
      key={JSON.stringify([task, selected])}
      task={task}
      route={route}
      model={modelLabel(selected.model, choices)}
      canAddKey={selected.providerId !== "custom"}
    />
  );
  return (
    <>
      <h3 className="pb-2 text-sm font-medium">Different models per task</h3>
      <div className="overflow-x-auto pb-2">
        <SegmentedControl
          label="Model task"
          options={own}
          value={task}
          onValueChange={setTask}
          className="min-w-max"
        />
      </div>
      <p className="pb-3 text-sm text-foreground-soft">{hints[task]}</p>
      <ToggleSetting
        label="Use the same model"
        hint={modelLabel(chat.model, choices)}
        checked={!override}
        onChange={(same) => save({ answer: { [task]: same ? null : chat } })}
      />
      {override ? (
        <ModelPicker
          key={task}
          model={selected}
          connected={route.ready}
          save={(model) => void save({ answer: { [task]: model } })}
        >
          {check}
        </ModelPicker>
      ) : task === "vision" ? (
        // The test above only sends words.
        check
      ) : null}
    </>
  );
}

/** A failed test is an error; missing setup is a calm notice (C2). */
function TestNotice(props: {
  problem: string;
  missing: string | null;
  canAddKey: boolean;
}) {
  const { problem, missing } = props;
  if (!problem && !missing) return null;
  return (
    <Alert variant={problem ? "destructive" : "warning"} size="compact">
      <AlertDescription className="gap-x-3">
        {problem || missing}
        {!problem && props.canAddKey ? <AddKey>Add a key</AddKey> : null}
      </AlertDescription>
    </Alert>
  );
}

/** Tries the chosen model, or says what it still needs. */
export function ModelTest({
  task,
  route,
  model,
  canAddKey = false,
  setup = false,
}: {
  task: LiveModelTask;
  /** False for a custom provider: Job Finder's settings hold its key. */
  setup?: boolean;
  canAddKey?: boolean;
  route: LiveAssistantStatus["answer"];
  model: string;
}) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState("");
  const [problem, setProblem] = useState("");
  const vision = task === "vision";
  const waiting = setup ? model : "Not tested yet";
  async function check() {
    setBusy(true);
    setProblem("");
    setResult("");
    try {
      const { latencyMs, firstTextMs } =
        await window.nestor.liveAssistant.testModel(task);
      const label = vision ? "Image read correctly" : "Connected";
      const first =
        firstTextMs === null ? "" : ` · First text in ${firstTextMs} ms`;
      setResult(`${label}${first} · ${latencyMs} ms total`);
    } catch (error) {
      setProblem(failureText(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="grid gap-2 border-t border-(--surface-panel-border) pt-4">
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          size="sm"
          variant="soft"
          pending={busy}
          disabled={busy}
          onClick={() => void check()}
        >
          {vision ? "Test image support" : "Test connection"}
        </Button>
        <span role="status" className="text-sm">
          {busy ? "Testing…" : result || (route.ready ? waiting : null)}
        </span>
      </div>
      {route.ready && !setup ? (
        <p className="text-xs text-muted-foreground">
          Tests <strong>{model}</strong> with{" "}
          {vision ? "a generated color chart" : "a short prompt"}. The company
          may charge for this request.
        </p>
      ) : null}
      <TestNotice
        problem={problem}
        missing={result ? null : route.detail}
        canAddKey={canAddKey}
      />
    </div>
  );
}
