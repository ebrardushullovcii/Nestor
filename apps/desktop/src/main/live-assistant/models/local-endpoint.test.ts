import { expect, test } from "vitest";
import { localEndpoint } from "./local-endpoint";

test("the proxy's key can only go to a program on this computer", () => {
  expect(localEndpoint("http://127.0.0.1:8317/v1/")).toBe(
    "http://127.0.0.1:8317/v1",
  );
  expect(localEndpoint("http://localhost:8317/v1")).toBeTruthy();
  for (const address of [
    "https://example.com/v1",
    "http://127.0.0.1.example.com/v1",
    "http://localhost@example.com/v1",
    "http://user:pass@127.0.0.1:8317/v1",
    "http://127.0.0.1:8317/v1?to=example.com",
    "http://127.0.0.1:8317",
    "file:///v1",
    "",
  ])
    expect(localEndpoint(address)).toBeNull();
});
