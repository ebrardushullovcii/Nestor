import { useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { ToggleSetting, type SaveSettings } from "./setting-fields";

export function SummaryOption(props: { checked: boolean; save: SaveSettings }) {
  return (
    <ToggleSetting
      label="Summarize after each call"
      checked={props.checked}
      hint="When you end a call, your AI provider receives the full transcript, questions, notes and call context. Find the summary in History."
      onChange={(autoSummary) => props.save({ autoSummary })}
    />
  );
}

export function SpeechOptions(props: { enabled: boolean; ready: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const streaming = props.enabled && props.ready;
  async function change() {
    setBusy(true);
    setError("");
    try {
      if (streaming)
        await window.nestor.liveAssistant.updateSettings({
          transcription: { streaming: false },
        });
      else await window.nestor.liveAssistant.enableStreaming();
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Couldn’t set up live captions. Try again.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="grid justify-items-start gap-2 pb-3 last:pb-0">
      <Button
        size="sm"
        type="button"
        pending={busy}
        variant="outline"
        disabled={busy}
        onClick={() => void change()}
      >
        {busy
          ? "Setting up live captions…"
          : streaming
            ? "Switch to Hex or local command"
            : "Enable live English captions"}
      </Button>
      {props.enabled && !props.ready ? (
        <Button
          size="sm"
          type="button"
          variant="ghost"
          disabled={busy}
          onClick={() =>
            void window.nestor.liveAssistant
              .updateSettings({ transcription: { streaming: false } })
              .catch(() => setError("Couldn’t switch transcription engines."))
          }
        >
          Use Hex or local command
        </Button>
      ) : null}
      <p className="text-xs text-muted-foreground">
        See words as you speak. Speech detection helps ignore steady background
        noise. {streaming ? "Runs locally." : "One-time 134 MB download."}{" "}
        NVIDIA FastConformer (CC BY 4.0), converted by sherpa-onnx.
      </p>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
