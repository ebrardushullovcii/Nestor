import { useEffect, useRef, useState } from "react";

import { resolveBrowserAddress } from "@nestor/contracts";

import type { BrowserPeekRefs } from "../browser-peek-types";
import type { BrowserCommand, BrowserTab } from "../browser-peek-state";
import type { FormEvent } from "react";

export function useBrowserAddress({
  active,
  blank,
  addressRef,
  command,
}: {
  active: BrowserTab | undefined;
  blank: boolean;
  addressRef: BrowserPeekRefs["addressRef"];
  command: BrowserCommand;
}) {
  const [address, setAddress] = useState("");
  // An address sent with Enter stays in the bar, steady, until the page it
  // asked for reports its own address: the tab passes through a blank or
  // the old address first, and the bar used to blank for ~200 ms.
  const sentAddress = useRef<{ tabId: unknown; from: string } | null>(null);
  useEffect(() => {
    const next = active?.url === "about:blank" ? "" : (active?.url ?? "");
    const sent = sentAddress.current;
    // Enter on an empty browser opens a new tab, which is blank first: a
    // blank is never shown over the sent address, in that tab or the old.
    if (
      sent &&
      (next === "" || (sent.tabId === active?.id && next === sent.from))
    )
      return;
    sentAddress.current = null;
    setAddress(next);
  }, [active?.url, active?.id]);
  const isSecure = !!active?.url.startsWith("https://");
  const currentAddress = blank ? "" : (active?.url ?? "");
  const typing = address.trim() !== "" && address !== currentAddress;
  const typedResolution = typing ? resolveBrowserAddress(address) : null;
  const willSearch = typedResolution?.kind === "search";

  function submitAddress(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!address.trim()) return;
    sentAddress.current = {
      tabId: active?.id,
      from: currentAddress,
    };
    void command({ type: "navigate", url: address });
    addressRef.current?.blur();
  }
  return {
    address,
    setAddress,
    addressRef,
    currentAddress,
    isSecure,
    typing,
    willSearch,
    submitAddress,
  };
}
