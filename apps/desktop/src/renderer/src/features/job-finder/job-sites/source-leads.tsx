import { useCallback, useState } from "react";
import { Plus } from "lucide-react";

import { Button } from "@renderer/components/ui/button";

import { SourceLeadsDialog } from "./source-leads-dialog";
export function SourceLeadsButton() {
  const [state, setState] = useState<"closed" | "open" | "inspecting">(
    "closed",
  );
  const close = useCallback(() => setState("closed"), []);
  return (
    <>
      <Button
        size="sm"
        type="button"
        variant="outline"
        aria-haspopup="dialog"
        onClick={() => setState("open")}
      >
        <Plus aria-hidden />
        Find more sites
      </Button>
      {state !== "closed" && (
        <SourceLeadsDialog
          active={state === "open"}
          close={close}
          inspect={() => setState("inspecting")}
        />
      )}
    </>
  );
}
