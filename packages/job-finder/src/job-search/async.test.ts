import { afterEach, describe, expect, it, vi } from "vitest";
import { concurrency } from "./async";

afterEach(() => vi.restoreAllMocks());

describe("job-search concurrency helper", () => {
  it("honors configured concurrency above 32 without arbitrary caps or self_limit_hit logs (ADR 0079)", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(concurrency(64, 12)).toBe(64);
    expect(concurrency(128.9, 12)).toBe(128);
    expect(concurrency(0, 12)).toBe(1);
    expect(concurrency(undefined, 12)).toBe(12);
    expect(
      warn.mock.calls.filter(([line]) =>
        String(line).startsWith("[self_limit_hit]"),
      ),
    ).toEqual([]);
  });
});
