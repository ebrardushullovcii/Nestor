import {
  AutomaticScreenshots,
  answerModeName,
  answerModeHint,
} from "../session/question-mode";
import type {
  LiveAssistantSettings,
  LiveKeepPictures,
} from "@nestor/contracts";
import { useState, type ReactNode } from "react";
import { Button } from "@renderer/components/ui/button";
import { Dialog } from "@renderer/components/ui/dialog";
import {
  SettingRow,
  ToggleSetting,
  type SaveSettings,
} from "../shared/setting-fields";

const PICTURES: Record<LiveKeepPictures, string> = {
  never: "Pictures sent to your AI aren’t kept here.",
  week: "Local copies of pictures sent to your AI are kept for 7 days.",
  call: "Copies of pictures sent to your AI are kept with the call.",
};

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="grid gap-1">
      <h3 className="font-semibold">{title}</h3>
      <p>{children}</p>
    </section>
  );
}

interface ChoicesProps {
  /** Send what I say. */
  ownSpeech: boolean;
  settings: LiveAssistantSettings;
  save: SaveSettings;
}

function WriteUp({ ownSpeech, settings, save }: ChoicesProps) {
  const { afterCall } = settings;
  // Turning the switch off and back on restores the scope chosen in Automation.
  const [every] = useState(afterCall === "every");
  const label = every ? "Write up calls" : "Write up interviews";
  // Without their own words, interviews aren't written up by themselves.
  if (!ownSpeech && !every)
    return (
      <SettingRow
        label={label}
        hint="Off while your words aren’t sent. You can still ask for a summary after a call."
      >
        {null}
      </SettingRow>
    );
  return (
    <ToggleSetting
      label={label}
      hint={
        every
          ? "After every call, send the full transcript for a summary. Interviews also get practice tips."
          : "After interviews, send the full transcript for a summary and practice tips."
      }
      checked={afterCall !== "off"}
      onChange={(on) =>
        save({ afterCall: on ? (every ? "every" : "interviews") : "off" })
      }
    />
  );
}

/** What the AI gets by itself, each to be switched off before anything is sent. */
function Choices(props: ChoicesProps) {
  const { ownSpeech, settings, save } = props;
  return (
    <div className="border-t border-(--surface-panel-border) pt-4">
      <ToggleSetting
        label="Send what I say too"
        hint="For live answers. Summaries use the full transcript, even with this off."
        checked={ownSpeech}
        onChange={(send) => save({ ownSpeech: send })}
      />
      <AutomaticScreenshots questions={settings.questions} save={save} />
      <WriteUp {...props} />
    </div>
  );
}

/**
 * Asked once, before the first call starts: what stays here, what the AI gets,
 * and the parts of that they can switch off right away.
 */
export function FirstCall(
  props: ChoicesProps & { close: () => void; agree: () => void },
) {
  const { close, agree, ...choices } = props;
  return (
    <Dialog
      open
      size="sm"
      title="Before your first call"
      onClose={close}
      footer={
        <>
          <Button size="sm" variant="soft" onClick={close}>
            Not now
          </Button>
          <Button size="sm" onClick={agree}>
            Agree and start
          </Button>
        </>
      }
    >
      <div className="grid gap-4 text-sm leading-6">
        <Part title={answerModeName(props.settings.questions.mode)}>
          {answerModeHint(props.settings.questions.mode)} Change this anytime in
          the popup.
        </Part>
        <Part title="Saved on this computer">
          Nestor transcribes on this computer and keeps the transcript until you
          delete it. It saves no recording.{" "}
          {PICTURES[props.settings.keepPictures]}
        </Part>
        <Part title="Goes to your AI provider">
          For answers, your AI gets call text, your notes, selected Prep
          material and any screenshots or audio you send. In Ask first and
          Automatic, it can check unclear speech as text before you press
          Answer. When Nestor writes a summary, it sends the full transcript
          and your notes.
        </Part>
        <Choices {...choices} />
        <p className="text-xs text-foreground-soft">
          You can change this later in Settings.
        </p>
      </div>
    </Dialog>
  );
}
