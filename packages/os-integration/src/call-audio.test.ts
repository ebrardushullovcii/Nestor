import { test, expect } from "vitest";
import { audioPackets } from "./call-audio";
test("reassembles split native float samples and multiple packets in one read", () => {
  const audio = Float32Array.from({ length: 1536 * 3 }, (_, i) => Math.sin(i));
  const packets: Float32Array[] = [];
  const read = audioPackets((packet) => packets.push(packet));
  const bytes = Buffer.from(audio.buffer);
  read(bytes.subarray(0, 3));
  read(bytes.subarray(3, 6001));
  expect(packets).toHaveLength(0);
  read(bytes.subarray(6001));
  expect(packets).toHaveLength(3);
  expect(packets[0]).toEqual(audio.slice(0, 1536));
  expect(packets[2]).toEqual(audio.slice(3072));
});
