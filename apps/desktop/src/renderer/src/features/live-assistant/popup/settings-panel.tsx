import { X } from "lucide-react";
import { useRef } from "react";
import { cn } from "@renderer/lib/utils";
import type { LiveAssistantSettings } from "@nestor/contracts";
import { QuickSettings } from "../session/quick-settings";
import { QuietButton } from "../shared/quiet-button";
import { Button } from "@renderer/components/ui/button";
import { useDismiss } from "../shared/use-dismiss";
import { useOpenSettings } from "../shared/open-settings";
import { useLiveValue } from "../state/live-store";
import { arrangement, type Arranged } from "./arrangement";
import { dragRegion } from "./popup-view";
import { useSolidPopup } from "./use-popup-view";

/** Set once before a call, so it is not in the menu of the strip. */
function Layout({ appearance }: Pick<Arranged, "appearance">) {
  const layout = useLiveValue((view) => view.toolbar);
  const actions = arrangement({
    collapsed: !!layout?.collapsed,
    detached: !!layout?.detached,
    appearance,
  });
  return (
    <div className="flex flex-wrap gap-2">
      {actions.map(({ label, Icon, run }) => (
        <Button
          key={label}
          type="button"
          size="sm"
          variant="soft"
          onClick={run}
        >
          <Icon />
          {label}
        </Button>
      ))}
    </div>
  );
}

/** Quick settings: a window of its own, or in place of the popup when there's no room beside it. */
export function SettingsPanel({
  settings,
  appearance,
  close,
  inside = false,
}: {
  settings: LiveAssistantSettings;
  appearance: Arranged["appearance"];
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
        inside ? "absolute inset-0 z-40" : "flex-1",
      )}
    >
      <header
        className="flex shrink-0 items-center gap-2 border-b border-(--surface-panel-border) py-2 pr-2 pl-4"
        style={dragRegion}
      >
        <h2 className="flex-1 text-(length:--text-small) font-semibold">
          Quick settings
        </h2>
        <QuietButton
          icon={X}
          hint="Close"
          aria-label="Close quick settings"
          style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
          onClick={close}
        />
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto p-4 scroll-edge-shadow [--scroll-edge-inset:1rem]">
        <QuickSettings
          settings={settings}
          layout={<Layout appearance={appearance} />}
          openAll={() => {
            openSettings("questions");
            close();
          }}
        />
      </div>
    </section>
  );
}
