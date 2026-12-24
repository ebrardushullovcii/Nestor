import type { LiveKeepPictures } from "@nestor/contracts";
import { useEffect, useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { Problem, useAttempt } from "../shell/attempt";
import { DeleteButton } from "../shell/delete-button";
import { ChoiceSetting, type SaveSettings } from "./setting-fields";

const OPTIONS = [
  { value: "never", label: "Don’t keep" },
  { value: "week", label: "7 days" },
  { value: "call", label: "Until I delete the call" },
] as const;
const WHERE =
  "They stay on this computer, can show other people, and the AI that reviews your answers sees them again.";
const HINTS: Record<LiveKeepPictures, string> = {
  never:
    "New pictures aren’t kept. Ones saved earlier stay until you delete them.",
  week:
    "Pictures sent to the AI are deleted 7 days after the call, except the ones you keep. " +
    WHERE,
  call: "Pictures sent to the AI are deleted with the call. " + WHERE,
};

const inMegabytes = (bytes: number) => {
  const size = bytes / (1024 * 1024);
  if (size < 0.1) return "under 0.1 MB";
  return `${size.toFixed(size < 100 ? 1 : 0)} MB`;
};

/** How many there are and their size, read again when a call or picture changes. */
function useUsed() {
  const [used, setUsed] = useState<{ count: number; bytes: number }>();
  useEffect(() => {
    const bridge = window.nestor.liveAssistant;
    let live = true;
    const read = () =>
      void bridge.picturesUsed().then(
        (next) => live && setUsed(next),
        () => undefined,
      );
    read();
    const stop = bridge.onEvent((event) => {
      if (event.type === "history") read();
    });
    return () => {
      live = false;
      stop();
    };
  }, []);
  return used;
}

/** The space they take, and how to get at them. */
function SavedPictures() {
  const used = useUsed();
  const { attempt, problem } = useAttempt();
  if (!used?.count) return null;
  const bridge = window.nestor.liveAssistant;
  return (
    <div className="grid gap-2">
      <p className="text-(length:--text-small) leading-5 tabular-nums">
        {used.count === 1 ? "1 picture" : `${used.count} pictures`},{" "}
        {inMegabytes(used.bytes)}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="soft"
          onClick={() => void attempt(() => bridge.openPictureFolder())}
        >
          Open folder
        </Button>
        <DeleteButton
          title="Delete all pictures?"
          description="This deletes the pictures of every call for good, also those you chose to keep. The calls stay."
          sure="Delete all pictures"
          act={() => void attempt(() => bridge.deletePictures())}
        >
          Delete all pictures
        </DeleteButton>
      </div>
      <Problem text={problem} />
    </div>
  );
}

/** How long pictures sent to the AI stay after a call. */
export function PictureSettings(props: {
  keep: LiveKeepPictures;
  save: SaveSettings;
}) {
  return (
    <ChoiceSetting
      label="Keep pictures from calls"
      hint={HINTS[props.keep]}
      value={props.keep}
      options={OPTIONS}
      onChange={(keepPictures) => void props.save({ keepPictures })}
      footer={<SavedPictures />}
    />
  );
}
