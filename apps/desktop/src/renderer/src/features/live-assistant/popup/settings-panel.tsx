import { X } from "lucide-react";
import { useRef } from "react";
import { Button } from "@renderer/components/ui/button";
import { cn } from "@renderer/lib/utils";
import type { LiveAssistantSettings } from "@nestor/contracts";
import { QuickSettings } from "../session/quick-settings";
import { useDismiss } from "../shell/use-dismiss";
import { useOpenSettings } from "../settings/open-settings";
import { dragRegion } from "./popup-view";
import { useSolidPopup } from "./use-popup-view";

/** Quick settings: a window of its own, or over the answers when there's no room beside them. */
export function SettingsPanel({
  settings,
  close,
  inside = false,
}: {
  settings: LiveAssistantSettings;
  close: () => void;
  inside?: boolean;
}) {
  const panel = useRef<HTMLElement>(null);
  const openSettings = useOpenSettings();
  useDismiss(panel, close);
  useSolidPopup(inside);
  return (
    <section
      ref={panel}
      aria-label="Quick settings"
      className={cn(
        "flex min-h-0 min-w-0 flex-col bg-(--surface-panel)",
        inside
          ? "absolute inset-1 z-40 rounded-(--radius-panel) border border-(--surface-panel-border) shadow-(--select-shadow)"
          : "flex-1",
      )}
    >
      <header
        className="flex shrink-0 items-center gap-2 border-b border-(--surface-panel-border) py-2 pr-2 pl-4"
        style={dragRegion}
      >
        <h2 className="flex-1 text-(length:--text-small) font-semibold">
          Quick settings
        </h2>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="Close quick settings"
          style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
          onClick={close}
        >
          <X />
        </Button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <QuickSettings
          settings={settings}
          openAll={() => {
            openSettings("questions");
            close();
          }}
        />
      </div>
    </section>
  );
}
