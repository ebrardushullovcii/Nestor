import type { LiveAssistantStatus, LiveInterview } from "@nestor/contracts";
import { Alert, AlertDescription } from "@renderer/components/ui/alert";
import { Button } from "@renderer/components/ui/button";
import { answerRoute } from "./answer-route";
import { useOpenSettings } from "./open-settings";

interface Needs {
  status: LiveAssistantStatus;
  interview?: LiveInterview | undefined;
  only?: "speech" | "model";
}

/** What has to be set up before Nestor can hear the call and answer in it. */
function setupNeeds({ status, interview, only }: Needs) {
  const route = answerRoute(status, interview);
  return {
    speech: only !== "model" && !status.transcription.ready,
    model: only !== "speech" && !route.ready ? route.detail : null,
  };
}

/** Each thing that is missing, with the button that puts it right. The same everywhere. */
export function SetupNeeded(props: Needs) {
  const open = useOpenSettings();
  const { speech, model } = setupNeeds(props);
  return (
    <>
      {speech ? (
        <Alert variant="warning" size="compact" className="w-auto shrink-0">
          <AlertDescription>
            Nestor can’t hear calls until its speech model is downloaded.
            <Button variant="link" onClick={() => open("audio")}>
              Get the speech model
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      {model ? (
        <Alert variant="warning" size="compact" className="w-auto shrink-0">
          <AlertDescription>
            {model}
            <Button variant="link" onClick={() => open("model")}>
              Set up an AI model
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
    </>
  );
}
