import type { JobSearchSettings } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import {
  SegmentedControl,
  type SegmentedControlOption,
} from "@renderer/components/ui/segmented-control";
import { SlidersHorizontal } from "lucide-react";
import { FilterGroup } from "../../lists";
import { PopoverButton } from "../../shared/tools/popover-button";
import { ManageSitesLink } from "./manage-sites-link";
import type { SearchPanelProps, useSearchChoices } from "./search-choices";
import { SitePicker, useSearchSitePicker } from "./site-picker";

const DEPTH = [
  {
    value: "quick",
    label: "Quick",
    title:
      "Reads the newest listings first. Use Continue reading to check the rest later.",
  },
  {
    value: "thorough",
    label: "Thorough",
    title: "Reads all available listings on each site. This can take longer.",
  },
] as const satisfies readonly SegmentedControlOption<
  JobSearchSettings["depth"]
>[];

const POSTED = [
  {
    value: "week",
    label: "Past week",
    title:
      "Search the past 7 days on dated boards. Employer feeds can still include older active openings.",
  },
  {
    value: "month",
    label: "Past month",
    title:
      "Search the past 30 days on dated boards. Employer feeds can still include older active openings.",
  },
  {
    value: "any",
    label: "Any time",
    title: "Search without a posting date preference.",
  },
] as const satisfies readonly SegmentedControlOption<
  JobSearchSettings["postedWithin"]
>[];

export function SearchOptions(props: {
  choices: ReturnType<typeof useSearchChoices>;
  onSiteTotal: SearchPanelProps["onSiteTotal"];
  onFindMoreSites: (() => void) | undefined;
}) {
  const { choices, onSiteTotal, onFindMoreSites } = props;
  const { running, set, setSites, settings } = choices;
  const picker = useSearchSitePicker({
    disabled: running,
    onChange: setSites,
    value: settings.sites,
    ...(onSiteTotal ? { onEnabledTotal: onSiteTotal } : {}),
  });
  const depth = DEPTH.find((choice) => choice.value === settings.depth);
  const posted = POSTED.find(
    (choice) => choice.value === settings.postedWithin,
  );
  const details = `${depth?.label} · ${posted?.label}`;
  const label = `${picker.label} · ${details}`;
  return (
    <PopoverButton
      key={String(running)}
      className="w-80 min-w-0 max-w-1/2 [&>span]:min-w-0 [&>span]:w-full [&>span]:justify-start [&_svg:last-child]:ml-auto"
      data={{ "data-site-picker-trigger": "" }}
      disabled={running}
      align="end"
      height={320}
      width={372}
      label="Search options"
      onOpenChange={(open) => {
        if (!open) picker.setOpen(false);
      }}
      title={label}
      panel={(close) => (
        <fieldset className="grid min-w-0 gap-4" disabled={running}>
          <FilterGroup label="Where to look">
            <SitePicker picker={picker} />
            <div className="flex flex-wrap items-center gap-x-4">
              <ManageSitesLink onClick={close} />
              {onFindMoreSites ? (
                <Button
                  aria-haspopup="dialog"
                  className="px-0"
                  onClick={() => {
                    close();
                    onFindMoreSites();
                  }}
                  size="toolbar"
                  type="button"
                  variant="link"
                >
                  Find more sites
                </Button>
              ) : null}
            </div>
          </FilterGroup>
          <FilterGroup label="How deep">
            <SegmentedControl
              className="w-full [&>button]:flex-1"
              label="How to search"
              onValueChange={(value) => set("depth", value)}
              options={DEPTH}
              value={settings.depth}
            />
            <p className="text-(length:--text-small) text-foreground-muted">
              {depth?.title}
            </p>
          </FilterGroup>
          <FilterGroup label="Posted">
            <SegmentedControl
              className="w-full [&>button]:flex-1"
              label="What to keep by posting date"
              onValueChange={(value) => set("postedWithin", value)}
              options={POSTED}
              value={settings.postedWithin}
            />
          </FilterGroup>
        </fieldset>
      )}
    >
      <SlidersHorizontal aria-hidden="true" />
      {picker.pending ? (
        <>
          <span
            aria-hidden="true"
            className="skeleton block h-3 w-[4.5rem] shrink"
            data-site-picker-placeholder
          />
          <span className="sr-only">Your sites</span>
          <span className="truncate">· {details}</span>
        </>
      ) : (
        <span className="truncate">{label}</span>
      )}
    </PopoverButton>
  );
}
