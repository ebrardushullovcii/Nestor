import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ApplyExecutionResultSchema,
  CompanionStatusSchema,
  DEFAULT_EXTERNAL_BROWSER_PREFERENCE,
  NESTOR_COMPANION_PORT_RANGE,
  type CompanionBuildInfo,
  type ExternalBrowserPreference,
} from "@nestor/contracts";
import { createCompanionBrowserRuntime } from "@nestor/browser-runtime";
import {
  createHandshake,
  type HandshakeCredential,
} from "../../../../../browser-extension/src/shared/handshake";
import { normalizePairingCode } from "../../../../../browser-extension/src/shared/pairing";
import {
  decodeFrame,
  relaySocketUrl,
  relayVersionUrl,
} from "../../../../../browser-extension/src/shared/protocol";
import type {
  LaunchBrowserProfileOptions,
  ProfileDescriptor,
} from "./companion-profiles";
import { readCompanionBuildInfoFromCandidates } from "./companion-build-info";
import { CompanionRelay } from "./companion-relay";
import { CompanionStore } from "./companion-store";
import { createCompanionTransport } from "./companion-transport-adapter";

let relay: CompanionRelay;
let port: number;
let pref = { ...DEFAULT_EXTERNAL_BROWSER_PREFERENCE };

const createRelay = () =>
  new CompanionRelay({
    store: new CompanionStore(),
    preference: () => pref,
    savePreference: (next) => {
      pref = next;
    },
  });
beforeEach(async () => {
  pref = { ...DEFAULT_EXTERNAL_BROWSER_PREFERENCE };
  relay = await createRelay().start();
  port = relay.status().relayPort!;
});
afterEach(async () => {
  await relay.close();
});

async function open() {
  const socket = new WebSocket(relaySocketUrl(port), {
    origin: "chrome-extension://" + "a".repeat(32),
  });
  await once(socket, "open");
  return socket;
}
function receive(socket: WebSocket) {
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    socket.once("message", (data) => {
      const message = decodeFrame(
        Buffer.isBuffer(data) ? data.toString() : undefined,
      );
      if (!message) reject(new Error("Expected a JSON frame."));
      else resolve(message);
    });
  });
}
async function exchange(socket: WebSocket, frame: string) {
  const answer = receive(socket);
  socket.send(frame);
  return answer;
}
async function connect(
  credential: HandshakeCredential,
  profileLabel = "Personal",
) {
  const client = createHandshake({
    port,
    credential,
    identity: { browserName: "Helium", browserFamily: "helium", profileLabel },
    extensionVersion: "0.1.0",
  });
  const socket = await open();
  const step = await client.receive(
    await exchange(socket, await client.start()),
  );
  if (step.kind !== "send")
    throw new Error("Expected challenge, got " + step.kind);
  const ready = await client.receive(await exchange(socket, step.frame));
  if (ready.kind !== "ready")
    throw new Error("Expected ready, got " + ready.kind);
  return { socket, browserId: ready.browserId, token: ready.token };
}
async function pair(label = "Personal") {
  const { pairing } = await relay.startPairing();
  return connect(
    { kind: "pair", code: normalizePairingCode(pairing!.code)! },
    label,
  );
}
async function close(socket: WebSocket) {
  const closed = once(socket, "close");
  socket.close();
  await closed;
}

describe("Companion relay with the extension's WebCrypto client", () => {
  it("uses dedicated ports, requiring the probe header and reporting install state", async () => {
    const second = await createRelay().start();
    try {
      expect(NESTOR_COMPANION_PORT_RANGE).toContain(port);
      expect(NESTOR_COMPANION_PORT_RANGE).toContain(second.status().relayPort);
      expect(second.status().relayPort).not.toBe(port);
      const url = relayVersionUrl(port);
      expect((await fetch(url)).status).toBe(404);
      const probe = async () =>
        (
          await fetch(url, { headers: { "x-nestor-install": "probe" } })
        ).json() as Promise<unknown>;
      expect(await probe()).toEqual({
        name: "nestor-companion",
        version: "0.1.0",
        protocolVersion: 1,
        installWaiting: false,
      });
      await relay.startPairing();
      expect(await probe()).toMatchObject({ installWaiting: true });
      relay.cancelPairing();
      expect(await probe()).toMatchObject({ installWaiting: false });
    } finally {
      await second.close();
    }
  });
  it("pairs once, persists the first pin, reconnects by token and rejects a revoked token", async () => {
    const changed =
      vi.fn<(status: ReturnType<CompanionRelay["status"]>) => void>();
    const off = relay.onStatusChanged(changed);
    const { socket, browserId, token } = await pair();
    expect(pref).toMatchObject({
      mode: "auto_switch_on_issue",
      pinnedBrowserId: browserId,
      preferredFamily: "helium",
      preferredProfileLabel: "Personal",
    });
    expect(CompanionStatusSchema.parse(relay.status())).toMatchObject({
      pairing: null,
      pinnedBrowserOnline: true,
    });
    expect(JSON.stringify(relay.status())).not.toContain(token);
    expect(changed).toHaveBeenCalledWith(
      expect.objectContaining({ pinnedBrowserOnline: true }),
    );
    const finished = changed.mock.calls.find(([status]) => !status.pairing);
    expect(finished?.[0]).toMatchObject({
      pinnedBrowserId: browserId,
      pinnedBrowserOnline: true,
      pairedBrowsers: [{ id: browserId }],
    });
    off();
    await close(socket);
    await vi.waitFor(() =>
      expect(relay.getPinnedState().connected).toBe(false),
    );
    const reconnected = await connect({ kind: "token", browserId, token });
    expect(relay.status().pairedBrowsers).toHaveLength(1);
    const closed = once(reconnected.socket, "close");
    relay.unpairBrowser(browserId);
    await closed;
    expect(relay.status().pinnedBrowserId).toBeNull();
    const unpaired = await open();
    expect(
      await exchange(
        unpaired,
        JSON.stringify({
          type: "hello",
          protocolVersion: 1,
          extensionVersion: "1",
          browserName: "Helium",
          auth: { mode: "token", extensionNonce: "a".repeat(43), browserId },
        }),
      ),
    ).toMatchObject({ type: "error", code: "unpaired" });
  });
  it("voids the code after five failed proofs including clients that abandon a wrong code", async () => {
    const { pairing } = await relay.startPairing();
    const wrong =
      normalizePairingCode(pairing!.code) === "00000000"
        ? "11111111"
        : "00000000";
    for (let attempt = 1; attempt <= 5; attempt++) {
      const client = createHandshake({
        port,
        credential: { kind: "pair", code: wrong },
        identity: { browserName: "Helium" },
        extensionVersion: "1",
      });
      const socket = await open();
      const step = await client.receive(
        await exchange(socket, await client.start()),
      );
      expect(step.kind).toBe("refuse");
      if (attempt === 1) await close(socket);
      else
        expect(
          await exchange(
            socket,
            JSON.stringify({
              type: "auth",
              mode: "pair",
              extensionProof: "x".repeat(43),
            }),
          ),
        ).toMatchObject({
          type: "error",
          code: attempt === 5 ? "rate_limited" : "invalid_code",
        });
      expect(!!relay.status().pairing).toBe(attempt < 5);
    }
    expect(relay.status().pairedBrowsers).toEqual([]);
    expect((await pair()).browserId).toBeTruthy();
  });
  it("invalidates outstanding challenges on cancellation", async () => {
    const { pairing } = await relay.startPairing();
    const client = createHandshake({
      port,
      credential: { kind: "pair", code: normalizePairingCode(pairing!.code)! },
      identity: { browserName: "Helium" },
      extensionVersion: "1",
    });
    const socket = await open();
    const step = await client.receive(
      await exchange(socket, await client.start()),
    );
    if (step.kind !== "send") throw new Error("Missing proof.");
    relay.cancelPairing();
    expect(await exchange(socket, step.frame)).toMatchObject({
      type: "error",
      code: "invalid_code",
    });
    expect(relay.status().pairedBrowsers).toHaveLength(0);
  });
  it("refuses Nordry while the pinned Personal browser is offline, and refuses an empty pin", async () => {
    const personal = await pair();
    const nordry = await pair("Nordry");
    expect(
      relay.status().pairedBrowsers.filter((browser) => browser.connected),
    ).toHaveLength(2);
    expect(pref.pinnedBrowserId).toBe(personal.browserId);
    await close(personal.socket);
    await vi.waitFor(() =>
      expect(relay.getPinnedState()).toMatchObject({
        profileLabel: "Personal",
        connected: false,
      }),
    );
    expect((await relay.testConnection()).ok).toBe(false);
    const transport = createCompanionTransport(relay, "unused");
    for (const browserId of [personal.browserId, nordry.browserId])
      await expect(transport.createTab({ browserId })).rejects.toThrow(
        /pinned browser/,
      );
    relay.pinBrowser(null);
    await expect(
      transport.createTab({ browserId: nordry.browserId }),
    ).rejects.toThrow(/pinned browser/);
    relay.pinBrowser(nordry.browserId);
    const ping = receive(nordry.socket);
    const result = relay.testConnection();
    const request = await ping;
    expect(request.method).toBe("ping");
    nordry.socket.send(
      JSON.stringify({
        type: "rpc_result",
        id: request.id,
        result: { ok: true },
      }),
    );
    const pingResult = await result;
    expect(pingResult.ok).toBe(true);
    expect(pingResult.latencyMs).toBeGreaterThanOrEqual(0);
  });
  it("reuses a manual handoff in the selected profile without a debugger, then reopens a closed tab", async () => {
    const url = "https://jobs.example.test/open";
    expect(await relay.openPersonalHandoff(7, url)).toBe(false);
    const { socket } = await pair();
    const commands: unknown[] = [];
    let tabId = 40;
    socket.on("message", (raw) => {
      const rpc = decodeFrame(Buffer.isBuffer(raw) ? raw.toString() : undefined)!;
      commands.push([rpc.method, rpc.params]);
      const result =
        rpc.method === "tabs.create" ? { tabId: ++tabId, windowId: 1 } : {};
      socket.send(JSON.stringify({ type: "rpc_result", id: rpc.id, result }));
    });
    const openPage = () => relay.openPersonalHandoff(7, url);
    expect(await Promise.all([openPage(), openPage()])).toEqual([true, true]);
    expect(commands).toEqual([
      [
        "tabs.create",
        {
          url,
          keepOpen: true,
          muted: false,
          personalHandoff: true,
          group: false,
          separateWindow: false,
        },
      ],
      ["tabs.focus", { tabId: 41 }],
      ["tabs.focus", { tabId: 41 }],
    ]);
    socket.send(
      JSON.stringify({
        type: "event",
        event: "tab.closed",
        params: { tabId: 41 },
      }),
    );
    await vi.waitFor(() =>
      expect(relay.status().pairedBrowsers[0]?.activeTabCount).toBe(0),
    );
    expect(await openPage()).toBe(true);
    expect(commands.at(-1)).toEqual(["tabs.focus", { tabId: 42 }]);
    pref = { ...pref, mode: "built_in_only" };
    expect(await openPage()).toBe(false);
    await close(socket);
  });
  it("asks the extension to reconcile only the timed-out background create, never a personal handoff", async () => {
    const { socket, browserId } = await pair();
    const commands: {method: string; params: unknown}[] = [];
    socket.on("message", (raw) => {
      const command = decodeFrame(Buffer.isBuffer(raw) ? raw.toString() : undefined)!;
      commands.push({method: String(command.method), params: command.params});
      if (command.method === "tabs.create") return;
      socket.send(JSON.stringify({type:"rpc_result", id: command.id, result:{removed:true}}));
    });
    for (const group of [false,true]) {
      const next = receive(socket);
      const timeout = expect(relay.rpc(browserId, "tabs.create", {group, url:"https://private.test"}, 50))
        .rejects.toThrow(/tabs.create \(request \d+, 50 ms\)\.$/u);
      const rpc = await next;
      await timeout;
      socket.send(JSON.stringify({type:"rpc_result", id:rpc.id, result:{tabId:group ? 72 : 71,guardedDiscard:true}}));
    }
    await vi.waitFor(() => expect(commands.filter((c) => c.method === "tabs.remove"))
      .toEqual([{method:"tabs.remove", params:{tabId:72,ifUnclaimed:true}}]));
    await close(socket);
  });
  it("identifies a timed out tab command without retaining page data", async () => {
    const { socket, browserId } = await pair();
    const failed = relay.rpc(browserId, "debugger.sendCommand", {
      tabId: 42,
      method: "Runtime.callFunctionOn",
      params: { functionDeclaration: "private page data" },
    }, 50);
    await expect(failed).rejects.toMatchObject({
      name: "CompanionRpcTimeout",
      message: expect.stringMatching(/^The paired browser did not respond\. Runtime\.callFunctionOn \(request \d+, tab 42, 50 ms\)\.$/u) as unknown,
    });
    await close(socket);
  });
  it("correlates out-of-order results, filters events by tab, times out and rejects pending work on disconnect", async () => {
    const { socket, browserId } = await pair();
    const transport = createCompanionTransport(relay, "unused");
    const rpc = receive(socket);
    const created = transport.createTab({ browserId, group: "Nestor" });
    const first = await rpc;
    expect(first).toMatchObject({
      type: "rpc",
      method: "tabs.create",
      params: { group: "Nestor" },
    });
    const cdp = receive(socket);
    const evaluated = transport.sendCdp(
      browserId,
      7,
      "Runtime.evaluate",
      { expression: "1" },
      "session",
    );
    const second = await cdp;
    expect(second).toMatchObject({
      method: "debugger.sendCommand",
      params: { tabId: 7, sessionId: "session" },
    });
    socket.send(
      JSON.stringify({
        type: "rpc_result",
        id: second.id,
        result: { result: { value: 1 } },
      }),
    );
    socket.send(
      JSON.stringify({
        type: "rpc_result",
        id: first.id,
        result: { tabId: 7, windowId: 4 },
      }),
    );
    expect(await evaluated).toEqual({ value: 1 });
    expect(await created).toEqual({ tabId: 7, windowId: 4 });
    expect(relay.status().pairedBrowsers[0]?.activeTabCount).toBe(1);
    const received = vi.fn();
    const detach = vi.fn();
    const proceed = vi.fn();
    const pressed = vi.fn();
    const off = transport.onCdpEvent(browserId, 7, received);
    transport.onPageContinue(browserId, 7, proceed);
    transport.onTabDetached(browserId, 7, detach);
    const offPress = transport.onPersonSendPressed!(browserId, 7, pressed);
    const watchReq = receive(socket);
    const watching = transport.watchPersonSend!(browserId, 7, true);
    const watchMessage = await watchReq;
    expect(watchMessage).toMatchObject({
      type: "rpc",
      method: "personSend.watch",
      params: { tabId: 7, enabled: true },
    });
    socket.send(
      JSON.stringify({ type: "rpc_result", id: watchMessage.id, result: { ok: true } }),
    );
    await watching;
    socket.send(
      JSON.stringify({
        type: "event",
        event: "personSend.pressed",
        params: { tabId: 8, pressedAt: 1_700_000_000_000, origin: "https://other.test" },
      }),
    );
    socket.send(
      JSON.stringify({
        type: "event",
        event: "personSend.pressed",
        params: { tabId: 7, pressedAt: 1_700_000_001_000, origin: "https://jobs.test" },
      }),
    );
    await vi.waitFor(() => expect(pressed).toHaveBeenCalledOnce());
    expect(pressed).toHaveBeenCalledWith({
      tabId: 7,
      pressedAt: 1_700_000_001_000,
      origin: "https://jobs.test",
    });
    offPress();
    const event = (name: string, tabId: number) =>
      socket.send(
        JSON.stringify({
          type: "event",
          event: name,
          params: {
            tabId,
            method: "Page.loadEventFired",
            params: {},
            sessionId: "session",
          },
        }),
      );
    event("debugger.event", 8);
    event("debugger.event", 7);
    event("pageStatus.continue", 7);
    await vi.waitFor(() => expect(proceed).toHaveBeenCalledOnce());
    off();
    event("debugger.event", 7);
    await expect(relay.rpc(browserId, "ping", {}, 15)).rejects.toThrow(
      /did not respond/,
    );
    const hanging = expect(relay.rpc(browserId, "ping")).rejects.toThrow(
      /disconnected/,
    );
    await close(socket);
    await hanging;
    expect(received).toHaveBeenCalledExactlyOnceWith({
      tabId: 7,
      method: "Page.loadEventFired",
      params: {},
      sessionId: "session",
    });
    expect(detach).toHaveBeenCalledWith({
      tabId: 7,
      reason: "browser_disconnected",
    });
  });
});

describe("Auto-launch ensurePinnedConnected fail-closed behavior", () => {
  const chromePersonal: ProfileDescriptor = {
    executable: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    profile: {
      key: "chrome-default",
      family: "chrome",
      browserLabel: "Google Chrome",
      profileDirectory: "Default",
      profileLabel: "Personal",
      isDefaultSystemBrowser: false,
      launchSupported: true,
    },
  };
  const chromeNordry: ProfileDescriptor = {
    executable: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    profile: {
      key: "chrome-profile-2",
      family: "chrome",
      browserLabel: "Google Chrome",
      profileDirectory: "Profile 2",
      profileLabel: "Nordry",
      isDefaultSystemBrowser: false,
      launchSupported: true,
    },
  };
  const heliumDefault: ProfileDescriptor = {
    executable: "/Applications/Helium.app/Contents/MacOS/Helium",
    profile: {
      key: "helium-default",
      family: "helium",
      browserLabel: "Helium",
      profileDirectory: "Default",
      profileLabel: "Helium",
      isDefaultSystemBrowser: true,
      launchSupported: true,
    },
  };

  async function connectToPort(
    targetPort: number,
    credential: HandshakeCredential,
    identity: {
      browserName: string;
      browserFamily?: "chrome" | "helium";
      profileLabel?: string;
    },
    onRpc?: (socket: WebSocket, msg: Record<string, unknown>) => void,
  ) {
    const client = createHandshake({
      port: targetPort,
      credential,
      identity,
      extensionVersion: "0.1.0",
    });
    const socket = new WebSocket(relaySocketUrl(targetPort), {
      origin: "chrome-extension://" + "a".repeat(32),
    });
    if (onRpc) {
      socket.on("message", (raw) => {
        const msg = decodeFrame(
          Buffer.isBuffer(raw) ? raw.toString() : undefined,
        );
        if (msg?.type === "rpc") onRpc(socket, msg);
      });
    }
    await once(socket, "open");
    const step = await client.receive(
      await exchange(socket, await client.start()),
    );
    if (step.kind !== "send")
      throw new Error("Expected challenge, got " + step.kind);
    const ready = await client.receive(await exchange(socket, step.frame));
    if (ready.kind !== "ready")
      throw new Error("Expected ready, got " + ready.kind);
    return { socket, browserId: ready.browserId, token: ready.token };
  }

  it("reuses a paired Chrome after a relay restart even when search starts before the extension reconnects", async () => {
    const store = new CompanionStore();
    const launchProfile = vi.fn(() =>
      Promise.resolve({ launched: true, detail: "Opened" }),
    );
    const identity = { browserName: "Google Chrome" };
    const local = new CompanionRelay({
      store,
      preference: () => pref,
      savePreference: (next) => {
        pref = next;
      },
      profiles: () => Promise.resolve([chromePersonal]),
      launchProfile,
    });
    await local.start();
    try {
      const { pairing } = await local.startPairing(chromePersonal.profile.key);
      const original = await connectToPort(
        local.status().relayPort!,
        { kind: "pair", code: normalizePairingCode(pairing!.code)! },
        identity,
      );
      const { browserId, token } = original;
      await close(original.socket);
      await local.close();
      await local.start();
      const stop = new AbortController();
      const cancelled = local.ensurePinnedConnected({ signal: stop.signal });
      const searches = Array.from({ length: 6 }, () =>
        local.ensurePinnedConnected(),
      );
      stop.abort();
      expect((await cancelled).connected).toBe(false);
      const alreadyOpen = await connectToPort(
        local.status().relayPort!,
        { kind: "token", browserId, token },
        identity,
      );
      const states = await Promise.all(searches);
      expect(
        states.every(
          (state) => state.connected && state.pinnedBrowserId === browserId,
        ),
      ).toBe(true);
      expect(launchProfile).not.toHaveBeenCalled();
      await close(alreadyOpen.socket);
      await vi.waitFor(() =>
        expect(local.getPinnedState().connected).toBe(false),
      );
      // Once Chrome really closes the same session can still restart it.
      await local.ensurePinnedConnected({ timeoutMs: 50 });
      expect(launchProfile).toHaveBeenCalledExactlyOnceWith(chromePersonal, {
        background: true,
      });
    } finally {
      await local.close();
    }
  });

  it("persists targetProfileKey metadata on pairing, auto-launches exact profile when offline, and lets Apply continue automatically", async () => {
    let localPref: ExternalBrowserPreference = {
      ...DEFAULT_EXTERNAL_BROWSER_PREFERENCE,
    };
    const store = new CompanionStore();
    const openSockets: WebSocket[] = [];
    let personalCred: { browserId: string; token: string } | null = null;
    const launchProfile = vi.fn(
      (descriptor: ProfileDescriptor, opts?: LaunchBrowserProfileOptions) => {
        expect(opts?.background).toBe(true);
        if (
          descriptor.profile.key === chromePersonal.profile.key &&
          personalCred
        ) {
          setTimeout(() => {
            void connectToPort(
              localPort,
              {
                kind: "token",
                browserId: personalCred!.browserId,
                token: personalCred!.token,
              },
              { browserName: "Google Chrome", browserFamily: "chrome" },
              (socket, msg) => {
                if (msg.method === "tabs.create") {
                  socket.send(
                    JSON.stringify({
                      type: "rpc_result",
                      id: msg.id,
                      result: { tabId: 42, windowId: 1 },
                    }),
                  );
                } else if (msg.method === "debugger.sendCommand") {
                  socket.send(
                    JSON.stringify({
                      type: "rpc_result",
                      id: msg.id,
                      result: {
                        result: {
                          frameTree: {
                            frame: {
                              id: "root",
                              url: "https://example.invalid/apply",
                            },
                          },
                        },
                      },
                    }),
                  );
                } else {
                  socket.send(
                    JSON.stringify({
                      type: "rpc_result",
                      id: msg.id,
                      result: { ok: true },
                    }),
                  );
                }
              },
            ).then(({ socket }) => {
              openSockets.push(socket);
            });
          }, 15);
        }
        return Promise.resolve({ launched: true, detail: "Opened" });
      },
    );
    const localRelay = await new CompanionRelay({
      store,
      preference: () => localPref,
      savePreference: (next) => {
        localPref = next;
      },
      profiles: () =>
        Promise.resolve([chromePersonal, chromeNordry, heliumDefault]),
      launchProfile,
      launchCooldownMs: 200,
    }).start();
    const localPort = localRelay.status().relayPort!;
    try {
      await localRelay.getStatus();
      const { pairing } = await localRelay.startPairing(
        chromePersonal.profile.key,
      );
      const paired = await connectToPort(
        localPort,
        { kind: "pair", code: normalizePairingCode(pairing!.code)! },
        { browserName: "Google Chrome" },
      );
      personalCred = { browserId: paired.browserId, token: paired.token };
      expect(store.get(paired.browserId)?.browser).toMatchObject({
        browserFamily: "chrome",
        profileDirectory: "Default",
        profileLabel: "Personal",
      });
      await close(paired.socket);
      await vi.waitFor(() =>
        expect(localRelay.getPinnedState().connected).toBe(false),
      );

      const transport = createCompanionTransport(localRelay, "unused");
      const runtime = createCompanionBrowserRuntime({ transport });
      const prepared = await runtime.executeApplicationFlow("target_site", {
        job: {
          applicationUrl: "https://example.invalid/apply",
        },
        applicationPageBindingKey: "auto-apply-key",
        mode: "prepare_only",
        prepareApplicationForm: () =>
          Promise.resolve(
            ApplyExecutionResultSchema.parse({
              state: "submitted",
              summary: "Applied",
              detail: "Done",
              submittedAt: new Date().toISOString(),
              outcome: "submitted",
              nextActionLabel: null,
            }),
          ),
      } as unknown as Parameters<typeof runtime.executeApplicationFlow>[1]);

      expect(prepared.state).toBe("submitted");
      expect(launchProfile).toHaveBeenCalledTimes(1);
      expect(launchProfile).toHaveBeenCalledWith(chromePersonal, {
        background: true,
      });
      await runtime.close();
    } finally {
      for (const s of openSockets) s.close();
      await localRelay.close();
    }
  });

  it("launches ONLY personal when nordry is online, refuses nordry, and fails closed if personal times out", async () => {
    let localPref: ExternalBrowserPreference = {
      ...DEFAULT_EXTERNAL_BROWSER_PREFERENCE,
    };
    const store = new CompanionStore();
    const launchProfile = vi.fn(() =>
      Promise.resolve({
        launched: true,
        detail: "Opened",
      }),
    );
    const localRelay = await new CompanionRelay({
      store,
      preference: () => localPref,
      savePreference: (next) => {
        localPref = next;
      },
      profiles: () =>
        Promise.resolve([chromePersonal, chromeNordry, heliumDefault]),
      launchProfile,
      launchCooldownMs: 250,
    }).start();
    const localPort = localRelay.status().relayPort!;
    try {
      await localRelay.getStatus();
      const firstPair = await localRelay.startPairing(
        chromePersonal.profile.key,
      );
      const personal = await connectToPort(
        localPort,
        {
          kind: "pair",
          code: normalizePairingCode(firstPair.pairing!.code)!,
        },
        { browserName: "Google Chrome" },
      );
      const secondPair = await localRelay.startPairing(
        chromeNordry.profile.key,
      );
      const nordry = await connectToPort(
        localPort,
        {
          kind: "pair",
          code: normalizePairingCode(secondPair.pairing!.code)!,
        },
        { browserName: "Google Chrome" },
      );
      expect(localPref.pinnedBrowserId).toBe(personal.browserId);

      await close(personal.socket);
      await vi.waitFor(() =>
        expect(localRelay.getPinnedState().connected).toBe(false),
      );
      // Nordry is still connected!
      expect(
        localRelay
          .status()
          .pairedBrowsers.find((b) => b.id === nordry.browserId)?.connected,
      ).toBe(true);

      const ensured = await localRelay.ensurePinnedConnected({
        timeoutMs: 80,
      });
      expect(ensured).toMatchObject({
        pinnedBrowserId: personal.browserId,
        connected: false,
      });
      expect(launchProfile).toHaveBeenCalledTimes(1);
      expect(launchProfile).toHaveBeenCalledWith(chromePersonal, {
        background: true,
      });

      // Immediate retry during cooldown does not re-spawn Chrome.
      const duringCooldown = await localRelay.ensurePinnedConnected({
        timeoutMs: 80,
      });
      expect(duringCooldown.connected).toBe(false);
      expect(launchProfile).toHaveBeenCalledTimes(1);

      await close(nordry.socket);
    } finally {
      await localRelay.close();
    }
  });

  it("coalesces concurrent ensurePinnedConnected calls into a single launch and supports per-caller abort", async () => {
    let localPref: ExternalBrowserPreference = {
      ...DEFAULT_EXTERNAL_BROWSER_PREFERENCE,
    };
    const store = new CompanionStore();
    let reconnectSocket: WebSocket | null = null;
    let personalCred: { browserId: string; token: string } | null = null;
    const launchProfile = vi.fn(() => {
      setTimeout(() => {
        if (!personalCred) return;
        void connectToPort(
          localPort,
          {
            kind: "token",
            browserId: personalCred.browserId,
            token: personalCred.token,
          },
          { browserName: "Google Chrome", browserFamily: "chrome" },
        ).then(({ socket }) => {
          reconnectSocket = socket;
        });
      }, 60);
      return Promise.resolve({ launched: true, detail: "Opened" });
    });
    const localRelay = await new CompanionRelay({
      store,
      preference: () => localPref,
      savePreference: (next) => {
        localPref = next;
      },
      profiles: () =>
        Promise.resolve([chromePersonal, chromeNordry, heliumDefault]),
      launchProfile,
    }).start();
    const localPort = localRelay.status().relayPort!;
    try {
      await localRelay.getStatus();
      const { pairing } = await localRelay.startPairing(
        chromePersonal.profile.key,
      );
      const paired = await connectToPort(
        localPort,
        { kind: "pair", code: normalizePairingCode(pairing!.code)! },
        { browserName: "Google Chrome" },
      );
      personalCred = { browserId: paired.browserId, token: paired.token };
      await close(paired.socket);
      await vi.waitFor(() =>
        expect(localRelay.getPinnedState().connected).toBe(false),
      );

      const abortController = new AbortController();
      setTimeout(() => abortController.abort(), 15);
      const [abortedResult, w1, w2, w3] = await Promise.all([
        localRelay.ensurePinnedConnected({
          timeoutMs: 2_000,
          signal: abortController.signal,
        }),
        localRelay.ensurePinnedConnected({ timeoutMs: 2_000 }),
        localRelay.ensurePinnedConnected({ timeoutMs: 2_000 }),
        localRelay.ensurePinnedConnected({ timeoutMs: 2_000 }),
      ]);

      expect(launchProfile).toHaveBeenCalledTimes(1);
      expect(abortedResult.connected).toBe(false);
      expect(w1).toMatchObject({
        pinnedBrowserId: paired.browserId,
        connected: true,
      });
      expect(w2.connected).toBe(true);
      expect(w3.connected).toBe(true);
    } finally {
      if (reconnectSocket) (reconnectSocket as WebSocket).close();
      await localRelay.close();
    }
  });

  it("falls back only to preferredFamily + preferredProfileDirectory when the paired record matches pinnedBrowserId, and never falls back to another browser family", async () => {
    let localPref: ExternalBrowserPreference = {
      ...DEFAULT_EXTERNAL_BROWSER_PREFERENCE,
    };
    const store = new CompanionStore();
    const launchProfile = vi.fn(() =>
      Promise.resolve({
        launched: true,
        detail: "Opened",
      }),
    );
    let availableProfiles: ProfileDescriptor[] = [heliumDefault];
    const localRelay = await new CompanionRelay({
      store,
      preference: () => localPref,
      savePreference: (next) => {
        localPref = next;
      },
      // Start with only Helium installed; Chrome is NOT installed.
      profiles: () => Promise.resolve(availableProfiles),
      launchProfile,
      launchCooldownMs: 0,
    }).start();
    const localPort = localRelay.status().relayPort!;
    try {
      const { pairing } = await localRelay.startPairing();
      const paired = await connectToPort(
        localPort,
        { kind: "pair", code: normalizePairingCode(pairing!.code)! },
        { browserName: "Google Chrome" },
      );
      await close(paired.socket);
      await vi.waitFor(() =>
        expect(localRelay.getPinnedState().connected).toBe(false),
      );
      // Paired record has null family/profileDirectory, preference specifies Chrome Default.
      localPref = {
        ...localPref,
        pinnedBrowserId: paired.browserId,
        preferredFamily: "chrome",
        preferredProfileDirectory: "Default",
      };
      // Chrome is not installed -> MUST fail closed and NEVER launch Helium!
      const result = await localRelay.ensurePinnedConnected({ timeoutMs: 50 });
      expect(result.connected).toBe(false);
      expect(launchProfile).not.toHaveBeenCalled();

      // Once Chrome Default is installed, preference fallback launches ONLY Chrome Default.
      availableProfiles = [heliumDefault, chromePersonal, chromeNordry];
      await localRelay.ensurePinnedConnected({ timeoutMs: 20 });
      expect(launchProfile).toHaveBeenCalledTimes(1);
      expect(launchProfile).toHaveBeenCalledWith(chromePersonal, {
        background: true,
      });

      // Unpaired pinnedBrowserId must NEVER launch even if preferredFamily/profileDirectory are set.
      localPref = {
        ...localPref,
        pinnedBrowserId: "unpaired-id",
      };
      await localRelay.ensurePinnedConnected({ timeoutMs: 20 });
      expect(launchProfile).toHaveBeenCalledTimes(1);
    } finally {
      await localRelay.close();
    }
  });

  it("uses targetProfile.browserLabel instead of UA-reported Google Chrome when pairing a detected Helium profile", async () => {
    let localPref: ExternalBrowserPreference = {
      ...DEFAULT_EXTERNAL_BROWSER_PREFERENCE,
    };
    const heliumProfileA: ProfileDescriptor = {
      executable: "/Applications/Helium.app/Contents/MacOS/Helium",
      profile: {
        key: "helium-profile-a",
        family: "helium",
        browserLabel: "Helium",
        profileDirectory: "Profile A",
        profileLabel: "Profile A (Pinned Target)",
        isDefaultSystemBrowser: true,
        launchSupported: true,
      },
    };
    const store = new CompanionStore();
    const localRelay = await new CompanionRelay({
      store,
      preference: () => localPref,
      savePreference: (next) => {
        localPref = next;
      },
      profiles: () => Promise.resolve([heliumProfileA]),
    }).start();
    const localPort = localRelay.status().relayPort!;
    try {
      await localRelay.getStatus();
      const { pairing } = await localRelay.startPairing(
        heliumProfileA.profile.key,
      );
      const paired = await connectToPort(
        localPort,
        { kind: "pair", code: normalizePairingCode(pairing!.code)! },
        { browserName: "Google Chrome", browserFamily: "chrome" },
      );
      expect(store.get(paired.browserId)?.browser).toMatchObject({
        name: "Helium",
        browserFamily: "helium",
        profileDirectory: "Profile A",
        profileLabel: "Profile A (Pinned Target)",
      });
      expect(localRelay.getPinnedState()).toMatchObject({
        pinnedBrowserId: paired.browserId,
        browserName: "Helium",
        profileLabel: "Profile A (Pinned Target)",
        connected: true,
      });
      await close(paired.socket);
      await vi.waitFor(() =>
        expect(localRelay.getPinnedState().connected).toBe(false),
      );
      expect(localRelay.getPinnedState()).toMatchObject({
        browserName: "Helium",
        profileLabel: "Profile A (Pinned Target)",
        connected: false,
      });
      const reconnected = await connectToPort(
        localPort,
        { kind: "token", browserId: paired.browserId, token: paired.token },
        { browserName: "Google Chrome", browserFamily: "chrome" },
      );
      expect(localRelay.getPinnedState().browserName).toBe("Helium");
      await close(reconnected.socket);
    } finally {
      await localRelay.close();
    }
  });
});

describe("Companion extension build-ID staleness and capability detection", () => {
  async function handshakeToPort(options: {
    targetPort: number;
    credential: HandshakeCredential;
    extensionBuildId?: string | undefined;
    capabilities?: readonly string[] | undefined;
  }) {
    const client = createHandshake({
      port: options.targetPort,
      credential: options.credential,
      identity: {
        browserName: "Google Chrome",
        browserFamily: "chrome",
        profileLabel: "Personal",
      },
      extensionVersion: "0.3.0",
      extensionBuildId: options.extensionBuildId,
      capabilities: options.capabilities,
    });
    const socket = new WebSocket(relaySocketUrl(options.targetPort), {
      origin: "chrome-extension://" + "a".repeat(32),
    });
    await once(socket, "open");
    const step = await client.receive(
      await exchange(socket, await client.start()),
    );
    if (step.kind !== "send")
      throw new Error("Expected challenge, got " + step.kind);
    const ready = await client.receive(await exchange(socket, step.frame));
    if (ready.kind !== "ready")
      throw new Error("Expected ready, got " + ready.kind);
    return { socket, browserId: ready.browserId, token: ready.token };
  }

  it("flags updateRequired when buildId is missing or mismatched, and clears it after reload with matching buildId", async () => {
    let localPref: ExternalBrowserPreference = {
      ...DEFAULT_EXTERNAL_BROWSER_PREFERENCE,
    };
    const expected: CompanionBuildInfo = {
      buildId: "1122334455667788",
      extensionVersion: "0.3.0",
      capabilities: ["personSend.watch"],
    };
    const localRelay = await new CompanionRelay({
      store: new CompanionStore(),
      preference: () => localPref,
      savePreference: (next) => {
        localPref = next;
      },
      expectedBuildInfo: () => expected,
    }).start();
    const localPort = localRelay.status().relayPort!;
    const sockets: WebSocket[] = [];
    try {
      // 1. Old extension without extensionBuildId or capabilities still connects,
      //    but status loudly surfaces updateRequired: true.
      const { pairing } = await localRelay.startPairing();
      const stale = await handshakeToPort({
        targetPort: localPort,
        credential: {
          kind: "pair",
          code: normalizePairingCode(pairing!.code)!,
        },
        extensionBuildId: undefined,
        capabilities: [],
      });
      sockets.push(stale.socket);

      const staleStatus = CompanionStatusSchema.parse(localRelay.status());
      expect(staleStatus.expectedExtensionBuildId).toBe(expected.buildId);
      expect(staleStatus.pairedBrowsers[0]).toMatchObject({
        id: stale.browserId,
        connected: true,
        protocolCompatible: true,
        extensionBuildId: null,
        capabilities: [],
        updateRequired: true,
      });

      // Disconnected browser does not stay falsely marked as needing update while offline.
      await close(stale.socket);
      await vi.waitFor(() =>
        expect(localRelay.status().pairedBrowsers[0]?.connected).toBe(false),
      );
      expect(localRelay.status().pairedBrowsers[0]?.updateRequired).toBe(false);

      // 2. Reconnect with capabilities but outdated buildId -> still updateRequired: true.
      const wrongBuild = await handshakeToPort({
        targetPort: localPort,
        credential: {
          kind: "token",
          browserId: stale.browserId,
          token: stale.token,
        },
        extensionBuildId: "deadbeefcafebabe",
        capabilities: ["personSend.watch"],
      });
      sockets.push(wrongBuild.socket);
      expect(localRelay.status().pairedBrowsers[0]).toMatchObject({
        connected: true,
        extensionBuildId: "deadbeefcafebabe",
        capabilities: ["personSend.watch"],
        updateRequired: true,
      });

      // 3. Reload extension with matching buildId & capabilities -> updateRequired becomes false.
      const reloaded = await handshakeToPort({
        targetPort: localPort,
        credential: {
          kind: "token",
          browserId: stale.browserId,
          token: stale.token,
        },
        extensionBuildId: expected.buildId,
        capabilities: ["personSend.watch"],
      });
      sockets.push(reloaded.socket);
      expect(localRelay.status().pairedBrowsers[0]).toMatchObject({
        connected: true,
        extensionBuildId: expected.buildId,
        capabilities: ["personSend.watch"],
        updateRequired: false,
        updateReason: null,
      });
    } finally {
      for (const s of sockets) s.close();
      await localRelay.close();
    }
  });

  it("flags updateRequired when personSend.watch is missing from capabilities or fails at runtime with Unknown method", async () => {
    let localPref: ExternalBrowserPreference = {
      ...DEFAULT_EXTERNAL_BROWSER_PREFERENCE,
    };
    const localRelay = await new CompanionRelay({
      store: new CompanionStore(),
      preference: () => localPref,
      savePreference: (next) => {
        localPref = next;
      },
      // No build-info.json present (e.g., degraded dev/test environment).
      expectedBuildInfo: () => null,
    }).start();
    const localPort = localRelay.status().relayPort!;
    const sockets: WebSocket[] = [];
    try {
      // Missing capability alone triggers updateRequired even without build-info.json.
      const firstPair = await localRelay.startPairing();
      const missingCap = await handshakeToPort({
        targetPort: localPort,
        credential: {
          kind: "pair",
          code: normalizePairingCode(firstPair.pairing!.code)!,
        },
        capabilities: [],
      });
      sockets.push(missingCap.socket);
      expect(localRelay.status().pairedBrowsers[0]?.updateRequired).toBe(true);
      await close(missingCap.socket);
      await vi.waitFor(() =>
        expect(localRelay.status().pairedBrowsers[0]?.connected).toBe(false),
      );

      // Even if capabilities were advertised, a runtime Unknown method reply immediately
      // flags updateRequired: true and notifies status listeners.
      const advertised = await handshakeToPort({
        targetPort: localPort,
        credential: {
          kind: "token",
          browserId: missingCap.browserId,
          token: missingCap.token,
        },
        capabilities: ["personSend.watch"],
      });
      sockets.push(advertised.socket);
      expect(localRelay.status().pairedBrowsers[0]?.updateRequired).toBe(false);

      const statusChanges = vi.fn<(status: ReturnType<CompanionRelay["status"]>) => void>();
      const offStatus = localRelay.onStatusChanged(statusChanges);
      const transport = createCompanionTransport(localRelay, "unused");

      const watchReq = receive(advertised.socket);
      const watchCall = transport.watchPersonSend!(
        missingCap.browserId,
        12,
        true,
      );
      const rpc = await watchReq;
      advertised.socket.send(
        JSON.stringify({
          type: "rpc_result",
          id: rpc.id,
          error: {
            message: "Unknown method personSend.watch",
            code: "unknown_method",
          },
        }),
      );
      await expect(watchCall).rejects.toThrow(/Unknown method personSend\.watch/);

      expect(localRelay.status().pairedBrowsers[0]).toMatchObject({
        connected: true,
        updateRequired: true,
      });
      await vi.waitFor(() =>
        expect(statusChanges).toHaveBeenCalledWith(
          expect.objectContaining({
            pairedBrowsers: [
              expect.objectContaining({
                id: missingCap.browserId,
                updateRequired: true,
              }),
            ],
          }),
        ),
      );
      offStatus();
    } finally {
      for (const s of sockets) s.close();
      await localRelay.close();
    }
  });

  it("reads bundled build-info.json across candidate paths and degrades gracefully when absent or malformed", async () => {
    const dir = await mkdtemp(join(tmpdir(), "nestor-build-info-"));
    try {
      const missing = join(dir, "missing-build-info.json");
      const malformed = join(dir, "malformed-build-info.json");
      const valid = join(dir, "valid-build-info.json");

      await writeFile(malformed, "{not-json", "utf8");
      await writeFile(
        valid,
        JSON.stringify({
          buildId: "abcdef0123456789",
          extensionVersion: "0.3.0",
          capabilities: ["personSend.watch"],
        }),
        "utf8",
      );

      expect(readCompanionBuildInfoFromCandidates([missing, malformed])).toBeNull();
      expect(
        readCompanionBuildInfoFromCandidates([missing, malformed, valid]),
      ).toEqual({
        buildId: "abcdef0123456789",
        extensionVersion: "0.3.0",
        capabilities: ["personSend.watch"],
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
