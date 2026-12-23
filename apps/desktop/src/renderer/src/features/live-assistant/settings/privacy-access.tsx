import {
  LIVE_TAB_AUDIO,
  type LiveAssistantSettings,
  type LivePrivacyPage,
} from "@nestor/contracts";
import { ShieldAlert, ShieldCheck } from "lucide-react";
import { desktopPlatform } from "@renderer/components/workspace/platform";
import { Alert, AlertDescription } from "@renderer/components/ui/alert";
import { Badge } from "@renderer/components/ui/badge";
import { Button } from "@renderer/components/ui/button";
import { isRefused, KEPT_OUT, PRIVACY_NAMES } from "../session/hearing";
import { Problem, useAttempt } from "../shell/attempt";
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
  if (!props.settings.capture.microphone || !isRefused(access)) return null;
  return (
    <Alert variant="warning" size="compact" className="w-auto">
      <AlertDescription>
        {KEPT_OUT.me}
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
        {PRIVACY_NAMES[page]}:{" "}
        {allowed ? "allowed" : unasked ? "not asked yet" : "not allowed"}
      </Badge>
      {allowed || unasked ? null : <OpenPrivacy page={page} size="xs" />}
    </div>
  );
}
