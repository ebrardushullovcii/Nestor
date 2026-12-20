import type { LiveAssistantSettings } from "@nestor/contracts";
import { useState } from "react";
import { Button } from "@renderer/components/ui/button";
import {
  AI_REQUESTS,
  SettingsSection,
  ToggleSetting,
  type SaveSettings,
} from "./setting-fields";

export function SummaryOption(props: { checked: boolean; save: SaveSettings }) {
  return (
    <ToggleSetting
      label="Summarize after each call"
      checked={props.checked}
      hint="Writes notes and feedback on your replies from the full transcript, ready in Review."
      tags={[AI_REQUESTS]}
      onChange={(autoSummary) => props.save({ autoSummary })}
    />
  );
}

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
            NVIDIA Open Model License · Q5_K_M conversion by handy-computer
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
      title="Include my speech in live AI context"
      detail="Whether what you said is sent along with their words for live answers. Your voice never triggers an answer, and post-call notes always use the full transcript."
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
