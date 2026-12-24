import type { LiveProviderStatus } from "@nestor/contracts";
import { ExternalLink } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { Spinner } from "@renderer/components/ui/spinner";
import type { useProviders } from "./use-providers";

/** Paste a key; the provider checks it before it is saved. A saved one can be removed. */
export function KeyForm(props: {
  item: LiveProviderStatus;
  state: ReturnType<typeof useProviders>;
  done: (connected: boolean) => void;
}) {
  const [key, setKey] = useState("");
  const busy = props.state.busy === props.item.providerId;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void props.state
      .connect(props.item.providerId, key.trim())
      .then((connected) => connected && props.done(true));
  };
  return (
    <form
      onSubmit={submit}
      className="flex basis-full flex-wrap items-center gap-2"
    >
      <Input
        autoFocus
        type="password"
        autoComplete="off"
        aria-label={`${props.item.label} API key`}
        placeholder="Paste API key"
        value={key}
        onChange={(event) => setKey(event.target.value)}
        className="min-w-0 flex-1 basis-48"
      />
      <Button type="submit" size="field" disabled={!key.trim() || busy}>
        {busy ? (
          <>
            <Spinner aria-hidden />
            Checking…
          </>
        ) : (
          "Connect"
        )}
      </Button>
      <Button
        type="button"
        variant="link"
        size="compact"
        className="px-0"
        onClick={() => props.state.openKeyPage(props.item.providerId)}
      >
        Get a key
        <ExternalLink aria-hidden />
      </Button>
      {/* Only here: after Connect the row's own buttons stand where that was. */}
      {props.item.connected ? (
        <Button
          type="button"
          variant="ghost"
          size="compact"
          className="ml-auto"
          disabled={busy}
          onClick={() =>
            void props.state
              .disconnect(props.item.providerId)
              .then((removed) => removed && props.done(false))
          }
        >
          Remove key
        </Button>
      ) : null}
    </form>
  );
}
