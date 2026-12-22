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
