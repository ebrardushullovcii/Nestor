import type { LivePrivacyPage } from "@nestor/contracts";
import { useEffect, useState } from "react";
import { Check } from "lucide-react";
import { useLiveValue } from "../state/live-store";
import { PRIVACY_NAMES } from "../readiness/hearing";
import { OpenPrivacy, soundAccess } from "../readiness/privacy-access";
import { askForSound } from "../transcription/audio-sample";
import { useAttempt, Problem } from "../shared/attempt";
import { Button } from "@renderer/components/ui/button";
import { SettingRow, SettingsSection } from "../shared/setting-fields";

/** Opening this page only reads access. Asking the Mac always takes a click. */
export function Permissions() {
  const access = useLiveValue((view) => view.access);
  const askSound = useLiveValue(soundAccess) === "ask";
  const allApps = useLiveValue(
    ({ settings: { capture } }) => capture.systemAudio && !capture.application,
  );
  return (
    <SettingsSection
      title="Mac permissions"
      detail={
        access?.macApp === "Electron"
          ? "Look for the app that launched Nestor (your terminal or editor) or Electron. Nestor checks again when you return."
          : "Look for Nestor in System Settings. Nestor checks again when you return."
      }
    >
      <Permission
        page="microphone"
        hint="Turns your speech into text on this Mac."
      />
      <Permission
        page="screen"
        recording
        hint="For screenshots, meeting pictures and sound from a selected app."
      >
        {askSound ? (
          <Button type="button" variant="soft" size="sm" onClick={askForSound}>
            Allow call sound
          </Button>
        ) : null}
      </Permission>
      {allApps && access?.screenRecording === "granted" ? (
        <Permission
          page="screen"
          label="System audio · All apps"
          hint={
            access.screen === "granted"
              ? "For sound from all apps on this Mac."
              : "Use Test my setup above to check call audio, or choose one app under Listening."
          }
        />
      ) : null}
      <Permission
        page="accessibility"
        hint="Optional. Type to Nestor while your meeting keeps focus, or show speaker names in supported meetings."
      />
      <Recheck />
    </SettingsSection>
  );
}

function Recheck() {
  const [checking, setChecking] = useState(false);
  const { attempt, problem } = useAttempt();
  const refresh = () =>
    attempt(() => window.nestor.liveAssistant.refreshPrivacy());
  useEffect(() => {
    void window.nestor.liveAssistant.refreshPrivacy().catch(() => {});
  }, []);
  return (
    <div className="grid justify-items-start gap-2 pt-3">
      <Button
        type="button"
        variant="soft"
        size="sm"
        pending={checking}
        onClick={() => {
          setChecking(true);
          void refresh().finally(() => setChecking(false));
        }}
      >
        Check permissions again
      </Button>
      <Problem text={problem} />
    </div>
  );
}

function Permission({
  page,
  label = PRIVACY_NAMES[page],
  recording = false,
  hint,
  children,
}: {
  page: LivePrivacyPage;
  label?: string;
  recording?: boolean;
  hint: string;
  children?: React.ReactNode;
}) {
  const state = useLiveValue(
    (view) => view.access?.[recording ? "screenRecording" : page],
  );
  const status = permissionStatus(state);
  return (
    <SettingRow
      label={label}
      hint={hint}
      layout="fit"
      footer={
        state && state !== "granted" ? (
          <span role="status" className="text-sm text-foreground-soft">
            {status}
          </span>
        ) : null
      }
    >
      {!state ? (
        <span role="status" className="text-sm text-muted-foreground">
          Checking…
        </span>
      ) : state === "granted" ? (
        <span
          role="status"
          className="flex items-center gap-1 text-sm text-foreground-soft"
        >
          <Check aria-hidden className="size-4 text-primary" /> Allowed
        </span>
      ) : (
        (children ?? (
          <OpenPrivacy
            page={page}
            size="sm"
            label={
              page === "microphone" && state === "not-determined"
                ? "Allow microphone"
                : "Open System Settings"
            }
          />
        ))
      )}
    </SettingRow>
  );
}

function permissionStatus(state: string | undefined) {
  if (state === "not-determined") return "Not requested";
  if (state === "restricted") return "Restricted";
  if (state === "denied") return "Not allowed";
  return "Couldn’t verify";
}
