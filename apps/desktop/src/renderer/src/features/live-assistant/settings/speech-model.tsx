import { Popover } from "radix-ui";
import { Button } from "@renderer/components/ui/button";
import { POPOVER_SURFACE_CLASS } from "@renderer/components/ui/popover";
import { Progress } from "@renderer/components/ui/progress";
import { cn } from "@renderer/lib/utils";
import { Problem } from "../shell/attempt";
import { useLiveValue } from "../state/live-store";

const start = () =>
  // Every window shows how it goes, also when it fails (`speechDownload`).
  void window.nestor.liveAssistant.installSpeechModel().catch(() => undefined);

export const useSpeechDownload = () =>
  useLiveValue((view) => view.speechDownload);

/** Starts the download where it stands, and shows how far it is wherever it was started. */
export function SpeechDownload({ lead = false }: { lead?: boolean }) {
  const download = useSpeechDownload();
  const failure = download?.state === "failed" ? download.message : "";
  if (download?.state === "running")
    return (
      <div className="grid w-60 max-w-full gap-1.5 text-xs tabular-nums">
        {/* The bar tells it to screen readers, without announcing each percent. */}
        <span aria-hidden>
          Downloading the speech model · {download.percent}%
        </span>
        <Progress
          aria-label="Downloading the speech model"
          value={download.percent}
        />
      </div>
    );
  return (
    <>
      <Problem text={failure} />
      <Button
        size="sm"
        type="button"
        variant={lead ? "primary" : "outline"}
        onClick={start}
      >
        {failure ? "Download again" : "Download speech model (542 MB)"}
      </Button>
    </>
  );
}

/** Has to be there, or one press away, wherever the download can be started. */
function SpeechLicence() {
  return (
    <p className="text-xs text-muted-foreground">
      Parakeet Unified English · NVIDIA Open Model License · compressed build by
      handy-computer
    </p>
  );
}

/** The same behind one word, where people only want to get going. */
export function LicenceWord() {
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <Button type="button" size="xs" variant="link">
          Licence
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          aria-label="Speech model licence"
          align="start"
          sideOffset={4}
          collisionPadding={8}
          className={cn(POPOVER_SURFACE_CLASS, "static w-64 p-3")}
        >
          <SpeechLicence />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** The one local speech model, downloaded and verified once. */
export function SpeechModel(props: {
  ready: boolean;
  /** Only the word for the licence. */
  short?: boolean;
}) {
  const { ready, short } = props;
  return (
    <div className="grid gap-2 pb-3 last:pb-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-sm font-medium">Speech model</p>
          <p className="text-xs text-muted-foreground">
            {ready
              ? "Installed"
              : "Needed to hear calls. Downloaded once and checked before use. Audio stays on this computer."}
          </p>
          {short ? null : <SpeechLicence />}
        </div>
        {ready ? null : <SpeechDownload />}
        {short ? <LicenceWord /> : null}
      </div>
    </div>
  );
}
