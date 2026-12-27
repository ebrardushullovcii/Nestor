import type { LivePrivacyPage } from "@nestor/contracts";
import { Check } from "lucide-react";
import { useLiveValue } from "../state/live-store";
import { PRIVACY_NAMES } from "../readiness/hearing";
import { OpenPrivacy, soundAccess } from "../readiness/privacy-access";
import { askForSound } from "../transcription/audio-sample";
import { Button } from "@renderer/components/ui/button";
import { SettingRow, SettingsSection } from "../shared/setting-fields";

/** Opening this page only reads access. Asking the Mac always takes a click. */
export function Permissions() {
  const access = useLiveValue((view) => view.access);
  const askSound = useLiveValue(soundAccess) === "ask";
  const audioBlocked =
    access?.screenRecording === "granted" && access.screen === "denied";
  return (
    <SettingsSection
      title="Mac permissions"
      detail="Allow the features you use. Nestor checks again when you come back from System Settings."
    >
      <Permission
        page="microphone"
        hint="Turns your speech into text on this Mac."
      />
      <Permission
        page="screen"
        hint={
          audioBlocked
            ? "Screen recording is allowed. Turn on system audio for Nestor to hear other apps."
            : "For sound from other apps and pictures of meeting windows. You may need to reopen Nestor after a change."
        }
      >
        {askSound ? (
          <Button type="button" variant="soft" size="sm" onClick={askForSound}>
            Allow call sound
          </Button>
        ) : null}
      </Permission>
      <Permission
        page="accessibility"
        hint="Optional. Type to Nestor while your meeting keeps focus, or show speaker names in supported meetings."
      />
    </SettingsSection>
  );
}

function Permission({
  page,
  hint,
  children,
}: {
  page: LivePrivacyPage;
  hint: string;
  children?: React.ReactNode;
}) {
  const state = useLiveValue((view) => view.access?.[page]);
  const label = PRIVACY_NAMES[page];
  const status =
    state === "not-determined"
      ? "Not requested"
      : state === "restricted"
        ? "Restricted"
        : state === "denied"
          ? "Not allowed"
          : "Check access";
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
