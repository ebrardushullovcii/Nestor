import type { Page } from "playwright";
import { describe, expect, it, vi } from "vitest";

import { pointerPage } from "./page-image-input";

function mockPage() {
  const move = vi.fn().mockResolvedValue(undefined);
  const click = vi.fn().mockResolvedValue(undefined);
  const down = vi.fn().mockResolvedValue(undefined);
  const up = vi.fn().mockResolvedValue(undefined);
  const waitForTimeout = vi.fn().mockResolvedValue(undefined);
  const page = {
    mouse: { move, click, down, up },
    waitForTimeout,
    url: () => "https://jobs.example.test/apply",
    on: vi.fn(),
    off: vi.fn(),
    isClosed: () => false,
    evaluate: vi.fn().mockResolvedValue(undefined),
    context: () => ({
      on: vi.fn(),
      off: vi.fn(),
      pages: () => [],
    }),
  } as unknown as Page;
  return { page, move, click, down, up, waitForTimeout };
}

describe("pointerPage smooth movement", () => {
  it("moves smoothly with multi-step interpolation before clicking", async () => {
    const { page, move, click } = mockPage();
    const result = await pointerPage(page, {
      action: "click",
      x: 420,
      y: 310,
    });

    expect(result).toMatchObject({ ok: true, observedValue: "click" });
    expect(move).toHaveBeenCalledTimes(1);
    const [x, y, options] = move.mock.calls[0] as [
      number,
      number,
      { steps?: number } | undefined,
    ];
    expect(x).toBe(420);
    expect(y).toBe(310);
    expect(options?.steps).toBeGreaterThanOrEqual(8);
    expect(options?.steps).toBeLessThanOrEqual(25);
    expect(click).toHaveBeenCalledWith(420, 310, { delay: 35 });
  });

  it("drags smoothly across multiple interpolated steps and finishes at the exact endpoint", async () => {
    const { page, move, down, up, waitForTimeout } = mockPage();
    const result = await pointerPage(page, {
      action: "drag",
      x: 100,
      y: 200,
      endX: 340,
      endY: 200,
      durationMs: 25,
    });

    expect(result).toMatchObject({ ok: true, observedValue: "drag" });
    expect(down).toHaveBeenCalledOnce();
    expect(up).toHaveBeenCalledOnce();
    expect(waitForTimeout).toHaveBeenCalledWith(25);
    // Initial approach move + 2-segment curved drag moves
    expect(move).toHaveBeenCalledTimes(3);
    const approach = move.mock.calls[0] as [number, number, { steps?: number }];
    const mid = move.mock.calls[1] as [number, number, { steps?: number }];
    const end = move.mock.calls[2] as [number, number, { steps?: number }];
    expect(approach[0]).toBe(100);
    expect(approach[1]).toBe(200);
    expect(approach[2].steps).toBeGreaterThanOrEqual(8);
    expect(mid[2].steps).toBeGreaterThanOrEqual(2);
    expect(end[0]).toBe(340);
    expect(end[1]).toBe(200);
    expect(end[2].steps).toBeGreaterThanOrEqual(2);
    expect(mid[2].steps! + end[2].steps!).toBeGreaterThanOrEqual(16);
  });

  it("holds cleanly and still releases mouse up if an error occurs mid-drag", async () => {
    const { page, move, down, up } = mockPage();
    move
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("Target closed"));
    const result = await pointerPage(page, {
      action: "drag",
      x: 50,
      y: 60,
      endX: 180,
      endY: 90,
    });

    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.error).toBe(
      "The browser pointer action failed: The browser tab Job Finder was working in was closed. Look at the page again.",
    );
    expect(down).toHaveBeenCalledOnce();
    expect(up).toHaveBeenCalledOnce();
  });

  it("keeps a browser refusal's reason and leaves page addresses out", async () => {
    const { page, click } = mockPage();
    click.mockRejectedValueOnce(
      new Error(
        "Protocol error (Input.dispatchMouseEvent): Frame https://ats.example.test/apply?email=riley%40example.test was not found",
      ),
    );
    const result = await pointerPage(page, { action: "click", x: 10, y: 20 });

    expect(result.ok).toBe(false);
    const error = result.ok ? "" : result.error;
    expect(error).toBe(
      "The browser pointer action failed: The browser refused the input (Protocol error (Input.dispatchMouseEvent): Frame [address] was not found). Look at the page again.",
    );
    expect(error).not.toContain("riley");
  });

  it("reports a truthful timeout message when pointer input hits connection-idle or timeout on an unresponsive frame", async () => {
    const { page, click } = mockPage();
    click.mockRejectedValueOnce(
      new Error("Page connection idle for 15000ms during pointer click"),
    );
    const result = await pointerPage(page, {
      action: "click",
      x: 220,
      y: 180,
    });

    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.error).toBe(
      "The browser pointer action timed out waiting for the page or embedded frame to respond; look at the page again.",
    );
  });
});
