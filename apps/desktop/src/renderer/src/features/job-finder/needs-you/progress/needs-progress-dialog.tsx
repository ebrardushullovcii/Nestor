import { History } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Button } from "@renderer/components/ui/button";
import { Dialog, DialogGround } from "@renderer/components/ui/dialog";
import { cn } from "@renderer/lib/cn";
import { useJobFinderOverlayOwnership } from "../../shared/navigation/job-finder-overlay-ownership";

const title = "Applications continued from Needs you";

export function NeedsProgressDialog({
  available,
  children,
}: {
  available: boolean;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  useJobFinderOverlayOwnership({ active: open, modal: true, close });
  return (
    <>
      {/* Keep the header geometry fixed as reports arrive or are dismissed. */}
      <Button
        aria-label={title}
        aria-haspopup="dialog"
        aria-expanded={open}
        className={cn(!available && !open && "invisible")}
        data-needs-progress-trigger
        disabled={!available && !open}
        onClick={() => setOpen(true)}
        size="icon-sm"
        title={title}
        variant="ghost"
      >
        <History aria-hidden />
      </Button>
      <DialogGround.Provider value="dim">
        <Dialog
          open={open}
          onClose={close}
          title={title}
          size="lg"
          className="shadow-none"
        >
          {open ? children(close) : null}
        </Dialog>
      </DialogGround.Provider>
    </>
  );
}
