import { useEffect, useState } from "react";
import { useSitePage } from "../../job-sites/details/use-site-page";
import { useEffectWhileKeptRouteShown } from "../../shared/layout/kept-route-visibility";
import { PopoverButton } from "../../shared/tools/popover-button";
import {
  SitePickerContents,
  type SitePickerProps,
} from "./site-picker-contents";

/** Keep the count subscription alive when both options panels are closed. */
export function useSearchSitePicker(
  props: SitePickerProps & { disabled: boolean },
) {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const { disabled, onEnabledTotal, value } = props;
  const sites = useSitePage({
    text: filter,
    filter: "enabled",
    selection: value,
    limit: open && !disabled ? 25 : 1,
  });
  const { enabledTotal: total, selected, loading, loaded, error } = sites;
  useEffectWhileKeptRouteShown(() => () => setOpen(false), []);
  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);
  useEffect(() => {
    if (!loading && !error) onEnabledTotal?.(total);
  }, [error, loading, onEnabledTotal, total]);
  const label =
    loading && total === 0
      ? "Your sites"
      : total === 0
        ? "No sites yet"
        : selected === total
          ? `${total} site${total === 1 ? "" : "s"}`
          : `${selected} of ${total} sites`;
  return {
    label,
    all: total > 0 && selected === total,
    pending: loading && !loaded,
    setOpen,
    sites,
    filter,
    setFilter,
    props,
  };
}

export function SitePicker({
  picker,
}: {
  picker: ReturnType<typeof useSearchSitePicker>;
}) {
  const { sites, props } = picker;
  const label = picker.all ? `All ${picker.label}` : picker.label;
  const ids = new Set(
    "all" in props.value ? props.value.except : props.value.ids,
  );
  return (
    <PopoverButton
      className="w-full border border-(--field-border) bg-(--field) [&>span]:w-full [&>span]:justify-between"
      data={{ "data-site-picker-choice": "" }}
      disabled={props.disabled}
      label="Sites to search"
      height={400}
      onOpenChange={picker.setOpen}
      panel={(close) => (
        <SitePickerContents
          close={close}
          filter={picker.filter}
          setFilter={picker.setFilter}
          sites={sites}
          ids={ids}
          total={sites.enabledTotal}
          props={props}
        />
      )}
      title={label}
    >
      <span className="truncate">{label}</span>
    </PopoverButton>
  );
}
