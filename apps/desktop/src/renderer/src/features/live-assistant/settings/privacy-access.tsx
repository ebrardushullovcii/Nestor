import {
  LIVE_TAB_AUDIO,
  type LiveAssistantSettings,
  type LivePrivacyPage,
  type LiveSpeaker,
} from "@nestor/contracts";
import { ShieldAlert, ShieldCheck } from "lucide-react";
import { desktopPlatform } from "@renderer/components/workspace/platform";
import { Alert, AlertDescription } from "@renderer/components/ui/alert";
import { Badge } from "@renderer/components/ui/badge";
import { Button } from "@renderer/components/ui/button";
import { Problem, useAttempt } from "../shell/attempt";
import type { LiveViewState } from "../state/apply-live-event";
import { useLiveValue } from "../state/live-store";

/** What macOS calls it, so it can be found in its settings. */
const NAMES: Record<LivePrivacyPage, string> = {
  microphone: "Microphone",
  screen: "Screen & System Audio Recording",
};

const refused = (access: string | undefined) =>
  access === "denied" || access === "restricted";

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
  return refused(access) ? "refused" : null;
}

/** macOS gives the permission only to an app that is opened again. */
export const SOUND_REFUSED = `This Mac doesn’t let Nestor record the call’s sound yet. Turn Nestor on under ${NAMES.screen}, then quit Nestor and open it again.`;

/** Why a side of the running call can't be heard, when this computer refuses it. */
const KEPT_OUT: Record<LivePrivacyPage, string> = {
  microphone: "This computer doesn’t let Nestor use your microphone.",
  screen:
    "This Mac doesn’t let Nestor hear the call. Allow it. If this stays, quit Nestor and open it again.",
};
export function useKeptOut(speaker: LiveSpeaker) {
  const page: LivePrivacyPage = speaker === "me" ? "microphone" : "screen";
  const out = useLiveValue(
    ({ access, settings }) =>
      refused(access?.[page]) &&
      (speaker === "me" ||
        settings.capture.application?.id !== LIVE_TAB_AUDIO.id),
  );
  return out ? { page, message: KEPT_OUT[page] } : null;
}

export function OpenPrivacy(props: {
  page: LivePrivacyPage;
  size?: "xs" | "sm";
  variant?: "outline" | "primary" | "secondary" | "link";
}) {
  const { page, size, variant = "outline" } = props;
  const { attempt, problem } = useAttempt();
  return (
    <>
      <Button
        type="button"
        size={size}
        variant={variant}
        onClick={() =>
          void attempt(() => window.nestor.liveAssistant.openPrivacy(page))
        }
      >
        Open privacy settings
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
  const variant = props.lead ? "primary" : "outline";
  if (props.access === "refused")
    return <OpenPrivacy page="screen" size="sm" variant={variant} />;
  return (
    <Button type="button" size="sm" variant={variant} onClick={props.ask}>
      Allow call sound
    </Button>
  );
}

/** Said before a call when the computer refuses the microphone it would use. */
export function MicrophoneRefused(props: { settings: LiveAssistantSettings }) {
  const access = useLiveValue((view) => view.access?.microphone);
  if (!props.settings.capture.microphone || !refused(access)) return null;
  return (
    <Alert variant="warning" size="compact" className="w-auto">
      <AlertDescription>
        {KEPT_OUT.microphone}
        <OpenPrivacy page="microphone" variant="link" />
      </AlertDescription>
    </Alert>
  );
}

/** Whether Nestor may use the microphone or hear and see other apps, with the way to change it. */
export function PrivacyAccess({ page }: { page: LivePrivacyPage }) {
  const access = useLiveValue((view) => view.access?.[page]);
  // Only a Mac asks before Nestor can see windows or hear other apps.
  if (page === "screen" && desktopPlatform() !== "darwin") return null;
  if (!access) return null;
  const allowed = access === "granted";
  const unasked = access === "not-determined";
  const Icon = allowed || unasked ? ShieldCheck : ShieldAlert;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Badge
        variant="secondary"
        className="h-auto font-normal whitespace-normal"
      >
        <Icon aria-hidden />
        {NAMES[page]}:{" "}
        {allowed ? "allowed" : unasked ? "not asked yet" : "not allowed"}
      </Badge>
      {allowed || unasked ? null : <OpenPrivacy page={page} size="xs" />}
    </div>
  );
}
