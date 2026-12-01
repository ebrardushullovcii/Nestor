import { expect, test } from "vitest";
import { z } from "zod";
import { describeBrowserError } from "./browser-errors";

test("summarizes validation paths and multiline browser errors on one line", () => {
  const parsed = z.object({ actionRef: z.string() }).safeParse({});
  expect(parsed.success).toBe(false);
  if (parsed.success) throw new Error("Expected a validation error");
  const detail = describeBrowserError(parsed.error, "Send preparation failed.");
  expect(detail).toMatch(/Send preparation failed\. \(actionRef: .+\)$/u);
  expect(detail).not.toContain("\n");
  expect(
    describeBrowserError(Error('{\n  "reason": "bad action"\n}'), "Failed."),
  ).toContain('"reason": "bad action"');
});
