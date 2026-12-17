import type { LiveAssistantSettings, LiveSpeechModel } from "@nestor/contracts";
import { useState } from "react";
import { Button } from "@renderer/components/ui/button";
import {
  SettingsSection,
  ToggleSetting,
  type SaveSettings,
} from "./setting-fields";

export function SummaryOption(props: { checked: boolean; save: SaveSettings }) {
  return (
    <ToggleSetting
      label="Summarize after each call"
      checked={props.checked}
      hint="Generate meeting notes and feedback on spoken replies in Review. Your AI provider receives the full transcript, questions, notes and call context. Charges may apply."
      onChange={(autoSummary) => props.save({ autoSummary })}
    />
  );
}

type Choice = LiveSpeechModel | "command";
const choices = [
  [
    "fastconformer",
    "FastConformer",
    "134 MB · CC BY 4.0 · sherpa-onnx conversion",
  ],
  [
    "parakeet",
    "Parakeet Unified",
    "734 MB · NVIDIA Open Model License · Q8_0 by handy-computer",
  ],
  ["command", "Hex or local command", "Uses your installed transcription tool"],
] as const;

export function SpeechOptions(props: { selected: Choice; ready: boolean }) {
  const [busy, setBusy] = useState<Choice>();
  const [error, setError] = useState("");
  async function change(choice: Choice) {
    setBusy(choice);
    setError("");
    try {
      if (choice === "command")
        await window.nestor.liveAssistant.updateSettings({
          transcription: { streaming: false },
        });
      else await window.nestor.liveAssistant.enableStreaming(choice);
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Couldn’t set up live captions. Try again.",
      );
    } finally {
      setBusy(undefined);
    }
  }
  return (
    <div className="grid gap-3 pb-3 last:pb-0">
      <p className="text-xs text-muted-foreground">
        Both English caption models run locally. Selecting one downloads it
        once.
      </p>
      {choices.map(([id, label, detail]) => {
        const active =
          props.selected === id && (props.ready || id === "command");
        return (
          <div
            key={id}
            className="flex flex-wrap items-center justify-between gap-2"
          >
            <div>
              <p className="text-sm font-medium">{label}</p>
              <p className="text-xs text-muted-foreground">{detail}</p>
            </div>
            <Button
              size="sm"
              type="button"
              variant="outline"
              aria-label={active ? label + " selected" : "Use " + label}
              aria-pressed={active}
              pending={busy === id}
              disabled={!!busy || active}
              onClick={() => void change(id)}
            >
              {busy === id ? "Setting up…" : active ? "Selected" : "Use"}
            </Button>
          </div>
        );
      })}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function SpeechContext(props: {
  settings: LiveAssistantSettings;
  save: SaveSettings;
}) {
  const { speechContext } = props.settings;
  return (
    <SettingsSection
      title="Include my speech in live AI context"
      detail="Applies to live answers and rolling summaries, including earlier lines in this call. Your microphone never triggers answers. Review and optional post-call summaries still use the full transcript."
    >
      <ToggleSetting
        label="Interviews"
        hint="All interview rounds and job-linked calls."
        checked={speechContext.interviews}
        onChange={(interviews) => props.save({ speechContext: { interviews } })}
      />
      <ToggleSetting
        label="General calls"
        hint="General calls without a linked job."
        checked={speechContext.general}
        onChange={(general) => props.save({ speechContext: { general } })}
      />
    </SettingsSection>
  );
}
