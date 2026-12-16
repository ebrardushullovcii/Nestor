import {
  SPEED_LEVELS,
  hasCustomSpeedLimits,
  resolveSpeedLimits,
  speedLevelOf,
} from "@nestor/contracts";
import { describe, expect, it } from "vitest";

import { createProfileServiceHarness } from "../profile-service.test-support";
import { assistantTestReads } from "../assistant/store-reads.test-support";
import type { AssistantHostPorts } from "../assistant/ports";
import type { AssistantTurnSession } from "../assistant/tool-kit";
import {
  readSettingsTool,
  updateWorkspaceBehaviorTool,
} from "../assistant/tools/settings-tools";

describe("Speed setting", () => {
  it("is Standard by default and saved through the workspace behavior update", async () => {
    const { profileWork } = createProfileServiceHarness();
    const before = await profileWork.read();
    expect(speedLevelOf(before.settings)).toBe("standard");
    expect(hasCustomSpeedLimits(before.settings)).toBe(false);

    const faster = await profileWork.updateWorkspaceBehavior({
      speedLevel: "faster",
    });
    expect(speedLevelOf(faster.settings)).toBe("faster");
    expect(faster.settings.collapseSideMenuWithAssistant).toBe(
      before.settings.collapseSideMenuWithAssistant,
    );
  });

  it("saves exact custom concurrency counts, preserves untouched siblings, and clears cleanly on preset switch or null", async () => {
    const { profileWork } = createProfileServiceHarness();
    const custom = await profileWork.updateWorkspaceBehavior({
      speedLimits: { searchPages: 7, applyAtOnce: 12, waitingPages: 0 },
    });
    expect(resolveSpeedLimits(custom.settings)).toEqual({
      level: "standard",
      custom: true,
      label: "Custom",
      searchPages: 7,
      applyAtOnce: 12,
      waitingPages: 0,
      fitRequests: SPEED_LEVELS.standard.fitRequests,
    });

    // Updating one custom count keeps the others.
    const partial = await profileWork.updateWorkspaceBehavior({
      speedLimits: { waitingPages: 5 },
    });
    expect(resolveSpeedLimits(partial.settings)).toMatchObject({
      custom: true,
      searchPages: 7,
      applyAtOnce: 12,
      waitingPages: 5,
    });

    // Picking a preset clears prior custom overrides.
    const preset = await profileWork.updateWorkspaceBehavior({
      speedLevel: "maximum",
    });
    expect(hasCustomSpeedLimits(preset.settings)).toBe(false);
    expect(resolveSpeedLimits(preset.settings)).toEqual({
      ...SPEED_LEVELS.maximum,
      level: "maximum",
      custom: false,
    });

    // Explicit null clears custom limits back to the active preset.
    await profileWork.updateWorkspaceBehavior({
      speedLimits: { applyAtOnce: 14 },
    });
    const cleared = await profileWork.updateWorkspaceBehavior({
      speedLimits: null,
    });
    expect(hasCustomSpeedLimits(cleared.settings)).toBe(false);
    expect(resolveSpeedLimits(cleared.settings).applyAtOnce).toBe(
      SPEED_LEVELS.maximum.applyAtOnce,
    );
  });

  it("keeps Assistant read_settings, update_workspace_behavior, and undo consistent for custom counts", async () => {
    const { service } = createProfileServiceHarness();
    const ports = {
      ...assistantTestReads(service),
      publishWorkspaceUpdate: () => undefined,
    } as unknown as AssistantHostPorts;
    let lastEntries: unknown[] = [];
    const session = {
      assertCurrent: () => undefined,
      recordChange: (change: { entries: unknown[] }) => {
        lastEntries = change.entries;
        return Promise.resolve({
          receipt: { id: "receipt_speed_custom" },
          part: { type: "notice", kind: "info", text: "ok" },
        });
      },
    } as unknown as AssistantTurnSession;

    await updateWorkspaceBehaviorTool.execute(
      updateWorkspaceBehaviorTool.input.parse({
        speedLimits: { searchPages: 5, applyAtOnce: 10, waitingPages: 2 },
      }),
      { service, session, ports },
    );

    const read = await readSettingsTool.execute({}, { service, session, ports });
    expect((read.data as { speed: unknown }).speed).toMatchObject({
      level: "standard",
      custom: true,
      label: "Custom",
      searchPages: 5,
      applyAtOnce: 10,
      waitingPages: 2,
      customLimits: { searchPages: 5, applyAtOnce: 10, waitingPages: 2 },
    });
    const speedEntries = (
      lastEntries as Array<{ path: string[]; label?: string; [key: string]: unknown }>
    ).filter((entry) => entry.path[0] === "settings" && entry.path[1] === "speedLimits");
    expect(speedEntries.map((entry) => entry.label)).toEqual([
      "Applications at once",
      "Search pages at once",
      "Waiting tabs kept open",
    ]);

    // Undo restores all three overrides back to null (Standard preset).
    const stripped = speedEntries.map((entry) => ({
      ...entry,
      path: entry.path.slice(1),
    }));
    const undone = await service.undoAssistantSettingsChange({
      entries: stripped as never,
    });
    expect(undone.conflictLabels).toEqual([]);
    expect(hasCustomSpeedLimits((await service.read()).settings)).toBe(false);
  });

  it("gives each faster level more pages and applications", () => {
    const { standard, faster, maximum } = SPEED_LEVELS;
    for (const key of ["searchPages", "applyAtOnce", "waitingPages"] as const) {
      expect(faster[key]).toBeGreaterThan(standard[key]);
      expect(maximum[key]).toBeGreaterThan(faster[key]);
    }
  });

  it("sends fit checks at full concurrency at every level", () => {
    // Fit requests are network-bound and cost no memory, so a slower level
    // gains nothing by holding them back.
    const { standard, faster, maximum } = SPEED_LEVELS;
    expect(standard.fitRequests).toBe(maximum.fitRequests);
    expect(faster.fitRequests).toBe(maximum.fitRequests);
  });
});
