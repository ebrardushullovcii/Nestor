import { Columns3, Save } from "lucide-react";
import { useRef, useState } from "react";

import { Button } from "@renderer/components/ui/button";
import { Checkbox } from "@renderer/components/ui/checkbox";
import { Dialog, DialogGround } from "@renderer/components/ui/dialog";
import { Input } from "@renderer/components/ui/input";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import { ActionMenu, type MenuAction } from "../shared/action-menu";
import { useEffectWhileKeptRouteShown } from "../shared/kept-route-visibility";
import {
  ALL_COLUMNS,
  COLUMN_LABEL,
  type Density,
  type useApplicationsView,
} from "./application-view-preferences";

type ViewMenuProps = {
  view: ReturnType<typeof useApplicationsView>;
  naming: string | null;
  setNaming: (name: string | null) => void;
  saveView: (name: string) => Promise<void>;
};

export function ApplicationViewMenu(props: ViewMenuProps) {
  const { view, naming, setNaming } = props;
  const [menuOpen, setMenuOpen] = useState(false);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  useEffectWhileKeptRouteShown(
    () => () => {
      setMenuOpen(false);
      setColumnsOpen(false);
    },
    [],
  );

  const actions: MenuAction[] = [];
  if (view.prefs.layout === "list") {
    actions.push({
      label: "Columns",
      icon: Columns3,
      onSelect: () => setColumnsOpen(true),
      restoreFocus: true,
    });
  }
  actions.push({
    label: "Save view",
    icon: Save,
    title: "Save these filters as a view",
    onSelect: () => setNaming(""),
    data: { "data-save-view": "" },
    restoreFocus: true,
  });

  return (
    <>
      <div className="shrink-0" ref={menu}>
        <ActionMenu
          actions={actions}
          label="View options"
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
      {naming !== null ? (
        <SaveViewForm
          name={naming}
          setName={setNaming}
          saveView={props.saveView}
          cancel={() => {
            setNaming(null);
            menu.current?.querySelector("button")?.focus();
          }}
        />
      ) : null}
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
      title="Columns and density"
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
          label="Density"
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

function SaveViewForm({
  name,
  setName,
  saveView,
  cancel,
}: {
  name: string;
  setName: (name: string) => void;
  saveView: ViewMenuProps["saveView"];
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
