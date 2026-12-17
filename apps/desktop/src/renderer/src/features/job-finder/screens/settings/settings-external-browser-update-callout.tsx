import { Button } from "@renderer/components/ui/button";

export function CompanionUpdateCallout(props: {
  browserId: string;
  copiedExtensionsUrl: boolean;
  disabled: boolean;
  onOpenExtensions: () => void;
  onCopyExtensionsUrl: () => void;
  onRevealFolder: () => void;
}) {
  return (
    <div
      className="grid min-w-0 gap-2 rounded-(--radius-small) border border-(--warning-border) bg-(--warning-surface) px-3 py-2.5 text-(length:--text-small) leading-5 text-(--warning-text)"
      data-testid={`external-browser-update-${props.browserId}`}
      role="alert"
    >
      <div className="grid gap-0.5">
        <p className="font-semibold">
          Nestor Companion in Chrome is out of date.
        </p>
        <p>
          Open{" "}
          <code className="rounded bg-background/40 px-1 py-0.5 font-mono text-[0.92em]">
            chrome://extensions
          </code>
          , find Nestor Companion, and click the Reload icon so manual submits
          and live handoffs work properly.
        </p>
      </div>
      <div className="flex min-w-0 flex-wrap gap-2">
        <Button
          disabled={props.disabled}
          onClick={props.onOpenExtensions}
          size="xs"
          variant="outline"
        >
          Open extensions page
        </Button>
        <Button
          disabled={props.disabled}
          onClick={props.onCopyExtensionsUrl}
          size="xs"
          variant="outline"
        >
          {props.copiedExtensionsUrl
            ? "Copied chrome://extensions"
            : "Copy chrome://extensions"}
        </Button>
        <Button
          disabled={props.disabled}
          onClick={props.onRevealFolder}
          size="xs"
          variant="ghost"
        >
          Open extension folder
        </Button>
      </div>
    </div>
  );
}
