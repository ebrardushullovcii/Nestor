import {
  LIVE_TAB_AUDIO,
  type LiveAssistantSettings,
  type LivePrivacyPage,
} from "@nestor/contracts";
import { useEffect, useState } from "react";
import { ShieldAlert, ShieldCheck } from "lucide-react";
import { desktopPlatform } from "@renderer/components/workspace/platform";
import { Alert, AlertDescription } from "@renderer/components/ui/alert";
import { Badge } from "@renderer/components/ui/badge";
import { Button } from "@renderer/components/ui/button";
import { Problem, useAttempt } from "../shell/attempt";

/** What macOS calls it, so it can be found in its settings. */
const NAMES: Record<LivePrivacyPage, string> = {
  microphone: "Microphone",
  screen: "Screen & System Audio Recording",
};

/** What the computer allows, read again when the person comes back from its settings. */
function useAccess() {
  const [access, setAccess] = useState<Record<LivePrivacyPage, string>>();
  useEffect(() => {
    let mounted = true;
    const read = () =>
      void window.nestor.liveAssistant.readAccess().then(
        (now) => mounted && setAccess(now),
        () => undefined,
      );
    read();
    window.addEventListener("focus", read);
    return () => {
      mounted = false;
      window.removeEventListener("focus", read);
    };
  }, []);
  return access;
}

const REFUSED: Record<LivePrivacyPage, string> = {
  microphone: "This computer doesn’t let Nestor use your microphone.",
  screen: "This computer doesn’t let Nestor hear the call.",
};

/** Said before a call only when the computer really refuses what the call needs. */
export function AccessNeeded({
  settings,
}: {
  settings: LiveAssistantSettings;
}) {
  const access = useAccess();
  const { attempt, problem } = useAttempt();
  const { microphone, systemAudio, application } = settings.capture;
  // A Mac also says no to what it was never asked, and the first call asks.
  if (!access || !settings.acknowledgedAt) return null;
  const needed: LivePrivacyPage[] = [];
  if (microphone) needed.push("microphone");
  if (systemAudio && application?.id !== LIVE_TAB_AUDIO.id)
    needed.push("screen");
  return needed
    .filter((page) => /denied|restricted/.test(access[page]))
    .map((page) => (
      <Alert key={page} variant="warning" size="compact" className="w-auto">
        <AlertDescription>
          {REFUSED[page]}
          <Button
            variant="link"
            onClick={() =>
              void attempt(() => window.nestor.liveAssistant.openPrivacy(page))
            }
          >
            Open privacy settings
          </Button>
          <Problem text={problem} />
        </AlertDescription>
      </Alert>
    ));
}

/** Whether Nestor may use the microphone or hear and see other apps, with the way to change it. */
export function PrivacyAccess({ page }: { page: LivePrivacyPage }) {
  const access = useAccess()?.[page];
  const { attempt, problem } = useAttempt();
  // Only a Mac asks before Nestor can see windows or hear other apps.
  if (page === "screen" && desktopPlatform() !== "darwin") return null;
  if (!access) return null;
  const allowed = access === "granted";
  // The first call asks for it by itself.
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
        {allowed
          ? "allowed"
          : unasked
            ? "asked in your first call"
            : "not allowed"}
      </Badge>
      {allowed || unasked ? null : (
        <Button
          size="xs"
          variant="outline"
          onClick={() =>
            void attempt(() => window.nestor.liveAssistant.openPrivacy(page))
          }
        >
          Open privacy settings
        </Button>
      )}
      <Problem text={problem} />
    </div>
  );
}
