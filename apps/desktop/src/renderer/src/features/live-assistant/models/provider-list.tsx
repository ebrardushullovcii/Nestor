import { Problem } from "../shell/attempt";
import type { LiveProviderStatus } from "@nestor/contracts";
import { Check } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { Disclosure } from "@renderer/components/ui/disclosure";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@renderer/components/ui/item";
import { keyRefused } from "../conversation/turn-failure";
import { useLiveValue } from "../state/live-store";
import { LoadingNote } from "../shell/loading-note";
import { pressed } from "../shell/pressed";
import { KeyForm } from "./key-form";
import { ProviderIcon } from "./maker-icon";
import { useProviders } from "./use-providers";

type Providers = ReturnType<typeof useProviders>;

export const PROVIDER_QUESTION = "Which AI do you have a key for?";
export const PROVIDER_NOTE =
  "One is enough. The company may charge you for what Nestor asks it. Keys are encrypted on this device and only sent to that company.";

/** The companies most people know, first; the rest are one click away. */
const KNOWN = ["openai", "anthropic", "google"];

function statusLine(
  item: LiveProviderStatus,
  { inUse, refused }: { inUse: boolean; refused: boolean },
) {
  if (!item.connected) return "Not connected";
  if (refused) return "Refused · " + (item.maskedKey ?? "key from environment");
  if (item.fromEnvironment)
    return `${inUse ? "In use · key" : "Key"} from environment`;
  return `${inUse ? "In use" : "Connected"} · ${item.maskedKey ?? "key saved"}`;
}

/** Choosing the company, and opening its key. */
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
          // It can come to where Connect was.
          onClick={pressed(() => void state.connect(item.providerId))}
        >
          Use for answers
        </Button>
      ) : null}
      {item.fromEnvironment ? null : (
        <Button
          type="button"
          variant="outline"
          size="compact"
          disabled={busy}
          aria-expanded={adding}
          // The next company's can come to where Connect was.
          onClick={pressed(() => props.setAdding(!adding))}
        >
          {adding ? "Cancel" : item.connected ? "Change key" : "Add key"}
        </Button>
      )}
    </>
  );
}

function ProviderRow(props: { item: LiveProviderStatus; state: Providers }) {
  const { item, state } = props;
  const [adding, setAdding] = useState(false);
  const inUse = item.providerId === state.inUse;
  const refused = !!useLiveValue(keyRefused(item.label));
  const row = useRef<HTMLDivElement>(null);
  // Without its form the row is shorter, and what it says now would be out of a small popup's view.
  useEffect(() => {
    if (adding) return () => row.current?.scrollIntoView({ block: "nearest" });
  }, [adding]);
  const problem =
    state.problem?.providerId === item.providerId
      ? state.problem.message
      : null;
  return (
    <Item ref={row} role="listitem" variant="list" size="flush">
      <ItemMedia>
        <ProviderIcon providerId={item.providerId} className="size-5" />
      </ItemMedia>
      {/* In the popup the buttons go below before they squeeze the name. */}
      <ItemContent className="min-w-32">
        <ItemTitle>{item.label}</ItemTitle>
        <ItemDescription role="status" className="line-clamp-none">
          {item.connected && !refused ? (
            <Check
              aria-hidden
              className="mr-1 inline size-3.5 align-text-bottom text-positive"
            />
          ) : null}
          {statusLine(item, { inUse, refused })}
        </ItemDescription>
      </ItemContent>
      <ItemActions className="ms-auto flex-wrap justify-end">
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
        <Problem text={"Couldn’t load the companies. " + state.unread} />
        <Button size="compact" variant="outline" onClick={state.read}>
          Try again
        </Button>
      </div>
    );
  if (!state.providers)
    return (
      <LoadingNote className="text-xs text-muted-foreground">
        Loading companies…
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
