import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes, createCipheriv, createDecipheriv } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import type { IpcMain, IpcMainEvent, WebContents } from "electron";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import {
  APPLY_CONTROL_SELECTOR,
  browserAgentPermissionsOf,
  CandidateProfileSchema,
  type ApplyRawPageHands,
  type BrowserPasswordFill,
  type JobFinderSettings,
  type JobSearchPreferences,
  type JobSiteProfileReport,
} from "@nestor/contracts";
import { createBrowserPasswordRepository } from "@nestor/db";
import { createApplicationStore } from "@nestor/db/applications";
import { createJobSitesStore, openJobStore } from "@nestor/db/job-store";
import {
  createApplyPageHands,
  runApplyAgent,
  type ApplyAgentConfig,
} from "@nestor/browser-agent";
import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import { createPlaywrightApplyPageSession } from "@nestor/browser-runtime/apply-page";
import { createSiteProfileService } from "@nestor/job-finder/profile-service";
import { PasswordVault, type PasswordEncryption } from "./password-vault";
import { BrowserPasswords } from "./browser-passwords";
vi.mock("electron", () => ({ app: {}, safeStorage: {} }));

/**
 * The whole reusable job-site account journey on a local candidate board:
 * Nestor signs up with the person's address and a vault password, verifies
 * the emailed code, fills the profile and uploads the original CV, reports it
 * beside the job source for review, and later Easy Applies with that same
 * login, including after the board ends the session. The model's turns are
 * scripted; the vault, browser, setup service and store are the real ones.
 */

const repoRoot = resolve(import.meta.dirname, "../../../../../..");
const email = "synthetic@example.test";
let server: ChildProcess, browser: Browser, base: string, work: string;
beforeAll(async () => {
  work = mkdtempSync(join(tmpdir(), "site-account-replica-"));
  server = spawn(
    process.execPath,
    [resolve(repoRoot, "apps/desktop/test-fixtures/job-sites/serve.mjs")],
    {
      windowsHide: true,
      env: {
        ...process.env,
        PORT: "0",
        NESTOR_FIXTURE_SUBMISSIONS_LOG: join(work, "posts.log"),
      },
    },
  );
  base = await new Promise<string>((done, reject) => {
    server.stderr!.on("data", (chunk: Buffer) => {
      const url = /http:\/\/127\.0\.0\.1:\d+/u.exec(String(chunk))?.[0];
      if (url) done(url);
    });
    server.once("error", reject);
    server.once("exit", () => reject(Error("Replica exited")));
  });
  browser = await chromium.launch({ headless: true });
}, 60_000);
afterAll(async () => {
  server?.kill();
  await browser?.close();
}, 30_000);

function encryption(): PasswordEncryption {
  const key = randomBytes(32);
  return {
    isEncryptionAvailable: () => true,
    encryptString: (value) => {
      const iv = randomBytes(12),
        cipher = createCipheriv("aes-256-gcm", key, iv);
      const bytes = Buffer.concat([cipher.update(value), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), bytes]);
    },
    decryptString: (bytes) => {
      const cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
      cipher.setAuthTag(bytes.subarray(12, 28));
      return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString();
    },
  };
}

/** The production vault behind the same private fill transport the app uses. */
function attachVault(page: () => Page, vault: PasswordVault) {
  const tabId = "site-tab";
  const listeners = new Map<string, (event: IpcMainEvent, value: unknown) => void>();
  const frame = {
    get url() {
      return page().url();
    },
    send: (_channel: string, value: BrowserPasswordFill) => {
      void page()
        .evaluate(
          ({ value, selector }) => {
            const input = document.querySelectorAll(selector)[value.target!.controlIndex];
            if (
              !(input instanceof HTMLInputElement) ||
              input.type !== "password" ||
              location.origin !== value.origin
            )
              return false;
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
              input,
              value.password,
            );
            input.dispatchEvent(new Event("input", { bubbles: true }));
            input.dispatchEvent(new Event("change", { bubbles: true }));
            return true;
          },
          { value, selector: APPLY_CONTROL_SELECTOR },
        )
        .then((ok) =>
          listeners.get("browser-password:filled")?.(
            { senderFrame: frame } as unknown as IpcMainEvent,
            { requestId: value.requestId, ok },
          ),
        );
    },
  };
  const contents = {
    getURL: () => page().url(),
    isDestroyed: () => page().isClosed(),
    mainFrame: { framesInSubtree: [frame] },
  };
  const passwords = new BrowserPasswords(
    {
      pages: () => [{ id: tabId, contents: contents as unknown as WebContents }],
      changed: () => {},
    },
    () => vault,
    () => true,
  );
  passwords.attach({
    on: (name: string, handler: (event: IpcMainEvent, value: unknown) => void) =>
      listeners.set(name, handler),
  } as unknown as IpcMain);
  return (mechanics: ApplyRawPageHands): ApplyRawPageHands => {
    const target = async (ref: string) => {
      const control = (await mechanics.readPage()).controls.find((c) => c.ref === ref)!;
      return {
        controlIndex: control.index,
        id: control.id,
        name: control.name,
        ...(control.frame ? { frame: control.frame } : {}),
      };
    };
    return {
      ...mechanics,
      generateAccountCredential: async ({ username, passwordRefs }) =>
        passwords.generateAccountCredential(
          tabId,
          username,
          await Promise.all(passwordRefs.map(target)),
        ),
      listAccountDrafts: () => Promise.resolve(passwords.listAccountDrafts(tabId)),
      fillAccountDraft: async (ref, credentialId) =>
        passwords.fillAccountDraft(tabId, credentialId, await target(ref)),
      resolveAccountCredential: (input) =>
        Promise.resolve(passwords.resolveAccountCredential(tabId, input)),
      listSavedCredentials: () => Promise.resolve(passwords.list(tabId)),
      fillSavedCredential: async (ref, credentialId) =>
        passwords.autofill(tabId, credentialId, true, await target(ref)),
    };
  };
}

interface Turn {
  /** Ref of the control, button or link with this exact label. */
  ref: (label: string) => string;
  messages: string;
  lastTool: string;
}
type Step = (turn: Turn) => { name: string; args: Record<string, unknown> };

const readable = (content: unknown) =>
  typeof content === "string" ? content : JSON.stringify(content ?? "");

/** Plays one model turn per step against the live page. */
function scripted(mechanics: () => ApplyRawPageHands, steps: Step[]) {
  let turn = 0;
  const transcript: unknown[] = [];
  return {
    transcript,
    played: () => turn,
    chatWithTools: async (messages: { role: string; content?: unknown }[]) => {
      transcript.push(messages);
      const step = steps[turn];
      if (!step) throw new Error(`No scripted step ${turn + 1}`);
      turn++;
      const page = await createApplyPageHands(mechanics()).observe();
      const entries = [...page.controls, ...page.actions, ...page.links];
      const ref = (label: string) => {
        const found = entries.find((entry) => entry.label.trim() === label);
        if (!found?.ref)
          throw new Error(
            `No "${label}" at turn ${turn} on ${page.url}: ${entries.map((e) => e.label).join(" | ")}`,
          );
        return found.ref;
      };
      const tools = messages.filter((m) => m.role === "tool");
      const { name, args } = step({
        ref,
        messages: JSON.stringify(messages),
        lastTool: readable(tools.at(-1)?.content),
      });
      const response = {
        toolCalls: [
          {
            id: `call-${turn}`,
            type: "function" as const,
            function: { name, arguments: JSON.stringify(args) },
          },
        ],
      };
      transcript.push(response);
      return response;
    },
  };
}

async function stats(context: BrowserContext, board: string) {
  return (await (
    await context.request.get(`${base}/site-account/${board}/stats`)
  ).json()) as {
    registrations: number;
    verifications: number;
    signIns: number;
    sessions: number;
    accounts: {
      email: string;
      verified: boolean;
      profile: Record<string, string>;
      resume: { filename: string } | null;
    }[];
    applications: { job: number; email: string }[];
  };
}

test("signs up with the vault, verifies, fills the profile for review, then Easy Applies with that login after the session expires", async () => {
  const board = "northwind";
  const dir = mkdtempSync(join(work, "run-"));
  vi.stubEnv("NESTOR_RUN_TRACE_DIR", dir);
  const context = await browser.newContext();
  let page = await context.newPage();
  // The person's mailbox: a local inbox with the board's code.
  await context.route("https://mail.google.com/**", async (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: await (await context.request.get(`${base}/site-account/${board}/inbox`)).text(),
    }),
  );
  const repository = createBrowserPasswordRepository(join(dir, "vault.sqlite"));
  const vault = new PasswordVault(repository, encryption());
  const withVault = attachVault(() => page, vault);
  const store = openJobStore(":memory:");
  const sites = createJobSitesStore(store);
  const { needsYou } = createApplicationStore(store);
  const siteUrl = `${base}/site-account/${board}/`;
  const siteId = sites.add({ text: siteUrl }).firstAddedId!;
  const cv = Buffer.from("%PDF-1.4 synthetic original resume");
  const cvPath = join(dir, "stored-original.pdf");
  writeFileSync(cvPath, cv);
  const profile = CandidateProfileSchema.parse({
    id: "synthetic",
    fullName: "Alex Synthetic",
    email,
    phone: "+1 555 0100",
    headline: "Platform engineer",
    currentLocation: "Remote",
    yearsExperience: 6,
    baseResume: {
      id: "resume",
      fileName: "Alex Synthetic CV.pdf",
      storagePath: cvPath,
      sha256: createHash("sha256").update(cv).digest("hex"),
      uploadedAt: "2026-12-01T00:00:00Z",
      textUpdatedAt: "2026-12-01T00:00:00Z",
      textContent: "Alex Synthetic. Platform engineer. Six years building developer platforms.",
      extractionStatus: "ready",
    },
  });
  // Setup reads only the browser permissions from the person's settings.
  const settings = {
    aiBehavior: {
      browserPermissions: { signIn: true, createAccounts: true, googleSignIn: true, solveCaptchas: true },
    },
  } as unknown as JobFinderSettings;
  let mechanics!: ApplyRawPageHands;
  // Setup reports its own plain-language error; keep the cause for the test.
  const failures: unknown[] = [];
  let model: ReturnType<typeof scripted> | undefined;
  const openSession = vi.fn<BrowserSessionRuntime["openSession"]>(() =>
    Promise.resolve({} as Awaited<ReturnType<BrowserSessionRuntime["openSession"]>>),
  );
  const withTaskPage: NonNullable<BrowserSessionRuntime["withTaskPage"]> = async (options, run) => {
    options.onTab?.("setup-tab");
    await page.goto(options.url);
    mechanics = withVault(createPlaywrightApplyPageSession({ page }));
    try {
      const { value, keepOpen } = await run(mechanics, options.signal);
      return { value, tabId: keepOpen ? "setup-tab" : null };
    } catch (error) {
      failures.push(error);
      throw error;
    }
  };
  const service = createSiteProfileService({
    store,
    repository: {
      getProfile: () => Promise.resolve(profile),
      // Preferences are facts for the model; setup never edits them.
      getSearchPreferences: () =>
        Promise.resolve({ targetRoles: ["Platform engineer"] } as unknown as JobSearchPreferences),
      getSettings: () => Promise.resolve(settings),
    },
    browser: { withTaskPage, openSession },
    aiClient: {
      getStatus: () => ({ ready: true, label: "Scripted", model: "scripted" }) as never,
      chatWithTools: ((messages: never) => model!.chatWithTools(messages)) as never,
    },
  });
  const setup = async (steps: Step[]) => {
    model = scripted(() => mechanics, steps);
    const started = service.start(siteId);
    expect(started.status).toBe("running");
    await vi.waitFor(() => expect(sites.get(siteId)?.siteProfile?.status).not.toBe("running"), {
      timeout: 30_000,
    });
    expect(failures).toEqual([]);
    expect(sites.get(siteId)?.siteProfile?.error ?? null).toBeNull();
    expect(model.played()).toBe(steps.length);
    return sites.get(siteId)!.siteProfile!;
  };
  try {
    // 1. Sign up with the intended address and a vault password. The board
    // wants an emailed code, and this first run hands that step to the person.
    let draftId = "";
    const handoff = await setup([
      ({ messages, ref }) => {
        expect(messages).toContain(email);
        return { name: "follow_link", args: { ref: ref("Sign up") } };
      },
      ({ ref }) => ({ name: "type", args: { ref: ref("Email"), text: email } }),
      ({ ref }) => ({
        name: "generate_account_login",
        args: { username: email, passwordRefs: [ref("Password"), ref("Confirm password")] },
      }),
      ({ lastTool, ref }) => {
        draftId = (JSON.parse(lastTool) as { credentialId: string }).credentialId;
        expect(draftId).toBeTruthy();
        return { name: "click", args: { ref: ref("Create account") } };
      },
      ({ lastTool }) => {
        expect(lastTool).toContain("Check your email");
        return {
          name: "finish",
          args: {
            account: "created",
            profile: "unknown",
            resume: "not_uploaded",
            summary: "Created the account. The board needs the emailed verification code.",
            updatedFields: [],
            remaining: ["Email verification"],
            personStep: "Enter the code the board emailed you on the open page.",
            profileUrl: null,
          },
        };
      },
    ]);
    expect(handoff).toMatchObject({
      status: "finished",
      reportedDuring: "setup",
      intendedEmail: email,
      originalFileName: null,
      report: { account: "created", remaining: ["Email verification"] },
    });
    expect(handoff.report?.personStep).toContain("emailed");
    expect(handoff.creationReportedAt).toBe(handoff.reportedAt);
    // Shown beside the job source and in Needs you, with its tab kept open.
    expect(needsYou.counts().siteProfileSteps).toEqual([
      {
        siteId,
        label: sites.get(siteId)!.label,
        kind: "details",
        instruction: handoff.report!.personStep,
        reportedAt: handoff.reportedAt,
      },
    ]);
    expect(await service.open(siteId)).toBe(true);
    expect(openSession).toHaveBeenLastCalledWith(
      "target_site",
      expect.objectContaining({ tabId: "setup-tab" }),
    );
    // The generated password waits in the vault: not lost, not yet saved.
    expect(vault.listAccountDrafts(base)).toHaveLength(1);
    expect(vault.list()).toHaveLength(0);
    expect((await stats(context, board)).accounts).toMatchObject([{ email, verified: false }]);

    // 2. Continue with AI: the pending draft signs in, the board re-sends the
    // code, the mailbox supplies it, the vault keeps the login, and the
    // profile and original CV are filled and saved for review.
    let code = "";
    const ready = await setup([
      ({ messages, ref }) => {
        expect(messages).toContain("Pending signup drafts for the open site's origin");
        expect(messages).toContain(draftId);
        expect(messages).toContain("Email verification");
        return { name: "follow_link", args: { ref: ref("Log in") } };
      },
      ({ ref }) => ({ name: "type", args: { ref: ref("Email"), text: email } }),
      ({ ref }) => ({
        name: "fill_account_draft",
        args: { ref: ref("Password"), credentialId: draftId },
      }),
      ({ ref }) => ({ name: "click", args: { ref: ref("Sign in") } }),
      ({ lastTool }) => {
        expect(lastTool).toContain("Verify your email first");
        return { name: "open_tab", args: { url: "https://mail.google.com/mail/u/0/#inbox" } };
      },
      () => ({ name: "read_text", args: {} }),
      ({ lastTool }) => {
        code = /verification code is\s+([a-f0-9]+)/u.exec(lastTool)?.[1] ?? "";
        expect(code).toMatch(/^[a-f0-9]{8}$/u);
        return { name: "switch_tab", args: { tabId: "form" } };
      },
      ({ ref }) => ({ name: "type", args: { ref: ref("Verification code"), text: code } }),
      ({ ref }) => ({ name: "click", args: { ref: ref("Verify email") } }),
      ({ lastTool }) => {
        expect(lastTool).toContain("Your email is verified");
        return { name: "resolve_account_login", args: { credentialId: draftId, outcome: "accepted" } };
      },
      ({ ref }) => ({ name: "follow_link", args: { ref: ref("Complete your profile") } }),
      ({ ref }) => ({
        name: "fill_profile_fields",
        args: {
          fields: [
            { ref: ref("Full name"), text: "Alex Synthetic" },
            { ref: ref("Phone"), text: "+1 555 0100" },
            { ref: ref("Headline"), text: "Platform engineer" },
            { ref: ref("City"), text: "Remote" },
          ],
        },
      }),
      ({ ref }) => ({ name: "upload_original_resume", args: { ref: ref("Resume") } }),
      ({ lastTool, ref }) => {
        expect(lastTool).toContain("The browser attached the original CV");
        return { name: "click", args: { ref: ref("Save profile") } };
      },
      ({ lastTool }) => {
        expect(lastTool).toContain("Profile saved.");
        expect(lastTool).toContain("Alex Synthetic CV.pdf");
        return {
          name: "finish",
          args: {
            account: "signed_in",
            profile: "saved",
            resume: "uploaded",
            summary: "Verified the email and saved the candidate profile with your original CV. Review it on the board.",
            updatedFields: ["Full name", "Phone", "Headline", "City", "Resume"],
            remaining: [],
            personStep: null,
            profileUrl: "current_page",
          },
        };
      },
    ]);
    const profileUrl = `${base}/site-account/${board}/profile`;
    expect(ready).toMatchObject({
      status: "finished",
      reviewedAt: null,
      originalFileName: "Alex Synthetic CV.pdf",
      creationReportedAt: handoff.reportedAt,
      report: { account: "signed_in", profile: "saved", resume: "uploaded", remaining: [], profileUrl },
    });
    expect(needsYou.counts().siteProfileSteps).toBeUndefined();
    expect(vault.listAccountDrafts(base)).toEqual([]);
    expect(vault.list()).toMatchObject([{ username: email }]);
    const afterSetup = await stats(context, board);
    expect(afterSetup).toMatchObject({
      registrations: 1,
      accounts: [
        {
          email,
          verified: true,
          profile: { fullName: "Alex Synthetic", phone: "+1 555 0100", headline: "Platform engineer", city: "Remote" },
          resume: { filename: "Alex Synthetic CV.pdf" },
        },
      ],
      applications: [],
    });
    // Nothing is left for the person except reviewing; the button opens the
    // saved profile page and the review is recorded for this report only.
    expect(await service.open(siteId)).toBe(true);
    expect(openSession).toHaveBeenLastCalledWith(
      "target_site",
      expect.objectContaining({ tabId: null, targetUrl: profileUrl }),
    );
    expect(sites.reviewSiteProfile(siteId, ready.reportedAt!)).toBe(true);
    const reviewed = sites.get(siteId)!.siteProfile!;

    // 3. Easy Apply on the board reuses the signed-in account and its profile.
    const applyWith = async (startingUrl: string, steps: Step[]) => {
      page = await context.newPage();
      await page.goto(startingUrl);
      const applyMechanics = withVault(createPlaywrightApplyPageSession({ page }));
      const applied = scripted(() => applyMechanics, steps);
      const recorded: JobSiteProfileReport[] = [];
      const config: ApplyAgentConfig = {
        hands: createApplyPageHands(applyMechanics),
        authority: {
          mode: "autonomous_submit",
          submitAuthorized: true,
          allowedOrigins: [],
          preApprovedAttestationKinds: ["terms_acceptance"],
          salaryDisclosure: "answer_from_profile",
        },
        browserPermissions: browserAgentPermissionsOf(settings),
        application: { jobId: "job", applicationId: "application", startingUrl },
        siteLabel: sites.get(siteId)!.label,
        siteProfile: {
          label: sites.get(siteId)!.label,
          url: siteUrl,
          save: (report) => {
            recorded.push(report);
            return Boolean(
              sites.recordSiteProfile(siteId, siteUrl, {
                during: "application",
                intendedEmail: email,
                originalFileName: null,
                report,
              }),
            );
          },
        },
        sources: {
          profile,
          resumeText: null,
          reusableAnswers: [],
          documents: [],
          posting: { title: "Platform Engineer", company: "Quill Harbor", location: "Remote", description: "Local candidate board" },
        },
        // The submission runtime has its own tests; here the press is enough.
        submitApplication: async (decision) => {
          await page.getByRole("button", { name: decision.actionLabel }).click();
          await page.waitForLoadState();
          return {
            outcome: "submitted",
            ...(decision.callId ? { sendCallId: decision.callId } : {}),
            content: `The board shows: ${await page.locator("h1").innerText()}`,
          };
        },
      };
      const result = await runApplyAgent(config, applied);
      expect(applied.played()).toBe(steps.length);
      return { result, recorded, transcript: applied.transcript };
    };
    const easyApply = (jobId: number, expectSignIn: boolean): Step[] => [
      ({ messages, ref }) => {
        expect(messages).toContain("record_site_profile");
        expect(messages).toContain(siteUrl);
        return {
          name: "follow_link",
          args: { ref: ref(expectSignIn ? "Sign in to Easy Apply" : "Easy Apply") },
        };
      },
      ...(expectSignIn
        ? ([
            ({ lastTool, ref }) => {
              expect(lastTool).toContain("Sign in");
              return { name: "type", args: { ref: ref("Email"), text: email } };
            },
            () => ({ name: "list_saved_logins", args: {} }),
            ({ lastTool, ref }) => {
              const saved = JSON.parse(lastTool) as { credentials: { id: string; username: string }[] };
              expect(saved.credentials).toMatchObject([{ username: email }]);
              return {
                name: "fill_saved_login",
                args: { ref: ref("Password"), credentialId: saved.credentials[0]!.id },
              };
            },
            ({ ref }) => ({ name: "click", args: { ref: ref("Sign in") } }),
          ] satisfies Step[])
        : []),
      ({ lastTool, ref }) => {
        // The board fills Easy Apply from the profile Nestor saved.
        expect(lastTool).toContain(`Easy Apply: ${jobId === 1 ? "Platform Engineer" : "Data Analyst"}`);
        expect(lastTool).toContain("Alex Synthetic CV.pdf");
        expect(lastTool).toContain("+1 555 0100");
        return { name: "set_checkbox", args: { ref: ref("My profile is accurate"), checked: true } };
      },
      ({ ref }) => ({ name: "submit_application", args: { ref: ref("Submit application") } }),
      () => ({ name: "finish", args: { reason: "The board confirmed the Easy Apply application." } }),
    ];
    const first = await applyWith(`${base}/site-account/${board}/jobs/1`, easyApply(1, false));
    expect(first.result.outcome).toBe("submitted");
    expect(first.recorded).toEqual([]);
    expect(await stats(context, board)).toMatchObject({
      registrations: 1,
      signIns: afterSetup.signIns,
      applications: [{ job: 1, email }],
    });

    // 4. The board ends the session. Apply signs in again with the saved login
    // and Easy Applies; no second account, and the reviewed report stays.
    await context.request.get(`${base}/site-account/${board}/expire`);
    const second = await applyWith(`${base}/site-account/${board}/jobs/2`, easyApply(2, true));
    expect(second.result.outcome).toBe("submitted");
    expect(second.recorded).toEqual([]);
    expect(await stats(context, board)).toMatchObject({
      registrations: 1,
      signIns: afterSetup.signIns + 1,
      applications: [{ job: 1, email }, { job: 2, email }],
    });
    expect(sites.get(siteId)!.siteProfile).toEqual(reviewed);
    expect(vault.list()).toHaveLength(1);

    // No password or code in what the model saw, the report or traces.
    const secret = vault.read(vault.list()[0]!.id)!.password;
    const seen = JSON.stringify([model?.transcript, first.transcript, second.transcript, sites.get(siteId)]);
    expect(seen.includes(secret)).toBe(false);
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".jsonl"))) {
      const trace = readFileSync(join(dir, file), "utf8");
      expect(trace.includes(secret)).toBe(false);
      expect(trace.includes(code)).toBe(false);
    }
    expect(readFileSync(join(work, "posts.log"), "utf8").includes(secret)).toBe(false);
  } finally {
    service.shutdown();
    await context.close();
    store.close();
    repository.close();
    vi.unstubAllEnvs();
  }
}, 120_000);
