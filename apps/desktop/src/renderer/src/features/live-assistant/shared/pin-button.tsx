import type { LivePin } from "@nestor/contracts";
import { Pin } from "lucide-react";
import { useState } from "react";
import { HintTip } from "@renderer/components/ui/tooltip";
import { Button } from "@renderer/components/ui/button";

export function PinButton(props: { label: string; snapshot: () => LivePin }) {
  const [failed, setFailed] = useState(false);
  return (
    <HintTip
      content={
        failed
          ? "Couldn’t pin. Try again."
          : "Keep a resizable copy in pinned notes"
      }
    >
      <Button
        type="button"
        size={failed ? "xs" : "icon-xs"}
        variant="ghost"
        aria-label={failed ? "Retry " + props.label : props.label}
        onClick={() => {
          setFailed(false);
          void window.nestor.liveAssistant
            .pin(props.snapshot())
            .catch(() => setFailed(true));
        }}
      >
        <Pin />
        {failed ? "Retry" : null}
      </Button>
    </HintTip>
  );
}
