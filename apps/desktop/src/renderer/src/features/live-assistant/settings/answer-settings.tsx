import {
  LiveModelSettingsSchema,
  type LiveAssistantSettings,
  type LiveAssistantStatus,
  type LiveModelSettings,
} from "@nestor/contracts";
import { useState } from "react";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import {
  SettingsSection,
  ToggleSetting,
  type SaveSettings,
} from "./setting-fields";
import { modelLabel, useModelChoices } from "../models/model-choices";
import { AdvancedSettings } from "./advanced-settings";
import { ModelPicker, useProviderOptions } from "./model-picker";
import { ModelTest } from "./model-test";

const tasks = [
  { value: "technical", label: "Technical" },
  { value: "vision", label: "Screenshots" },
  { value: "compaction", label: "Background" },
  { value: "summary", label: "Post-call" },
] as const;
type Task = (typeof tasks)[number]["value"];
const hints: Record<Task, string> = {
  technical:
    "For text and spoken questions in Technical and Introduction + technical calls.",
  vision:
    "For screenshots and attached images in any call. Choose a model that can read images.",
  compaction:
    "Decides whether unclear speech was a question, and shortens long calls. Clear questions don’t wait for it.",
  summary:
    "Creates notes from the full transcript after a call. Choose a model that handles long conversations.",
};

interface AnswerProps {
  settings: LiveAssistantSettings;
  status: LiveAssistantStatus;
  save: SaveSettings;
}

export function AnswerSettings(props: AnswerProps) {
  if (import.meta.env.DEV && props.status.answer.label.startsWith("Local CLI"))
    return <LocalSettings status={props.status} />;
  return <ProviderSettings {...props} />;
}

function LocalSettings({ status }: Pick<AnswerProps, "status">) {
  const service = status.answer.label.includes("CLIProxyAPI")
    ? "CLIProxyAPI forwards your prompts, selected context and images to the model configured in your local proxy."
    : "Your signed-in CLI service receives your prompts, selected context and any images you send.";
  return (
    <SettingsSection
      title={status.answer.label}
      detail={
        status.answer.detail ??
        service + " Restart without the override to use your saved provider."
      }
    >
      {status.answer.ready ? (
        <>
          <ModelTest
            task="chat"
            route={status.answer}
            model={status.answer.label}
          />
          <ModelTest
            task="vision"
            route={status.answer}
            model={status.answer.label}
          />
        </>
      ) : null}
    </SettingsSection>
  );
}

/** One model for everything; the rest is only for who wants more than one. */
function ProviderSettings(props: AnswerProps) {
  const { settings, status, save } = props;
  const chat = LiveModelSettingsSchema.parse(settings.answer);
  const { choices } = useModelChoices(false, chat.model);
  const others = tasks.filter(({ value }) => settings.answer[value]).length;
  const saved = useProviderOptions(null);
  // Without a key there is no model to choose; the providers above ask for one.
  if (!status.answer.ready && chat.providerId !== "custom" && !saved.length)
    return null;
  return (
    <SettingsSection
      title="AI model"
      detail="Nestor uses this one for everything, unless you choose another for some tasks under Advanced."
    >
      <ModelPicker
        model={chat}
        connected={status.answer.ready}
        save={(model) => void save({ answer: model })}
      >
        <ModelTest
          key={JSON.stringify(chat)}
          task="chat"
          route={status.answer}
          model={modelLabel(chat.model, choices)}
          canAddKey={chat.providerId !== "custom"}
        />
      </ModelPicker>
      <div className="pt-4">
        <AdvancedSettings
          open={others > 0}
          note={others ? `${others} with their own model` : undefined}
        >
          <TaskModels {...props} chat={chat} />
        </AdvancedSettings>
      </div>
    </SettingsSection>
  );
}

function TaskModels(props: AnswerProps & { chat: LiveModelSettings }) {
  const { status, save, chat } = props;
  const { answer } = props.settings;
  // Opens on what they set themselves.
  const [task, setTask] = useState<Task>(
    () => tasks.find(({ value }) => answer[value])?.value ?? "technical",
  );
  const { choices } = useModelChoices(false, chat.model);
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
          options={tasks}
          value={task}
          onValueChange={setTask}
          className="min-w-max"
        />
      </div>
      <p className="pb-3 text-sm text-foreground-soft">{hints[task]}</p>
      <ToggleSetting
        label="Use the same model"
        hint={status.answer.ready ? modelLabel(chat.model, choices) : undefined}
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
