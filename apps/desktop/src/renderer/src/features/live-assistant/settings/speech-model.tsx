import { Button } from "@renderer/components/ui/button";
import { Progress } from "@renderer/components/ui/progress";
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

/** Has to stand wherever the download can be started. */
export function SpeechLicence() {
  return (
    <p className="text-xs text-muted-foreground">
      Parakeet Unified English · NVIDIA Open Model License · compressed build by
      handy-computer
    </p>
  );
}

/** The one local speech model, downloaded and verified once. */
export function SpeechModel({ ready }: { ready: boolean }) {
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
          <SpeechLicence />
        </div>
        {ready ? null : <SpeechDownload />}
      </div>
    </div>
  );
}
