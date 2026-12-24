import { createECDH, createHmac, randomBytes } from "node:crypto";
import {
  NESTOR_COMPANION_PAIRING_CONTEXT as context,
  NESTOR_COMPANION_PROTOCOL_VERSION as protocolVersion,
  type CompanionPairedBrowser,
  type ExternalBrowserPreference,
} from "@nestor/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { deriveCodeMaterial, normalizePairingCode } from "./companion-crypto";
import { CompanionRelay } from "./companion-relay";
import { CompanionStore } from "./companion-store";

interface MockClient {
  socket: WebSocket;
  browserId: string;
  rpcCalls: Array<{ method: string; params: Record<string, unknown> }>;
  close: () => Promise<void>;
}

function decodeWsData(raw: WebSocket.RawData): string {
  if (typeof raw === "string") return raw;
  if (Buffer.isBuffer(raw)) return raw.toString("utf8");
  if (Array.isArray(raw)) return Buffer.concat(raw).toString("utf8");
  return Buffer.from(raw).toString("utf8");
}

function hmac(key: string | Buffer, data: string) {
  return createHmac("sha256", key).update(`${context}|${data}`);
}

async function connectWithToken(
  port: number,
  browser: CompanionPairedBrowser,
  token: string,
): Promise<MockClient> {
  const endpoint = `127.0.0.1:${port}/extension`;
  const extensionNonce = randomBytes(24).toString("base64url");
  const rpcCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const socket = new WebSocket(`ws://${endpoint}`, {
    origin: `chrome-extension://${"a".repeat(32)}`,
  });

  const browserId = await new Promise<string>((resolve, reject) => {
    socket.once("error", reject);
    socket.once("open", () => {
      socket.send(
        JSON.stringify({
          type: "hello",
          protocolVersion,
          extensionVersion: browser.extensionVersion,
          browserName: browser.name,
          browserFamily: browser.browserFamily,
          profileLabel: browser.profileLabel,
          auth: {
            mode: "token",
            browserId: browser.id,
            extensionNonce,
          },
        }),
      );
    });
    socket.on("message", (raw) => {
      const msg = JSON.parse(decodeWsData(raw)) as Record<string, unknown>;
      if (msg.type === "challenge" && msg.mode === "token") {
        const relayNonce = String(msg.relayNonce);
        const extensionProof = hmac(
          token,
          ["extension", endpoint, relayNonce, extensionNonce].join("|"),
        ).digest("base64url");
        socket.send(
          JSON.stringify({
            type: "auth",
            mode: "token",
            extensionProof,
          }),
        );
        return;
      }
      if (msg.type === "ready") {
        resolve(String(msg.browserId));
        return;
      }
      if (msg.type === "rpc") {
        const method = String(msg.method);
        const params = (msg.params as Record<string, unknown>) ?? {};
        rpcCalls.push({ method, params });
        const result =
          method === "tabs.create"
            ? { tabId: 42 }
            : method === "tabs.focus"
              ? { ok: true }
              : { ok: true };
        socket.send(
          JSON.stringify({
            type: "rpc_result",
            id: msg.id,
            ok: true,
            result,
          }),
        );
      }
    });
  });

  return {
    socket,
    browserId,
    rpcCalls,
    close: async () => {
      if (socket.readyState === WebSocket.CLOSED) return;
      await new Promise<void>((resolve) => {
        socket.once("close", () => resolve());
        socket.close();
      });
    },
  };
}

async function connectWithPairingCode(
  port: number,
  code: string,
  meta: {
    name: string;
    browserFamily: CompanionPairedBrowser["browserFamily"];
    profileLabel: string;
  },
): Promise<MockClient> {
  const endpoint = `127.0.0.1:${port}/extension`;
  const extensionNonce = randomBytes(24).toString("base64url");
  const ecdh = createECDH("prime256v1");
  const extensionKey = ecdh.generateKeys("base64url", "uncompressed");
  const material = await deriveCodeMaterial(normalizePairingCode(code));
  const rpcCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const socket = new WebSocket(`ws://${endpoint}`, {
    origin: `chrome-extension://${"a".repeat(32)}`,
  });

  const browserId = await new Promise<string>((resolve, reject) => {
    socket.once("error", reject);
    socket.once("open", () => {
      socket.send(
        JSON.stringify({
          type: "hello",
          protocolVersion,
          extensionVersion: "1.0.0",
          browserName: meta.name,
          browserFamily: meta.browserFamily,
          profileLabel: meta.profileLabel,
          auth: {
            mode: "pair",
            extensionNonce,
            extensionKey,
          },
        }),
      );
    });
    socket.on("message", (raw) => {
      const msg = JSON.parse(decodeWsData(raw)) as Record<string, unknown>;
      if (msg.type === "challenge" && msg.mode === "pair") {
        const relayNonce = String(msg.relayNonce);
        const relayKey = String(msg.relayKey);
        const sessionKey = hmac(
          material,
          [
            "session",
            endpoint,
            extensionNonce,
            relayNonce,
            extensionKey,
            relayKey,
            "",
          ].join("|"),
        )
          .update(ecdh.computeSecret(Buffer.from(relayKey, "base64url")))
          .digest();
        const extensionProof = hmac(sessionKey, "proof|extension").digest(
          "base64url",
        );
        socket.send(
          JSON.stringify({
            type: "auth",
            mode: "pair",
            extensionProof,
          }),
        );
        return;
      }
      if (msg.type === "ready") {
        resolve(String(msg.browserId));
        return;
      }
      if (msg.type === "rpc") {
        const method = String(msg.method);
        const params = (msg.params as Record<string, unknown>) ?? {};
        rpcCalls.push({ method, params });
        socket.send(
          JSON.stringify({
            type: "rpc_result",
            id: msg.id,
            ok: true,
            result: method === "tabs.create" ? { tabId: 77 } : { ok: true },
          }),
        );
      }
    });
  });

  return {
    socket,
    browserId,
    rpcCalls,
    close: async () => {
      if (socket.readyState === WebSocket.CLOSED) return;
      await new Promise<void>((resolve) => {
        socket.once("close", () => resolve());
        socket.close();
      });
    },
  };
}

describe("CompanionRelay pin reconciliation and handoff truth", () => {
  const closers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (closers.length > 0) {
      await closers.pop()?.();
    }
  });

  it("heals an orphaned pinnedBrowserId to the sole paired browser so openPersonalHandoff succeeds", async () => {
    const store = new CompanionStore();
    const token = randomBytes(32).toString("base64url");
    const pairedBrowser: CompanionPairedBrowser = {
      id: "real-win-chrome-id",
      name: "Google Chrome",
      browserFamily: "chrome",
      profileDirectory: "Default",
      profileLabel: "Ebrar",
      connected: false,
      activeTabCount: 0,
      pairedAt: new Date().toISOString(),
      lastSeenAt: null,
      protocolCompatible: true,
      extensionVersion: "1.0.0",
    };
    store.save({ browser: pairedBrowser, token });

    let pref: ExternalBrowserPreference = {
      mode: "auto_switch_on_issue",
      pinnedBrowserId: "orphaned-mac-uuid-9defaa2b",
      preferredFamily: "chrome",
      preferredProfileDirectory: "Default",
      preferredProfileLabel: "Default",
    };

    const relay = await new CompanionRelay({
      store,
      preference: () => pref,
      savePreference: (next) => {
        pref = next;
      },
      ensureTimeoutMs: 500,
    }).start();
    closers.push(() => relay.close());

    // Startup reconciliation healed the orphaned UUID immediately.
    expect(pref.pinnedBrowserId).toBe("real-win-chrome-id");
    expect(relay.status().pinnedBrowserId).toBe("real-win-chrome-id");

    const port = relay.status().relayPort!;
    const client = await connectWithToken(port, pairedBrowser, token);
    closers.push(() => client.close());

    expect(relay.status().pinnedBrowserOnline).toBe(true);
    const opened = await relay.openPersonalHandoff(
      479,
      "https://candidateportal.ceipal.com/submit-profile",
    );
    expect(opened).toBe(true);
    expect(client.rpcCalls.map((call) => call.method)).toEqual([
      "tabs.create",
      "tabs.focus",
    ]);
  });

  it("keeps the browser connected when something that listens to it fails", async () => {
    const store = new CompanionStore();
    const token = randomBytes(32).toString("base64url");
    const browser: CompanionPairedBrowser = {
      id: "listened-to",
      name: "Google Chrome",
      browserFamily: "chrome",
      profileDirectory: null,
      profileLabel: null,
      connected: false,
      activeTabCount: 0,
      pairedAt: new Date().toISOString(),
      lastSeenAt: null,
      protocolCompatible: true,
      extensionVersion: "1.0.0",
    };
    store.save({ browser, token });
    let pref: ExternalBrowserPreference = {
      mode: "built_in_only",
      pinnedBrowserId: browser.id,
      preferredFamily: null,
      preferredProfileDirectory: null,
      preferredProfileLabel: null,
    };
    const relay = await new CompanionRelay({
      store,
      preference: () => pref,
      savePreference: (next) => {
        pref = next;
      },
    }).start();
    closers.push(() => relay.close());
    const client = await connectWithToken(relay.status().relayPort!, browser, token);
    closers.push(() => client.close());
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const meeting: unknown[] = [];
    const id = "11111111-1111-4111-8111-111111111111";
    relay.openMeeting(id, (value) => {
      meeting.push(value);
      throw new Error("The call can't use this.");
    });
    const events: string[] = [];
    relay.onEvent(browser.id, () => {
      throw new Error("The first listener fails.");
    });
    relay.onEvent(browser.id, (event) => events.push(event));
    const send = (message: object) => client.socket.send(JSON.stringify(message));
    send({ type: "meeting", id, payload: "first" });
    send({ type: "event", event: "tab.updated", params: { tabId: 1 } });
    send({ type: "meeting", id, payload: "second" });

    await vi.waitFor(() => expect(meeting).toEqual(["first", "second"]));
    expect(events).toEqual(["tab.updated"]);
    expect(client.socket.readyState).toBe(WebSocket.OPEN);
    expect(relay.status().pinnedBrowserOnline).toBe(true);
    expect(logged).toHaveBeenCalledTimes(3);
    logged.mockRestore();
  });

  it("clears an orphaned pinnedBrowserId when no browsers are paired and lets openPersonalHandoff fall back cleanly", async () => {
    const store = new CompanionStore();
    let pref: ExternalBrowserPreference = {
      mode: "auto_switch_on_issue",
      pinnedBrowserId: "orphaned-mac-uuid-9defaa2b",
      preferredFamily: "chrome",
      preferredProfileDirectory: "Default",
      preferredProfileLabel: "Default",
    };

    const relay = await new CompanionRelay({
      store,
      preference: () => pref,
      savePreference: (next) => {
        pref = next;
      },
      ensureTimeoutMs: 500,
    }).start();
    closers.push(() => relay.close());

    expect(pref.pinnedBrowserId).toBeNull();
    expect(pref.mode).toBe("auto_switch_on_issue");
    expect(pref.preferredFamily).toBe("chrome");
    await expect(
      relay.openPersonalHandoff(12, "https://example.test/apply"),
    ).resolves.toBe(false);
  });

  it("pins a newly paired browser when an orphaned or offline browser was previously pinned and prunes offline duplicates of the same profile", async () => {
    const store = new CompanionStore();
    store.save({
      browser: {
        id: "old-offline-chrome",
        name: "Google Chrome",
        browserFamily: "chrome",
        profileDirectory: "Default",
        profileLabel: "Ebrar",
        connected: false,
        activeTabCount: 0,
        pairedAt: new Date().toISOString(),
        lastSeenAt: null,
        protocolCompatible: true,
        extensionVersion: "1.0.0",
      },
      token: randomBytes(32).toString("base64url"),
    });

    let pref: ExternalBrowserPreference = {
      mode: "auto_switch_on_issue",
      pinnedBrowserId: "old-offline-chrome",
      preferredFamily: "chrome",
      preferredProfileDirectory: "Default",
      preferredProfileLabel: "Ebrar",
    };

    const relay = await new CompanionRelay({
      store,
      preference: () => pref,
      savePreference: (next) => {
        pref = next;
      },
      profiles: () =>
        Promise.resolve([
          {
            executable: null,
            profile: {
              key: "chrome-default",
              family: "chrome" as const,
              browserLabel: "Google Chrome",
              profileDirectory: "Default",
              profileLabel: "Ebrar",
              isDefaultSystemBrowser: true,
              launchSupported: false,
            },
          },
        ]),
      ensureTimeoutMs: 500,
    }).start();
    closers.push(() => relay.close());

    const pairingStatus = await relay.startPairing("chrome-default");
    const code = pairingStatus.pairing!.code;
    const client = await connectWithPairingCode(
      pairingStatus.relayPort!,
      code,
      {
        name: "Google Chrome",
        browserFamily: "chrome",
        profileLabel: "Ebrar",
      },
    );
    closers.push(() => client.close());

    const after = relay.status();
    expect(after.pinnedBrowserId).toBe(client.browserId);
    expect(after.pinnedBrowserOnline).toBe(true);
    expect(after.pairedBrowsers.map((b) => b.id)).toEqual([client.browserId]);
    expect(
      await relay.openPersonalHandoff(99, "https://example.test/handoff"),
    ).toBe(true);
  });
});
