import { LIVE_TAB_AUDIO, type LivePrivacyPage } from "@nestor/contracts";
import { CircleDashed, ShieldAlert } from "lucide-react";
import { desktopPlatform } from "@renderer/components/workspace/platform";
import { Badge } from "@renderer/components/ui/badge";
import { Button } from "@renderer/components/ui/button";
import { blockedMessage, isRefused, PRIVACY_NAMES } from "./hearing";
import { Notice, NOTICE_TEXT } from "./notice";
import { Problem, useAttempt } from "../shared/attempt";
import type { LiveViewState } from "../state/apply-live-event";
import { useLiveValue } from "../state/live-store";

/**
 * What a Mac still needs before a call's sound can be heard: to be asked, or,
 * once it was, its privacy settings. A running call asks by itself.
 */
export function soundAccess(view: LiveViewState): "ask" | "refused" | null {
  const { systemAudio, application } = view.settings.capture;
  if (view.session || !systemAudio || application?.id === LIVE_TAB_AUDIO.id)
    return null;
  const access = view.access?.screen;
  if (access === "not-determined") return "ask";
  return isRefused(access) ? "refused" : null;
}

/** The microphone is one of the call's sources, and the computer lets it in. */
export const hearsMicrophone = (view: LiveViewState) =>
  view.settings.capture.microphone && !isRefused(view.access?.microphone);

export function OpenPrivacy(props: {
  page: LivePrivacyPage;
  label?: string | undefined;
  size?: "xs" | "sm";
  variant?: "soft" | "primary";
}) {
  const { page, size, variant = "soft" } = props;
  const { attempt, problem } = useAttempt();
  return (
    <>
      <Button
        type="button"
        size={size}
        variant={variant}
        aria-label={
          props.label ? props.label + " · " + PRIVACY_NAMES[page] : undefined
        }
        onClick={() =>
          void attempt(() => window.nestor.liveAssistant.openPrivacy(page))
        }
      >
        {props.label ?? "Open privacy settings"}
      </Button>
      <Problem text={problem} />
    </>
  );
}

/** Only pressing it makes the Mac ask. */
export function AllowSound(props: {
  access: "ask" | "refused";
  lead: boolean;
  ask: () => void;
}) {
  const variant = props.lead ? "primary" : "soft";
  if (props.access === "refused")
    return (
      <OpenPrivacy
        page="screen"
        label="Allow call audio"
        size="sm"
        variant={variant}
      />
    );
  return (
    <Button type="button" size="sm" variant={variant} onClick={props.ask}>
      Allow call sound
    </Button>
  );
}

/** Said before a call when the computer refuses the microphone it would use. */
export function MicrophoneRefused() {
  const access = useLiveValue((view) => view.access);
  return (
    <Notice weight="warning">
      <p className={NOTICE_TEXT}>{blockedMessage(access, "me")}</p>
      <OpenPrivacy page="microphone" label="Allow microphone" size="sm" />
    </Notice>
  );
}

/** What keeps Nestor from the microphone or from other apps, with the way to change it. */
export function PrivacyAccess({
  page,
  pictures,
}: {
  page: LivePrivacyPage;
  pictures?: boolean;
}) {
  const access = useLiveValue((view) =>
    pictures ? view.access?.screenRecording : view.access?.[page],
  );
  // Only a Mac asks before Nestor can see windows or hear other apps.
  if (page === "screen" && desktopPlatform() !== "darwin") return null;
  if (!isRefused(access) && access !== "not-determined") return null;
  const unasked = access === "not-determined";
  const Icon = unasked ? CircleDashed : ShieldAlert;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Badge
        variant="secondary"
        className="h-auto font-normal whitespace-normal"
      >
        <Icon aria-hidden />
        {PRIVACY_NAMES[page]}:{" "}
        {unasked
          ? "not asked yet"
          : access === "restricted"
            ? "restricted"
            : "not allowed"}
      </Badge>
      {unasked ? null : <OpenPrivacy page={page} size="xs" />}
    </div>
  );
}
