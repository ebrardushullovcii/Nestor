import type {
  LiveAssistantSettings,
  LiveAssistantSettingsPatch,
  LiveAssistantStatus,
  LiveSettingsSection,
} from "@nestor/contracts";
import {
  ShieldCheck,
  AudioLines,
  MessagesSquare,
  Brain,
  Keyboard,
  PanelsTopLeft,
  Check,
  Settings2,
  type LucideIcon,
} from "lucide-react";
import { useRef, useState, useEffect } from "react";
import {
  SegmentedControl,
  type SegmentedControlOption,
} from "@renderer/components/ui/segmented-control";
import { desktopPlatform } from "@renderer/components/workspace/platform";
import { Permissions } from "./permissions";
import { AnswerSettings } from "./answer-settings";
import {
  PROVIDER_NOTE,
  PROVIDER_QUESTION,
  ProviderList,
} from "../models/provider-list";
import { DeveloperSection } from "./developer-section";
import { CaptureSettings } from "./capture-settings";
import { HotkeySettings } from "./hotkey-settings";
import { CLEAR_KEY } from "./pressed-keys";
import { PopupSettings } from "./popup-settings";
import { ModelSettings } from "./model-settings";
import { AutomationSettings } from "./automation-settings";
import { SettingsSection, type SaveSettings } from "../shared/setting-fields";

/** What Nestor needs first, then what people change most. */
const sections = [
  { value: "model", label: "AI model", Icon: Brain },
  { value: "audio", label: "Audio", Icon: AudioLines },
  { value: "permissions", label: "Permissions", Icon: ShieldCheck },
  { value: "answers", label: "Answers", Icon: MessagesSquare },
  { value: "popup", label: "Popup", Icon: PanelsTopLeft },
  { value: "shortcuts", label: "Shortcuts", Icon: Keyboard },
  { value: "automation", label: "Automation", Icon: Settings2 },
] satisfies readonly {
  value: LiveSettingsSection;
  label: string;
  Icon: LucideIcon;
}[];
const groups = sections
  .filter(
    ({ value }) => value !== "permissions" || desktopPlatform() === "darwin",
  )
  .map(({ value, label, Icon }) => ({
    value,
    label: (
      <>
        <Icon />
        {label}
      </>
    ),
  }));
interface SettingsProps {
  active: boolean;
  settings: LiveAssistantSettings;
  status: LiveAssistantStatus;
  section: LiveSettingsSection;
  select: (section: LiveSettingsSection) => void;
}

function SettingsGroup({
  settings,
  status,
  section,
  active,
  save,
}: SettingsProps & { save: SaveSettings }) {
  switch (section) {
    case "permissions":
      return <Permissions />;
    case "audio":
      return (
        <CaptureSettings
          active={active}
          settings={settings}
          status={status}
          save={save}
        />
      );
    case "answers":
      return <AnswerSettings settings={settings} save={save} />;
    case "automation":
      return <AutomationSettings settings={settings} save={save} />;
    case "model":
      return (
        <>
          {import.meta.env.DEV ? (
            <DeveloperSection status={status} save={save} />
          ) : null}
          <SettingsSection
            title={
              status.answer.local
                ? "AI companies"
                : status.answer.ready
                  ? "Your AI"
                  : PROVIDER_QUESTION
            }
            detail={PROVIDER_NOTE}
          >
            <ProviderList />
          </SettingsSection>
          <ModelSettings settings={settings} status={status} save={save} />
        </>
      );
    case "shortcuts":
      return (
        <SettingsSection
          title="Keyboard shortcuts"
          detail={`They work during calls. Click one and press the new keys, or ${CLEAR_KEY} to turn it off.`}
        >
          <HotkeySettings
            hotkeys={settings.hotkeys}
            conflicts={status.hotkeyConflicts}
            keyboardApps={status.keyboardApps}
            onSave={(hotkeys) => save({ hotkeys })}
          />
        </SettingsSection>
      );
    case "popup":
      return <PopupSettings settings={settings} status={status} save={save} />;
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
  return (
    <div className={LAYOUT}>
      <SettingsNavigation
        options={groups}
        section={props.section}
        select={props.select}
      />
      <div className="flex min-h-0 min-w-0 flex-col">
        <div
          // Job Finder's "more below" shadow over the footer while a section
          // runs past it, so a row under the footer reads as continuing.
          className="screen-scroll-area min-h-0 flex-1 overflow-y-auto scroll-edge-shadow [--scroll-edge-inset:0px]"
          key={props.section}
        >
          {state === "error" ? (
            <p role="alert" className="px-5 pt-4 text-sm text-destructive">
              Couldn’t save this setting. The previous value is still in use.
            </p>
          ) : null}
          <SettingsGroup {...props} save={save} />
        </div>
        <div className="flex min-h-10 shrink-0 items-center justify-between gap-2 border-t border-(--border) px-5 py-2 text-xs text-muted-foreground">
          <span>
            Changes save by themselves. Text saves when you leave its field.
          </span>
          {status}
        </div>
      </div>
    </div>
  );
}

/* In the settings dialog: sections on the left, one column below 740px. */
const LAYOUT =
  "grid h-full grid-cols-[10.5rem_minmax(0,1fr)] max-[740px]:grid-cols-[minmax(0,1fr)] max-[740px]:grid-rows-[auto_minmax(0,1fr)] [&_.screen-scroll-area>[data-slot=card]]:rounded-none [&_.screen-scroll-area>[data-slot=card]]:border-0 [&_[data-slot=card-header]]:border-b-0 [&_[data-slot=card-header]]:pb-0 [&_[data-slot=card-description]]:text-(length:--text-small)";

/** Sections run down the left of the Settings popup, and across it below 740px. */
function SettingsNavigation<T extends string>(props: {
  options: readonly SegmentedControlOption<T>[];
  section: T;
  select: (section: T) => void;
}) {
  const nav = useRef<HTMLElement>(null);
  const { section } = props;
  // In a narrow window the strip is wider than the dialog.
  useEffect(() => {
    if (!nav.current) return;
    const strip = nav.current;
    const show = () =>
      strip
        .querySelector("[aria-pressed=true]")
        ?.scrollIntoView({ block: "nearest", inline: "nearest" });
    const resized = new ResizeObserver(show);
    resized.observe(strip);
    return () => resized.disconnect();
  }, [section]);
  return (
    <nav
      ref={nav}
      aria-label="Settings sections"
      data-scroll-gutter="none"
      className="overflow-auto border-r border-(--border) bg-(--sidebar-bg) px-2.5 py-3.5 max-[740px]:border-r-0 max-[740px]:border-b max-[740px]:p-1.5"
    >
      <SegmentedControl
        label="Settings sections"
        variant="tabs"
        size="field"
        options={props.options}
        value={section}
        onValueChange={props.select}
        className="flex h-auto w-full min-w-0 flex-col border-b-0 max-[740px]:min-w-max max-[740px]:flex-row"
        segmentClassName="m-0 h-8.5 justify-start gap-2.5 rounded-(--radius-button) border-0 px-2.5 text-(length:--text-small) hover:bg-accent aria-pressed:bg-(--nav-active-surface) aria-pressed:font-semibold aria-pressed:text-primary aria-pressed:hover:bg-(--nav-active-surface) [&_svg]:size-4"
      />
    </nav>
  );
}
