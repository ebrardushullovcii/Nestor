import { useRef, useState } from "react";
import { useNavigate } from "react-router-dom";

import { Button } from "@renderer/components/ui/button";
import { useToast } from "@renderer/components/ui/toast";
import { useEffectWhileKeptRouteShown } from "../layout/kept-route-visibility";
import { describeFailure } from "./describe-failure";
import { applicationNeedRoute } from "../triage-format";

/** Resolve at the click, including a step which changed during the run. */
export function OpenApplicationNeed({
  applicationId,
  jobId,
  onLeave,
  label,
}: {
  applicationId: number;
  jobId: number;
  onLeave?: () => void;
  label: string;
}) {
  const navigate = useNavigate();
  const { showToast } = useToast();
  const [pending, setPending] = useState(false);
  const revision = useRef(0);
  useEffectWhileKeptRouteShown(() => {
    setPending(false);
    return () => {
      revision.current++;
    };
  }, [applicationId, jobId]);

  async function open() {
    const requested = ++revision.current;
    setPending(true);
    try {
      const steps = await window.nestor.needsYou.run("application_needs", {
        id: applicationId,
      });
      if (requested !== revision.current) return;
      const target = applicationNeedRoute(steps, applicationId);
      onLeave?.();
      void navigate(target ?? `/job-finder/applications?jobId=${jobId}`);
    } catch (error) {
      if (requested === revision.current)
        showToast({
          tone: "warning",
          title: describeFailure(error, {
            unknownSentence: "Couldn’t load the next step. Try again.",
          }).userMessage,
        });
    } finally {
      if (requested === revision.current) setPending(false);
    }
  }
  return (
    <Button
      type="button"
      data-open-application-need={applicationId}
      size="toolbar"
      variant="ghost"
      pending={pending}
      onClick={() => void open()}
    >
      {label}
    </Button>
  );
}
