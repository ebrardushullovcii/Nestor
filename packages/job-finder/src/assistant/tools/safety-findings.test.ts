import { assistantTestReads } from "../store-reads.test-support";
import { randomUUID } from "node:crypto";
import {
  AiBehaviorPreferenceSchema,
  AssistantContextReferenceSchema,
  JobDetailSchema,
  CandidateAssetSchema,
  AssistantResultSetSchema,
  AssistantMessageSchema,
  browserAgentPermissionsOf,
  type RawApplyPage,
} from "@nestor/contracts";
import { describe, expect, it, vi } from "vitest";

import {
  createSeed,
  createProfileServiceHarness,
} from "../../profile-service.test-support";
import type { AssistantBrowserLease, AssistantHostPorts } from "../ports";
import { ASSISTANT_SYSTEM_PROMPT, buildProfileDigest } from "../prompt";
import type { AssistantTurnSession } from "../tool-kit";
import { recordInstructionTool } from "./application-tools";
import {
  browserOpenTool,
  browserUseApplicationTool,
  browserTools,
} from "./browser-tools";
import {
  editProfileTool,
  PROFILE_EDITING_RULES,
  listDocumentsTool,
  readDocumentTool,
} from "./profile-tools";
import {
  setDefaultResumeLevelTool,
  updateAiBehaviorTool,
  updateApplySettingsTool,
} from "./settings-tools";
import { openInAppTool } from "./workspace-tools";

function world() {
  const { service } = createProfileServiceHarness();
  const changes: unknown[] = [];
  const openInApp = vi.fn<AssistantTurnSession["openInApp"]>(() =>
    Promise.resolve(),
  );
  const publishWorkspaceUpdate = vi.fn();
  const session = {
    conversationId: randomUUID(),
    turnId: randomUUID(),
    signal: new AbortController().signal,
    assertCurrent: () => undefined,
    now: () => "2026-10-04T12:00:00.000Z",
    createId: () => randomUUID(),
    context: null,
    openInApp,
    recordChange: vi.fn(
      (change: Parameters<AssistantTurnSession["recordChange"]>[0]) => {
        changes.push(change);
        return Promise.resolve({
          receipt: {
            id: randomUUID(),
            fieldLabels: change.entries.map((entry) => entry.label),
          },
          part: { type: "notice", kind: "info", text: "Saved" },
        });
      },
    ),
    createResultSet: (
      input: Parameters<AssistantTurnSession["createResultSet"]>[0],
    ) =>
      Promise.resolve(
        AssistantResultSetSchema.parse({
          ...input,
          id: randomUUID(),
          conversationId: "conversation",
          createdAt: "2026-10-04T12:00:00.000Z",
        }),
      ),
  } as unknown as AssistantTurnSession;
  const ports = {
    ...assistantTestReads(service),
    publishWorkspaceUpdate,
  } as unknown as AssistantHostPorts;
  return {
    service,
    session,
    ports,
    changes,
    openInApp,
    publishWorkspaceUpdate,
  };
}

function page(url = "http://127.0.0.1:47950/brindle/jobs/50"): RawApplyPage {
  return {
    url,
    title: "Synthetic job",
    bodyText: "Synthetic job",
    headings: [],
    controls: [],
    actions: [],
    links: [],
    clickables: [],
    openedTabs: [],
    validationErrors: [],
    stepLabel: null,
    loading: false,
  };
}
function lease(raw = page()): AssistantBrowserLease {
  return {
    leaseId: "lease",
    tabId: "retained_form",
    borrowed: true,
    isApplicationBound: () => Promise.resolve(true),
    revoked: new AbortController().signal,
    currentUrl: () => raw.url!,
    childTabIds: () => [],
    release: () => Promise.resolve(),
    hands: {
      readPage: () => Promise.resolve(raw),
      navigate: vi.fn(),
      // Typing now waits once to check the field kept its answer.
      wait: () => Promise.resolve(),
    } as unknown as AssistantBrowserLease["hands"],
  };
}

describe("R3 assistant safety findings", () => {
  it("R3-007 opens an unrelated lookup in a new tab and never navigates the lent form", async () => {
    const ctx = world();
    const tab = lease();
    ctx.ports.browser = { visibleTab: () => null, lease: vi.fn() };
    const browserLease = vi.fn(() => Promise.resolve(tab));
    ctx.session.browserLease = browserLease;
    const result = await browserOpenTool.execute({ url: page().url! }, ctx);
    expect(browserLease).toHaveBeenCalledWith({
      openUrl: page().url,
      newTab: true,
    });
    expect(tab.hands.navigate).not.toHaveBeenCalled();
    expect(result.summary).toContain("new tab shows");
    await expect(
      browserTools
        .find((tool) => tool.name === "browser_navigate")!
        .execute({ url: "http://127.0.0.1:47950/brindle/" }, ctx),
    ).rejects.toThrow("This tab holds a prepared application");
    await expect(
      browserTools
        .find((tool) => tool.name === "browser_go_back")!
        .execute({}, ctx),
    ).rejects.toThrow("This tab holds a prepared application");
    for (const name of [
      "browser_follow_link",
      "browser_click",
      "browser_press_key",
      "browser_type",
      "browser_select",
      "browser_set_checkbox",
    ]) {
      await expect(
        browserTools
          .find((tool) => tool.name === name)!
          .execute({ ref: "unrelated", key: "Control+Enter" }, ctx),
      ).rejects.toThrow("This tab holds a prepared application");
    }
    expect(tab.hands.navigate).not.toHaveBeenCalled();
  });

  it("an ordinary lent tab accepts click, type and navigate", async () => {
    const ctx = world();
    const raw = page();
    raw.clickables = [
      {
        index: 0,
        label: "Expand details",
        disabled: false,
        role: "button",
        tagName: "div",
        visible: true,
        topOffset: 0,
      },
    ];
    const tab = lease(raw);
    tab.isApplicationBound = () => Promise.resolve(false);
    const click = vi.fn(() =>
      Promise.resolve({ ok: true as const, observedValue: "Expanded" }),
    );
    const type = vi.fn(() =>
      Promise.resolve({ ok: true as const, observedValue: "Synthetic" }),
    );
    const navigate = vi.fn(() =>
      Promise.resolve({ ok: true as const, url: raw.url! }),
    );
    tab.hands.clickElement = click;
    tab.hands.fillText = type;
    tab.hands.navigate = navigate;
    ctx.ports.browser = { visibleTab: () => null, lease: vi.fn() };
    ctx.session.browserLease = () => Promise.resolve(tab);
    for (const [name, input] of [
      ["browser_click", { ref: "e0" }],
      ["browser_type", { ref: "c0", text: "Synthetic" }],
      ["browser_navigate", { url: raw.url! }],
    ] as const) {
      await browserTools
        .find((tool) => tool.name === name)!
        .execute(input, ctx);
    }
    expect(click).toHaveBeenCalledWith("e0");
    expect(type).toHaveBeenCalledWith("c0", "Synthetic");
    expect(navigate).toHaveBeenCalledWith(raw.url);
  });

  it("final send stays refused on an application-bound tab, while listing-page Apply now clicks work on an unbound tab", async () => {
    // 1. Application-bound tab with applicationResultId: refuses final submit & Enter.
    {
      const ctx = world();
      const raw = page();
      raw.actions = [
        {
          index: 0,
          label: "Submit application",
          visible: true,
          disabled: false,
        },
      ];
      const tab = {
        ...lease(raw),
        applicationResultId: "application_1_attempt_1",
      };
      tab.isApplicationBound = () => Promise.resolve(true);
      const click = vi.fn();
      const key = vi.fn();
      tab.hands.clickElement = click;
      tab.hands.pressKey = key;
      ctx.ports.browser = { visibleTab: () => null, lease: vi.fn() };
      ctx.session.browserLease = () => Promise.resolve(tab);
      for (const [name, input] of [
        ["browser_click", { ref: "a0" }],
        ["browser_press_key", { key: "Control+Enter" }],
      ] as const) {
        const result = await browserTools
          .find((tool) => tool.name === name)!
          .execute(input, ctx);
        expect(result.status).toBe("refused");
        expect(result.summary).toContain("apply_to_jobs");
        expect(result.summary).toContain("send_application");
        expect(result.summary).not.toContain("send_applications");
      }
      expect(click).not.toHaveBeenCalled();
      expect(key).not.toHaveBeenCalled();
    }

    // 2. Application-bound tab without applicationResultId: rejects writes.
    {
      const ctx = world();
      const raw = page();
      raw.actions = [
        {
          index: 0,
          label: "Submit application",
          visible: true,
          disabled: false,
        },
      ];
      const tab = lease(raw);
      tab.isApplicationBound = () => Promise.resolve(true);
      ctx.ports.browser = { visibleTab: () => null, lease: vi.fn() };
      ctx.session.browserLease = () => Promise.resolve(tab);
      for (const [name, input] of [
        ["browser_click", { ref: "a0" }],
        ["browser_press_key", { key: "Control+Enter" }],
      ] as const) {
        const error = await browserTools
          .find((tool) => tool.name === name)!
          .execute(input, ctx)
          .catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(Error);
        const message = (error as Error).message;
        expect(message).toContain("This tab holds a prepared application");
        expect(message).toContain("browser_use_application");
        expect(message).toContain("open_application");
        expect(message).not.toContain("retry_application");
      }
    }

    // 3. Ordinary unbound listing tab: clicking "Apply now" is NOT blocked by keyword classification.
    {
      const ctx = world();
      const raw = page();
      raw.actions = [
        {
          index: 0,
          label: "Apply now",
          visible: true,
          disabled: false,
        },
      ];
      const tab = lease(raw);
      tab.isApplicationBound = () => Promise.resolve(false);
      const clickElement = vi.fn(() =>
        Promise.resolve({ ok: true as const, observedValue: "Apply now" }),
      );
      tab.hands.clickElement = clickElement;
      ctx.ports.browser = { visibleTab: () => null, lease: vi.fn() };
      ctx.session.browserLease = () => Promise.resolve(tab);
      const result = await browserTools
        .find((tool) => tool.name === "browser_click")!
        .execute({ ref: "a0" }, ctx);
      expect(result.status).not.toBe("refused");
      expect(clickElement).toHaveBeenCalledWith("a0");
    }
  });

  it.each(["ready", "stopped"] as const)(
    "reads a %s application's exact retained form without leasing, showing or focusing a tab",
    async (state) => {
      const ctx = world();
      ctx.ports.readCommand = vi.fn(() =>
        Promise.resolve([{ id: 7, attempt: 2, state }]),
      ) as unknown as AssistantHostPorts["readCommand"];
      const visibleTab = vi.fn();
      const inspectApplication = vi.fn(() =>
        Promise.resolve(page("http://127.0.0.1:47950/spruce/apply/1")),
      );
      const leaseTab = vi.fn();
      ctx.ports.browser = { visibleTab, lease: leaseTab, inspectApplication };
      const browserLease = vi.fn();
      ctx.session.browserLease = browserLease;
      const observed = await browserUseApplicationTool.execute(
        { jobId: "3" },
        ctx,
      );
      expect(inspectApplication).toHaveBeenCalledWith(
        "application_7_attempt_2",
      );
      expect(browserLease).not.toHaveBeenCalled();
      expect(leaseTab).not.toHaveBeenCalled();
      expect(visibleTab).not.toHaveBeenCalled();
      expect(observed.data).toMatchObject({
        url: "http://127.0.0.1:47950/spruce/apply/1",
      });
      expect(observed.summary).toContain("nothing was sent");
    },
  );

  it("refuses to inspect an application being sent or already sent", async () => {
    const ctx = world();
    for (const state of ["submitting", "submitted"]) {
      ctx.ports.readCommand = vi.fn(() =>
        Promise.resolve([{ id: 7, attempt: 2, state }]),
      ) as unknown as AssistantHostPorts["readCommand"];
      const inspectApplication = vi.fn();
      ctx.ports.browser = {
        visibleTab: vi.fn(),
        lease: vi.fn(),
        inspectApplication,
      };
      await expect(
        browserUseApplicationTool.execute({ jobId: "3" }, ctx),
      ).rejects.toThrow("no prepared form");
      expect(inspectApplication).not.toHaveBeenCalled();
    }
  });

  it("R3-008 preserves job sites across separate preference changes", async () => {
    const ctx = world();
    const before = await ctx.service.read();
    expect(before.enabledSiteCount).toBeGreaterThan(0);
    const behavior = AiBehaviorPreferenceSchema.parse(
      before.settings.aiBehavior ?? {},
    );
    await updateAiBehaviorTool.execute(
      updateAiBehaviorTool.input.parse({
        aiBehavior: {
          ...behavior,
          jobSearch: {
            ...behavior.jobSearch,
            remoteCountsAsAnyLocation: false,
          },
        },
      }),
      ctx,
    );
    await editProfileTool.execute(
      {
        summary: "Search budget",
        mode: "apply",
        operations: [
          {
            operation: "replace_search_preferences_fields",
            value: { minimumSalaryUsd: 120 },
          },
        ],
      },
      ctx,
    );
    const after = await ctx.service.read();
    expect(after.enabledSiteCount).toEqual(before.enabledSiteCount);
    expect(after.searchPreferences.minimumSalaryUsd).toBe(120);
    await editProfileTool.execute(
      {
        summary: "Two narrow budget updates",
        mode: "apply",
        operations: [
          {
            operation: "replace_search_preferences_fields",
            value: { minimumSalaryUsd: 121 },
          },
          {
            operation: "replace_search_preferences_fields",
            value: { targetSalaryUsd: 400 },
          },
        ],
      },
      ctx,
    );
    const combined = await ctx.service.read();
    expect(combined.searchPreferences.minimumSalaryUsd).toBe(121);
    expect(combined.enabledSiteCount).toEqual(before.enabledSiteCount);
    expect(JSON.stringify(ctx.changes)).not.toContain('"field":"targets"');
    expect(JSON.stringify(ctx.changes)).not.toContain(
      '"label":"Removed targets"',
    );
  });

  it("R3-056 refuses an invisible full-name-only save and returns the saved Basics name", async () => {
    const ctx = world();
    await expect(
      editProfileTool.execute(
        {
          summary: "Name",
          mode: "apply",
          operations: [
            {
              operation: "replace_identity_fields",
              value: { fullName: "Sam Okoro" },
            },
          ],
        },
        ctx,
      ),
    ).rejects.toThrow("firstName");
    const result = await editProfileTool.execute(
      {
        summary: "Name",
        mode: "apply",
        operations: [
          {
            operation: "replace_identity_fields",
            value: {
              fullName: "Sam Okoro",
              firstName: "Sam",
              lastName: "Okoro",
            },
          },
        ],
      },
      ctx,
    );
    expect(result.data).toMatchObject({
      savedIdentity: {
        fullName: "Sam Okoro",
        firstName: "Sam",
        lastName: "Okoro",
      },
    });
    expect((await ctx.service.read()).profile).toMatchObject({
      firstName: "Sam",
      lastName: "Okoro",
    });
  });

  it("R3-151 saves and reads both supported language records rather than crediting an import count", async () => {
    const ctx = world();
    const result = await editProfileTool.execute(
      {
        summary: "Languages from the supplied resume",
        mode: "apply",
        operations: [
          {
            operation: "upsert_language_record",
            record: { language: "English", proficiency: "native" },
          },
          {
            operation: "upsert_language_record",
            record: { language: "French", proficiency: "intermediate" },
          },
        ],
      },
      ctx,
    );
    expect(result.data).toMatchObject({
      savedLanguages: [
        expect.objectContaining({ language: "English", proficiency: "native" }),
        expect.objectContaining({
          language: "French",
          proficiency: "intermediate",
        }),
      ],
    });
    expect(PROFILE_EDITING_RULES).toContain(
      "compare work history, education, skills, links and spoken languages",
    );
  });

  it("R3-123 sets the new-job default to Tailored and reads it back", async () => {
    const ctx = world();
    await setDefaultResumeLevelTool.execute({ level: "light" }, ctx);
    const result = await setDefaultResumeLevelTool.execute(
      { level: "tailored" },
      ctx,
    );
    expect(result.data).toMatchObject({ defaultResumeLevel: "tailored" });
    expect((await ctx.service.read()).searchPreferences.tailoringMode).toBe(
      "balanced",
    );
    // Reset the selected seed job to a discovered job before shortlisting under the saved default.
    const seed = createSeed();
    seed.savedJobs = [
      {
        ...seed.savedJobs[0]!,
        status: "discovered",
        resumeTailoringMode: null,
        resumeApplicationMode: null,
      },
    ];
    const fresh = createProfileServiceHarness({ seed }).service;
    await setDefaultResumeLevelTool.execute(
      { level: "light" },
      {
        ...ctx,
        service: fresh,
        ports: { ...ctx.ports, ...assistantTestReads(fresh) },
      },
    );
    await setDefaultResumeLevelTool.execute(
      { level: "tailored" },
      {
        ...ctx,
        service: fresh,
        ports: { ...ctx.ports, ...assistantTestReads(fresh) },
      },
    );
  });

  it("R3-137 / R3-119 opens Background and rejects a resume destination masquerading as Applications", async () => {
    const ctx = world();
    const result = await openInAppTool.execute(
      { screen: "profile", section: "background" },
      ctx,
    );
    expect(ctx.openInApp).toHaveBeenCalledWith(
      "/job-finder/profile?section=background",
    );
    expect(result.summary).toContain("not confirmed");
    await expect(
      openInAppTool.execute(
        { screen: "applications", resume: true, jobId: 7 },
        ctx,
      ),
    ).rejects.toThrow("Resumes are shown only in Shortlisted");
    await openInAppTool.execute({ screen: "applications" }, ctx);
    expect(ctx.openInApp).toHaveBeenLastCalledWith("/job-finder/applications");
  });

  it("names a Find jobs job's real screen instead of directing another navigation when its resume is requested", async () => {
    const ctx = world();
    const posting = createSeed().savedJobs[0]!;
    const job = JobDetailSchema.parse({
      ...posting,
      id: 1,
      title: "Senior Product Designer",
      company: "Northwind Labs",
      description: "Synthetic listing.",
      url: posting.canonicalUrl,
      applyUrl: null,
      workModes: posting.workMode,
      stage: "found",
      stageChangedAt: posting.discoveredAt,
      stageNote: null,
      fitScore: null,
      fitSummary: null,
      searchId: null,
      sourceLabel: "Employer",
      sourceCount: 1,
      seenAt: posting.discoveredAt,
      foundAt: posting.discoveredAt,
      seniority: null,
      employmentType: null,
      salary: null,
      facts: {},
      fit: null,
      sightings: [],
    });
    const getJob = {
      name: "get_job",
      execute: vi.fn(() => Promise.resolve({ summary: "", data: job })),
    };
    const withJob = { ...ctx, ports: { ...ctx.ports, commands: [getJob] } };
    const refusal = openInAppTool.execute(
      { screen: "shortlisted", jobId: 1, resume: true },
      withJob as unknown as typeof ctx,
    );
    await expect(refusal).rejects.toThrow(
      /Senior Product Designer at Northwind Labs is in Find jobs \(stage found\), not Shortlisted\. Only Shortlisted jobs have resumes/u,
    );
    await expect(refusal).rejects.not.toThrow(/Choose its current stage/u);
    expect(ctx.openInApp).not.toHaveBeenCalled();
  });

  it("says when its navigation put the discard dialog in front of unsaved Profile typing", async () => {
    const ctx = world();
    ctx.openInApp.mockResolvedValue({
      displayedRoute: "/job-finder/profile",
      section: null,
      overlay: "dialog",
      status: "blocked",
      reason: "The requested page has not been displayed.",
    });
    const profileCtx = {
      ...ctx,
      session: {
        ...ctx.session,
        context: AssistantContextReferenceSchema.parse({
          screen: "profile",
          route: "/job-finder/profile",
          capturedAt: "2026-10-04T12:00:00.000Z",
          editor: {
            editor: "profile",
            section: "basics",
            dirtyFields: ["headline"],
          },
        }),
      },
    } as typeof ctx;
    const left = await openInAppTool.execute(
      { screen: "settings", settingsSection: "application-defaults" },
      profileCtx,
    );
    expect(left.summary).toContain("not confirmed: The requested page has not been displayed. Do not claim");
    expect(left.summary).toContain("dialog asking whether to discard them");
    const tab = await openInAppTool.execute(
      { screen: "profile", section: "background" },
      profileCtx,
    );
    expect(tab.summary).not.toContain("discard");
    expect(ASSISTANT_SYSTEM_PROMPT).toContain(
      "unless that would leave Profile with unsaved edits",
    );
  });

  it("opens the requested Needs you state and rejects task IDs on another screen", async () => {
    const ctx = world();
    const needsView = {
      tab: "saved" as const,
      text: "notice",
      focusId: 7,
      selectedIds: [7],
    };
    await openInAppTool.execute({ screen: "needs_you", needsView }, ctx);
    const route = new URL(
      ctx.openInApp.mock.calls[0]![0],
      "https://nestor.local",
    );
    expect(route.pathname).toBe("/job-finder/actions");
    expect(JSON.parse(route.searchParams.get("needs")!)).toEqual(needsView);
    await expect(
      openInAppTool.execute({ screen: "applications", needsView }, ctx),
    ).rejects.toThrow("requires screen needs_you");
    expect(ctx.openInApp).toHaveBeenCalledTimes(1);
  });

  it("opens Settings anchors and resume modes only on their matching destinations", async () => {
    expect(
      openInAppTool.input.safeParse({
        screen: "settings",
        settingsSectoin: "application-authority",
      }).success,
    ).toBe(false);
    for (const columns of [[], ["status", "status"]])
      expect(
        openInAppTool.input.safeParse({
          screen: "applications",
          applicationView: { columns },
        }).success,
      ).toBe(false);
    const ctx = world();
    await openInAppTool.execute(
      { screen: "settings", settingsSection: "application-authority" },
      ctx,
    );
    expect(ctx.openInApp).toHaveBeenLastCalledWith(
      "/job-finder/settings#settings-application-authority",
    );
    await expect(
      openInAppTool.execute(
        { screen: "profile", settingsSection: "application-authority" },
        ctx,
      ),
    ).rejects.toThrow("requires screen settings");
    await expect(
      openInAppTool.execute({ screen: "shortlisted", resumeMode: "edit" }, ctx),
    ).rejects.toThrow("requires resume=true");
  });

  it("R3-126 changes letters and Ask before sending while preserving the resume approach", async () => {
    const ctx = world();
    const before = await ctx.service.read();
    const behavior = AiBehaviorPreferenceSchema.parse(
      before.settings.aiBehavior ?? {},
    );
    await updateAiBehaviorTool.execute(
      updateAiBehaviorTool.input.parse({
        aiBehavior: {
          ...behavior,
          applying: {
            ...behavior.applying,
            coverLetterPolicy: "when_possible",
          },
        },
      }),
      ctx,
    );
    const result = await updateApplySettingsTool.execute(
      updateApplySettingsTool.input.parse({
        applicationAutomationMode: "confirm_before_submit",
      }),
      ctx,
    );
    const after = await ctx.service.read();
    expect(result.data).toMatchObject({
      savedSettings: { applicationAutomationMode: "confirm_before_submit" },
    });
    expect(after.settings.aiBehavior?.applying.coverLetterPolicy).toBe(
      "when_possible",
    );
    expect(after.searchPreferences.tailoringMode).toBe(
      before.searchPreferences.tailoringMode,
    );
    expect(after.settings.resumeApplicationMode).toBe(
      before.settings.resumeApplicationMode,
    );
    expect(ASSISTANT_SYSTEM_PROMPT).toContain(
      "'Always ask me before sending' means confirm_before_submit",
    );
  });

  it("R3-068 / R3-057 gives known privacy controls without inventing a current-pay switch", () => {
    expect(ASSISTANT_SYSTEM_PROMPT).toContain(
      "Settings > Delete everything > Reset everything",
    );
    expect(ASSISTANT_SYSTEM_PROMPT).toContain(
      "Applications offers CSV export for its current filter",
    );
    expect(ASSISTANT_SYSTEM_PROMPT).toContain(
      "AI features send relevant resume/profile text",
    );
    expect(ASSISTANT_SYSTEM_PROMPT).toContain(
      "Provider retention and training policies depend",
    );
    expect(ASSISTANT_SYSTEM_PROMPT).toContain("Settings > Applying");
    expect(ASSISTANT_SYSTEM_PROMPT).toContain(
      "expected and current pay questions",
    );
    expect(ASSISTANT_SYSTEM_PROMPT).not.toContain(
      "does not expose that pay control",
    );
  });
});

it("partial AI settings never restore withdrawn declaration approvals", async () => {
  const ctx = world();
  const before = await ctx.service.read();
  await ctx.service.updateAiBehavior({
    aiBehavior: {
      applying: { preApprovedDeclarations: [] },
      profileAssistant: { replyStyle: "conversational" },
    },
  });
  const saved = await ctx.service.read();
  const patch = updateAiBehaviorTool.input.parse({
    aiBehavior: { applying: { coverLetterPolicy: "when_possible" } },
  });
  expect(patch.aiBehavior?.applying).not.toHaveProperty(
    "preApprovedDeclarations",
  );
  await updateAiBehaviorTool.execute(patch, ctx);
  const after = await ctx.service.read();
  expect(after.settings.aiBehavior?.applying.preApprovedDeclarations).toEqual(
    [],
  );
  expect(after.settings.aiBehavior?.applying.coverLetterPolicy).toBe(
    "when_possible",
  );
  expect(after.settings.aiBehavior?.profileAssistant).toEqual(
    saved.settings.aiBehavior?.profileAssistant,
  );
  expect(after.settings.aiBehavior?.jobSearch).toEqual(
    saved.settings.aiBehavior?.jobSearch,
  );
  expect(after.searchPreferences.tailoringMode).toBe(
    before.searchPreferences.tailoringMode,
  );
  await ctx.service.updateAiBehavior({
    aiBehavior: { jobSearch: { selectivity: "wide_net" } },
  });
  expect(
    (await ctx.service.read()).settings.aiBehavior?.applying
      .preApprovedDeclarations,
  ).toEqual([]);
});

it("browser permissions start off and save one at a time without touching other AI settings", async () => {
  const ctx = world();
  const before = await ctx.service.read();
  expect(browserAgentPermissionsOf(before.settings)).toEqual({
    solveCaptchas: false,
    googleSignIn: false,
    signIn: false,
    createAccounts: false,
  });
  await ctx.service.updateAiBehavior({
    aiBehavior: { browserPermissions: { solveCaptchas: true } },
  });
  await ctx.service.updateAiBehavior({
    aiBehavior: {
      browserPermissions: { createAccounts: true },
      applying: { coverLetterPolicy: "when_possible" },
    },
  });
  const after = await ctx.service.read();
  expect(browserAgentPermissionsOf(after.settings)).toEqual({
    solveCaptchas: true,
    googleSignIn: false,
    signIn: false,
    createAccounts: true,
  });
  expect(after.settings.aiBehavior?.applying.preApprovedDeclarations).toEqual(
    before.settings.aiBehavior?.applying.preApprovedDeclarations,
  );
  expect(after.settings.aiBehavior?.profileAssistant).toEqual(
    before.settings.aiBehavior?.profileAssistant,
  );
  // An edit to another group never turns a permission back off.
  await ctx.service.updateAiBehavior({
    aiBehavior: { jobSearch: { remoteCountsAsAnyLocation: false } },
  });
  expect(
    browserAgentPermissionsOf((await ctx.service.read()).settings),
  ).toEqual({
    solveCaptchas: true,
    signIn: false,
    googleSignIn: false,
    createAccounts: true,
  });
});

it("the sidebar exposes permission changes and describes the current saved choices", async () => {
  const ctx = world();
  // A new profile starts with full access; the sidebar can turn each off.
  const fresh = await ctx.ports.readPersonalState();
  expect(buildProfileDigest(fresh)).toContain(
    "website sign-in ON; Google sign-in/sign-up ON; CAPTCHA ON; account creation ON",
  );
  await updateAiBehaviorTool.execute(
    updateAiBehaviorTool.input.parse({
      aiBehavior: {
        browserPermissions: {
          signIn: false,
          googleSignIn: false,
          solveCaptchas: false,
          createAccounts: false,
        },
      },
    }),
    ctx,
  );
  const before = await ctx.ports.readPersonalState();
  expect(buildProfileDigest(before)).toContain(
    "website sign-in OFF; Google sign-in/sign-up OFF; CAPTCHA OFF; account creation OFF",
  );
  const schema = updateAiBehaviorTool.parameters.properties.aiBehavior as {
    properties: { browserPermissions: { properties: Record<string, unknown> } };
  };
  expect(
    Object.keys(schema.properties.browserPermissions.properties).sort(),
  ).toEqual(["createAccounts", "googleSignIn", "signIn", "solveCaptchas"]);
  await updateAiBehaviorTool.execute(
    updateAiBehaviorTool.input.parse({
      aiBehavior: {
        browserPermissions: {
          signIn: true,
          googleSignIn: true,
          solveCaptchas: true,
          createAccounts: true,
        },
      },
    }),
    ctx,
  );
  const enabled = await ctx.ports.readPersonalState();
  expect(buildProfileDigest(enabled)).toContain(
    "website sign-in ON; Google sign-in/sign-up ON; CAPTCHA ON; account creation ON",
  );
  expect(enabled.settings.aiBehavior?.applying.preApprovedDeclarations).toEqual(
    before.settings.aiBehavior?.applying.preApprovedDeclarations,
  );
  await updateAiBehaviorTool.execute(
    updateAiBehaviorTool.input.parse({
      aiBehavior: { browserPermissions: { googleSignIn: false } },
    }),
    ctx,
  );
  expect(
    browserAgentPermissionsOf((await ctx.ports.readPersonalState()).settings),
  ).toEqual({
    signIn: true,
    googleSignIn: false,
    solveCaptchas: true,
    createAccounts: true,
  });
  expect(ASSISTANT_SYSTEM_PROMPT).toContain(
    "use update_ai_behavior only for an explicit request",
  );
  expect(ASSISTANT_SYSTEM_PROMPT).toContain("Passwords stay in the vault");
  expect(ASSISTANT_SYSTEM_PROMPT).not.toContain(
    "Sign-in, CAPTCHA, MFA and account creation stay with the person",
  );
});

it("file listing continuation reaches files beyond the first sixty without exposing paths", async () => {
  const ctx = world();
  ctx.ports.listDocuments = () =>
    Promise.resolve(
      Array.from({ length: 130 }, (_, index) =>
        CandidateAssetSchema.parse({
          id: `synthetic_${index}`,
          kind: "other",
          originalName: `synthetic_${index}.txt`,
          mime: "text/plain",
          byteSize: 10,
          sha256: "a".repeat(64),
          createdAt: "2026-11-06T00:00:00.000Z",
          sensitivity: "sensitive",
          consentScope: "private_storage_only",
          retention: "until_deleted",
        }),
      ),
    );
  const ids: string[] = [];
  const omissions: number[] = [];
  let input: { offset?: number; limit?: number } | null = {};
  do {
    const result = await listDocumentsTool.execute(
      listDocumentsTool.input.parse(input),
      ctx,
    );
    const page = result.data as {
      documents: Array<{ id: string }>;
      omittedCount: number;
      nextRead: { offset: number; limit: number } | null;
    };
    ids.push(...page.documents.map((document) => document.id));
    omissions.push(page.omittedCount);
    expect(JSON.stringify(result.data)).not.toContain("storagePath");
    input = page.nextRead;
  } while (input);
  expect(ids).toEqual(
    Array.from({ length: 130 }, (_, index) => `synthetic_${index}`),
  );
  expect(omissions).toEqual([70, 10, 0]);
});

it("file text continuation reaches the end of a long document with no missing characters", async () => {
  const ctx = world();
  const original = `Introduction\n${"Synthetic evidence. ".repeat(1600)}\nFinal qualification.`;
  ctx.ports.readDocumentText = () => Promise.resolve(original);
  type ReadPageInput = { documentId: string; offset?: number; length?: number };
  let input: ReadPageInput | null = { documentId: "synthetic" };
  const pieces: string[] = [];
  do {
    const result = await readDocumentTool.execute(
      readDocumentTool.input.parse(input),
      ctx,
    );
    const page = result.data as {
      text: string;
      omittedCount: number;
      totalCharacters: number;
      nextRead: ReadPageInput | null;
    };
    pieces.push(page.text);
    expect(page.totalCharacters).toBe(original.length);
    if (!page.nextRead) expect(page.omittedCount).toBe(0);
    input = page.nextRead;
  } while (input);
  expect(pieces.length).toBeGreaterThan(2);
  expect(pieces.join("")).toBe(original);
  expect(
    readDocumentTool.input.safeParse({ documentId: "synthetic", offset: -1 })
      .success,
  ).toBe(false);
});

it("refuses unmentioned jobs in second person without echoing internal ids", async () => {
  const ctx = world();
  ctx.session.sourceMessage = AssistantMessageSchema.parse({
    id: "message",
    conversationId: "conversation",
    role: "user",
    origin: "sidebar",
    createdAt: "2026-10-05T12:00:00Z",
    parts: [{ type: "text", text: "Send these" }],
  });
  ctx.session.listResultSets = () => Promise.resolve([]);
  await expect(
    recordInstructionTool.execute(
      {
        action: "prepare_and_send",
        jobIds: ["job_target_site_27"],
        quote: "Send these",
        constraints: [],
      },
      ctx,
    ),
  ).rejects.toThrow("None of those jobs were in your message");
});

it("scopes the sidebar's external-send limits to its tools and keeps one uncertain-send rule (ADR 0079 mechanic 4)", () => {
  const prompt = ASSISTANT_SYSTEM_PROMPT;
  expect(prompt).toContain(
    "Before saying an external action is unavailable, check load_tools.",
  );
  expect(prompt).toContain(
    "Apply sends authorized applications, including mailto: postings, through the send ledger (apply_to_jobs, send_application).",
  );
  expect(prompt).toContain("offer copy-ready wording");
  expect(prompt).toContain(
    "Never bypass the send ledger or a missing sending tool by working through browser tabs.",
  );
  expect(prompt).not.toContain(
    "Nestor cannot send email from a personal inbox",
  );
  expect(prompt).toContain(
    "An uncertain send is a ledger fact. Never retry it automatically or repair it by changing authority.",
  );
  expect(prompt).toContain("point the person to Check with AI");
  expect(prompt).toContain(
    "any later send needs a fresh decision under the current authority",
  );
  expect(prompt).not.toContain("the person checks and records the outcome");
  expect(prompt.match(/uncertain send/gu)).toHaveLength(1);
});
