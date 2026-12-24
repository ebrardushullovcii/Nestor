import { AudioLines } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { startLabel, type useSetupNeeded } from "../settings/setup-needed";

/** Starts a call. It leads, and shows sound, only once the call can do all it should. */
export function StartButton(props: {
  needed: ReturnType<typeof useSetupNeeded>;
  start: () => void;
  pending?: boolean;
  /** Something else on the page is the main thing to press. */
  second?: boolean;
}) {
  const { needed, second, pending = false } = props;
  return (
    <Button
      size="sm"
      variant={needed || second ? "outline" : "primary"}
      onClick={props.start}
      pending={pending}
    >
      {needed ? null : <AudioLines />}
      {startLabel(needed)}
    </Button>
  );
}
