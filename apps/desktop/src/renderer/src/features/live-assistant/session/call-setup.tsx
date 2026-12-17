import type {
  LiveAssistantSettings,
  LiveAssistantStatus,
} from "@nestor/contracts";
import { QuestionMode } from "./question-mode";
import { Check } from "lucide-react";
import { cn } from "@renderer/lib/cn";
import { AudioSources } from "../settings/capture-settings";
import {
  SettingsSection,
  ToggleSetting,
  type SaveSettings,
} from "../settings/setting-fields";
import { SpeechOptions } from "../settings/speech-options";
import type { SettingsSectionId } from "../settings/settings-screen";

export const steps = ["Details", "Audio", "Answers"] as const;
export type Step = (typeof steps)[number];
export interface SetupProps {
  settings: LiveAssistantSettings;
  status: LiveAssistantStatus;
  configure: (id: SettingsSectionId) => void;
}

export function SetupSteps(props: {
  current: Step;
  visited: readonly Step[];
  select: (step: Step) => void;
}) {
  return (
    <nav
      aria-label="Call setup"
      className="flex min-w-0 gap-1 overflow-x-auto border-b border-(--border-subtle)"
    >
      {steps.map((step, index) => {
        const current = step === props.current;
        const done = !current && props.visited.includes(step);
        return (
          <button
            type="button"
            key={step}
            aria-current={current ? "step" : undefined}
            onClick={() => props.select(step)}
            className={cn(
              "inline-flex h-10 items-center gap-2 rounded-t-(--radius-small) border-b-2 px-3 text-sm focus-ring",
              current
                ? "border-primary font-medium text-(--text-headline)"
                : "border-transparent text-foreground-soft hover:bg-secondary/40 hover:text-foreground",
            )}
          >
            <span
              aria-hidden
              className={cn(
                "inline-flex size-5 items-center justify-center rounded-full text-xs tabular-nums",
                current
                  ? "bg-primary text-primary-foreground"
                  : done
                    ? "text-(--success-text)"
                    : "border border-(--border-subtle) text-foreground-muted",
              )}
            >
              {done ? <Check className="size-4" /> : index + 1}
            </span>
            {step}
          </button>
        );
      })}
    </nav>
  );
}

export function SetupAudio({
  settings,
  status,
  save,
}: SetupProps & { save: SaveSettings }) {
  return (
    <SettingsSection
      title="Audio sources"
      detail={
        status.transcription.ready
          ? "Audio starts only when you run a test or start the call."
          : "Enable captions or set a local command in Settings. You can also start with audio off."
      }
    >
      {status.transcription.ready ? (
        <AudioSources settings={settings} save={save} canTest />
      ) : null}
      <div className="grid gap-2 border-t border-(--surface-panel-border) pt-4 first:border-0 first:pt-0">
        <h3 className="text-sm font-medium">Transcription</h3>
        <SpeechOptions
          selected={
            settings.transcription.streaming
              ? settings.transcription.model
              : "command"
          }
          ready={status.transcription.ready}
        />
      </div>
    </SettingsSection>
  );
}

export function SetupAnswers({
  settings,
  status,
  save,
}: SetupProps & { save: SaveSettings }) {
  return (
    <SettingsSection
      title="Answer mode"
      detail="Choose how Nestor responds when the other person pauses. You can switch during a call."
    >
      <QuestionMode
        mode={settings.questions.mode}
        smart={settings.questions.smart}
        showHint
      />
      {settings.questions.visuals !== "manual" ||
      settings.questions.speakerNames ? (
        <p className="pb-2 text-xs text-muted-foreground">
          Select a meeting window or browser tab in Quick settings after
          starting. Your selection lasts for this call.
        </p>
      ) : null}
      {!status.answer.ready ? (
        <p className="pb-3 text-sm text-(--warning-text)">
          {status.answer.detail}
        </p>
      ) : null}
      <ToggleSetting
        label="Show the popup when the call starts"
        hint="Pin answers or job details to keep them visible as live answers update."
        checked={settings.popup.showOnStart}
        onChange={(showOnStart) => save({ popup: { showOnStart } })}
      />
    </SettingsSection>
  );
}
