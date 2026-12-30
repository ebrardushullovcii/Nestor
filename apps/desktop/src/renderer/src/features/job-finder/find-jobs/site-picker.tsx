import { Button } from "@renderer/components/ui/button";
import {
  Popover,
  type PopoverPlacement,
} from "@renderer/components/ui/popover";
import { ChevronDown } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useSitePage } from "../job-sites/use-site-page";
import { useEffectWhileKeptRouteShown } from "../shared/kept-route-visibility";
import type { SitePickerProps } from "./site-picker-contents";
import { renderSitePickerContents } from "./site-picker-contents";

export { ManageSitesLink } from "./manage-sites-link";

/**
 * Which sites a search looks at: all of them, or the ones ticked. Only the
 * sites turned on in Profile are listed, so "All" means what it says.
 */
export function SitePicker(props: SitePickerProps) {
  const navigate = useNavigate();
  const button = useRef<HTMLButtonElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const [placement, setPlacement] = useState<PopoverPlacement | null>(null);
  const [filter, setFilter] = useState("");
  const open = placement !== null;
  useEffectWhileKeptRouteShown(() => () => setPlacement(null), []);

  useEffect(() => {
    if (!open) return undefined;
    const close = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent) {
        if (event.key === "Escape") setPlacement(null);
        return;
      }
      const target = event.target as Node;
      if (
        !surface.current?.contains(target) &&
        !button.current?.contains(target)
      )
        setPlacement(null);
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", close);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", close);
    };
  }, [open]);

  const sites = useSitePage({
    text: filter,
    filter: "enabled",
    selection: props.value,
    limit: open ? 25 : 1,
  });
  const ids = new Set(
    "all" in props.value ? props.value.except : props.value.ids,
  );
  const total = sites.enabledTotal;
  const { onEnabledTotal } = props;
  useEffect(() => {
    if (!sites.loading && !sites.error) onEnabledTotal?.(total);
  }, [onEnabledTotal, sites.error, sites.loading, total]);
  // Before the first read the count is unknown. A bar about as wide as
  // "All 20 sites" holds the button's size, so the search row does not shift
  // when the number lands; its name stays "Your sites".
  const label =
    sites.loading && !sites.loaded ? (
      <>
        <span
          aria-hidden="true"
          className="skeleton block h-3 w-[4.5rem]"
          data-site-picker-placeholder
        />
        <span className="sr-only">Your sites</span>
      </>
    ) : sites.loading && total === 0 ? (
      "Your sites"
    ) : total === 0 ? (
      "No sites yet"
    ) : sites.selected === total ? (
      `All ${total} site${total === 1 ? "" : "s"}`
    ) : (
      `${sites.selected} of ${total} sites`
    );

  return (
    <>
      <Button
        aria-expanded={open}
        aria-haspopup="dialog"
        data-site-picker-trigger
        onClick={() => {
          if (open) {
            setPlacement(null);
            return;
          }
          const rect = button.current!.getBoundingClientRect();
          setPlacement({
            top: rect.bottom + 6,
            left: Math.max(8, Math.min(rect.left, window.innerWidth - 336)),
            width: 320,
            maxHeight: Math.max(240, window.innerHeight - rect.bottom - 24),
          });
        }}
        ref={button}
        size="toolbar"
        type="button"
        variant="outline"
      >
        {label}
        <ChevronDown aria-hidden="true" />
      </Button>
      <Popover
        className="grid gap-2 p-3"
        label="Sites to search"
        open={open}
        placement={placement ?? { top: 0, left: 0 }}
        ref={surface}
      >
        {renderSitePickerContents({
          navigate,
          setPlacement,
          filter,
          setFilter,
          sites,
          ids,
          total,
          props,
        })}
      </Popover>
    </>
  );
}
