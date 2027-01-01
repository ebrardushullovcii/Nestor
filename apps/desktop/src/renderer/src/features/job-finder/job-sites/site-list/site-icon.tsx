import { siteIconOrigin } from "@nestor/contracts";
import { Globe2 } from "lucide-react";
import { useEffect, useSyncExternalStore } from "react";

import { cn } from "@renderer/lib/cn";

import { createSiteIconStore } from "./site-icon-store";

const icons = createSiteIconStore(() =>
  typeof window === "undefined" ? undefined : window.nestor?.browser?.siteIcons,
);

/** The cached icon of the site at this address, as a data URL, or null. */
function useSiteIcon(url: string | null | undefined): string | null {
  const origin = url ? siteIconOrigin(url) : null;
  const icon = useSyncExternalStore(icons.subscribe, () =>
    origin ? icons.get(origin) : null,
  );
  useEffect(() => {
    if (!origin) return;
    icons.ask(origin);
  }, [origin]);
  return icon;
}

/**
 * A site's own icon, or today's neutral globe when there is none yet. Always
 * the same box, so an icon arriving moves nothing. Decorative: the site's
 * name is always written beside it.
 */
export function SiteIcon(props: {
  url: string | null | undefined;
  className?: string;
}) {
  const icon = useSiteIcon(props.url);
  const box = cn("size-3.5 shrink-0", props.className);
  return icon ? (
    <img
      alt=""
      aria-hidden="true"
      className={cn(box, "rounded-(--radius-small) object-contain")}
      data-site-icon=""
      draggable={false}
      src={icon}
    />
  ) : (
    <Globe2
      aria-hidden="true"
      className={cn(box, "text-foreground-muted")}
      data-site-icon="none"
    />
  );
}
