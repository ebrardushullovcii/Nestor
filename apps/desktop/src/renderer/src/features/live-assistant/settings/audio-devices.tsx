import { LIVE_TAB_AUDIO } from "@nestor/contracts";
import type {
  LiveAudioApplication,
  LiveAssistantSettings,
} from "@nestor/contracts";
import { desktopPlatform } from "@renderer/components/workspace/platform";
import { useEffect, useState } from "react";
import { Alert, AlertDescription } from "@renderer/components/ui/alert";
import { Button } from "@renderer/components/ui/button";
import { useLiveValue } from "../state/live-store";
import { isRefused } from "../readiness/hearing";
import { MeetingTabSetup } from "../meeting/browser-extension";
import { openMicrophone } from "../transcription/audio-recorder";
import { ChoiceSetting, type SaveSettings } from "../shared/setting-fields";

type Props = { capture: LiveAssistantSettings["capture"]; save: SaveSettings };
const defaultDevice = "__default__";

async function microphones() {
  const all = await navigator.mediaDevices.enumerateDevices();
  return all.filter(
    (d) =>
      d.kind === "audioinput" &&
      d.deviceId &&
      d.deviceId !== "default" &&
      d.deviceId !== "communications",
  );
}

export function Microphones({ capture, save }: Props) {
  const access = useLiveValue((view) => view.access?.microphone);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [error, setError] = useState("");
  async function refresh() {
    try {
      setDevices(await microphones());
      setError("");
    } catch {
      setError("Cannot list microphones. Check microphone permission.");
    }
  }
  useEffect(() => {
    const media = navigator.mediaDevices;
    if (!media) return;
    const changed = () => void refresh();
    changed();
    media.addEventListener("devicechange", changed);
    return () => media.removeEventListener("devicechange", changed);
  }, [access]);
  async function allow() {
    try {
      const stream = await openMicrophone();
      stream.getTracks().forEach((track) => track.stop());
      await refresh();
    } catch {
      await window.nestor.liveAssistant.refreshPrivacy().catch(() => {});
      setError("Couldn’t open the microphone. Check the input and try again.");
    }
  }
  const options = devices.map((d, i) => ({
    value: d.deviceId,
    label: d.label || "Microphone " + (i + 1),
  }));
  const selected = capture.microphoneId;
  const missing = selected && !options.some((o) => o.value === selected);
  if (missing)
    options.push({ value: selected, label: "Saved microphone unavailable" });
  return (
    <>
      <ChoiceSetting
        label="Input device"
        hint={
          missing
            ? "Reconnect the saved microphone or choose another."
            : "Choose a mic or follow system settings."
        }
        footer={
          isRefused(access) || devices.some((d) => d.label) ? null : (
            <Button
              variant="soft"
              type="button"
              size="sm"
              className="justify-self-start"
              onClick={() => void allow()}
            >
              Allow access to list microphones
            </Button>
          )
        }
        options={[
          { value: defaultDevice, label: "System default" },
          ...options,
        ]}
        value={selected ?? defaultDevice}
        onChange={(id) =>
          void save({
            capture: { microphoneId: id === defaultDevice ? null : id },
          })
        }
      />
      {error && !isRefused(access) ? (
        // A list that didn't load is retried by reopening it: a calm
        // notice beside the setting, not a sentence in the error colour (C2).
        <Alert variant="warning" size="compact">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
    </>
  );
}

export function CallApplications({ capture, save }: Props) {
  const recording = useLiveValue((view) => view.access?.screenRecording);
  const [apps, setApps] = useState<
    (LiveAudioApplication & { suggestedFor?: string })[] | null
  >(null);
  const [error, setError] = useState("");
  const selected = capture.application;
  const tab = selected?.id === LIVE_TAB_AUDIO.id;
  async function refresh() {
    try {
      setApps(await window.nestor.liveAssistant.listAudioApplications());
      setError("");
    } catch {
      setError("Couldn’t load running apps. Reopen the menu to retry.");
    }
  }
  useEffect(() => {
    void refresh();
  }, [recording]);

  const options = (apps ?? []).map((app) => ({
    value: app.id,
    label: app.suggestedFor
      ? app.label + " · " + app.suggestedFor + " detected"
      : app.label,
  }));
  options.unshift({
    value: LIVE_TAB_AUDIO.id,
    label: LIVE_TAB_AUDIO.label + " · Chrome or Edge extension",
  });
  const missing = selected && !options.some((o) => o.value === selected.id);
  if (missing)
    options.push({
      value: selected.id,
      label: selected.label + " · unavailable",
    });
  return (
    <>
      <ChoiceSetting
        label="Call source"
        onOpen={() => void refresh()}
        hint={
          tab
            ? "Requires the Nestor extension in Chrome or Edge."
            : applicationHint(!!missing, !selected)
        }
        options={[{ value: defaultDevice, label: "All apps" }, ...options]}
        value={selected?.id ?? defaultDevice}
        onChange={(id) => {
          const application =
            id === LIVE_TAB_AUDIO.id
              ? LIVE_TAB_AUDIO
              : apps?.find((app) => app.id === id);
          if (application || id === defaultDevice)
            void save({
              capture: {
                application: application
                  ? { id: application.id, label: application.label }
                  : null,
              },
            });
        }}
      />
      {tab ? <MeetingTabSetup /> : null}
      <AudioSuggestions apps={apps} selected={selected?.id} save={save} />
      {error ? (
        // A list that didn't load is retried by reopening it: a calm
        // notice beside the setting, not a sentence in the error colour (C2).
        <Alert variant="warning" size="compact">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
    </>
  );
}
function AudioSuggestions({
  apps,
  selected,
  save,
}: {
  apps: (LiveAudioApplication & { suggestedFor?: string })[] | null;
  selected: string | undefined;
  save: SaveSettings;
}) {
  return (
    <>
      {apps
        ?.filter((app) => app.suggestedFor && app.id !== selected)
        .slice(0, 2)
        .map(({ label, id, suggestedFor }) => (
          <Button
            variant="soft"
            size="sm"
            type="button"
            className="min-w-0 justify-start [&>span]:min-w-0"
            key={id}
            onClick={() =>
              void save({ capture: { application: { label, id } } })
            }
          >
            <span className="truncate">
              {suggestedFor} detected · Use {label} audio
            </span>
          </Button>
        ))}
    </>
  );
}
function applicationHint(missing: boolean, all: boolean) {
  if (missing) return "Open the saved app, then reopen this menu.";
  if (all) return "Choose one app to leave out other sounds.";
  return desktopPlatform() === "win32"
    ? "Includes the selected app and its child processes, including browser tabs."
    : "An app includes all its windows and tabs.";
}
