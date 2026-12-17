import { test, expect } from "vitest";
import { audioPackets, callAudioHelper } from "./call-audio";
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
test("the picker only uses a native app filter on supported operating systems", () => {
  expect(callAudioHelper("win32", "10.0.19045")).toBeNull();
  expect(callAudioHelper("win32", "10.0.20348")).toBe("call-audio.exe");
  expect(callAudioHelper("win32", "10.0.26100")).toBe("call-audio.exe");
  expect(callAudioHelper("win32", "unknown")).toBeNull();
  expect(callAudioHelper("darwin", "12.6")).toBeNull();
  expect(callAudioHelper("darwin", "13.0")).toBe("call-audio");
  expect(callAudioHelper("linux", "6.8.0")).toBeNull();
});
