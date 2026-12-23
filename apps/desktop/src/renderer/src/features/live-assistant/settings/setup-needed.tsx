import type { LiveInterview } from "@nestor/contracts";
import { Alert, AlertDescription } from "@renderer/components/ui/alert";
import { Button } from "@renderer/components/ui/button";
import { useLiveValue } from "../state/live-store";
import { answerRoute } from "./answer-route";
import { useOpenSettings } from "./open-settings";

/** What is missing for that type of call, or null. */
export function useSetupNeeded(interview?: LiveInterview) {
  const deaf = useLiveValue((view) => !view.status.transcription.ready);
  const unanswered = useLiveValue(({ status, session }) => {
    const route = answerRoute(status, interview ?? session?.interview);
    return route.ready ? null : (route.detail ?? "No AI model is set up.");
  });
  return deaf || unanswered ? { deaf, unanswered } : null;
}

/**
 * What has to be set up before Nestor can hear a call and answer in it, with
 * the ways to do it. One notice, the same everywhere.
 */
export function SetupNeeded(props: {
  /** The type of call it is for; the running call's own by default. */
  interview?: LiveInterview | undefined;
}) {
  const open = useOpenSettings();
  const needed = useSetupNeeded(props.interview);
  if (!needed) return null;
  const { deaf, unanswered } = needed;
  return (
    <Alert variant="warning" size="compact" className="w-auto shrink-0">
      <AlertDescription className="gap-x-3">
        {deaf && unanswered
          ? "Nestor can’t hear calls or answer in them yet."
          : (unanswered ??
            "Nestor can’t hear calls until its speech model is downloaded.")}
        {deaf ? (
          <Button variant="link" onClick={() => open("audio")}>
            Get the speech model
          </Button>
        ) : null}
        {unanswered ? (
          <Button variant="link" onClick={() => open("model")}>
            Set up an AI model
          </Button>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}
