import { editableShortcut } from "./shortcut-labels";
import type {
  LiveAssistantSettings,
  LiveAssistantSettingsPatch,
  LiveAssistantStatus,
} from "@nestor/contracts";
import {
  AudioLines,
  MessagesSquare,
  Brain,
  Keyboard,
  PanelsTopLeft,
  Check,
} from "lucide-react";
import { useRef, useState } from "react";
import { PageHeader } from "@renderer/components/page-header";
import { SpeechContext } from "./speech-options";
import { AnswerSettings } from "./answer-settings";
import { PROVIDER_NOTE, ProviderList } from "../answering/provider-list";
import { CaptureSettings } from "./capture-settings";
import { HotkeySettings } from "./hotkey-settings";
import { PopupSettings } from "./popup-settings";
import { QuestionSettings } from "./question-settings";
import { AutomationSettings } from "./automation";
import type { AutomationKey } from "./automation-options";
import { Settings2 } from "lucide-react";
import { SettingsSection, type SaveSettings } from "./setting-fields";
import { SettingsNavigation } from "./settings-navigation";

const sections = [
  { value: "audio", label: "Audio", Icon: AudioLines },
  { value: "questions", label: "Questions", Icon: MessagesSquare },
  { value: "automation", label: "Automation", Icon: Settings2 },
  { value: "model", label: "AI model", Icon: Brain },
  { value: "shortcuts", label: "Shortcuts", Icon: Keyboard },
  { value: "popup", label: "Popup", Icon: PanelsTopLeft },
] as const;
const groups = sections.map(({ value, label, Icon }) => ({
  value,
  label: (
    <>
      <Icon />
      {label}
    </>
  ),
}));
export type SettingsSectionId = (typeof groups)[number]["value"];
interface SettingsProps {
  modal?: boolean;
  focus?: AutomationKey | undefined;
  active: boolean;
  settings: LiveAssistantSettings;
  status: LiveAssistantStatus;
  section: SettingsSectionId;
  select: (section: SettingsSectionId) => void;
}

function SettingsGroup({
  settings,
  status,
  section,
  active,
  save,
  focus,
}: SettingsProps & { save: SaveSettings }) {
  const { popup } = settings;
  switch (section) {
    case "audio":
      return (
        <CaptureSettings
          active={active}
          settings={settings}
          status={status}
          save={save}
        />
      );
    case "questions":
      return <QuestionSettings settings={settings} save={save} />;
    case "automation":
      return (
        <AutomationSettings settings={settings} save={save} focus={focus} />
      );
    case "model":
      return (
        <>
          <SettingsSection title="AI providers" detail={PROVIDER_NOTE}>
            <ProviderList />
          </SettingsSection>
          <AnswerSettings settings={settings} status={status} save={save} />
          <SpeechContext settings={settings} save={save} />
        </>
      );
    case "shortcuts":
      return (
        <SettingsSection
          title="Keyboard shortcuts"
          detail={
            "Shortcuts work during calls. Type a combination like " +
            editableShortcut("Alt+Shift+A") +
            " or clear a field to turn it off."
          }
        >
          <HotkeySettings
            hotkeys={settings.hotkeys}
            conflicts={status.hotkeyConflicts}
            onSave={(hotkeys) => save({ hotkeys })}
          />
        </SettingsSection>
      );
    case "popup":
      return <PopupSettings popup={popup} save={save} />;
  }
}
export function SettingsScreen(props: SettingsProps) {
  const [state, setState] = useState<"idle" | "saving" | "saved" | "error">(
    "idle",
  );
  const latest = useRef(0);
  const save = async (patch: LiveAssistantSettingsPatch) => {
    const request = ++latest.current;
    setState("saving");
    try {
      await window.nestor.liveAssistant.updateSettings(patch);
      if (request === latest.current) setState("saved");
    } catch {
      if (request === latest.current) setState("error");
    }
  };
  const status =
    state === "saved" ? (
      <span
        className="flex items-center gap-1 text-sm text-foreground-soft"
        role="status"
      >
        <Check className="size-4 text-primary" />
        Saved
      </span>
    ) : state === "saving" ? (
      <span role="status" className="text-sm">
        Saving…
      </span>
    ) : null;
  const navigation = (
    <SettingsNavigation
      options={groups}
      section={props.section}
      select={props.select}
      modal={props.modal}
    />
  );
  const content = (
    <>
      {state === "error" ? (
        <p role="alert" className="text-sm text-destructive">
          Couldn’t save this setting. The previous value is still in use.
        </p>
      ) : null}
      <SettingsGroup key={props.section} {...props} save={save} />
    </>
  );
  const hint = "Choices save immediately. Text saves when you leave the field.";
  if (props.modal)
    return (
      <div className={MODAL_LAYOUT}>
        {navigation}
        <div className="flex min-h-0 min-w-0 flex-col">
          <div
            // Job Finder's "more below" shadow over the footer while a section
            // runs past it, so a row under the footer reads as continuing.
            className="screen-scroll-area min-h-0 flex-1 overflow-y-auto scroll-edge-shadow [--scroll-edge-inset:0px]"
            data-scroll-gutter="none"
            key={props.section}
          >
            {content}
          </div>
          <div className="flex min-h-10 shrink-0 items-center justify-between gap-2 border-t border-(--border) px-5 py-2 text-xs text-muted-foreground">
            {hint}
            {status}
          </div>
        </div>
      </div>
    );
  return (
    <div className="screen-scroll-area min-h-0 flex-1 overflow-y-auto px-4 py-4">
      <div className="mx-auto grid max-w-472 min-w-0 gap-3">
        <PageHeader title="Settings" description={hint} actions={status} />
        {navigation}
        {content}
      </div>
    </div>
  );
}

/* In the settings dialog: sections on the left, one column below 740px. */
const MODAL_LAYOUT =
  "grid h-full grid-cols-[10.5rem_minmax(0,1fr)] max-[740px]:grid-cols-[minmax(0,1fr)] max-[740px]:grid-rows-[auto_minmax(0,1fr)] [&_.screen-scroll-area>[data-slot=card]]:rounded-none [&_.screen-scroll-area>[data-slot=card]]:border-0 [&_[data-slot=card-header]]:border-b-0 [&_[data-slot=card-header]]:pb-0 [&_[data-slot=card-description]]:text-(length:--text-small)";
