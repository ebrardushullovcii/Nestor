import {
  createECDH,
  createHmac,
  pbkdf2,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { promisify } from "node:util";
import { NESTOR_COMPANION_PAIRING_CONTEXT as context } from "@nestor/contracts";

const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export function normalizePairingCode(code: string): string {
  const value = code
    .toUpperCase()
    .replace(/[\s-]/g, "")
    .replace(/[IL]/g, "1")
    .replace(/O/g, "0");
  if (!/^[0-9A-HJKMNP-TV-Z]{8}$/.test(value))
    throw new Error("Invalid pairing code.");
  return value;
}

export function generatePairingCode(): string {
  const code = Array.from(randomBytes(8), (byte) => alphabet[byte & 31]).join(
    "",
  );
  return code.slice(0, 4) + "-" + code.slice(4);
}

export async function deriveCodeMaterial(code: string): Promise<string> {
  const bytes = await promisify(pbkdf2)(
    normalizePairingCode(code),
    context + "|code",
    100000,
    32,
    "sha256",
  );
  return bytes.toString("hex");
}

function hmac(key: string | Buffer, data: string) {
  return createHmac("sha256", key).update(context + "|" + data);
}

export function proofMatches(expected: string, supplied: unknown): boolean {
  if (typeof supplied !== "string" || supplied.length !== expected.length)
    return false;
  const bytes = Buffer.from(supplied);
  const expectedBytes = Buffer.from(expected);
  return (
    bytes.length === expectedBytes.length &&
    timingSafeEqual(bytes, expectedBytes)
  );
}

export function tokenChallenge(
  token: string,
  endpoint: string,
  extensionNonce: string,
) {
  const relayNonce = randomBytes(32).toString("base64url");
  const relayProof = hmac(
    token,
    ["relay", endpoint, extensionNonce, relayNonce].join("|"),
  ).digest("base64url");
  return {
    message: { type: "challenge", mode: "token", relayNonce, relayProof },
    expected: hmac(
      token,
      ["extension", endpoint, relayNonce, extensionNonce].join("|"),
    ).digest("base64url"),
  };
}

export function pairingChallenge(
  material: string,
  endpoint: string,
  extensionNonce: string,
  extensionKey: string,
) {
  const peer = Buffer.from(extensionKey, "base64url");
  if (
    peer.length !== 65 ||
    peer[0] !== 4 ||
    peer.toString("base64url") !== extensionKey
  )
    throw new Error("Invalid pairing key.");
  const dh = createECDH("prime256v1");
  const relayKey = dh.generateKeys("base64url", "uncompressed");
  const relayNonce = randomBytes(32).toString("base64url");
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
    .update(dh.computeSecret(peer))
    .digest();
  const relayProof = hmac(sessionKey, "proof|relay").digest("base64url");
  return {
    message: {
      type: "challenge",
      mode: "pair",
      relayNonce,
      relayKey,
      relayProof,
    },
    expected: hmac(sessionKey, "proof|extension").digest("base64url"),
    issueToken() {
      const bytes = randomBytes(32);
      const mask = hmac(sessionKey, "wrap").digest();
      const wrapped = Buffer.from(bytes.map((byte, i) => byte ^ mask[i]!));
      return {
        token: bytes.toString("base64url"),
        wrappedToken: wrapped.toString("base64url"),
      };
    },
  };
}
