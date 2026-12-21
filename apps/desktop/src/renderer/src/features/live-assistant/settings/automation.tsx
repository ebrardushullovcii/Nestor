import type { LiveAssistantSettings } from "@nestor/contracts";
import { createContext, useContext, useState } from "react";
import { Search, Settings2, Sparkles } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { Dialog } from "@renderer/components/ui/dialog";
import { useLiveValue } from "../state/live-store";
import {
  AI_REQUESTS,
  SettingsSection,
  ToggleSetting,
  type SaveSettings,
} from "./setting-fields";
import { AdvancedSettings, turnedOn } from "./advanced-settings";
import { SummaryOption } from "./speech-options";
import {
  automationOptions as options,
  type AutomationKey,
} from "./automation-options";

export const OpenAutomation = createContext<
  ((key: AutomationKey) => void) | null
>(null);
function Option({
  name,
  settings,
  save,
}: {
  name: AutomationKey;
  settings: LiveAssistantSettings;
  save: SaveSettings;
}) {
  if (name === "autoSummary")
    return <SummaryOption checked={settings.autoSummary} save={save} />;
  const [label, , , hint, ai] = options[name];
  return (
    <ToggleSetting
      label={label}
      checked={settings[name]}
      hint={hint}
      tags={ai ? [AI_REQUESTS] : undefined}
      onChange={(value) => save({ [name]: value })}
    />
  );
}
export function AutomationSettings({
  settings,
  save,
  focus,
}: {
  settings: LiveAssistantSettings;
  save: SaveSettings;
  focus?: AutomationKey | undefined;
}) {
  const names = Object.keys(options) as AutomationKey[];
  const advanced = names.filter((name) => options[name][5]);
  const row = (name: AutomationKey) => (
    <div
      key={name}
      data-focused={focus === name}
      className="relative -mx-2 px-2 py-3 before:absolute before:inset-x-2 before:top-0 before:border-t before:border-(--surface-panel-border) first:before:hidden data-[focused=true]:rounded-lg data-[focused=true]:bg-(--nav-active-surface)"
      ref={(node) => {
        if (node && name === focus) node.scrollIntoView?.({ block: "nearest" });
      }}
    >
      <Option name={name} settings={settings} save={save} />
    </div>
  );
  return (
    <SettingsSection
      title="Automation"
      detail="What runs on its own. You can still run each one by hand from the call."
    >
      <ToggleSetting
        label="Interview reminders"
        hint="A notification an hour and 15 minutes before each scheduled round. Clicking it opens that interview."
        checked={settings.interviewTools.reminders}
        onChange={(reminders) => save({ interviewTools: { reminders } })}
      />
      {names.filter((name) => !options[name][5]).map(row)}
      <AdvancedSettings
        open={!!focus && advanced.includes(focus)}
        note={turnedOn(advanced.map((name) => settings[name]))}
      >
        {advanced.map(row)}
      </AdvancedSettings>
    </SettingsSection>
  );
}
export function OptionalAction(props: {
  name: AutomationKey;
  pending?: boolean;
  disabled?: boolean;
  ready?: boolean;
  result?: boolean;
  onClick: () => void;
  hint?: string | undefined;
}) {
  const { name, ready = true } = props;
  const settings = useLiveValue((view) => view.settings);
  const [, action, copy] = options[name];
  const automatic = settings?.[name];
  const free = name === "autoRoles";
  const Icon = free ? Search : Sparkles;
  const status = actionStatus(props, automatic);
  return (
    <div className="grid w-full max-w-[27rem] min-w-0 justify-items-start gap-1.5 border-t border-(--surface-panel-border) pt-3 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!ready || props.disabled || props.pending}
          pending={!!props.pending}
          onClick={props.onClick}
        >
          <Icon />
          {props.result ? refreshLabel(name) : action}
        </Button>
        <span role="status" className="text-muted-foreground">
          {status}
        </span>
      </div>
      <p className="text-xs leading-5 text-foreground-soft">
        {props.hint ??
          (ready
            ? copy + (free ? "" : " Charges may apply.")
            : "Set up an AI model in Settings to continue.")}
      </p>
      <AutomationLink name={name} />
    </div>
  );
}
export function AutomationLink({
  name,
  onOpen,
}: {
  name: AutomationKey;
  onOpen?: () => void;
}) {
  const settings = useLiveValue((view) => view.settings);
  const open = useContext(OpenAutomation);
  const [show, setShow] = useState(false);
  const [failed, setFailed] = useState(false);
  const [label] = options[name];
  const automatic = settings?.[name];
  return (
    <>
      <button
        type="button"
        className="inline-flex items-center gap-1.5 text-left text-primary underline underline-offset-3 focus-ring"
        aria-label={label + " · Automation settings"}
        onClick={() => {
          if (open) {
            onOpen?.();
            open(name);
          } else setShow(true);
        }}
      >
        <Settings2 className="size-3.5" />
        Automation {automatic ? "on" : "off"} · Settings
      </button>
      {show && settings ? (
        <Dialog
          title="Automation"
          open
          size="sm"
          onClose={() => setShow(false)}
        >
          <Option
            name={name}
            settings={settings}
            save={async (patch) => {
              setFailed(false);
              try {
                await window.nestor.liveAssistant.updateSettings(patch);
              } catch {
                setFailed(true);
              }
            }}
          />
          {failed ? <p role="alert">Couldn’t save this setting.</p> : null}
          <Button onClick={() => setShow(false)}>Back</Button>
        </Dialog>
      ) : null}
    </>
  );
}

function refreshLabel(name: AutomationKey) {
  if (name === "autoRoles") return "Refresh roles";
  return name === "autoSummary" ? "Regenerate summary" : "Refresh with AI";
}

function actionStatus(
  props: { pending?: boolean; result?: boolean },
  automatic?: boolean,
) {
  if (props.pending) return "Running…";
  if (props.result) return "Ready";
  return automatic ? "Automatic" : "On request";
}
