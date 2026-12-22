import type { LiveAssistantSettings } from "@nestor/contracts";
import { useState } from "react";
import { Button } from "@renderer/components/ui/button";
import {
  SettingsSection,
  ToggleSetting,
  type SaveSettings,
} from "./setting-fields";

/** The one local speech model: Parakeet, downloaded and verified once. */
export function SpeechModel(props: { ready: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function install() {
    setBusy(true);
    setError("");
    try {
      await window.nestor.liveAssistant.installSpeechModel();
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Couldn’t download the speech model. Try again.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="grid gap-2 pb-3 last:pb-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-sm font-medium">Parakeet Unified English</p>
          <p className="text-xs text-muted-foreground">
            {props.ready
              ? "Installed. Speech is transcribed on this computer and never leaves it as audio."
              : "Needed to transcribe calls. One 542 MB download, checked before use. Audio stays on this computer."}
          </p>
          <p className="text-xs text-muted-foreground">
            NVIDIA Open Model License · compressed build by handy-computer
          </p>
        </div>
        {props.ready ? null : (
          <Button
            size="sm"
            type="button"
            variant="outline"
            pending={busy}
            disabled={busy}
            onClick={() => void install()}
          >
            {busy ? "Downloading…" : "Download"}
          </Button>
        )}
      </div>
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
      title="Send what I say"
      detail="Live answers can also use your own words. Your voice never triggers an answer. Summaries always use the whole transcript."
    >
      <ToggleSetting
        label="Interviews"
        checked={speechContext.interviews}
        onChange={(interviews) => props.save({ speechContext: { interviews } })}
      />
      <ToggleSetting
        label="Other calls"
        checked={speechContext.general}
        onChange={(general) => props.save({ speechContext: { general } })}
      />
    </SettingsSection>
  );
}
