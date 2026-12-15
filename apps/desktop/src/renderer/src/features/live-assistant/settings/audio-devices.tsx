import type {
  LiveAudioApplication,
  LiveAssistantSettings,
} from "@nestor/contracts";
import { useEffect, useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { openMicrophone } from "../capture/audio-recorder";
import { ChoiceSetting, type SaveSettings } from "./setting-fields";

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
  }, []);
  async function allow() {
    try {
      const stream = await openMicrophone();
      stream.getTracks().forEach((track) => track.stop());
      await refresh();
    } catch {
      setError("Allow microphone access in system settings, then retry.");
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
      {!devices.some((d) => d.label) ? (
        <Button
          variant="outline"
          type="button"
          size="sm"
          onClick={() => void allow()}
        >
          Allow access to list microphones
        </Button>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </>
  );
}

export function CallApplications({ capture, save }: Props) {
  const [apps, setApps] = useState<LiveAudioApplication[] | null>(null);
  const [error, setError] = useState("");
  const selected = capture.application;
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
  }, []);
  if (!apps && !selected && !error) return null;
  const options = (apps ?? []).map((app) => ({
    value: app.id,
    label: app.label,
  }));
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
          missing
            ? "Open the saved app, then reopen this menu."
            : "An app includes all its windows and tabs."
        }
        options={[{ value: defaultDevice, label: "All apps" }, ...options]}
        value={selected?.id ?? defaultDevice}
        onChange={(id) => {
          const application = apps?.find((app) => app.id === id);
          if (application || id === defaultDevice)
            void save({ capture: { application: application ?? null } });
        }}
      />
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </>
  );
}
