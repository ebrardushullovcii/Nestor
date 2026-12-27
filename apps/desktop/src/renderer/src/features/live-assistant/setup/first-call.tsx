import type {
  LiveAssistantSettings,
  LiveKeepPictures,
} from "@nestor/contracts";
import type { ReactNode } from "react";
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
  const every = afterCall === "every";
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
      hint="Your AI gets the whole conversation again afterwards, for a summary and what to practice."
      checked={afterCall !== "off"}
      onChange={(on) => save({ afterCall: on ? "interviews" : "off" })}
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
      <ToggleSetting
        label="Send pictures of the meeting"
        hint="Your AI gets a picture when someone asks about the connected screen."
        checked={settings.questions.screenQuestions}
        onChange={(screenQuestions) => save({ questions: { screenQuestions } })}
      />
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
        <Part title="Stays on this computer">
          The sound becomes text here and isn’t saved. Your calls stay until you
          delete them. {PICTURES[props.settings.keepPictures]}
        </Part>
        <Part title="Goes to your AI provider">
          What the others say, as text, with your notes, what is switched on in
          Prep, such as your CV, and screenshots you send. To spot questions,
          Nestor sends unclear sentences even before you press Answer, except in
          On demand mode.
        </Part>
        <Choices {...choices} />
        <p className="text-xs text-foreground-soft">
          You can change this later in Settings.
        </p>
      </div>
    </Dialog>
  );
}
