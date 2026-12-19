import { expect, test } from "vitest";
import { packetize } from "./pcm-packets";

test("packets hold 96 ms and finish pads a partial packet once", () => {
  const stream = packetize();
  const frame = new Float32Array(128).fill(0.2);
  for (let i = 0; i < 11; i++) expect(stream(frame)).toBeNull();
  const full = stream(frame);
  expect(full?.samples.length).toBe(1536);
  expect(full?.endOfUtterance).toBe(false);
  expect(stream.flush()).toBeNull();
  stream(frame);
  const packet = stream.flush();
  expect(packet?.samples.length).toBe(1536);
  expect(packet?.samples[127]).toBeGreaterThan(0);
  expect(packet?.samples[128]).toBe(0);
  expect(stream.flush()).toBeNull();
});
