import { Popover } from "radix-ui";
import { Button } from "@renderer/components/ui/button";
import { POPOVER_SURFACE_CLASS } from "@renderer/components/ui/popover";
import { Progress } from "@renderer/components/ui/progress";
import { cn } from "@renderer/lib/utils";
import { TextLink } from "@renderer/components/ui/text-link";
import { Problem } from "../shared/attempt";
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
      <div className="grid min-w-0 flex-1 basis-40 gap-1.5 text-xs tabular-nums">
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
        variant={lead ? "primary" : "soft"}
        // At the smallest popup its words just fit.
        className="in-[.call-popup]:px-2"
        onClick={start}
      >
        {failure ? "Download again" : "Download speech model (542 MB)"}
      </Button>
    </>
  );
}

function SpeechLicence() {
  return (
    <p className="text-xs text-muted-foreground">
      Parakeet Unified English · NVIDIA Open Model License · compressed build by
      handy-computer
    </p>
  );
}

/** One press away wherever the model is named: nobody needs it to get going. */
export function LicenceWord() {
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        {/* Taller than its word, without moving the line. */}
        <TextLink className="py-1.5 text-xs">License</TextLink>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          aria-label="Speech model license"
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
export function SpeechModel({ ready }: { ready: boolean }) {
  return (
    <div className="grid gap-2 pb-3 last:pb-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-sm font-medium">Speech model</p>
          <p className="text-(length:--text-small) text-muted-foreground">
            {ready
              ? "Installed · "
              : "Needed to hear calls. Downloaded once and checked before use. "}
            <LicenceWord />
          </p>
        </div>
        {ready ? null : <SpeechDownload />}
      </div>
    </div>
  );
}
