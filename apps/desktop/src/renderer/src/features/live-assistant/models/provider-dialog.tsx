import { useEffect, useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { Dialog } from "@renderer/components/ui/dialog";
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
  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener(OPEN, show);
    return () => window.removeEventListener(OPEN, show);
  }, []);
  return (
    <Dialog
      open={open}
      onClose={() => setOpen(false)}
      title={PROVIDER_QUESTION}
      description={PROVIDER_NOTE}
      size="md"
      // In a small popup the companies run on below its edge, where a shadow says so.
      className="grid-rows-[auto_minmax(0,1fr)] overflow-hidden pb-0 [--scroll-edge-inset:1.25rem] *:data-[slot=dialog-body]:-mx-5 *:data-[slot=dialog-body]:scroll-edge-shadow *:data-[slot=dialog-body]:pr-3 *:data-[slot=dialog-body]:pl-5 *:data-[slot=dialog-body]:pb-5"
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
