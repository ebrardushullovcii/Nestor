import { convertsSalaryCurrency } from "@nestor/contracts";
import { describe, expect, test } from "vitest";

import { createProfileServiceHarness } from "./profile-service.test-support";

describe("convertSalaryCurrency application default", () => {
  test("defaults ON when absent, persists explicit OFF across unrelated updates, and toggles back ON", async () => {
    const { service, seeded } = createProfileServiceHarness();
    await seeded;

    const initial = await service.read();
    expect(initial.settings.convertSalaryCurrency).toBeUndefined();
    expect(convertsSalaryCurrency(initial.settings)).toBe(true);

    await service.updateApplicationDefaults({
      convertSalaryCurrency: false,
    });
    const turnedOff = await service.read();
    expect(turnedOff.settings.convertSalaryCurrency).toBe(false);
    expect(convertsSalaryCurrency(turnedOff.settings)).toBe(false);

    // Updating another default preserves the explicit OFF choice.
    await service.updateApplicationDefaults({
      salaryDisclosure: "answer_from_profile",
    });
    const afterOtherUpdate = await service.read();
    expect(afterOtherUpdate.settings.salaryDisclosure).toBe(
      "answer_from_profile",
    );
    expect(afterOtherUpdate.settings.convertSalaryCurrency).toBe(false);
    expect(convertsSalaryCurrency(afterOtherUpdate.settings)).toBe(false);

    await service.updateApplicationDefaults({
      convertSalaryCurrency: true,
    });
    const turnedOn = await service.read();
    expect(turnedOn.settings.convertSalaryCurrency).toBe(true);
    expect(convertsSalaryCurrency(turnedOn.settings)).toBe(true);
  });
});
