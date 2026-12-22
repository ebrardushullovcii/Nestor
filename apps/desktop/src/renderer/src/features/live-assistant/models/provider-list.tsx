import { Problem } from "../shell/attempt";
import type { LiveProviderStatus } from "@nestor/contracts";
import { ExternalLink } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@renderer/components/ui/item";
import { Spinner } from "@renderer/components/ui/spinner";
import { LoadingNote } from "../shell/loading-note";
import { ProviderIcon } from "./maker-icon";
import { useProviders } from "./use-providers";

type Providers = ReturnType<typeof useProviders>;

export const PROVIDER_NOTE =
  "Add an API key to use that provider's models. The provider may charge you for what Nestor asks it. Keys are encrypted on this device and only sent to that provider.";

function statusLine(item: LiveProviderStatus) {
  const models = item.models ? ` · ${item.models} models` : "";
  if (!item.connected) return `Not connected${models}`;
  if (item.fromEnvironment) return `Key from environment${models}`;
  return `Connected · ${item.maskedKey ?? "key saved"}${models}`;
}

/** Paste a key; the provider checks it before it is saved. */
function KeyForm(props: {
  item: LiveProviderStatus;
  state: Providers;
  done: () => void;
}) {
  const [key, setKey] = useState("");
  const busy = props.state.busy === props.item.providerId;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void props.state
      .connect(props.item.providerId, key.trim())
      .then((connected) => connected && props.done());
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
    </form>
  );
}

function ProviderRow(props: { item: LiveProviderStatus; state: Providers }) {
  const { item, state } = props;
  const [adding, setAdding] = useState(false);
  const busy = state.busy === item.providerId;
  const problem =
    state.problem?.providerId === item.providerId
      ? state.problem.message
      : null;
  const removable = item.connected && !item.fromEnvironment;
  return (
    <Item role="listitem" variant="list" size="flush">
      <ItemMedia>
        <ProviderIcon providerId={item.providerId} className="size-5" />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>
          {item.label}
        </ItemTitle>
        <ItemDescription>
          {statusLine(item)}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        {removable ? (
          <Button
            type="button"
            variant="ghost"
            size="compact"
            disabled={busy}
            onClick={() => void state.disconnect(item.providerId)}
          >
            Remove
          </Button>
        ) : null}
        {!item.connected ? (
          <Button
            type="button"
            variant="outline"
            size="compact"
            aria-expanded={adding}
            onClick={() => setAdding(!adding)}
          >
            {adding ? "Cancel" : "Add key"}
          </Button>
        ) : null}
      </ItemActions>
      {adding && !item.connected ? (
        <KeyForm item={item} state={state} done={() => setAdding(false)} />
      ) : null}
      {problem ? (
        <p role="alert" className="basis-full text-xs text-destructive">
          {problem}
        </p>
      ) : null}
    </Item>
  );
}

/**
 * Every provider the app can call, one row each, as T3 Code and OpenCode list
 * them: add a key to use that provider's models, remove it to stop. Keys are
 * encrypted on this device and only ever sent to their own provider.
 */
export function ProviderList() {
  const state = useProviders();
  if (!state.providers && state.unread)
    return (
      <div className="grid justify-items-start gap-2">
        <Problem text={"Couldn’t load the providers. " + state.unread} />
        <Button size="compact" variant="outline" onClick={state.read}>
          Try again
        </Button>
      </div>
    );
  if (!state.providers)
    return (
      <LoadingNote className="text-xs text-muted-foreground">
        Loading providers…
      </LoadingNote>
    );
  return (
    <ItemGroup aria-label="AI providers">
      {state.providers.map((item) => (
        <ProviderRow key={item.providerId} item={item} state={state} />
      ))}
    </ItemGroup>
  );
}
