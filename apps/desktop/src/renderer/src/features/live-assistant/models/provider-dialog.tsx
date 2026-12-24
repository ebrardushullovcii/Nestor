import { useEffect, useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { Dialog } from "@renderer/components/ui/dialog";
import { cn } from "@renderer/lib/cn";
import { pressed } from "../shell/pressed";
import { useLiveValue } from "../state/live-store";
import {
  PROVIDER_NOTE,
  PROVIDER_QUESTION,
  ProviderList,
} from "./provider-list";

const OPEN = "open-key-window";

/** Opens this window's key window from anywhere in it. */
export const openKeyWindow = () => window.dispatchEvent(new Event(OPEN));

/**
 * Add or remove provider keys without leaving the call. Each window has one,
 * beside everything that opens it, so nothing that changes can close it.
 */
export function ProviderDialog() {
  const [open, setOpen] = useState(false);
  const ready = useLiveValue((view) => view.status.answer.ready);
  const close = () => setOpen(false);
  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener(OPEN, show);
    return () => window.removeEventListener(OPEN, show);
  }, []);
  return (
    <Dialog
      open={open}
      onClose={close}
      title={PROVIDER_QUESTION}
      description={PROVIDER_NOTE}
      size="md"
      // With a key saved there is nothing left to do here.
      footer={
        ready ? (
          // It can come to where Connect was.
          <Button size="sm" variant="outline" onClick={pressed(close)}>
            Done
          </Button>
        ) : null
      }
      // In a small popup the companies run on below the list's edge, where a shadow says so.
      className={cn(
        "overflow-hidden *:data-[slot=dialog-body]:-mx-5 *:data-[slot=dialog-body]:scroll-edge-shadow *:data-[slot=dialog-body]:pr-3 *:data-[slot=dialog-body]:pl-5",
        ready
          ? // The smallest popup gives the note's room to the list: they have a key.
            "[--scroll-edge-inset:0rem] [@media(max-height:460px)]:[&>:first-child_p]:hidden"
          : "grid-rows-[auto_minmax(0,1fr)] pb-0 [--scroll-edge-inset:1.25rem] *:data-[slot=dialog-body]:pb-5",
      )}
    >
      <ProviderList />
    </Dialog>
  );
}

/** A link to the provider keys. */
export function AddKey({ children }: { children: string }) {
  return (
    <Button
      type="button"
      variant="link"
      size="xs"
      className="justify-self-start px-0"
      onClick={openKeyWindow}
    >
      {children}
    </Button>
  );
}
