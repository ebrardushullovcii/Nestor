import { useEffect, useState, type ReactNode } from "react";

/**
 * A fast local read often finishes on the next frame. Keep the surrounding
 * layout and busy state in place, but skip painting a flash of loading bars.
 * Only the placeholder waits. Ready data and errors replace it immediately.
 *
 * `immediate` paints the placeholder on the first frame instead. A screen
 * opened for the first time has nothing else to show in that space: held
 * back, its panes paint empty for as long as the read takes (50-115 ms with
 * a few hundred jobs), which reads as a blank screen, not a quick one.
 */
export function LoadingPlaceholder({
  children,
  immediate = false,
}: {
  children: ReactNode;
  immediate?: boolean;
}) {
  const [visible, setVisible] = useState(immediate);
  useEffect(() => {
    if (immediate) return undefined;
    const id = window.setTimeout(() => setVisible(true), 120);
    return () => window.clearTimeout(id);
  }, [immediate]);
  return visible || immediate ? children : null;
}
