import { Problem } from "../shell/attempt";
import type { LiveProviderStatus } from "@nestor/contracts";
import { ExternalLink } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Button } from "@renderer/components/ui/button";
import { Disclosure } from "@renderer/components/ui/disclosure";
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

export const PROVIDER_QUESTION = "Which AI do you have a key for?";
export const PROVIDER_NOTE =
  "One is enough. The company may charge you for what Nestor asks it. Keys are encrypted on this device and only sent to that company.";

/** The companies most people know, first; the rest are one click away. */
const KNOWN = ["openai", "anthropic", "google"];

function statusLine(item: LiveProviderStatus, inUse: boolean) {
  const models = item.models ? ` · ${item.models} models` : "";
  if (!item.connected) return `Not connected${models}`;
  if (item.fromEnvironment)
    return `${inUse ? "In use · key" : "Key"} from environment${models}`;
  return `${inUse ? "In use" : "Connected"} · ${item.maskedKey ?? "key saved"}${models}`;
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

/** Choosing the company, and putting in, replacing or removing its key. */
function KeyActions(props: {
  item: LiveProviderStatus;
  state: Providers;
  adding: boolean;
  setAdding: (adding: boolean) => void;
}) {
  const { item, state, adding } = props;
  const busy = state.busy === item.providerId;
  return (
    <>
      {item.connected && item.providerId !== state.inUse ? (
        <Button
          type="button"
          variant="outline"
          size="compact"
          disabled={busy}
          onClick={() => void state.connect(item.providerId)}
        >
          Use for answers
        </Button>
      ) : null}
      {item.fromEnvironment ? null : (
        <Button
          type="button"
          variant={item.connected ? "ghost" : "outline"}
          size="compact"
          disabled={busy}
          aria-expanded={adding}
          onClick={() => props.setAdding(!adding)}
        >
          {adding ? "Cancel" : item.connected ? "Replace" : "Add key"}
        </Button>
      )}
      {item.connected && !item.fromEnvironment ? (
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
    </>
  );
}

function ProviderRow(props: { item: LiveProviderStatus; state: Providers }) {
  const { item, state } = props;
  const [adding, setAdding] = useState(false);
  const problem =
    state.problem?.providerId === item.providerId
      ? state.problem.message
      : null;
  return (
    <Item role="listitem" variant="list" size="flush">
      <ItemMedia>
        <ProviderIcon providerId={item.providerId} className="size-5" />
      </ItemMedia>
      {/* In the popup the buttons go below before they squeeze the name. */}
      <ItemContent className="min-w-32">
        <ItemTitle>{item.label}</ItemTitle>
        <ItemDescription>
          {statusLine(item, item.providerId === state.inUse)}
        </ItemDescription>
      </ItemContent>
      <ItemActions className="ms-auto">
        <KeyActions
          item={item}
          state={state}
          adding={adding}
          setAdding={setAdding}
        />
      </ItemActions>
      {adding ? (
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
 * Every provider the app can call, one row each: add a key to use that
 * provider's models, remove it to stop. Keys are encrypted on this device and
 * only ever sent to their own provider.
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
  const { providers } = state;
  const rows = (items: readonly LiveProviderStatus[]) =>
    items.map((item) => (
      <ProviderRow key={item.providerId} item={item} state={state} />
    ));
  const others = providers.filter((item) => !KNOWN.includes(item.providerId));
  return (
    <div className="grid gap-2">
      <ItemGroup aria-label="AI providers">
        {rows(
          KNOWN.flatMap((id) =>
            providers.filter((item) => item.providerId === id),
          ),
        )}
      </ItemGroup>
      <Disclosure
        summary="Other companies"
        // Its arrow and name stand under the companies' logos and names.
        summaryClassName="gap-3.5 pr-2 pl-px"
        defaultOpen={others.some((item) => item.connected)}
      >
        <ItemGroup aria-label="Other AI providers">{rows(others)}</ItemGroup>
      </Disclosure>
    </div>
  );
}
