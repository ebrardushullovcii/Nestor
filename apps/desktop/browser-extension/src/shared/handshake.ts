// The extension side of one pairing handshake, as a small state machine with no browser APIs, so the exact frames
// it sends and accepts can be tested against an independent relay implementation.
//
//   hello  ->  challenge (relay proves first)  ->  auth  ->  ready
//
// A relay that fails its proof, answers out of order or sends anything malformed is refused: nothing it says is
// obeyed and no proof of ours is sent.

import {
  createEcdhKeyPair,
  constantTimeEqual,
  pairingCodeMaterial,
  pairingSessionKey,
  randomNonce,
  sessionProof,
  tokenExtensionProof,
  tokenRelayProof,
  unwrapToken,
  type EcdhKeyPair,
} from "./pairing";
import {
  COMPANION_CAPABILITIES,
  currentExtensionBuildId,
  decodeChallenge,
  decodeReady,
  decodeRelayError,
  helloMessage,
  type AuthMessage,
  type BrowserIdentity,
  type JsonObject,
  type RelayErrorCode,
} from "./protocol";

export type HandshakeCredential =
  | {
      readonly kind: "token";
      readonly browserId: string;
      readonly token: string;
    }
  | { readonly kind: "pair"; readonly code: string };

export type HandshakeStep =
  /** Send this frame and keep feeding replies. */
  | { readonly kind: "send"; readonly frame: string }
  /** Authenticated: `token` is the stored token (token mode) or the one just unwrapped (pair mode). */
  | {
      readonly kind: "ready";
      readonly browserId: string;
      readonly browserName: string;
      readonly token: string;
      readonly paired: boolean;
    }
  /** The relay declined with a protocol error. */
  | {
      readonly kind: "relay_error";
      readonly code: RelayErrorCode;
      readonly message: string;
    }
  /** The relay is not trusted: close without answering. */
  | { readonly kind: "refuse"; readonly reason: string };

export type HandshakeOptions = {
  readonly port: number;
  readonly credential: HandshakeCredential;
  readonly extensionVersion: string;
  readonly extensionBuildId?: string | undefined;
  readonly capabilities?: readonly string[] | undefined;
  readonly identity: BrowserIdentity;
  /** Overridable for tests. */
  readonly nonce?: () => string;
  readonly keyPair?: () => Promise<EcdhKeyPair>;
};

type Phase = "new" | "hello_sent" | "auth_sent" | "done";

export function createHandshake(options: HandshakeOptions) {
  const { port, credential } = options;
  let phase: Phase = "new";
  let extensionNonce = "";
  let ecdh: EcdhKeyPair | undefined;
  let sessionKey: Uint8Array<ArrayBuffer> | undefined;
  /** Derived in parallel with the socket opening: PBKDF2 at 100k iterations takes a noticeable moment. */
  const material =
    credential.kind === "pair"
      ? pairingCodeMaterial(credential.code)
      : undefined;

  const refuse = (reason: string): HandshakeStep => {
    phase = "done";
    return { kind: "refuse", reason };
  };

  /** The hello frame that opens the handshake. */
  const start = async (): Promise<string> => {
    if (phase !== "new") throw new Error("Handshake already started");
    extensionNonce = (options.nonce ?? randomNonce)();
    const metadata = {
      extensionBuildId:
        options.extensionBuildId !== undefined
          ? options.extensionBuildId
          : currentExtensionBuildId(),
      capabilities:
        options.capabilities !== undefined
          ? options.capabilities
          : COMPANION_CAPABILITIES,
    };
    if (credential.kind === "token") {
      phase = "hello_sent";
      return JSON.stringify(
        helloMessage(
          options.extensionVersion,
          options.identity,
          { mode: "token", browserId: credential.browserId, extensionNonce },
          metadata,
        ),
      );
    }
    ecdh = await (options.keyPair ?? createEcdhKeyPair)();
    phase = "hello_sent";
    return JSON.stringify(
      helloMessage(
        options.extensionVersion,
        options.identity,
        { mode: "pair", extensionNonce, extensionKey: ecdh.publicKey },
        metadata,
      ),
    );
  };

  const onChallenge = async (message: JsonObject): Promise<HandshakeStep> => {
    const challenge = decodeChallenge(message, credential.kind);
    if (!challenge) return refuse("malformed challenge");
    if (challenge.relayNonce === extensionNonce)
      return refuse("relay echoed the extension nonce");
    if (challenge.mode === "token" && credential.kind === "token") {
      const expected = await tokenRelayProof(
        credential.token,
        port,
        extensionNonce,
        challenge.relayNonce,
      );
      if (!constantTimeEqual(expected, challenge.relayProof))
        return refuse("relay proof did not match");
      const auth: AuthMessage = {
        type: "auth",
        mode: "token",
        extensionProof: await tokenExtensionProof(
          credential.token,
          port,
          challenge.relayNonce,
          extensionNonce,
        ),
      };
      phase = "auth_sent";
      return { kind: "send", frame: JSON.stringify(auth) };
    }
    if (challenge.mode === "pair" && ecdh && material) {
      const secret = await ecdh.deriveSecret(challenge.relayKey);
      if (!secret) return refuse("relay key is not a P-256 point");
      sessionKey = await pairingSessionKey(await material, secret, {
        port,
        extensionNonce,
        relayNonce: challenge.relayNonce,
        extensionKey: ecdh.publicKey,
        relayKey: challenge.relayKey,
      });
      if (
        !constantTimeEqual(
          await sessionProof(sessionKey, "relay"),
          challenge.relayProof,
        )
      )
        return refuse("relay proof did not match");
      const auth: AuthMessage = {
        type: "auth",
        mode: "pair",
        extensionProof: await sessionProof(sessionKey, "extension"),
      };
      phase = "auth_sent";
      return { kind: "send", frame: JSON.stringify(auth) };
    }
    return refuse("unexpected challenge mode");
  };

  const onReady = async (message: JsonObject): Promise<HandshakeStep> => {
    const ready = decodeReady(message, credential.kind);
    if (!ready) return refuse("malformed ready");
    phase = "done";
    if (credential.kind === "token") {
      if (ready.browserId !== credential.browserId)
        return refuse("relay answered for another browser");
      return {
        kind: "ready",
        browserId: ready.browserId,
        browserName: ready.browserName,
        token: credential.token,
        paired: false,
      };
    }
    if (!sessionKey) return refuse("no session key");
    const token = await unwrapToken(sessionKey, ready.wrappedToken);
    if (!token) return refuse("wrapped token is malformed");
    return {
      kind: "ready",
      browserId: ready.browserId,
      browserName: ready.browserName,
      token,
      paired: true,
    };
  };

  /** Feeds one decoded frame from the relay and says what to do next. */
  const receive = async (
    message: JsonObject | undefined,
  ): Promise<HandshakeStep> => {
    if (!message) return refuse("frame is not a JSON object");
    if (phase === "done") return refuse("handshake already finished");
    const error = decodeRelayError(message);
    if (error) {
      phase = "done";
      return { kind: "relay_error", code: error.code, message: error.message };
    }
    if (phase === "hello_sent" && message.type === "challenge")
      return onChallenge(message);
    if (phase === "auth_sent" && message.type === "ready")
      return onReady(message);
    return refuse(
      `unexpected ${typeof message.type === "string" ? message.type : "frame"} during handshake`,
    );
  };

  return {
    start,
    receive,
    get mode() {
      return credential.kind;
    },
    /** The connection it proves; a code has none yet. */
    browserId: credential.kind === "token" ? credential.browserId : undefined,
  };
}

export type Handshake = ReturnType<typeof createHandshake>;
