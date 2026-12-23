import {
  LiveModelSettingsSchema,
  type LiveModelTask,
  type LiveAssistantSettings,
  type LiveAssistantStatus,
  type LiveModelSettings,
} from "@nestor/contracts";
import { useState } from "react";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import {
  SettingsSection,
  TextSetting,
  ToggleSetting,
  type SaveSettings,
} from "./setting-fields";
import { modelLabel, useModelChoices } from "../models/model-choices";
import { ModelPicker } from "./model-picker";
import { ModelTest } from "./model-test";

const tasks = [
  { value: "chat", label: "Chat" },
  { value: "technical", label: "Technical" },
  { value: "vision", label: "Screenshots" },
  { value: "compaction", label: "Background" },
  { value: "summary", label: "Post-call" },
] as const;
const hints = {
  chat: "For general questions and interview preparation.",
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
    return <LocalSettings {...props} />;
  return <ProviderSettings {...props} />;
}

function LocalSettings({ settings: { answer }, status, save }: AnswerProps) {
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
      <TextSetting
        label="Standing instructions"
        multiline
        value={answer.instructions}
        onSave={(instructions) => save({ answer: { instructions } })}
      />
    </SettingsSection>
  );
}
function ProviderSettings({ settings, status, save }: AnswerProps) {
  const [task, setTask] = useState<LiveModelTask>("chat");
  const { answer } = settings;
  const chat = LiveModelSettingsSchema.parse(answer);
  const { choices } = useModelChoices(false, chat.model);
  const override = task === "chat" ? null : answer[task];
  const selected = override ?? chat;
  const route =
    task === "chat"
      ? status.answer
      : (status.overrides?.[task] ?? status.answer);
  const update = (model: LiveModelSettings) =>
    void save({ answer: task === "chat" ? model : { [task]: model } });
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
      <SettingsSection
        title="AI model"
        detail="Use one model for everything or choose a different one for each task."
      >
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
        {task !== "chat" ? (
          <ToggleSetting
            label="Use chat model"
            hint={
              status.answer.ready ? modelLabel(chat.model, choices) : undefined
            }
            checked={!override}
            onChange={(inherit) =>
              save({ answer: { [task]: inherit ? null : chat } })
            }
          />
        ) : null}
        {task === "chat" || override ? (
          <ModelPicker
            key={task}
            model={selected}
            connected={route.ready}
            save={update}
          >
            {check}
          </ModelPicker>
        ) : (
          check
        )}
      </SettingsSection>
      {task === "chat" ? (
        <SettingsSection title="Answer style">
          <TextSetting
            label="Standing instructions"
            hint="Applies to live answers across all call types."
            multiline
            value={answer.instructions}
            placeholder="Keep answers under 60 words."
            onSave={(instructions) => save({ answer: { instructions } })}
          />
        </SettingsSection>
      ) : null}
    </>
  );
}
