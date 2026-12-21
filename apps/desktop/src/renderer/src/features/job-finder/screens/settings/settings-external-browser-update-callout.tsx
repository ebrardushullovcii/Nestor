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
      className="grid min-w-0 gap-2 rounded-(--radius-small) border border-(--surface-panel-border) border-l-2 border-l-(--warning-border) bg-(--surface-well) px-3 py-3 text-(length:--text-small) leading-5 text-foreground"
      data-testid={`external-browser-update-${props.browserId}`}
      role="alert"
    >
      <div className="grid gap-0.5">
        <p className="flex items-center gap-2 font-semibold text-foreground">
          <span
            aria-hidden="true"
            className="size-1.5 shrink-0 rounded-full bg-(--warning-text)"
          />
          <span>Nestor Companion in Chrome is out of date.</span>
        </p>
        <p className="text-foreground-soft">
          Open{" "}
          <code className="rounded bg-(--surface-panel) px-0.5 py-0.5 font-mono text-xs text-foreground">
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
