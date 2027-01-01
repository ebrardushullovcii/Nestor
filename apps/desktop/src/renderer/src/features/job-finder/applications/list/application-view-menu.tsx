import { Columns3, Download, ListChecks, Save } from "lucide-react";
import { useState } from "react";

import { Button } from "@renderer/components/ui/button";
import { Checkbox } from "@renderer/components/ui/checkbox";
import { Dialog, DialogGround } from "@renderer/components/ui/dialog";
import { Input } from "@renderer/components/ui/input";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import { ActionMenu, type MenuAction } from "../../shared/tools/action-menu";
import { useEffectWhileKeptRouteShown } from "../../shared/layout/kept-route-visibility";
import {
  ALL_COLUMNS,
  COLUMN_LABEL,
  type Density,
  type useApplicationsView,
} from "./application-view-preferences";

type ViewMenuProps = {
  view: ReturnType<typeof useApplicationsView>;
  setNaming: (name: string | null) => void;
  exportCsv: () => Promise<void>;
  selectApplications?: (() => void) | undefined;
};

export function ApplicationViewMenu(props: ViewMenuProps) {
  const { view, setNaming } = props;
  const [menuOpen, setMenuOpen] = useState(false);
  const [columnsOpen, setColumnsOpen] = useState(false);
  useEffectWhileKeptRouteShown(
    () => () => {
      setMenuOpen(false);
      setColumnsOpen(false);
    },
    [],
  );

  const actions: MenuAction[] = [
    {
      label: "Columns",
      icon: Columns3,
      onSelect: () => setColumnsOpen(true),
      restoreFocus: true,
    },
  ];
  if (props.selectApplications)
    actions.push({
      label: "Select",
      icon: ListChecks,
      title: "Select applications to move several at once (opens the list)",
      onSelect: props.selectApplications,
    });
  actions.push({
    label: "Save this view",
    icon: Save,
    title: "Save these filters as a view",
    onSelect: () => setNaming(""),
    data: { "data-save-view": "" },
    restoreFocus: true,
  });

  actions.push({
    label: "Export CSV",
    title: "Export CSV",
    icon: Download,
    onSelect: () => void props.exportCsv(),
    restoreFocus: true,
  });

  return (
    <>
      <div className="shrink-0">
        <ActionMenu
          actions={actions}
          data={{ "data-applications-view-actions": "" }}
          label="Application actions"
          onOpenChange={setMenuOpen}
          open={menuOpen}
          title="View options"
        />
      </div>
      <DialogGround.Provider value="dim">
        <ColumnsDialog
          open={columnsOpen}
          close={() => setColumnsOpen(false)}
          view={view}
        />
      </DialogGround.Provider>
    </>
  );
}

function ColumnsDialog({
  open,
  close,
  view,
}: {
  open: boolean;
  close: () => void;
  view: ViewMenuProps["view"];
}) {
  const { prefs, setPrefs } = view;
  return (
    <Dialog
      className="shadow-none"
      onClose={close}
      open={open}
      size="sm"
      title="Columns and row size"
    >
      <div className="grid gap-3">
        {ALL_COLUMNS.map((column) => (
          <label
            className="flex min-h-6 items-center gap-2 text-sm"
            key={column}
          >
            <Checkbox
              checked={prefs.columns.includes(column)}
              onCheckedChange={(checked) =>
                setPrefs((current) => ({
                  ...current,
                  columns: checked
                    ? ALL_COLUMNS.filter(
                        (item) =>
                          item === column || current.columns.includes(item),
                      )
                    : current.columns.filter((item) => item !== column),
                }))
              }
            />
            {COLUMN_LABEL[column]}
          </label>
        ))}
        <SegmentedControl<Density>
          label="Row size"
          onValueChange={(density) =>
            setPrefs((current) => ({ ...current, density }))
          }
          options={[
            { value: "compact", label: "Compact" },
            { value: "comfortable", label: "Roomy" },
          ]}
          value={prefs.density}
        />
      </div>
    </Dialog>
  );
}

export function SaveViewForm({
  name,
  setName,
  saveView,
  cancel,
}: {
  name: string;
  setName: (name: string) => void;
  saveView: (name: string) => Promise<void>;
  cancel: () => void;
}) {
  return (
    <form
      className="ml-auto flex min-w-0 max-w-full flex-wrap items-center justify-end gap-1"
      onSubmit={(event) => {
        event.preventDefault();
        if (name.trim()) void saveView(name.trim());
      }}
    >
      <Input
        aria-label="Name this view"
        autoFocus
        className="w-40"
        onChange={(event) => setName(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") cancel();
        }}
        placeholder="Name this view"
        size="toolbar"
        value={name}
      />
      <Button disabled={!name.trim()} size="toolbar" type="submit">
        Save
      </Button>
      <Button onClick={cancel} size="toolbar" type="button" variant="ghost">
        Cancel
      </Button>
    </form>
  );
}
