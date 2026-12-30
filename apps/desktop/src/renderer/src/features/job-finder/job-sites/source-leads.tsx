import { useCallback, useState } from "react";
import { Plus } from "lucide-react";

import { Button } from "@renderer/components/ui/button";

import { SourceLeadsDialog } from "./source-leads-dialog";
export function useSourceLeadsDialog() {
  const [state, setState] = useState<"closed" | "open" | "inspecting">(
    "closed",
  );
  const close = useCallback(() => setState("closed"), []);
  return {
    open: () => setState("open"),
    dialog: state !== "closed" && (
      <SourceLeadsDialog
        active={state === "open"}
        close={close}
        inspect={() => setState("inspecting")}
      />
    ),
  };
}

export function SourceLeadsButton() {
  const leads = useSourceLeadsDialog();
  return (
    <>
      <Button
        size="sm"
        type="button"
        variant="soft"
        aria-haspopup="dialog"
        onClick={leads.open}
      >
        <Plus aria-hidden />
        Find more sites
      </Button>
      {leads.dialog}
    </>
  );
}
