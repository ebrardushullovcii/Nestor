import { describe, it, expect } from "vitest";
import {
  createEcdhKeyPair,
  pairingCodeMaterial,
  tokenRelayProof,
  tokenExtensionProof,
} from "../../../../../browser-extension/src/shared/pairing";
import {
  deriveCodeMaterial,
  generatePairingCode,
  normalizePairingCode,
  pairingChallenge,
  proofMatches,
  tokenChallenge,
} from "./companion-crypto";

describe("Companion cryptography", () => {
  it("formats eight Crockford characters and normalizes transcription aliases", () => {
    expect(normalizePairingCode(" oIl2 - aBcD ")).toBe("0112ABCD");
    for (let i = 0; i < 64; i++)
      expect(generatePairingCode()).toMatch(
        /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/,
      );
    for (const value of ["ABCD-EFGU", "1234", "XXXX-XXXX1"])
      expect(() => normalizePairingCode(value)).toThrow();
  });
  it("agrees with WebCrypto on PBKDF2 and creates fresh P-256 keys for each challenge", async () => {
    const material = await deriveCodeMaterial("oIl2 - aBcD");
    expect(material).toBe(await pairingCodeMaterial("0112ABCD"));
    const peer = await createEcdhKeyPair();
    const challenge = () =>
      pairingChallenge(
        material,
        "127.0.0.1:19978/extension",
        "nonce",
        peer.publicKey,
      );
    const first = challenge();
    const publicKey = Buffer.from(first.message.relayKey, "base64url");
    expect(publicKey).toHaveLength(65);
    expect(publicKey[0]).toBe(4);
    expect(challenge().message.relayKey).not.toBe(first.message.relayKey);
    expect(() =>
      pairingChallenge(
        material,
        "endpoint",
        "nonce",
        Buffer.alloc(65, 4).toString("base64url"),
      ),
    ).toThrow();
  });
  it("binds both token proofs to their role, nonces and actual port", async () => {
    const token = "example-token";
    const { message, expected } = tokenChallenge(
      token,
      "127.0.0.1:19980/extension",
      "nonce",
    );
    expect(message.relayProof).toBe(
      await tokenRelayProof(token, 19980, "nonce", message.relayNonce),
    );
    expect(
      proofMatches(
        expected,
        await tokenExtensionProof(token, 19980, message.relayNonce, "nonce"),
      ),
    ).toBe(true);
    for (const value of [
      undefined,
      null,
      "",
      message.relayProof,
      "é".repeat(43),
      await tokenExtensionProof(token, 19978, message.relayNonce, "nonce"),
    ])
      expect(proofMatches(expected, value)).toBe(false);
  });
});
