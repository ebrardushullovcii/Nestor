import { useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { Dialog } from "@renderer/components/ui/dialog";
import { PROVIDER_NOTE, ProviderList } from "./provider-list";

/** Add or remove provider keys without leaving the call. */
export function ProviderDialog(props: { open: boolean; onClose: () => void }) {
  return (
    <Dialog
      open={props.open}
      onClose={props.onClose}
      title="AI providers"
      description={PROVIDER_NOTE}
      size="md"
    >
      <ProviderList />
    </Dialog>
  );
}

/** A link to the provider keys. */
export function AddKey({ children }: { children: string }) {
  const [open, show] = useState(false);
  return (
    <>
      <Button
        type="button"
        variant="link"
        size="xs"
        className="justify-self-start px-0"
        onClick={() => show(true)}
      >
        {children}
      </Button>
      <ProviderDialog open={open} onClose={() => show(false)} />
    </>
  );
}
